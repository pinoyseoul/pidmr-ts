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

/**
 * Parses an RFC 9530 Content-Digest or Repr-Digest header (e.g. sha-256=:hex_or_b64:).
 */
export function parseContentDigest(digestHeader: string | null | undefined): FdoChecksum | null {
  if (!digestHeader || !digestHeader.trim())
    return null

  const match = digestHeader.match(/([a-z0-9-]+)\s*=\s*:([^:]+):/i)
  if (!match)
    return null

  return {
    algorithm: match[1].toLowerCase(),
    value: match[2].trim(),
  }
}
