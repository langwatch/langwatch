Feature: The platform's own browser telemetry reaches its collector through the app

  The LangWatch app's browser tracing exports OTLP/JSON to `POST /api/rum/v1/traces`
  on the app's own origin, and the `rum` module forwards it to the platform's
  collector, which stays off the internet. This is the platform describing
  itself, not customer traces (ADR-058).

  The door is public because a browser has no credential to present, so every
  report is untrusted: its size, its span count, its ids, its origin and its
  rate are all checked here before anything reaches the collector.

  Rule: rum owns its collector; the shared OTLP variables are a deprecated fallback

    The collector used to be named by `OTEL_EXPORTER_OTLP_ENDPOINT` and
    `OTEL_EXPORTER_OTLP_HEADERS`, which also configure the server's own
    telemetry and stay owned by it. rum now owns `RUM_COLLECTOR_ENDPOINT` and
    `RUM_COLLECTOR_HEADERS`, and falls back to the old pair so no deployment
    goes dark on upgrade.

    @integration
    Scenario: rum's own collector variables win over the deprecated ones
      Given a deployment that sets both RUM_COLLECTOR_* and OTEL_EXPORTER_OTLP_*
      When the browser reports telemetry
      Then the report is forwarded to the RUM_COLLECTOR_ENDPOINT collector with RUM_COLLECTOR_HEADERS
      And no deprecation is logged

    @integration
    Scenario: The deprecated OTLP variables still work and warn once at boot
      Given a deployment that sets only OTEL_EXPORTER_OTLP_*
      When the browser reports telemetry twice
      Then both reports are forwarded to the OTEL_EXPORTER_OTLP_ENDPOINT collector with its headers
      And exactly one warning names the deprecated variables and the ones to set instead

    @integration
    Scenario: A report to a deployment with no collector is refused as not configured
      Given a deployment that names no collector in either pair of variables
      When the browser reports telemetry
      Then the report is refused with "rum_ingest_disabled"

  Rule: An accepted report reaches the collector as the browser app

    @integration
    Scenario: An accepted report is forwarded with the collector's headers
      Given a deployment whose collector expects a bearer token
      When the browser reports telemetry
      Then the door answers 202
      And the collector receives the report at its traces address with the configured headers

    @unit
    Scenario: A report claiming to be another service reaches the collector as the browser app
      When a report carries a second "service.name" naming another service
      Then the collector receives exactly one "service.name", the browser app's

    @unit
    Scenario: A report cannot set its own origin marker
      When a report marks itself as customer data
      Then the collector receives it marked as platform-internal

    @unit
    Scenario: A report reaches the collector with every field the browser exporter writes
      When a report carries every field a browser trace export defines
      Then the collector receives each of them

    @unit
    Scenario: A report reaches the collector with only the fields the door knows
      When a report carries fields a browser trace export does not define, at any level
      Then the collector receives the report without them

    @unit
    Scenario: A collector outage is not surfaced to the browser
      Given the collector cannot be reached
      When the browser reports telemetry
      Then the report is accepted
      And the dropped forward is logged for operators

  Rule: The door bounds what an untrusted report may cost

    @integration
    Scenario: A report over the byte cap is refused before it is read whole
      When the browser reports a body larger than the byte cap
      Then the report is refused with "rum_payload_too_large"
      And nothing reaches the collector

    @unit
    Scenario: A small report carrying too many spans is refused
      When a report under the byte cap carries more than 512 spans
      Then the report is refused with "rum_payload_too_large"
      And nothing reaches the collector

    @unit
    Scenario: A report of one full browser batch is accepted
      When a report carries exactly 512 spans
      Then the report is accepted

    @unit
    Scenario: A report with a malformed trace or span id is refused as malformed
      When a span's trace id is not 32 hex characters or is all zeros, or its span id is not 16 hex characters or is all zeros, or its parent span id is set and is not a span id
      Then the report is refused with "rum_payload_invalid"
      And nothing reaches the collector

    @unit
    Scenario: A report with a malformed span link id is refused as malformed
      When a span link's trace id or span id is malformed or all zeros
      Then the report is refused with "rum_payload_invalid"
      And nothing reaches the collector

    @unit
    Scenario: The exporter's own ids are accepted
      When a report carries the ids a browser exporter writes, a root span without a parent among them
      Then the report is accepted with its ids unchanged

    @unit
    Scenario: A long span name and a long attribute list are cut to the door's caps
      When a span's name is longer than 1024 characters or an attribute list holds more than 128 entries
      Then the collector receives the name cut to 1024 characters and the first 128 entries

    @integration
    Scenario: A report with a malformed id answers 400 before anything is forwarded
      When the browser reports a span whose trace id is all zeros
      Then the door answers 400 with "rum_payload_invalid"
      And nothing reaches the collector

    @unit
    Scenario: A report that is not a walkable OTLP export is refused as malformed
      When a report is not JSON, has no spans, or nests a field the door walks in the wrong shape
      Then the report is refused with "rum_payload_invalid"
      And nothing reaches the collector

    @unit
    Scenario: One address reporting past its budget is throttled at its own budget
      When one resolved address reports more than its per-minute budget
      Then exactly its budget is accepted and every further report is refused with "rum_rate_limited"

    @integration
    Scenario: A new session header each time does not reset the address's budget
      When one resolved address reports past its budget with a different "x-langwatch-rum-session" on every report
      Then every report past the budget is refused with "rum_rate_limited"

    @integration
    Scenario: An office behind one address loading pages together is not refused
      When 150 page loads from one resolved address each send a boot report and an exporter batch within a minute
      Then every report is accepted

    @unit
    Scenario: The addresses of one IPv6 /64 share one budget
      When two addresses in the same IPv6 /64 report
      Then both are counted against one budget, and an address in another /64 against its own

    @unit
    Scenario: Many addresses together are bounded by the door's shared budget
      When reports from new addresses together exceed the door's shared per-minute budget
      Then further reports are refused with "rum_rate_limited" from any address

    @unit
    Scenario: A report refused on its address budget does not count toward the shared budget
      Given one address has spent its own budget and goes on reporting
      When other addresses report
      Then they are accepted up to the shared budget less only the reports that address had accepted

    @unit
    Scenario: A caller is named by its resolved address, not by its headers
      When a report carries a session header and a forwarded-for chain
      Then it is counted against the address the door resolved

  Rule: The door accepts reports from the app's own pages only

    The app's own address is the deployment's session URL (`NEXTAUTH_URL`), the
    setting the auth origin rule compares against. The app shell is served with
    `Referrer-Policy: no-referrer`, so its beacon and its same-origin exporter send
    `Origin: null` and no `Referer`; for those the browser's `Sec-Fetch-Site` decides.

    @integration
    Scenario: A report from another site is refused
      When the browser reports telemetry with an Origin naming another site
      Then the door answers 403 with "cross_origin_refused"
      And nothing reaches the collector

    @integration
    Scenario: A deployment on its own domain accepts reports from its own pages
      Given a deployment whose session URL is "https://langwatch.acme.example"
      When the browser reports telemetry from "https://langwatch.acme.example"
      Then the door answers 202
      And a report from the default local address is refused with "cross_origin_refused"

    @integration
    Scenario: The app's own beacon is accepted under the shell's referrer policy
      When the browser reports with "Origin: null", no Referer and "Sec-Fetch-Site: same-origin"
      Then the door answers 202

    @unit
    Scenario: The door decides the origin from the headers a browser sets
      When a report's Origin, Referer and Sec-Fetch-Site are read against the session URL
      Then a matching Origin or Referer is accepted, a mismatching one is refused
      And without either, only "same-origin" is accepted, or no signal at all on a plain-HTTP deployment

    @unit
    Scenario: A report refused for its origin spends no budget
      When a report from another site arrives
      Then it is refused without opening a bucket for its address

  Rule: rum owns the browser tracing switch it hands the page

    `RUM_ENABLED` and `RUM_SAMPLE_RATIO` are rum's config, and rum projects
    its slice of the page's browser config: tracing is on only when switched
    on AND a collector would receive what the browser sends AND the
    app's base URL names the pages the door accepts. See also
    specs/ui/browser-errors.feature.

    @unit
    Scenario: Browser tracing stays off while the switch is off
      Given a deployment that names a collector and sets RUM_ENABLED to "false"
      When rum projects its browser config
      Then browser tracing is disabled

    @unit
    Scenario: Browser tracing is on with the sample ratio when switched on and a collector is configured
      Given RUM_ENABLED is "true" and RUM_SAMPLE_RATIO is "0.25"
      And RUM_COLLECTOR_ENDPOINT or the deprecated OTEL_EXPORTER_OTLP_ENDPOINT names a collector
      When rum projects its browser config
      Then browser tracing is enabled with a sample ratio of 0.25

    @unit
    Scenario: Browser tracing stays off when switched on without a collector
      Given RUM_ENABLED is "true" and neither collector variable is set
      When rum projects its browser config
      Then browser tracing is disabled

    @unit
    Scenario: Browser tracing stays off unless the app's base URL is a web address
      Given RUM_ENABLED is "true", a collector is configured and NEXTAUTH_URL is unset or not an http(s) address
      When rum projects its browser config
      Then browser tracing is disabled, since the door accepts only the app's own pages
