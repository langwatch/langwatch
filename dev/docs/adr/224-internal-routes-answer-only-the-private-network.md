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
   An operator who wants the control plane narrower than the whole private set lists the ranges
   its gateway and Langy agent run in, in `INTERNAL_ROUTES_NETWORKS` (chart
   `app.internalRoutesNetworks`, revision 3). That list replaces the built-in private set;
   loopback stays and the extra networks still add to it. Unset, nothing changes.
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

7. **Secret-bearing answers are sealed to the gateway** (revision 2). The config answer
   (`GET /api/internal/gateway/config/:vk_id`) and the Codex refresh answer carry provider
   credentials, the trace export token and A2A upstream headers. The gateway holds an X25519
   private key (`LW_GATEWAY_CONFIG_SEALING_PRIVATE_KEY`, with `_PREVIOUS` for rotation) and offers
   the ids of the keys it holds in `X-LangWatch-Gateway-Sealing-Keys`. The app holds only the public
   key (`LW_GATEWAY_CONFIG_SEALING_PUBLIC_KEY`, config, not a secret: it opens nothing). When the
   request offers the app's key id, the whole answer body becomes `{ "sealed": "lwgs1...." }`:
   an ephemeral X25519 agreement, HKDF-SHA256 and AES-256-GCM, with the key id and the virtual key
   id (or provider row id) as associated data, so an answer cannot be moved to another key. The
   ETag stays the revision and provider digest, so 304 revalidation and the gateway's cache are
   untouched, and the gateway opens the answer once per fetch, never on the request path.
   Once strict is on (decision 9), the signing secret alone no longer yields a credential: whoever
   holds it reads only ciphertext. Before that, an ask that offers no key still gets the plain
   answer, which is what keeps older gateways working during the rollout.
   Whole-body sealing rather than per-field sealing, because the secrets sit in three places and a
   new secret field must not need its own change. Not chosen: binding the fetch to the
   resolve-key token (the voice session and change-feed refreshes have no presented key, and a key
   holder would still read the provider key), a per-call credential fetch (a round trip on the
   request path), and a second symmetric key (the app would hold what opens the answer).
8. **Internal calls are signed with their query and a one-time value** (revision 2). Beside the v1
   headers the gateway sends `X-LangWatch-Gateway-Nonce` (128 random bits) and
   `X-LangWatch-Gateway-Signature-V2`, an HMAC over `v2`, method, path, raw query, timestamp, nonce
   and the body hash. The app checks v2 whenever both the v2 signature and the nonce are present and then ignores v1;
   a call missing either is checked as v1 while strict is off, and refused as `missing_signature`
   without a v1 check once strict is on. A v2 call with
   any method but GET or HEAD claims its nonce once in Redis for twice the signature window, and a
   second use is refused as `replayed_nonce`; the record lives 660 s, past every timestamp the
   window admits. GET is exempt because Go's transport resends an
   idempotent request unchanged when a reused connection drops before the answer (an app pod
   draining a change-feed long poll), and the GETs that carry a secret are sealed by decision 7.
   A store error, no answer within 250 ms, or a Redis connection that is not ready (the claim then
   never joins the client's offline queue) admits the call with a warn line, so a replay can pass
   while the store is down: the signature and
   the window still hold, and Redis being down must not cut the gateway off. The claim costs one
   Redis round trip on each resolve-key miss and each guardrail check. The query binding and the
   replay refusal hold only once strict is on (decision 9): before that, the same call with the v2
   and nonce headers removed is admitted on v1, which covers neither. Under strict the GET and HEAD
   exemption and the store-down admission above still apply.
9. **Expand, then contract** (revision 2). Every app and gateway version pair works: an older
   gateway sends v1 and no offer and gets today's answers; an older app ignores the new headers.
   Rollout: (1) deploy this release in any order; (2) give the gateways the private key and roll
   them, then give the app the public key and roll it; (3) set `LW_GATEWAY_INTERNAL_STRICT=true` on
   the app, which refuses a v1-only signature and an unsealed config or Codex ask. Turn strict off
   before rolling a gateway back to an older image. A later release deletes v1 and the plain answer.

## Consequences

- A leaked internal secret is useless from the internet unless the attacker is already inside the
  deployment's network.
- An install whose gateway reaches the app through a proxy breaks on upgrade with 403
  `internal_route_via_proxy` until the operator sets the opt-out. The release notes and the
  environment variable reference say so.
- The node id is self-declared, so it is a lead for an investigation, never a proof.

Spec: [internal-routes-private-network.feature](../../../specs/security/internal-routes-private-network.feature),
[gateway-internal-call-records.feature](../../../modules/gateway/specs/gateway-internal-call-records.feature).

## Revisions

- **Revision 1 (2026-12-05)**: decisions 1 to 6, the private network gate and call records.
- **Revision 2 (2026-12-06)**: decisions 7 to 9, sealed secret-bearing answers, the v2 signature
  with query and nonce, and the expand and contract rollout. Specs:
  [gateway-internal-sealing.feature](../../../modules/gateway/specs/gateway-internal-sealing.feature),
  [control-plane-sealing.feature](../../../specs/ai-gateway/control-plane-sealing.feature).
- **Revision 3 (2026-12-19)**: `INTERNAL_ROUTES_NETWORKS` lets an operator limit internal routes
  to ranges of its own choosing instead of the whole private set.
