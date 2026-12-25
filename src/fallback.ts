import type { LocationResult, ResolutionMode } from './types.ts'

/**
 * Validates ISBN-10 (mod-11) and ISBN-13 (mod-10) check digits, matching FC4E-WP5 Validator.ISBN.
 */
export function isValidIsbn(raw: string): boolean {
  const digits = String(raw || '').replace(/^isbn:/i, '').replace(/[-\s]/g, '').toUpperCase()
  if (digits.length === 10 && /^\d{9}[\dX]$/.test(digits)) {
    let sum = 0
    for (let i = 0; i < 9; i++)
      sum += Number(digits[i]) * (i + 1)
    const check = digits[9] === 'X' ? 10 : Number(digits[9])
    return sum % 11 === check
  }
  if (digits.length === 13 && /^\d{13}$/.test(digits)) {
    let sum = 0
    for (let i = 0; i < 12; i++)
      sum += Number(digits[i]) * (i % 2 === 0 ? 1 : 3)
    const check = (10 - (sum % 10)) % 10
    return check === Number(digits[12])
  }
  return false
}

/**
 * Neutral direct-resolver fallback for standard PID systems when the PIDMR API
 * is unreachable, times out, or encounters a TLS error.
 */
export function resolveDirectFallback(pid: string, mode: ResolutionMode = 'landingpage'): LocationResult | null {
  const clean = String(pid || '').trim()
  if (!clean)
    return null

  // Zenodo DOI
  const zenodoMatch = clean.match(/^(?:https?:\/\/doi\.org\/)?(?:doi:)?10\.5281\/zenodo\.(\d{1,9})$/i)
  if (zenodoMatch) {
    const id = zenodoMatch[1]
    return {
      url: mode === 'landingpage'
        ? `https://zenodo.org/records/${id}`
        : `https://zenodo.org/api/records/${id}`,
      fallback: true,
      provider_type: 'zenodo',
    }
  }

  // RAiD
  const raidMatch = clean.match(/^https?:\/\/raid\.org\/(10\.\d+\/[a-zA-Z0-9]+)\/?$/i)
  if (raidMatch) {
    return { url: `https://raid.org/${raidMatch[1]}`, fallback: true, provider_type: 'RAiD' }
  }

  // Generic DOI
  const doiMatch = clean.match(/^(?:https?:\/\/(?:dx\.)?doi\.org\/)?(?:doi:)?(10\.\d{4,9}\/\S+)$/i)
  if (doiMatch) {
    const doi = doiMatch[1]
    return {
      url: mode === 'metadata'
        ? `https://api.datacite.org/dois/${encodeURIComponent(doi)}`
        : `https://doi.org/${doi}`,
      fallback: true,
      provider_type: 'doi',
    }
  }

  // ARK
  const arkMatch = clean.match(/^(?:https?:\/\/n2t\.net\/)?(ark:\/?\d{4,9}\/\S+)$/i)
  if (arkMatch) {
    const ark = arkMatch[1]
    return {
      url: mode === 'metadata' ? `https://n2t.net/${ark}?` : `https://n2t.net/${ark}`,
      fallback: true,
      provider_type: 'ark',
    }
  }

  // Software Heritage (SWHID)
  if (/^swh:[1-9]:(?:cnt|dir|rel|rev|snp):[0-9a-f]+/i.test(clean)) {
    return {
      url: mode === 'metadata'
        ? `https://archive.softwareheritage.org/api/1/resolve/${clean}`
        : `https://archive.softwareheritage.org/${clean}`,
      fallback: true,
      provider_type: 'swh',
    }
  }

  // arXiv
  const arxivMatch = clean.match(/^arxiv:(.+)$/i)
  if (arxivMatch) {
    const id = arxivMatch[1]
    if (mode === 'resource')
      return { url: `https://arxiv.org/pdf/${id}.pdf`, fallback: true, provider_type: 'arXiv' }
    if (mode === 'metadata')
      return { url: `https://export.arxiv.org/oai2?verb=GetRecord&metadataPrefix=oai_dc&identifier=oai:arXiv.org:${id}`, fallback: true, provider_type: 'arXiv' }
    return { url: `https://arxiv.org/abs/${id}`, fallback: true, provider_type: 'arXiv' }
  }

  // URN:NBN
  if (/^urn:nbn:fi:/i.test(clean)) {
    return {
      url: mode === 'metadata' ? `https://urn.fi/rest/v1/metadata/${clean}` : `https://urn.fi/${clean}`,
      fallback: true,
      provider_type: 'urn:nbn:fi',
    }
  }
  if (/^urn:nbn:(?:de|ch):/i.test(clean)) {
    return {
      url: mode === 'metadata'
        ? `https://nbn-resolving.org/json/${clean}`
        : `https://nbn-resolving.org/redirect/${clean}`,
      fallback: true,
      provider_type: clean.slice(0, 10).toLowerCase(),
    }
  }

  // Handle (hdl: or 21.xxxx/...)
  const hdlMatch = clean.match(/^(?:https?:\/\/hdl\.handle\.net\/|hdl:)?((?:21\.T?\d+|\d{5})\/\S+)$/i)
  if (hdlMatch) {
    const handle = hdlMatch[1]
    return {
      url: mode === 'metadata'
        ? `https://hdl.handle.net/api/handles/${handle}`
        : `https://hdl.handle.net/${handle}`,
      fallback: true,
      provider_type: 'epic',
    }
  }

  // ISAN
  const isanMatch = clean.match(/^(?:isan:)?((?:[0-9A-F]{4}-){4}[0-9A-Z]-(?:[0-9A-F]{4}-){2}[0-9A-Z])$/i)
  if (isanMatch) {
    return {
      url: `https://web.isan.org/public/en/isan/${encodeURIComponent(isanMatch[1].toUpperCase())}`,
      fallback: true,
      provider_type: 'ISAN',
    }
  }

  // ISMN
  const ismnMatch = clean.match(/^(?:ismn:)?(979-0-\d{4,9}-\d{1,5}-\d)$/i)
  if (ismnMatch) {
    return {
      url: `https://www.ismn-international.org/directory/${encodeURIComponent(ismnMatch[1])}`,
      fallback: true,
      provider_type: 'ISMN',
    }
  }

  // ISBN (with check-digit verification)
  const isbnClean = clean.replace(/^isbn:/i, '')
  if (/^(?:(?:978|979)-?[1-9]\d{0,4}-?\d{1,7}-?\d{1,7}-?\d|\d{9}[\dX]|\d{1,5}-\d{1,7}-\d{1,7}-[\dX])$/i.test(isbnClean) && isValidIsbn(isbnClean)) {
    return {
      url: mode === 'metadata'
        ? `https://www.googleapis.com/books/v1/volumes?q=isbn:${encodeURIComponent(isbnClean)}`
        : `https://www.isbn.de/${encodeURIComponent(isbnClean)}`,
      fallback: true,
      provider_type: 'ISBN',
    }
  }

  // ISSN
  const issnMatch = clean.match(/^(?:issn:)?(\d{4}-\d{3}[\dX])$/i)
  if (issnMatch) {
    const code = issnMatch[1].toUpperCase()
    return {
      url: mode === 'metadata'
        ? `https://portal.issn.org/resource/ISSN/${code}?format=json`
        : `https://portal.issn.org/resource/ISSN/${code}`,
      fallback: true,
      provider_type: 'ISSN',
    }
  }

  // ORCID
  if (/^(\d{4}-){3}\d{3}[\dX]$/i.test(clean)) {
    return { url: `https://orcid.org/${clean}`, fallback: true, provider_type: 'orcid' }
  }

  // ROR
  if (/^0[a-z0-9]{6}\d{2}$/i.test(clean)) {
    return {
      url: mode === 'metadata'
        ? `https://api.ror.org/v1/organizations/${clean}`
        : `https://ror.org/${clean}`,
      fallback: true,
      provider_type: 'ROR',
    }
  }

  // ISNI
  if (/^\d{15}[1-9X]$/i.test(clean)) {
    return { url: `https://isni.org/isni/${clean}`, fallback: true, provider_type: 'ISNI' }
  }

  return null
}
