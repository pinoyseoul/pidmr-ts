# pidmr-ts

[![DOI](https://zenodo.org/badge/DOI/10.5281/zenodo.25638343.svg)](https://doi.org/10.5281/zenodo.25638343)

TypeScript client and metadata normalizer for the **EOSC PID Meta Resolver** (`FC4E-WP5/fc4eosc-PIDMR-api`). Zero runtime dependencies. Works in Node.js 20+, Deno, Bun, Cloudflare Workers, and browsers.

The EOSC PID Meta Resolver identifies and resolves roughly 50 persistent identifier systems across three resolution modes: `landingpage`, `metadata`, and `resource`. Because the upstream API returns target URLs rather than a common metadata payload, `pidmr-ts` provides typed wrappers for every public PIDMR endpoint alongside a `resolveFdo()` helper that fetches downstream metadata, parses Signposting `Link` headers and `Content-Digest` fixity headers, and normalizes 11 different metadata formats into one consistent JSON object.

## Quickstart

```ts
import { PidmrClient } from 'pidmr-ts'

const client = new PidmrClient({
  baseUrl: 'https://api.pidmr.argo.grnet.gr',
  fallbackBaseUrls: ['https://api.pidmr.devel.argo.grnet.gr'],
  timeoutMs: 8000,
})

// Identify which provider matches a PID string
const matches = await client.identify('ark:/67531/metapth346554')

// Validate syntax and ISBN-10/ISBN-13 check digits
const validity = await client.validate('978-3-14-028030-3')

// Resolve to a landing page, metadata endpoint, or direct resource URL
const meta = await client.resolve('10.5281/zenodo.11192206', 'metadata')

// Resolve and normalize into a FAIR Digital Object kernel record
const record = await client.resolveFdo('10.5281/zenodo.11192206')
```

### Example `resolveFdo()` output

```json
{
  "pid": "10.5281/zenodo.11192206",
  "provider": "zenodo",
  "mode_resolved": "metadata",
  "landing_page_url": "https://zenodo.org/records/11192206",
  "metadata_url": "https://zenodo.org/api/records/11192206",
  "resource_url": "https://zenodo.org/api/records/11192206",
  "title": "PIDMR - EOSC PID Meta Resolver",
  "resource_type": "presentation",
  "publication_date": "2024-05-15",
  "creators": [
    { "name": "Sven Bingert", "affiliation": "GWDG" },
    { "name": "Themis Zamani", "affiliation": "GRNET" }
  ],
  "publisher": "Zenodo",
  "license": "cc-by-4.0",
  "access_rights": "open",
  "embargo_until": null,
  "checksum": {
    "algorithm": "md5",
    "value": "befcc10168de953adc4420ddf493e479"
  },
  "signposting_links": [],
  "source_format": "zenodo_json"
}
```

## Supported PID Systems

`pidmr-ts` works with all 50 providers registered in EOSC PIDMR. Built-in normalizers cover 11 downstream wire formats, and landing-page-only providers return a typed `landingpage_only` record with the resolved URL.

| Domain | PID Systems | Normalized Formats |
| :--- | :--- | :--- |
| Research & Datasets | DOI, DataCite, Crossref, HAND, Zenodo, arXiv, HAL, PubMed, PMCID, RAiD, Nanopublications | DataCite JSON, Crossref JSON, Zenodo JSON, HAND JSON, OAI-PMH Dublin Core XML, JSON-LD |
| Archives & National Libraries | ARK, Handle, ePIC `21.*`, URN:NBN `de`/`ch`/`fi`/`nl`, GND, LCCN, GDZ, DigiZeitschriften | ARK ERC plain text, Handle REST JSON, URN:NBN JSON, Lobid JSON-LD, Library of Congress JSON |
| Software & Code | Software Heritage SWHID, swMATH | Software Heritage JSON with `sha1_git` fixity, swMATH JSON |
| Books & Serials | ISBN-10, ISBN-13, ISSN, EAN-13 | Google Books JSON, ISSN Portal JSON |
| Creative & Audiovisual Media | ISAN, ISMN, ISNI, HAND | Direct landing-page resolution and `landingpage_only` records where no open metadata API exists |
| People, Organizations & Life Sciences | ORCID, ROR, Wikidata, DID, IGSN, BioSample, PRIDE, dbGaP, dbVar, InChIKey, CVCL, COL, T3DB, ZB_Pub | ROR JSON, Wikibase JSON, direct landing-page resolution |

## API Reference

| Method | Endpoint | Behavior |
| :--- | :--- | :--- |
| `listProviders({ page, size })` | `GET /v1/providers` | Reads both `content` and `providers` keys for Issue `#147` compatibility |
| `getProvider(id)` | `GET /v1/providers/{id}` | Fetches a single provider definition |
| `validate(pid, type?)` | `GET /v1/providers/validate` | Checks provider regex and ISBN check-digit rules |
| `identify(text)` | `GET /v2/providers/identify` | Matches text against all registered providers |
| `identifyBatch(texts)` | `POST /v2/providers/identify/batch` | Splits requests automatically when input exceeds 20 PIDs |
| `resolve(pid, mode?)` | `GET /v1/metaresolvers/resolve` | Encodes `&` as `%26`; preserves `400` and `406` errors |
| `resolveBatch(items)` | `POST /v1/metaresolvers/resolve/batch` | Splits requests automatically when input exceeds 20 PIDs |
| `resolveFdo(pid, opts?)` | Identify + resolve + metadata fetch | Walks `resource_path_in_metadata`, parses Signposting `Link` and `Content-Digest` headers |

## Resilient Fallback

When the primary PIDMR host times out, fails TLS validation, returns a `5xx` error, or returns a bare `http://hdl.handle.net/` root, `PidmrClient` tries each entry in `fallbackBaseUrls` and then falls back to standard public resolvers including `doi.org`, `n2t.net`, `hdl.handle.net`, `archive.softwareheritage.org`, `arxiv.org`, `nbn-resolving.org`, `urn.fi`, `web.isan.org`, `www.isbn.de`, and `portal.issn.org`. Set `enableDirectFallback: false` to disable direct fallback.

## Running Tests

Requires Node.js 22 or newer:

```bash
npm test
```

## License

Apache License 2.0. See [LICENSE](./LICENSE). CodeMeta 3.0 software metadata is in [codemeta.json](./codemeta.json).
