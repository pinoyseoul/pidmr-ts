import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { PidmrClient, PidmrError } from '../src/index.ts'

function jsonResponse(body: unknown, status: number = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  })
}

describe('PidmrClient', () => {
  it('lists providers using both current `content` and Issue #147 `providers` keys', async () => {
    const sampleProvider = {
      id: 1,
      type: 'ark',
      name: 'ARK alliance',
      description: 'ARK',
      examples: ['ark:/67531/metapth346554'],
      regexes: ['^ark:/\\d+/.+$'],
      resolution_modes: [],
      relies_on_dois: false,
      validator: 'NONE',
      resource_path_in_metadata: [],
    }

    const clientA = new PidmrClient({
      baseUrl: 'https://pidmr.example',
      fetch: async () => jsonResponse({ size_of_page: 100, number_of_page: 1, total_elements: 1, total_pages: 1, content: [sampleProvider] }),
    })
    const resA = await clientA.listProviders()
    assert.equal(resA.providers.length, 1)
    assert.equal(resA.providers[0].type, 'ark')

    const clientB = new PidmrClient({
      baseUrl: 'https://pidmr.example',
      fetch: async () => jsonResponse({ size_of_page: 100, number_of_page: 1, total_elements: 1, total_pages: 1, providers: [sampleProvider] }),
    })
    const resB = await clientB.listProviders()
    assert.equal(resB.providers.length, 1)
    assert.equal(resB.providers[0].type, 'ark')
  })

  it('properly URL-encodes PIDs containing ampersands and resolves via API', async () => {
    let seenUrl = ''
    const client = new PidmrClient({
      baseUrl: 'https://pidmr.example',
      fetch: async (input) => {
        seenUrl = String(input)
        return jsonResponse({ url: 'https://doi.org/10.1000/a&b' })
      },
    })
    const out = await client.resolve('10.1000/a&b', 'metadata')
    assert.ok(seenUrl.includes('pid=10.1000%2Fa%26b'))
    assert.ok(seenUrl.includes('pidMode=metadata'))
    assert.equal(out.url, 'https://doi.org/10.1000/a&b')
    assert.equal(out.fallback, false)
  })

  it('preserves explicit 406 Not Acceptable errors without masking them via fallback', async () => {
    const client = new PidmrClient({
      baseUrl: 'https://pidmr.example',
      enableDirectFallback: true,
      fetch: async () => jsonResponse({ message: 'The pid is not supported.' }, 406),
    })
    await assert.rejects(
      () => client.resolve('10.5281/zenodo.11192206', 'metadata'),
      (err: unknown) => err instanceof PidmrError && err.status === 406,
    )
  })

  it('falls back to secondary baseUrl and then neutral direct resolver on TLS/network failures', async () => {
    const seenHosts: string[] = []
    const client = new PidmrClient({
      baseUrl: 'https://primary-bad-tls.example',
      fallbackBaseUrls: ['https://secondary-down.example'],
      enableDirectFallback: true,
      fetch: async (input) => {
        seenHosts.push(new URL(String(input)).host)
        throw new TypeError('fetch failed: ERR_TLS_CERT_ALTNAME_INVALID')
      },
    })

    const out = await client.resolve('10.5281/zenodo.11192206', 'metadata')
    assert.deepEqual(seenHosts, ['primary-bad-tls.example', 'secondary-down.example'])
    assert.equal(out.fallback, true)
    assert.equal(out.provider_type, 'zenodo')
    assert.equal(out.url, 'https://zenodo.org/api/records/11192206')
  })

  it('falls back to direct resolver when Handle proxy returns a bare hdl.handle.net root URL', async () => {
    const client = new PidmrClient({
      baseUrl: 'https://pidmr.example',
      enableDirectFallback: true,
      fetch: async () => jsonResponse({ url: 'http://hdl.handle.net/' }),
    })

    const out = await client.resolve('0000-0003-F322-0000-E-0000-0000-W', 'landingpage')
    assert.equal(out.fallback, true)
    assert.equal(out.provider_type, 'ISAN')
    assert.equal(out.url, 'https://web.isan.org/public/en/isan/0000-0003-F322-0000-E-0000-0000-W')
  })

  it('auto-chunks batch identify and batch resolve requests above 20 PIDs', async () => {
    const chunkSizes: number[] = []
    const client = new PidmrClient({
      baseUrl: 'https://pidmr.example',
      fetch: async (_input, init) => {
        const parsed = JSON.parse(String(init?.body || '{}')) as { data: unknown[] }
        chunkSizes.push(parsed.data.length)
        const data: Record<string, unknown[]> = {}
        for (const item of parsed.data) {
          const key = typeof item === 'string' ? item : (item as { pid: string }).pid
          data[key] = [{ mode: 'landingpage', url: `https://doi.org/${key}`, success: true, message: '' }]
        }
        return jsonResponse({ data })
      },
    })

    const pids = Array.from({ length: 25 }, (_, i) => `10.1000/test-${i}`)
    const batchRes = await client.resolveBatch(pids.map(pid => ({ pid })))
    assert.deepEqual(chunkSizes, [20, 5])
    assert.equal(Object.keys(batchRes.data).length, 25)
  })

  it('resolves an FDO end-to-end with Signposting, Content-Digest, and resource extraction', async () => {
    const client = new PidmrClient({
      baseUrl: 'https://pidmr.example',
      fetch: async (input) => {
        const u = String(input)
        if (u.includes('/v2/providers/identify')) {
          return jsonResponse([{
            status: 'VALID',
            type: 'zenodo',
            resolution_modes: [
              { mode: 'landingpage', name: 'Landing Page', endpoints: [] },
              { mode: 'metadata', name: 'Metadata', endpoints: [] },
              { mode: 'resource', name: 'Resource', endpoints: [] },
            ],
          }])
        }
        if (u.includes('pidMode=landingpage'))
          return jsonResponse({ url: 'https://zenodo.org/records/11192206' })
        if (u.includes('pidMode=metadata'))
          return jsonResponse({ url: 'https://zenodo.org/api/records/11192206' })
        if (u.includes('pidMode=resource'))
          return jsonResponse({ url: 'https://zenodo.org/api/records/11192206/files/data.csv/content' })
        if (u === 'https://zenodo.org/api/records/11192206') {
          return jsonResponse(
            {
              metadata: {
                title: 'FAIR Digital Object Benchmark Dataset',
                resource_type: { type: 'dataset' },
                publication_date: '2025-02-10',
                creators: [{ name: 'Jane Doe', orcid: '0000-0002-1825-0097', affiliation: 'CERN' }],
                license: { id: 'cc-by-4.0' },
                access_right: 'open',
              },
              files: [{ links: { self: 'https://zenodo.org/api/records/11192206/files/data.csv/content' }, checksum: 'md5:abc123' }],
            },
            200,
            {
              'Content-Digest': 'sha-256=:e3b0c44298fc1c149afbf4c8996fb924:',
              Link: '<https://doi.org/10.5281/zenodo.11192206>; rel="cite-as", <https://creativecommons.org/licenses/by/4.0/>; rel="license"',
            },
          )
        }
        return jsonResponse({ message: 'Not found' }, 404)
      },
    })

    const fdo = await client.resolveFdo('10.5281/zenodo.11192206')
    assert.equal(fdo.provider, 'zenodo')
    assert.equal(fdo.mode_resolved, 'metadata')
    assert.equal(fdo.title, 'FAIR Digital Object Benchmark Dataset')
    assert.equal(fdo.access_rights, 'open')
    assert.equal(fdo.resource_url, 'https://zenodo.org/api/records/11192206/files/data.csv/content')
    assert.equal(fdo.checksum?.algorithm, 'sha-256')
    assert.equal(fdo.signposting_links.length, 2)
  })

  it('falls back to Crossref when direct-fallback DataCite lookup returns 404', async () => {
    const client = new PidmrClient({
      baseUrl: 'https://down-pidmr.example',
      enableDirectFallback: true,
      fetch: async (input) => {
        const u = String(input)
        if (u.startsWith('https://down-pidmr.example'))
          throw new TypeError('fetch failed')
        if (u.startsWith('https://api.datacite.org/dois/'))
          return jsonResponse({ errors: [{ status: '404' }] }, 404)
        if (u.startsWith('https://api.crossref.org/works/')) {
          return jsonResponse({
            message: {
              DOI: '10.1000/journal-article',
              title: ['Crossref Fallback Paper'],
              publisher: 'University Press',
              type: 'journal-article',
              issued: { 'date-parts': [[2024, 6]] },
            },
          })
        }
        return jsonResponse({}, 404)
      },
    })

    const fdo = await client.resolveFdo('10.1000/journal-article')
    assert.equal(fdo.source_format, 'crossref_json')
    assert.equal(fdo.title, 'Crossref Fallback Paper')
    assert.equal(fdo.publication_date, '2024-06')
  })
})
