export type ResolutionMode = 'landingpage' | 'metadata' | 'resource'

export type IdentificationStatus = 'VALID' | 'INVALID' | 'AMBIGUOUS'

export type ValidatorType = 'NONE' | 'ISBN' | string

export interface ProviderEndpoint {
  link: string
  provider: string
}

export interface ProviderResolutionMode {
  mode: ResolutionMode
  name: string
  endpoints: ProviderEndpoint[]
}

export interface ResourcePathEntry {
  provider: string
  path: string
}

export interface Provider {
  id: number
  type: string
  name: string
  description: string
  examples: string[]
  regexes: string[]
  resolution_modes: ProviderResolutionMode[]
  relies_on_dois: boolean
  validator: ValidatorType
  resource_path_in_metadata: ResourcePathEntry[]
  image_url_path?: string
}

export interface ProviderPage {
  size_of_page: number
  number_of_page: number
  total_elements: number
  total_pages: number
  content?: Provider[]
  providers?: Provider[]
}

export interface Validity {
  valid: boolean
  type: string
}

export interface Identification {
  status: IdentificationStatus
  type: string
  examples?: string[]
  resolution_modes?: ProviderResolutionMode[]
}

export interface LocationResult {
  url: string
  fallback?: boolean
  provider_type?: string
}

export interface PidResolutionRequestItem {
  pid: string
  mode?: ResolutionMode
}

export interface PidResolutionItem {
  mode: string
  url: string
  success: boolean
  message: string
}

export interface PidResolutionBatchResponse {
  data: Record<string, PidResolutionItem[]>
}

export interface PidIdentificationBatchResponse {
  data: Record<string, Identification[]>
}

export interface SignpostingLink {
  rel: string
  href: string
  type?: string
  profile?: string
}

export interface FdoChecksum {
  algorithm: string
  value: string
}

export interface FdoCreator {
  name: string
  identifier?: string | null
  affiliation?: string | null
}

export type FdoAccessRights = 'open' | 'restricted' | 'embargoed' | 'metadata_only' | 'unknown'

export interface NormalizedFdoRecord {
  pid: string
  provider: string
  mode_resolved: 'metadata' | 'landingpage'
  landing_page_url: string | null
  metadata_url: string | null
  resource_url: string | null
  title: string | null
  resource_type: string | null
  publication_date: string | null
  creators: FdoCreator[]
  publisher: string | null
  license: string | null
  access_rights: FdoAccessRights
  embargo_until: string | null
  checksum: FdoChecksum | null
  signposting_links: SignpostingLink[]
  source_format: string
  raw?: unknown
}

export interface PidmrClientOptions {
  baseUrl?: string
  fallbackBaseUrls?: string[]
  timeoutMs?: number
  enableDirectFallback?: boolean
  fetch?: typeof globalThis.fetch
  userAgent?: string
}

export class PidmrError extends Error {
  readonly status: number
  readonly code: string
  readonly endpoint?: string

  constructor(message: string, status: number, code: string = 'PIDMR_ERROR', endpoint?: string) {
    super(message)
    this.name = 'PidmrError'
    this.status = status
    this.code = code
    this.endpoint = endpoint
  }
}
