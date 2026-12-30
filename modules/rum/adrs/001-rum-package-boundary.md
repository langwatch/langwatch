# ADR-001: RUM package boundary

**Status:** accepted (v2, 2026-12-28)

**Behavioural contract:** [Browser telemetry ingest](../specs/browser-telemetry-ingest.feature)

## Context

The platform's own browser exports traces; they must reach the platform's
collector through the app without the browser knowing the collector.

## Decision

`rum` owns ingesting the platform's browser telemetry. It exposes `RumApi`
(`ingestBrowserTraces`), which validates one OTLP/JSON export and forwards
it to the collector. The contract holds the Api token, the report shape, the
config, the secret handles and the `rum_*` handled errors.

## Public surfaces and transports

One REST transport, `rum.rest.ts`, which caps the body in bytes and hands the
report to the Api.

## Dependencies

No module dependencies. The logger and the process's telemetry exporter are
members; the exporter is read only as the deprecated collector fallback.

## Persistence

A rate-limit repository with Redis and memory twins.

## Runtime and registration

`rumProcessModule` registers the repositories, the Api and the REST
transport. The collector is a channel with HTTP and memory twins.

## Environment and configuration

`rumConfig`, `rumBrowserConfig` and `rumSecrets` enter at composition;
module code reads no environment.

## Errors

Every refusal is a handled error: `rum_*`, or the shared `cross_origin_refused` for a report
from another site. Nothing is forwarded on a refusal.

## Contracts and validation

`rumReportHeadersSchema` parses the origin headers; the body
is capped by the door before the service sees it.

## Consequences

The browser talks only to the app; the collector address stays server-side.

## What the ingest door accepts

> The door accepts a report only from **the app's own pages**, with **well-formed OTLP ids**,
> and counts it against **the caller's resolved address**.

### Decision

1. **Ids are checked, not repaired.** A trace id is 32 hex characters, a span id 16, and neither
   is all zeros (W3C Trace Context). A parent span id is absent, empty or a span id. Links follow
   the same rule. Any other value refuses the whole report with `rum_payload_invalid` (400)
   before anything is forwarded. Dropping the field instead would forward a span with no trace.
2. **Size is bounded per span as well as per report.** The span cap is 512, the browser batch
   processor's default export size. A span name is cut to 1,024 characters and each attribute
   list keeps its first 128 entries (the OpenTelemetry SDK's default attribute count limit).
3. **The page's origin is the deployment's session URL** (`NEXTAUTH_URL`), the same setting the
   auth origin rule compares against (`modules/auth/process/src/rules/auth-origin.rules.ts`), so
   an install on its own domain needs no extra setting. The door reads, in order: a real
   `Origin`, else `Referer`, each of which must name that origin; else `Sec-Fetch-Site:
same-origin`; else, on a plain-HTTP deployment where browsers send no `Sec-Fetch-Site`, a
   request with no signal at all. Anything else is refused with the shared
   `cross_origin_refused` (403). The fallbacks exist because the app shell is served with
   `Referrer-Policy: no-referrer`, under which a beacon and a same-origin fetch send
   `Origin: null` and no `Referer`.
4. **The per-caller budget is the resolved address**, from `callerAddressContext`, IPv4 as is and
   IPv6 by its /64, through the one shared address bucket in `@langwatch/api/rest`. No request
   header names the caller. The budget fits a whole office behind one address. The address
   budget is checked first and the shared budget second, so a report refused on its address
   budget does not count toward the shared one.

### Constants

| name                        | value | purpose                            |
| --------------------------- | ----- | ---------------------------------- |
| `RUM_MAX_SPANS`             | 512   | spans per report                   |
| `RUM_MAX_SPAN_NAME_LENGTH`  | 1,024 | characters kept of a span name     |
| `RUM_MAX_ATTRIBUTES`        | 128   | entries kept of one attribute list |
| `RUM_PER_CALLER_PER_MINUTE` | 300   | reports per address per minute     |
| `RUM_GLOBAL_PER_MINUTE`     | 6,000 | reports per minute, whole door     |

### Invariants

| invariant                                                             | anchor                                              |
| --------------------------------------------------------------------- | --------------------------------------------------- |
| No forwarded span lacks a valid trace and span id                     | `browser-trace-export.rules.unit.test.ts`           |
| A report refused for any reason forwards nothing                      | `browser-trace-ingest.service.unit.test.ts`         |
| The app's own beacon and exporter are accepted                        | `rum.rest.integration.test.ts`, the real-page proof |
| A report refused on its address budget leaves the shared budget alone | `browser-trace-ingest.service.unit.test.ts`         |

### Gates

| path             | reversible         | blast radius          | gate                                                                                |
| ---------------- | ------------------ | --------------------- | ----------------------------------------------------------------------------------- |
| origin rule      | yes (code only)    | every browser report  | integration tests per signal, a real browser on a shell with the production headers |
| id rule and caps | yes                | every browser report  | unit tests per id and cap, a real browser's exporter and boot report landing        |
| per-address key  | yes (60 s buckets) | one address's reports | unit test of a header rotation and an office-sized burst                            |

### Rejected alternatives

- A signed browser token: the boot report runs before sign-in, and a value in public HTML can be
  copied.
- Keying the budget by the browser's session header: the header is set by the caller.
- A new `rum_*` origin error: the shared `cross_origin_refused` already says it.
- `Sec-Fetch-Site` alone: it is not sent to a plain-HTTP deployment, and the auth origin rule already
  decides by the configured URL.

### Revisions

- v2 (2026-12-28): the door checks ids, origin and the caller's address. Origin source chosen by
  precedent (`auth-origin.rules.ts`); the `Sec-Fetch-Site` fallback added after review found that
  the shell's `no-referrer` policy sends `Origin: null`; error reuse by precedent
  (`packages/api/src/rest/browser-session.ts`).
- v3 (2026-12-29): the address budget is checked before the shared budget (review on the PR).
