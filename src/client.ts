import { resolveDirectFallback } from './fallback.ts'
import { normalizeMetadata } from './normalizer.ts'
import { parseContentDigest, parseSignpostingLinks } from './signposting.ts'
import {
  PidmrError,
  type Identification,
  type LocationResult,
  type NormalizedFdoRecord,
  type PidIdentificationBatchResponse,
  type PidmrClientOptions,
  type PidResolutionBatchResponse,
  type PidResolutionRequestItem,
  type Provider,
  type ProviderPage,
  type ResolutionMode,
  type Validity,
} from './types.ts'

const DEFAULT_BASE_URL = 'https://api.pidmr.argo.grnet.gr'
const DEFAULT_TIMEOUT_MS = 8000
const MAX_BATCH_SIZE = 20

function encodePidParam(pid: string): string {
  return encodeURIComponent(pid.trim())
}

function isTransportOrServerFailure(err: unknown): boolean {
  if (err instanceof PidmrError)
    return err.status >= 500 || err.status === 0
  return true
}

const BARE_HANDLE_PROXY_REGEX = /^https?:\/\/hdl\.handle\.net\/?$/i

export class PidmrClient {
  readonly baseUrls: string[]
  readonly timeoutMs: number
  readonly enableDirectFallback: boolean
  readonly userAgent: string
  private readonly fetchImpl: typeof globalThis.fetch

  constructor(options: PidmrClientOptions = {}) {
    const primary = (options.baseUrl || DEFAULT_BASE_URL).replace(/\/+$/, '')
    const fallbacks = (options.fallbackBaseUrls || []).map(u => u.replace(/\/+$/, '')).filter(Boolean)
    this.baseUrls = Array.from(new Set([primary, ...fallbacks]))
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
    this.enableDirectFallback = options.enableDirectFallback !== false
    this.userAgent = options.userAgent || 'pidmr-ts/0.1.0'
    this.fetchImpl = options.fetch || globalThis.fetch
  }

  private async requestJson<T>(path: string, init: RequestInit = {}): Promise<T> {
    let lastError: unknown = null

    for (const base of this.baseUrls) {
      const url = `${base}${path}`
      try {
        const res = await this.fetchImpl(url, {
          ...init,
          headers: {
            Accept: 'application/json',
            'User-Agent': this.userAgent,
            ...(init.headers || {}),
          },
          signal: AbortSignal.timeout(this.timeoutMs),
        })

        if (!res.ok) {
          let message = `PIDMR API error HTTP ${res.status}`
          try {
            const errJson = await res.json() as { message?: string }
            if (errJson?.message)
              message = errJson.message
          }
          catch {
            // Keep generic HTTP error message
          }
          const apiErr = new PidmrError(message, res.status, `HTTP_${res.status}`, url)
          // Do not retry other hosts on explicit 4xx client/unsupported-PID responses
          if (res.status >= 400 && res.status < 500)
            throw apiErr
          lastError = apiErr
          continue
        }

        return await res.json() as T
      }
      catch (err) {
        if (err instanceof PidmrError && err.status >= 400 && err.status < 500)
          throw err
        lastError = err instanceof PidmrError
          ? err
          : new PidmrError(err instanceof Error ? err.message : String(err), 0, 'NETWORK_ERROR', url)
      }
    }

    throw lastError instanceof Error ? lastError : new PidmrError('PIDMR request failed', 0, 'NETWORK_ERROR')
  }

  /**
   * Lists supported PID providers (GET /v1/providers).
   * Forward-compatible with both `content` (current) and `providers` (Issue #147).
   */
  async listProviders(params: { page?: number, size?: number } = {}): Promise<{ providers: Provider[], page: ProviderPage }> {
    const page = params.page ?? 1
    const size = Math.min(100, Math.max(1, params.size ?? 100))
    const raw = await this.requestJson<ProviderPage>(`/v1/providers?page=${page}&size=${size}`)
    const providers = Array.isArray(raw.content)
      ? raw.content
      : (Array.isArray(raw.providers) ? raw.providers : [])
    return { providers, page: raw }
  }

  /**
   * Fetches a single provider by numeric ID (GET /v1/providers/{id}).
   */
  async getProvider(id: number): Promise<Provider> {
    return this.requestJson<Provider>(`/v1/providers/${encodeURIComponent(String(id))}`)
  }

  /**
   * Validates a PID against PIDMR regex and checksum rules (GET /v1/providers/validate).
   */
  async validate(pid: string, type?: string): Promise<Validity> {
    const q = new URLSearchParams({ pid: pid.trim() })
    if (type)
      q.set('type', type.trim())
    return this.requestJson<Validity>(`/v1/providers/validate?${q.toString()}`)
  }

  /**
   * Identifies matching PID provider(s) for a given text string (GET /v2/providers/identify).
   */
  async identify(text: string): Promise<Identification[]> {
    return this.requestJson<Identification[]>(`/v2/providers/identify?text=${encodePidParam(text)}`)
  }

  /**
   * Batch-identifies PIDs (POST /v2/providers/identify/batch), automatically chunking >20 items.
   */
  async identifyBatch(texts: string[]): Promise<PidIdentificationBatchResponse> {
    const combined: Record<string, Identification[]> = {}
    for (let i = 0; i < texts.length; i += MAX_BATCH_SIZE) {
      const chunk = texts.slice(i, i + MAX_BATCH_SIZE)
      const res = await this.requestJson<PidIdentificationBatchResponse>('/v2/providers/identify/batch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ data: chunk }),
      })
      Object.assign(combined, res.data || {})
    }
    return { data: combined }
  }

  /**
   * Resolves a PID in the requested resolution mode (GET /v1/metaresolvers/resolve).
   * Falls back to neutral direct resolvers only on transport, timeout, or 5xx errors.
   */
  async resolve(pid: string, mode: ResolutionMode = 'landingpage'): Promise<LocationResult> {
    const path = `/v1/metaresolvers/resolve?pid=${encodePidParam(pid)}&pidMode=${encodeURIComponent(mode)}&redirect=false`
    try {
      const res = await this.requestJson<{ url: string }>(path)
      if (!res?.url || BARE_HANDLE_PROXY_REGEX.test(res.url.trim())) {
        if (this.enableDirectFallback) {
          const direct = resolveDirectFallback(pid, mode)
          if (direct)
            return direct
        }
      }
      return { url: res.url, fallback: false }
    }
    catch (err) {
      if (this.enableDirectFallback && isTransportOrServerFailure(err)) {
        const direct = resolveDirectFallback(pid, mode)
        if (direct)
          return direct
      }
      throw err
    }
  }

  /**
   * Batch-resolves PIDs (POST /v1/metaresolvers/resolve/batch), automatically chunking >20 items.
   */
  async resolveBatch(items: PidResolutionRequestItem[]): Promise<PidResolutionBatchResponse> {
    const combined: Record<string, PidResolutionBatchResponse['data'][string]> = {}
    for (let i = 0; i < items.length; i += MAX_BATCH_SIZE) {
      const chunk = items.slice(i, i + MAX_BATCH_SIZE)
      const res = await this.requestJson<PidResolutionBatchResponse>('/v1/metaresolvers/resolve/batch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ data: chunk }),
      })
      Object.assign(combined, res.data || {})
    }
    return { data: combined }
  }

  /**
   * High-level FAIR Digital Object (FDO) resolution (addresses FC4E-WP5/fc4eosc-PIDMR-api#145).
   * Resolves landing page, metadata, and resource URLs, parses RFC 8288 Signposting and
   * RFC 9530 Content-Digest headers, and normalizes the metadata payload into a uniform FDO record.
   */
  async resolveFdo(
    pid: string,
    options: { includeRaw?: boolean, resourcePathInMetadata?: string[] } = {},
  ): Promise<NormalizedFdoRecord> {
    let providerType = 'unknown'
    let supportsMetadata = true
    let supportsResource = false

    try {
      const idMatches = await this.identify(pid)
      const validMatch = idMatches.find(m => m.status === 'VALID') || idMatches[0]
      if (validMatch) {
        providerType = validMatch.type
        const modes = (validMatch.resolution_modes || []).map(m => m.mode)
        if (modes.length > 0) {
          supportsMetadata = modes.includes('metadata')
          supportsResource = modes.includes('resource')
        }
      }
    }
    catch {
      // Identification is best-effort; fallback resolution can still supply providerType
    }

    let landingPageUrl: string | null = null
    let metadataUrl: string | null = null
    let resourceUrl: string | null = null

    try {
      const lp = await this.resolve(pid, 'landingpage')
      landingPageUrl = lp.url
      if (providerType === 'unknown' && lp.provider_type)
        providerType = lp.provider_type
    }
    catch {
      // Keep null if landing page resolution fails
    }

    if (supportsMetadata) {
      try {
        const md = await this.resolve(pid, 'metadata')
        metadataUrl = md.url
        if (providerType === 'unknown' && md.provider_type)
          providerType = md.provider_type
      }
      catch {
        metadataUrl = null
      }
    }

    if (supportsResource) {
      try {
        const rs = await this.resolve(pid, 'resource')
        resourceUrl = rs.url
      }
      catch {
        resourceUrl = null
      }
    }

    if (!metadataUrl) {
      return normalizeMetadata(null, {
        pid,
        provider: providerType,
        landingPageUrl,
        metadataUrl: null,
        resourceUrl,
        includeRaw: options.includeRaw,
      })
    }

    try {
      const metaHeaders = {
        Accept: 'application/json, application/ld+json;q=0.9, application/xml;q=0.8, text/plain;q=0.7',
        'User-Agent': this.userAgent,
      }
      let effectiveMetadataUrl = metadataUrl
      let metaRes = await this.fetchImpl(effectiveMetadataUrl, {
        headers: metaHeaders,
        signal: AbortSignal.timeout(this.timeoutMs),
      })

      // If direct-fallback DataCite lookup returns 404 for a Crossref DOI, try Crossref once
      if (metaRes.status === 404 && effectiveMetadataUrl.startsWith('https://api.datacite.org/dois/')) {
        const encodedDoi = effectiveMetadataUrl.slice('https://api.datacite.org/dois/'.length)
        const crossrefUrl = `https://api.crossref.org/works/${encodedDoi}`
        const crRes = await this.fetchImpl(crossrefUrl, {
          headers: metaHeaders,
          signal: AbortSignal.timeout(this.timeoutMs),
        })
        if (crRes.ok) {
          effectiveMetadataUrl = crossrefUrl
          metaRes = crRes
        }
      }

      const contentType = metaRes.headers.get('content-type') || ''
      const signpostingLinks = parseSignpostingLinks(metaRes.headers.get('link'))
      const checksum = parseContentDigest(metaRes.headers.get('content-digest') || metaRes.headers.get('repr-digest'))

      if (!metaRes.ok) {
        return normalizeMetadata(null, {
          pid,
          provider: providerType,
          landingPageUrl,
          metadataUrl: effectiveMetadataUrl,
          resourceUrl,
          checksum,
          signpostingLinks,
          includeRaw: options.includeRaw,
        })
      }

      const rawPayload = contentType.includes('json')
        ? await metaRes.json()
        : await metaRes.text()

      return normalizeMetadata(rawPayload, {
        pid,
        provider: providerType,
        landingPageUrl,
        metadataUrl: effectiveMetadataUrl,
        resourceUrl,
        resourcePathInMetadata: options.resourcePathInMetadata,
        contentType,
        checksum,
        signpostingLinks,
        includeRaw: options.includeRaw,
      })
    }
    catch {
      return normalizeMetadata(null, {
        pid,
        provider: providerType,
        landingPageUrl,
        metadataUrl,
        resourceUrl,
        includeRaw: options.includeRaw,
      })
    }
  }
}
