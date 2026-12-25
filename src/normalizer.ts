import type {
  FdoAccessRights,
  FdoChecksum,
  FdoCreator,
  NormalizedFdoRecord,
  SignpostingLink,
} from './types.ts'

export interface NormalizeOptions {
  pid: string
  provider: string
  landingPageUrl?: string | null
  metadataUrl?: string | null
  resourceUrl?: string | null
  resourcePathInMetadata?: string[]
  contentType?: string | null
  checksum?: FdoChecksum | null
  signpostingLinks?: SignpostingLink[]
  includeRaw?: boolean
}

/**
 * Walks an EOSC PIDMR `resource_path_in_metadata` dot-path (such as `data.attributes.url`,
 * `files.n.links.self`, or `message.link.n.URL`) where `.n.` denotes iterating an array.
 */
export function extractResourceByPath(payload: unknown, dotPath: string): string | null {
  if (!payload || typeof payload !== 'object' || !dotPath)
    return null

  const segments = dotPath.split('.').filter(Boolean)

  function walk(node: unknown, idx: number): string | null {
    if (node == null)
      return null
    if (idx >= segments.length) {
      return typeof node === 'string' && /^https?:\/\//i.test(node.trim()) ? node.trim() : null
    }
    const seg = segments[idx]
    if (seg === 'n' && Array.isArray(node)) {
      for (const item of node) {
        const hit = walk(item, idx + 1)
        if (hit)
          return hit
      }
      return null
    }
    if (Array.isArray(node)) {
      const num = Number(seg)
      if (Number.isInteger(num) && num >= 0 && num < node.length)
        return walk(node[num], idx + 1)
      for (const item of node) {
        const hit = walk(item, idx)
        if (hit)
          return hit
      }
      return null
    }
    if (typeof node === 'object') {
      const rec = node as Record<string, unknown>
      if (seg in rec)
        return walk(rec[seg], idx + 1)
    }
    return null
  }

  return walk(payload, 0)
}

function normalizeAccessRights(raw?: string | null): FdoAccessRights {
  if (!raw)
    return 'unknown'
  const lower = raw.toLowerCase()
  if (lower.includes('open') || lower === 'c_abf2')
    return 'open'
  if (lower.includes('embargo') || lower === 'c_f1cf')
    return 'embargoed'
  if (lower.includes('metadata') || lower === 'c_14cb')
    return 'metadata_only'
  if (lower.includes('restrict') || lower.includes('closed') || lower === 'c_16ec')
    return 'restricted'
  return 'unknown'
}

function decodeXmlEntities(str: string): string {
  return str
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, '\'')
    .trim()
}

function extractXmlTags(xml: string, tagName: string): string[] {
  const rx = new RegExp(`<(?:[a-z0-9_-]+:)?${tagName}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/(?:[a-z0-9_-]+:)?${tagName}>`, 'gi')
  const out: string[] = []
  let m: RegExpExecArray | null = rx.exec(xml)
  while (m !== null) {
    const val = decodeXmlEntities(m[1])
    if (val)
      out.push(val)
    m = rx.exec(xml)
  }
  return out
}

function baseRecord(opts: NormalizeOptions, sourceFormat: string, modeResolved: 'metadata' | 'landingpage' = 'metadata'): NormalizedFdoRecord {
  const signposting = opts.signpostingLinks || []
  const spResource = signposting.find(l => l.rel === 'item')?.href || null
  const spLicense = signposting.find(l => l.rel === 'license')?.href || null

  return {
    pid: opts.pid,
    provider: opts.provider,
    mode_resolved: modeResolved,
    landing_page_url: opts.landingPageUrl || null,
    metadata_url: opts.metadataUrl || null,
    resource_url: opts.resourceUrl || spResource,
    title: null,
    resource_type: null,
    publication_date: null,
    creators: [],
    publisher: null,
    license: spLicense,
    access_rights: 'unknown',
    embargo_until: null,
    checksum: opts.checksum || null,
    signposting_links: signposting,
    source_format: sourceFormat,
  }
}

/**
 * Normalizes heterogeneous PIDMR metadata responses (11 live wire formats) into a single
 * neutral FAIR Digital Object (FDO) kernel record.
 */
export function normalizeMetadata(payload: unknown, opts: NormalizeOptions): NormalizedFdoRecord {
  const contentType = (opts.contentType || '').toLowerCase()

  // Landing-page-only stub when no metadata payload is available
  if (payload == null) {
    return baseRecord(opts, 'landingpage_only', 'landingpage')
  }

  // 1. Plain-text ERC (ARK metadata from n2t.net/%s/?)
  if (typeof payload === 'string') {
    const trimmed = payload.trim()
    if (/^erc:/im.test(trimmed) || (contentType.includes('text/plain') && /\bwhat:\s*/i.test(trimmed))) {
      const rec = baseRecord(opts, 'erc')
      const who = trimmed.match(/^who:\s*(.+)$/im)?.[1]?.trim()
      const what = trimmed.match(/^what:\s*(.+)$/im)?.[1]?.trim()
      const when = trimmed.match(/^when:\s*(.+)$/im)?.[1]?.trim()
      const where = trimmed.match(/^where:\s*(.+)$/im)?.[1]?.trim()
      if (what && what !== '(:unav)')
        rec.title = what
      if (who && who !== '(:unav)')
        rec.creators = who.split(';').map(s => s.trim()).filter(Boolean).map(name => ({ name }))
      if (when && when !== '(:unav)')
        rec.publication_date = when
      if (where && /^https?:\/\//i.test(where) && !rec.landing_page_url)
        rec.landing_page_url = where
      if (opts.includeRaw)
        rec.raw = payload
      return rec
    }

    // 2. OAI-PMH Dublin Core XML (arXiv, PubMed)
    if (trimmed.startsWith('<') || contentType.includes('xml')) {
      const rec = baseRecord(opts, 'oai_dc_xml')
      rec.title = extractXmlTags(trimmed, 'title')[0] || null
      rec.creators = extractXmlTags(trimmed, 'creator').map(name => ({ name }))
      rec.publication_date = extractXmlTags(trimmed, 'date')[0] || null
      rec.resource_type = extractXmlTags(trimmed, 'type')[0] || null
      rec.publisher = extractXmlTags(trimmed, 'publisher')[0] || null
      const rights = extractXmlTags(trimmed, 'rights')
      if (rights.length > 0) {
        rec.license = rights[0]
        rec.access_rights = normalizeAccessRights(rights.join(' '))
      }
      if (opts.includeRaw)
        rec.raw = payload
      return rec
    }

    // Try JSON parsing if stringified JSON was passed
    try {
      payload = JSON.parse(trimmed)
    }
    catch {
      const rec = baseRecord(opts, 'unknown_text')
      if (opts.includeRaw)
        rec.raw = payload
      return rec
    }
  }

  if (typeof payload !== 'object' || payload === null) {
    return baseRecord(opts, 'unknown')
  }

  const obj = payload as Record<string, any>

  // Extract resource URL from PIDMR provider `resource_path_in_metadata` if configured
  let extractedResource = opts.resourceUrl || null
  if (!extractedResource && opts.resourcePathInMetadata?.length) {
    for (const p of opts.resourcePathInMetadata) {
      const hit = extractResourceByPath(obj, p)
      if (hit) {
        extractedResource = hit
        break
      }
    }
  }

  // 3. DataCite JSON (data.attributes)
  if (obj.data && typeof obj.data === 'object' && obj.data.attributes) {
    const attr = obj.data.attributes
    const rec = baseRecord({ ...opts, resourceUrl: extractedResource || attr.url || null }, 'datacite_json')
    rec.title = attr.titles?.[0]?.title || null
    rec.resource_type = attr.types?.resourceTypeGeneral || attr.types?.resourceType || null
    rec.publication_date = attr.publicationYear ? String(attr.publicationYear) : (attr.published || null)
    rec.publisher = typeof attr.publisher === 'string' ? attr.publisher : (attr.publisher?.name || null)
    rec.creators = Array.isArray(attr.creators)
      ? attr.creators.map((c: any): FdoCreator => ({
          name: c.name || [c.givenName, c.familyName].filter(Boolean).join(' ').trim(),
          identifier: c.nameIdentifiers?.[0]?.nameIdentifier || null,
          affiliation: typeof c.affiliation?.[0] === 'string' ? c.affiliation[0] : (c.affiliation?.[0]?.name || null),
        })).filter((c: FdoCreator) => Boolean(c.name))
      : []
    rec.license = attr.rightsList?.[0]?.rightsIdentifier || attr.rightsList?.[0]?.rightsUri || attr.rightsList?.[0]?.rights || null
    if (attr.url && !rec.landing_page_url)
      rec.landing_page_url = attr.url
    if (opts.includeRaw)
      rec.raw = obj
    return rec
  }

  // 4. Crossref JSON (message)
  if (obj.message && typeof obj.message === 'object' && (obj.message.DOI || obj.message.title)) {
    const msg = obj.message
    const rec = baseRecord({ ...opts, resourceUrl: extractedResource || msg.link?.[0]?.URL || null }, 'crossref_json')
    rec.title = Array.isArray(msg.title) ? (msg.title[0] || null) : (msg.title || null)
    rec.resource_type = msg.type || null
    const dateParts = msg.issued?.['date-parts']?.[0] || msg.published?.['date-parts']?.[0]
    if (Array.isArray(dateParts) && dateParts.length > 0) {
      rec.publication_date = dateParts.map((n: number, i: number) => i === 0 ? String(n) : String(n).padStart(2, '0')).join('-')
    }
    rec.publisher = msg.publisher || null
    rec.creators = Array.isArray(msg.author)
      ? msg.author.map((a: any): FdoCreator => ({
          name: [a.given, a.family].filter(Boolean).join(' ').trim() || a.name || '',
          identifier: a.ORCID || null,
          affiliation: a.affiliation?.[0]?.name || null,
        })).filter((c: FdoCreator) => Boolean(c.name))
      : []
    rec.license = msg.license?.[0]?.URL || null
    if (msg.URL && !rec.landing_page_url)
      rec.landing_page_url = msg.URL
    if (opts.includeRaw)
      rec.raw = obj
    return rec
  }

  // 5. Zenodo API JSON (metadata + files)
  if (obj.metadata && typeof obj.metadata === 'object' && (obj.links || obj.files || obj.doi)) {
    const m = obj.metadata
    const fileUrl = extractedResource || obj.files?.[0]?.links?.self || null
    const rec = baseRecord({ ...opts, resourceUrl: fileUrl }, 'zenodo_json')
    rec.title = m.title || null
    rec.resource_type = m.resource_type?.type || m.resource_type?.title || null
    rec.publication_date = m.publication_date || null
    rec.publisher = m.imprint?.publisher || m.journal?.title || 'Zenodo'
    rec.creators = Array.isArray(m.creators)
      ? m.creators.map((c: any): FdoCreator => ({
          name: c.name || '',
          identifier: c.orcid || null,
          affiliation: c.affiliation || null,
        })).filter((c: FdoCreator) => Boolean(c.name))
      : []
    rec.license = m.license?.id || null
    rec.access_rights = normalizeAccessRights(m.access_right)
    rec.embargo_until = m.embargo_date || null
    if (obj.files?.[0]?.checksum && !rec.checksum) {
      const [alg, val] = String(obj.files[0].checksum).split(':')
      if (alg && val)
        rec.checksum = { algorithm: alg.toLowerCase(), value: val }
    }
    if (obj.links?.self_html && !rec.landing_page_url)
      rec.landing_page_url = obj.links.self_html
    if (opts.includeRaw)
      rec.raw = obj
    return rec
  }

  // 6. Software Heritage JSON
  if (obj.object_type && obj.object_id) {
    const rec = baseRecord({ ...opts, resourceUrl: extractedResource || obj.object_url || null }, 'swh_json')
    rec.title = `${obj.object_type}:${obj.object_id}`
    rec.resource_type = 'Software'
    rec.publisher = 'Software Heritage'
    rec.access_rights = 'open'
    if (obj.browse_url && !rec.landing_page_url)
      rec.landing_page_url = obj.browse_url
    rec.checksum = rec.checksum || { algorithm: 'sha1_git', value: String(obj.object_id) }
    if (opts.includeRaw)
      rec.raw = obj
    return rec
  }

  // 7. Google Books JSON (ISBN)
  if (Array.isArray(obj.items) && obj.items[0]?.volumeInfo) {
    const v = obj.items[0].volumeInfo
    const rec = baseRecord({ ...opts, resourceUrl: extractedResource }, 'google_books_json')
    rec.title = v.title || null
    rec.resource_type = 'Book'
    rec.publication_date = v.publishedDate || null
    rec.publisher = v.publisher || null
    rec.creators = Array.isArray(v.authors) ? v.authors.map((name: string) => ({ name })) : []
    if (v.infoLink && !rec.landing_page_url)
      rec.landing_page_url = v.infoLink
    if (opts.includeRaw)
      rec.raw = obj
    return rec
  }

  // 8. Handle REST API JSON (responseCode + values)
  if (typeof obj.handle === 'string' && Array.isArray(obj.values)) {
    const rec = baseRecord({ ...opts, resourceUrl: extractedResource }, 'handle_json')
    const urlVal = obj.values.find((v: any) => v.type === 'URL')?.data?.value
    const titleVal = obj.values.find((v: any) => v.type === 'TITLE')?.data?.value
    const checksumVal = obj.values.find((v: any) => v.type === 'CHECKSUM')?.data?.value
    rec.title = titleVal || obj.handle
    if (typeof urlVal === 'string' && /^https?:\/\//i.test(urlVal)) {
      rec.landing_page_url = rec.landing_page_url || urlVal
      rec.resource_url = rec.resource_url || urlVal
    }
    if (typeof checksumVal === 'string' && !rec.checksum) {
      const trimmed = checksumVal.trim()
      const prefixed = trimmed.match(/^([a-z0-9_-]+)\s*:\s*([a-f0-9]+)$/i)
      if (prefixed) {
        rec.checksum = { algorithm: prefixed[1].toLowerCase(), value: prefixed[2].toLowerCase() }
      }
      else if (/^[a-f0-9]{64}$/i.test(trimmed)) {
        rec.checksum = { algorithm: 'sha-256', value: trimmed.toLowerCase() }
      }
      else if (/^[a-f0-9]{40}$/i.test(trimmed)) {
        rec.checksum = { algorithm: 'sha-1', value: trimmed.toLowerCase() }
      }
      else if (/^[a-f0-9]{32}$/i.test(trimmed)) {
        rec.checksum = { algorithm: 'md5', value: trimmed.toLowerCase() }
      }
      else if (trimmed) {
        rec.checksum = { algorithm: 'unknown', value: trimmed }
      }
    }
    if (opts.includeRaw)
      rec.raw = obj
    return rec
  }

  // 9. URN:NBN JSON (nbn-resolving.org / urn.fi)
  if (typeof obj.urn === 'string' || Array.isArray(obj.urls)) {
    const firstUrl = obj.urls?.[0]?.url || null
    const rec = baseRecord({ ...opts, resourceUrl: extractedResource || firstUrl }, 'urn_nbn_json')
    rec.title = obj.title || obj.urn || opts.pid
    rec.landing_page_url = rec.landing_page_url || firstUrl
    if (opts.includeRaw)
      rec.raw = obj
    return rec
  }

  // 10. JSON-LD / Schema.org / Lobid / ISSN Portal
  if (obj['@context'] || obj['@type'] || obj['@graph']) {
    const node = Array.isArray(obj['@graph']) ? (obj['@graph'][0] || obj) : obj
    const rec = baseRecord({ ...opts, resourceUrl: extractedResource || (typeof node.url === 'string' ? node.url : null) }, 'jsonld')
    const rawName = node.name || node.headline || node.preferredName || node.title
    rec.title = Array.isArray(rawName) ? (rawName[0] || null) : (rawName || null)
    rec.resource_type = Array.isArray(node['@type']) ? (node['@type'][0] || null) : (node['@type'] || null)
    rec.publication_date = node.datePublished || node.dateCreated || null
    rec.publisher = typeof node.publisher === 'string' ? node.publisher : (node.publisher?.name || null)
    const rawAuthors = Array.isArray(node.author) ? node.author : (node.author ? [node.author] : [])
    rec.creators = rawAuthors.map((a: any): FdoCreator => (
      typeof a === 'string'
        ? { name: a }
        : {
            name: a.name || '',
            identifier: Array.isArray(a.sameAs) ? a.sameAs[0] : (a.sameAs || a['@id'] || null),
            affiliation: typeof a.affiliation === 'string' ? a.affiliation : (a.affiliation?.name || null),
          }
    )).filter((c: FdoCreator) => Boolean(c.name))
    rec.license = typeof node.license === 'string' ? node.license : null
    if (node.isAccessibleForFree === true)
      rec.access_rights = 'open'
    if (opts.includeRaw)
      rec.raw = obj
    return rec
  }

  // 11. Generic structured JSON fallback (covers HAND, FDO manifests, ROR, zbMATH, etc.)
  const rec = baseRecord({ ...opts, resourceUrl: extractedResource || (typeof obj.url === 'string' ? obj.url : null) }, 'generic_json')
  rec.title = obj.title || obj.name || obj.label || null
  rec.resource_type = obj.resource_type || obj.type || null
  rec.publication_date = obj.release_date || obj.publication_date || obj.date || null
  rec.publisher = typeof obj.publisher === 'string' ? obj.publisher : (obj.publisher?.name || null)
  if (Array.isArray(obj.creators)) {
    rec.creators = obj.creators.map((c: any): FdoCreator => (
      typeof c === 'string'
        ? { name: c }
        : {
            name: c.name || '',
            identifier: c.orcid || c.identifier || null,
            affiliation: typeof c.affiliation === 'string' ? c.affiliation : (c.affiliation?.name || null),
          }
    )).filter((c: FdoCreator) => Boolean(c.name))
  }
  if (obj.rights?.license || obj.license)
    rec.license = obj.rights?.license || obj.license
  if (obj.access_rights)
    rec.access_rights = normalizeAccessRights(obj.access_rights)
  if (obj.embargo_until)
    rec.embargo_until = obj.embargo_until
  if (obj.integrity?.sha256 && !rec.checksum)
    rec.checksum = { algorithm: 'sha-256', value: String(obj.integrity.sha256) }
  if (obj.portal_url && !rec.landing_page_url)
    rec.landing_page_url = obj.portal_url
  if (opts.includeRaw)
    rec.raw = obj
  return rec
}
