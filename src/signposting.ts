import type { FdoChecksum, SignpostingLink } from './types.ts'

/**
 * Parses an RFC 8288 HTTP Link header (FAIR Signposting Level 1) into structured link objects.
 */
export function parseSignpostingLinks(linkHeader: string | null | undefined): SignpostingLink[] {
  if (!linkHeader || !linkHeader.trim())
    return []

  const results: SignpostingLink[] = []
  const parts = linkHeader.split(/,(?=\s*<)/)

  for (const part of parts) {
    const trimmed = part.trim()
    const urlMatch = trimmed.match(/^<([^>]+)>/)
    if (!urlMatch)
      continue

    const href = urlMatch[1].trim()
    const paramsStr = trimmed.slice(urlMatch[0].length)
    let rel = ''
    let type: string | undefined
    let profile: string | undefined

    const paramRegex = /;\s*([a-zA-Z0-9_-]+)\s*=\s*(?:"([^"]*)"|([^;\s]+))/g
    let match: RegExpExecArray | null = paramRegex.exec(paramsStr)
    while (match !== null) {
      const key = match[1].toLowerCase()
      const val = (match[2] ?? match[3] ?? '').trim()
      if (key === 'rel')
        rel = val
      else if (key === 'type')
        type = val
      else if (key === 'profile')
        profile = val
      match = paramRegex.exec(paramsStr)
    }

    if (rel) {
      for (const singleRel of rel.split(/\s+/).filter(Boolean)) {
        results.push({
          rel: singleRel.toLowerCase(),
          href,
          ...(type ? { type } : {}),
          ...(profile ? { profile } : {}),
        })
      }
    }
  }

  return results
}

const EXPECTED_BYTE_LENGTHS: Record<string, number> = {
  'sha-256': 32,
  sha256: 32,
  'sha-512': 64,
  sha512: 64,
  'sha-1': 20,
  sha1: 20,
  md5: 16,
}

function maybeDecodeRfc9530Base64ToHex(algorithm: string, rawValue: string): string {
  const expectedBytes = EXPECTED_BYTE_LENGTHS[algorithm]
  if (!expectedBytes)
    return rawValue
  // Preserve already-hex values (e.g. 64-char hex for sha-256)
  if (/^[a-f0-9]+$/i.test(rawValue) && rawValue.length === expectedBytes * 2)
    return rawValue.toLowerCase()
  // Decode RFC 9530 / RFC 8941 Base64 byte sequence via Web-standard atob()
  if (/^[A-Za-z0-9+/]+=*$/.test(rawValue) && typeof globalThis.atob === 'function') {
    try {
      const binary = globalThis.atob(rawValue)
      if (binary.length === expectedBytes) {
        let hex = ''
        for (let i = 0; i < binary.length; i++) {
          hex += binary.charCodeAt(i).toString(16).padStart(2, '0')
        }
        return hex
      }
    }
    catch {
      // Keep raw value if not valid base64
    }
  }
  return rawValue
}

/**
 * Parses an RFC 9530 Content-Digest or Repr-Digest header (e.g. sha-256=:base64_or_hex:).
 * Decodes standard RFC 9530 Base64 byte sequences into lowercase hex while preserving already-hex digests.
 */
export function parseContentDigest(digestHeader: string | null | undefined): FdoChecksum | null {
  if (!digestHeader || !digestHeader.trim())
    return null

  const match = digestHeader.match(/([a-z0-9-]+)\s*=\s*:([^:]+):/i)
  if (!match)
    return null

  const algorithm = match[1].toLowerCase()
  const rawValue = match[2].trim()

  return {
    algorithm,
    value: maybeDecodeRfc9530Base64ToHex(algorithm, rawValue),
  }
}
