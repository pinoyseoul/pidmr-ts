import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  extractResourceByPath,
  isValidIsbn,
  normalizeMetadata,
  parseContentDigest,
  parseSignpostingLinks,
  resolveDirectFallback,
} from '../src/index.ts'

describe('Signposting and Digest Parsers', () => {
  it('parses RFC 8288 FAIR Signposting Link headers', () => {
    const header = '<https://doi.org/10.5281/zenodo.1>; rel="cite-as", <https://example.org/meta.json>; rel="describedby"; type="application/json", <https://example.org/file.pdf>; rel="item"'
    const links = parseSignpostingLinks(header)
    assert.equal(links.length, 3)
    assert.equal(links[0].rel, 'cite-as')
    assert.equal(links[1].type, 'application/json')
    assert.equal(links[2].href, 'https://example.org/file.pdf')
  })

  it('parses RFC 9530 Content-Digest headers in both Base64 and hex forms', () => {
    const hexDigest = parseContentDigest(`sha-256=:${'a'.repeat(64)}:`)
    assert.deepEqual(hexDigest, { algorithm: 'sha-256', value: 'a'.repeat(64) })

    // Standard RFC 9530 Base64 for SHA-256 of empty byte string
    const b64Digest = parseContentDigest('sha-256=:47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU=:')
    assert.deepEqual(b64Digest, {
      algorithm: 'sha-256',
      value: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    })
  })

  it('detects Handle CHECKSUM algorithms accurately without mislabeling MD5 as SHA-256', () => {
    const md5Handle = normalizeMetadata(
      { handle: '21.1111/test', values: [{ type: 'CHECKSUM', data: { value: 'd41d8cd98f00b204e9800998ecf8427e' } }] },
      { pid: 'hdl:21.1111/test', provider: 'epic' },
    )
    assert.deepEqual(md5Handle.checksum, { algorithm: 'md5', value: 'd41d8cd98f00b204e9800998ecf8427e' })

    const prefixedHandle = normalizeMetadata(
      { handle: '21.1111/test2', values: [{ type: 'CHECKSUM', data: { value: `sha256:${'b'.repeat(64)}` } }] },
      { pid: 'hdl:21.1111/test2', provider: 'epic' },
    )
    assert.deepEqual(prefixedHandle.checksum, { algorithm: 'sha256', value: 'b'.repeat(64) })
  })
})

describe('ISBN Checksum and Direct Fallback', () => {
  it('validates ISBN-10 and ISBN-13 check digits accurately', () => {
    assert.equal(isValidIsbn('0-306-40615-2'), true)
    assert.equal(isValidIsbn('978-3-14-028030-3'), true)
    assert.equal(isValidIsbn('978-3-14-028030-9'), false)
    assert.equal(isValidIsbn('0-306-40615-9'), false)
  })

  it('resolves standard PIDs cleanly via direct fallback', () => {
    assert.equal(resolveDirectFallback('ark:/67531/metapth346554', 'metadata')?.url, 'https://n2t.net/ark:/67531/metapth346554?')
    assert.equal(resolveDirectFallback('arXiv:2301.12345', 'resource')?.url, 'https://arxiv.org/pdf/2301.12345.pdf')
    assert.equal(resolveDirectFallback('0000-0003-F322-0000-E-0000-0000-W', 'landingpage')?.provider_type, 'ISAN')
    assert.equal(resolveDirectFallback('979-0-3217-6543-6', 'landingpage')?.provider_type, 'ISMN')
    assert.equal(resolveDirectFallback('978-3-14-028030-9', 'landingpage'), null)
  })
})

describe('resource_path_in_metadata and Multi-Format Normalizer', () => {
  it('extracts resource URLs using PIDMR dot-path notation', () => {
    assert.equal(
      extractResourceByPath({ data: { attributes: { url: 'https://example.org/paper.pdf' } } }, 'data.attributes.url'),
      'https://example.org/paper.pdf',
    )
    assert.equal(
      extractResourceByPath({ files: [{ links: { self: 'https://zenodo.org/files/1.zip' } }] }, 'files.n.links.self'),
      'https://zenodo.org/files/1.zip',
    )
    assert.equal(
      extractResourceByPath({ message: { link: [{ URL: 'https://publisher.example/fulltext.pdf' }] } }, 'message.link.n.URL'),
      'https://publisher.example/fulltext.pdf',
    )
  })

  it('normalizes DataCite, Crossref, Software Heritage, Google Books, OAI-DC XML, ARK ERC, JSON-LD, and landingpage-only stubs', () => {
    const dc = normalizeMetadata(
      { data: { attributes: { titles: [{ title: 'DataCite Work' }], publicationYear: 2024, publisher: 'GWDG', types: { resourceTypeGeneral: 'Dataset' }, creators: [{ name: 'Alice' }], url: 'https://example.org/ds' } } },
      { pid: '10.1234/dc', provider: 'doi', resourcePathInMetadata: ['data.attributes.url'] },
    )
    assert.equal(dc.source_format, 'datacite_json')
    assert.equal(dc.title, 'DataCite Work')
    assert.equal(dc.resource_url, 'https://example.org/ds')

    const cr = normalizeMetadata(
      { message: { DOI: '10.1234/cr', title: ['Crossref Article'], publisher: 'Springer', type: 'journal-article', issued: { 'date-parts': [[2023, 5, 1]] }, author: [{ given: 'Bob', family: 'Smith' }] } },
      { pid: '10.1234/cr', provider: 'doi' },
    )
    assert.equal(cr.source_format, 'crossref_json')
    assert.equal(cr.publication_date, '2023-05-01')
    assert.equal(cr.creators[0].name, 'Bob Smith')

    const swh = normalizeMetadata(
      { object_type: 'dir', object_id: 'a287b76446a4d6cd0c31392ba72979952c7c29dd', browse_url: 'https://archive.softwareheritage.org/browse/directory/a287b764/' },
      { pid: 'swh:1:dir:a287b76446a4d6cd0c31392ba72979952c7c29dd', provider: 'swh' },
    )
    assert.equal(swh.source_format, 'swh_json')
    assert.equal(swh.resource_type, 'Software')

    const books = normalizeMetadata(
      { items: [{ volumeInfo: { title: 'Test Book', authors: ['Author One'], publisher: 'Press', publishedDate: '2020' } }] },
      { pid: '978-3-14-028030-3', provider: 'ISBN' },
    )
    assert.equal(books.source_format, 'google_books_json')
    assert.equal(books.resource_type, 'Book')

    const arxiv = normalizeMetadata(
      '<OAI-PMH><GetRecord><record><metadata><oai_dc:dc><dc:title>Quantum Gravity</dc:title><dc:creator>Ada Lovelace</dc:creator><dc:date>2024-01-15</dc:date></oai_dc:dc></metadata></record></GetRecord></OAI-PMH>',
      { pid: 'arXiv:2401.00001', provider: 'arXiv', contentType: 'application/xml' },
    )
    assert.equal(arxiv.source_format, 'oai_dc_xml')
    assert.equal(arxiv.title, 'Quantum Gravity')
    assert.equal(arxiv.creators[0].name, 'Ada Lovelace')

    const erc = normalizeMetadata(
      'erc:\nwho: John Kunze\nwhat: ARK Specification\nwhen: 2022\nwhere: https://arks.org/\n',
      { pid: 'ark:/13030/tf5p30086k', provider: 'ark', contentType: 'text/plain' },
    )
    assert.equal(erc.source_format, 'erc')
    assert.equal(erc.title, 'ARK Specification')
    assert.equal(erc.creators[0].name, 'John Kunze')

    const jsonld = normalizeMetadata(
      { '@context': 'https://schema.org', '@type': 'ScholarlyArticle', name: 'Linked Data Paper', isAccessibleForFree: true, author: [{ name: 'Clara' }] },
      { pid: 'np:123', provider: 'nanopub' },
    )
    assert.equal(jsonld.source_format, 'jsonld')
    assert.equal(jsonld.access_rights, 'open')

    const stub = normalizeMetadata(null, { pid: '0000-0003-F322-0000-E-0000-0000-W', provider: 'ISAN', landingPageUrl: 'https://web.isan.org/public/en/isan/0000-0003-F322-0000-E-0000-0000-W' })
    assert.equal(stub.mode_resolved, 'landingpage')
    assert.equal(stub.source_format, 'landingpage_only')
  })
})
