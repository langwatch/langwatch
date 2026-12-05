# ADR-224: Internal routes answer only callers inside the deployment's network

**Date:** 2026-12-05

**Status:** Accepted

> One line: `/api/internal/*` refuses, before any route or secret is read, a call that carries a
> proxy's header or whose socket peer is not a private address. On by default; an operator whose
> gateway or Langy agent reaches the app through a proxy of their own sets
> `INTERNAL_ROUTES_PRIVATE_NETWORK_ONLY=false`. Every gateway internal call leaves a log line, and
> the calls that hand out a token or write billing data leave an audit row with the gateway node.

## Context

- `/api/internal/*` is the private control plane. The AI gateway signs its calls with one shared
  HMAC secret (provider config with decrypted keys, key resolution, Codex token refresh, spend,
  realtime sessions, Connect). The Langy agent calls back with a shared bearer secret.
- A valid secret was the whole gate. When the gateway secret leaked, a stranger called these
  routes through Cloudflare from home addresses for hours, and nothing told them apart from our
  own gateway: accepted calls left no record, refusals logged no address.
- Our own callers never pass a proxy. In the platform the gateway dials the app's ClusterIP
  Service and the Langy agent dials the app pod. The Helm chart wires the same: the gateway's
  control plane URL defaults to the install's own app Service. The chart's ingress already sends
  `/api/internal` to a blackhole (`specs/security/ingress-internal-path-block.feature`), but an
  install published another way, or an origin reached around its edge, has no such block.
- In the platform, public traffic reaches the app from the load balancer, whose socket address is
  private. A private peer alone therefore proves nothing; the headers every proxy writes do.

## Decision

1. **A preamble policy on the API mux, not a door.** `InternalNetworkGate`
   (`packages/api/src/policy/internal-network.ts`) runs beside `ClientAddress` and the security
   headers, on the raw socket address, for `/api/internal` and every path beneath it. It covers
   the gateway, Connect and Langy families at once, and a new internal family inherits it.
   A mux policy may now answer a request itself; the other policies still run on it.
   The path is checked raw, decoded whole, decoded one valid escape run at a time (the router's
   reading when another escape is malformed) and with each ASCII escape decoded, case-folded
   and with repeated slashes collapsed. Any spelling under the prefix counts.
2. **What is refused.** 403 `forbidden`, `meta.reason`:
   - `internal_route_via_proxy`: any of `cf-ray`, `cf-connecting-ip`, `true-client-ip`,
     `x-forwarded-for`, `forwarded`, `x-real-ip` is present, whatever the peer.
   - `internal_route_public_peer`: the socket peer is outside loopback, RFC 1918, `100.64.0.0/10`
     and IPv6 unique local (`fc00::/7`). Link-local is not private here: `169.254.169.254` is the
     metadata address, not a caller.
   - `internal_route_unknown_peer`: the request reached the mux with no socket address.
     `TRUSTED_PROXY_ADDRESSES` plays no part: it says which hops may name a client, not which
     callers may reach the control plane.
3. **On by default, one opt-out.** `INTERNAL_ROUTES_PRIVATE_NETWORK_ONLY` (process config owner
   `http`, default `true`; chart `app.internalRoutesPrivateNetworkOnly`). `false` turns the gate
   off for an install whose gateway or agent must pass a proxy, a mesh sidecar that writes
   `x-forwarded-for`, or a control plane outside the install. The secrets still apply.
   A pod network outside the private set (EKS IPv6 or GKE dual-stack global IPv6, a privately
   used public IPv4 range) keeps the gate on and lists its ranges in
   `INTERNAL_ROUTES_EXTRA_NETWORKS` (chart `app.internalRoutesExtraNetworks`).
4. **Every refusal is a log line an alert can page on.** The gate logs at warn on
   `langwatch:internal-network`; the gateway door logs its own refusals at warn on
   `langwatch:gateway-internal`. Both carry the code, path, client address, user agent, `cf-ray`
   and the self-declared `X-LangWatch-Gateway-Node`. The app ships no alert: the platform's
   Grafana rule (`sec-internal-route-refusal`) pages on one such refusal in 15 minutes, and a
   self-hosted install can add the same query to its own alerting. One refusal is enough: our gateway signs with the right secret from inside the cluster, so
   any refusal is a stranger or a broken rotation.
5. **Every admitted gateway call is a log line**, at info on `langwatch:gateway-internal`, with
   the same fields.
6. **Audit rows where the volume allows.** The door names the node the gateway declared on the
   internal credential (`callerNode`), and an audited internal route's row is written as
   `internal:<secret name>` with `internalSecretName` and `callerNode` in its metadata. Audited:
   Codex refresh (hands out a live token), spend commands (writes billing data, one row per
   drained batch, not per record), realtime session reserve, patch and usage. Not audited:
   resolve-key and guardrail check (reads sent as a POST, once per uncached key and once per model
   request), and the GETs (config, change feed long poll, bucket spend). Those keep the log line.

## Consequences

- A leaked internal secret is useless from the internet unless the attacker is already inside the
  deployment's network.
- An install whose gateway reaches the app through a proxy breaks on upgrade with 403
  `internal_route_via_proxy` until the operator sets the opt-out. The release notes and the
  environment variable reference say so.
- The node id is self-declared, so it is a lead for an investigation, never a proof.

Spec: [internal-routes-private-network.feature](../../../specs/security/internal-routes-private-network.feature),
[gateway-internal-call-records.feature](../../../modules/gateway/specs/gateway-internal-call-records.feature).
