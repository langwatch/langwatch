# ADR-225: The connect host serves only the connect routes

**Date:** 2026-12-06

**Status:** Accepted

> One line: the API reads each raw request target before any parser folds it. A path with a
> `.` or `..` segment, in any spelling, is refused 400 on every host. A request naming the
> connect host (`LANGWATCH_CONNECT_PUBLIC_URL`) reaches only `/api/connect/v1/*`; anything
> else is 404 with an empty body. Unset, no host is scoped.

## Context

- One API process serves the app host and the connect host. Self-hosted installs call the
  connect host for license sync, activation, upgrade diagnostics and the usage report
  (ADR-156, section 6). The edge maps the connect host's `/v1/*` onto `/api/connect/v1/*`.
- Until now only the edge kept the connect host to those routes. The API served every route on
  any host, so an edge rule skipped, or a path the edge reads differently from the API, put
  every app route on the connect host.
- The API's URL parser folds dot segments: `/v1/../api/auth/session` arrives raw and is routed
  as `/api/auth/session`, and `%2e%2e` folds the same way. A prefix check on the raw path and a
  router on the parsed one disagree, which is the gap between the edge and the API.

## Decision

1. **A policy on the raw target, ahead of every door.** `RequestTargetScope`
   (`packages/api/src/policy/request-target-scope.ts`) runs in the API surface's Node handler,
   before the raw HTTP doors and the mux, and in the WebSocket host before any protocol. The mux
   policies see a parsed `Request`, whose dot segments are already gone, so it cannot sit there.
   The health probes stay ahead of it.
2. **Dot segments are refused on every host.** 400 with an empty body when any segment is `.` or
   `..` once every percent-escape is decoded again and again, with `\` read as `/`. A path still
   changing after 16 linear passes is refused too. Browsers, the SDKs and the CLI normalise before
   sending, so no real client sends one.
3. **The connect host reaches only `/api/connect/v1/*`.** A request whose `Host` header, or
   absolute-form target, names the connect host gets 404 with an empty body unless its path
   starts with that prefix. The host is read as the URL parser reads it (escapes, userinfo, port
   and case folded away), without a final dot. An absolute-form target's host and path both come
   from the URL parser, as the Node adapter routes it, never from a pattern of our own: an empty
   authority (`http:///api/...`) would otherwise read one way here and another in the router.
   While a connect host is set, a host or target that does not parse is refused the same way,
   since no route could serve it.
4. **Configured, never hard-coded.** `LANGWATCH_CONNECT_PUBLIC_URL` (owner `http`) names the
   connect host on the deployment that serves it. Self-hosted installs leave it unset and only
   the dot-segment refusal applies. `LANGWATCH_CONNECT_LICENSE_ENDPOINT` stays the install's
   outbound address; it is not this deployment's own name.
5. Each refusal logs one warning with the reason, status, host, method, user agent and `cf-ray`,
   and no path. A refused path is chosen by whoever sent it, and any segment may carry a token
   (`/share/<token>`, or one a dot segment folds into place); masking by shape still lets a
   lowercase id through. When the request came through the edge, its `cf-ray` finds the full
   request in the edge logs; a request sent straight to the origin carries none, and its path is
   not recorded.

## Consequences

- The connect host stays scoped when the edge rule is absent or reads a path differently.
- A route added under `/api/connect/v1/` is reachable on the connect host with no further change;
  any other route is refused there, except the health probes, which are answered ahead of it.
- The deployment serving the connect host must set `LANGWATCH_CONNECT_PUBLIC_URL`, and its edge
  must forward the connect host's `Host` header.
