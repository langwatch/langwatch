# ADR-097: Realtime voice in the AI Gateway: broker sessions, relay only what pays for the hop

**Date:** 2026-08-13

**Status:** Accepted (2026-08-14)

> **Implemented.** The broker shipped on 2026-08-21 in `langwatch/langwatch#7066`. The amendment below records where the build differs from the design here, and which gates and prerequisites are now closed.

## Context

Realtime voice traffic does not pass through the LangWatch AI Gateway. Customers running voice agents connect straight to OpenAI, ElevenLabs or Google, so that spend carries no virtual key, no budget, and no trace. Our own voice test harness does the same: the simulator, judge, speech-to-text and text-to-speech legs route through `gateway.langwatch.ai` because they are OpenAI-shaped, while the ElevenLabs conversation itself bills a separate account.

The gateway already serves request-and-response audio. `POST /v1/audio/speech` and `POST /v1/audio/transcriptions` shipped for OpenAI and ElevenLabs in `langwatch/langwatch#6168`, with per-character and per-second pricing in the model catalog. The position on sockets lives in documentation prose, at `docs/ai-gateway/api/audio.mdx` line 91, under a heading titled "Not yet supported":

> **Realtime voice websockets** (OpenAI Realtime, ElevenLabs ConvAI): connect directly to the provider for realtime sessions; the gateway serves the request/response audio endpoints.

No ADR decided that. It describes a state we had not built, phrased as a workaround.

Meanwhile the gateway holds no websocket at all. A search across `services/aigateway/` for `websocket`, `Hijacker` or upgrade handling returns nothing, and the three `http.ResponseWriter` wrappers that every request passes through, in `adapters/gatewaymetrics/http.go`, `adapters/gatewaytracer/tracer.go` and `pkg/httpmiddleware/telemetry.go`, implement `Unwrap()` but not `http.Hijacker`. A gorilla-style upgrade fails on the type assertion before any voice code runs.

Five competing gateways already proxy realtime voice websockets: Cloudflare AI Gateway, LiteLLM, Portkey, Helicone and Kong. Braintrust shipped it and then deprecated the proxy docs. Our own Kong benchmark at `bench-gateway-kong` records the route-type comparison as "THEY WIN, clearly", counting 15 Kong Enterprise route types including realtime against our three. That benchmark predates `#6168` and its LangWatch column is stale, but the realtime gap it names is real.

### Three protocol families, and only two of them are the same problem

Vendor documentation splits realtime voice cleanly by where the agent runs.

1. **Model over a socket.** OpenAI Realtime, Gemini Live, Azure Voice Live in model mode. The client declares the entire session over the wire: instructions, voice, tools, turn detection, audio formats. Nothing is pre-registered with the vendor. Auth is a bearer header for servers, or an ephemeral credential minted by a REST call for browsers. Usage arrives over the socket itself, as `response.done.usage` on OpenAI and `usageMetadata` on Gemini.

2. **Hosted agent platform.** ElevenLabs Conversational AI, Azure Foundry agent mode. The prompt, tools, knowledge base, voice, guardrails, workflows and turn model live on the vendor and are addressed by an `agent_id`. The socket carries a conversation with the vendor's orchestrator. ElevenLabs publishes no header auth path at all: a private agent needs a signed URL from `GET /v1/convai/conversation/get-signed-url`, bound to one agent and valid 15 minutes. Usage never arrives over the socket. Cost arrives afterwards, on a post-call webhook carrying `cost_fiat` in USD.

3. **Vendor administration.** Creating an agent, listing voices, uploading a knowledge base, managing pronunciation dictionaries. Every vendor shapes these differently.

Family 2 cannot be relayed by swapping a credential at handshake time, because the credential is a signature the vendor mints rather than a token we hold. Any support for it requires the gateway to make that REST call itself. So the line between what the gateway carries and what it does not is session establishment against vendor administration, and it does not follow the boundary between REST and websockets.

### What the money path does today

Three findings constrain any answer.

1. **The pricing catalog already prices non-token units, and the billing path ignores them.** `inputCostPerCharacter` and `inputCostPerSecond` are populated for nine audio models and priced correctly by `estimateCost` in `platform/app/src/server/tracer/collector/cost.ts`. `openai/gpt-realtime-whisper` sits in the catalog at $0.00028333 per second. But `rateSpendNanoUsd` in `spend-rating.service.ts` calls `estimateCost` without passing `inputCharacters` or `audioSeconds`, and `usageFromDomain` in `services/aigateway/adapters/spendemitter/record.go:109` maps `domain.Usage` onto a five-field token struct that has nowhere to put either quantity.

2. **Character-priced and second-priced calls bill zero, measured against production.** Three `openai/tts-1` calls totalling 12,000 characters should have cost $0.18. The organization budget moved $0.0002 over the next four minutes, which is the background rate from unrelated traffic. A control `gpt-4o` request predicted at $0.02227 moved the same budget by $0.02230 within two minutes, so the spend pipeline was working and did not see the audio. The trace for one text-to-speech call carries `gen_ai.usage.input_chars` of 43 and a cost of $0.000645, which is 43 characters at the catalog rate, so the observability lane prices what the billing lane rates at zero. A transcription call returned `"usage": {"type":"duration","seconds":3}` in its own response body, so the second-priced quantity was measured, handed to the client, and never billed. Nothing warns, because a rate rule does match `openai/tts-1`, so the "no rate rule matched" log that guards against silent zero-rating never fires. This contradicts a shipped `@unit` scenario at `specs/ai-gateway/audio-endpoints.feature:117` asserting "an allowed call's spend is recorded against the same budget". Filed as `langwatch/langwatch#6934`.

3. **Nothing meters a request while it runs.** The spend spine issues exactly one admission and one terminal outcome per request, guarded by `sync.Once` in `app/pipeline/spend.go`, and `gateway_budget_ledger_events` is keyed `(TenantId, BudgetId, GatewayRequestId)`, which means one debit per budget per request. ClickHouse 25.8 rejects `ALTER MODIFY ORDER BY` on a pre-existing column, so that key cannot gain a tick dimension later. Budget checks run once before dispatch against a snapshot baked into a cached bundle, and `docs/ai-gateway/budgets.mdx` defends that with a stated principle of no control-plane round trip on the hot path.

Rate limits count arrivals rather than occupancy. A key configured at 60 requests per minute can hold 60 concurrent ten-minute calls per replica, which is 600 call-minutes of provider spend, without tripping anything. The `tpm` field that might have helped is carried across the wire and then discarded by the decoder in `adapters/controlplane/config_wire.go:192-197`.

### What the operational path does today

Production runs three gateway replicas behind an L4 network load balancer, scaling to 20. `terminationGracePeriodSeconds` is 620, and a Terraform comment claims the Go code bounds drain at 600 seconds, but it does not. `pkg/lifecycle/group.go` builds a shutdown context with a 60 second timeout, and production sets no override. Separately, Go's `http.Server.Shutdown` does not wait for hijacked connections, so a websocket would not receive even those 60 seconds. There is no preStop hook, no PodDisruptionBudget in production, and no session affinity.

ADR-053, "Tenant-aware egress and per-workload sandbox isolation", status Proposed, states the constraint that applies most directly:

> The public AI gateway remains responsible for authentication, virtual-key authorization, request shaping, and streaming responses. It does not directly dial tenant-selected destinations. It calls a private, mutually authenticated egress service with the signed envelope.

Its target topology names public providers explicitly: only the egress service may make the final destination connection. Track C has shipped nothing, and the gateway already dials ElevenLabs directly for the audio routes, so a websocket would extend an existing divergence rather than open a new one. The envelope ADR-053 specifies is bounded by a timeout and a maximum response byte count, which does not describe an open bidirectional stream.

## Decision

We will support realtime voice in the LangWatch AI Gateway, and we will choose the mechanism by where the agent runs rather than by vendor.

1. **A realtime session broker is the default mechanism for both socket families.** The gateway exposes a session endpoint. A client presents a virtual key and names a target. The gateway checks the budget, resolves the customer's stored provider credential, mints the vendor's short-lived session credential, and returns it together with a LangWatch session id. Media flows from the client to the vendor. The gateway books the session as one spend record, admitted at mint and confirmed at close from the vendor's reported usage.

2. **We will not relay the socket of a hosted agent platform.** ElevenLabs Conversational AI is brokered and never proxied. Its agent cannot be made portable without reimplementing the vendor's orchestrator, its post-call webhook reports authoritative cost that a relay would have to estimate, and a relay hop is charged against turn latency twice per turn for no gain the broker does not already deliver.

3. **We will relay the model-over-socket family only after the gated conditions below are met.** OpenAI Realtime, Gemini Live and Azure Voice Live in model mode report usage over the socket and swap a bearer credential cleanly, so a relay buys frame-level tracing, mid-session enforcement, and usage we can meter without vendor cooperation.

4. **Vendor administration APIs stay outside the gateway.** Creating agents, listing voices and uploading knowledge bases carry no inference, need no portability, and give us nothing by sitting in the path.

5. **WebRTC media is out of scope.** OpenAI, ElevenLabs and Azure all recommend WebRTC for browser clients. Terminating it means ICE, DTLS and SRTP, which is a media-server problem rather than a proxy problem. The broker covers WebRTC clients at session establishment, because the SDP exchange and the ephemeral credential both pass through a REST call we already intend to own.

### Gates on the relay

We will not build the media relay until all four hold.

1. ADR-053 Track C is resolved for long-lived connections, either by an egress service that carries a bidirectional stream or by an explicit, dated amendment recording that gateway pods may dial named provider hosts directly.
2. Connection draining survives a rolling deploy without severing live calls, which needs a preStop hook, a real graceful budget, a PodDisruptionBudget, and a reconnect protocol the client can act on.
3. Per-key concurrency limits exist, because request-arrival limits do not bound a socket.
4. A named customer requirement asks for something the broker cannot deliver, meaning mid-session budget termination or frame-level tracing.

### Prerequisites, in order

1. **Fix the zero-billed audio path**, `langwatch/langwatch#6934`. Character-priced and second-priced calls must debit. Widening a pricing row that the billing rater does not read would change nothing.
2. **Make the spend quantity vocabulary unit-generic.** `UsagePayload` in Go, `spendUsageSchema` in Zod, the fold state, the debit intent, and both ClickHouse tables all carry five fixed token classes. A voice minute needs somewhere to state what it was charged for, or a dollar figure cannot be reconciled against a duration. Prices themselves need no change.
3. **Add per-key concurrent session limits.**

## Rationale and trade-offs

**Brokering fits the spend spine as it stands.** A brokered session is one billable unit with one identity, so `gateway_request_id` keeps its meaning, the ledger key keeps its one-debit-per-request semantics, and the absolute-writes rule holds. Relaying with per-tick metering needs a session id plus a tick sequence, a non-terminal state in a lattice whose every terminal state is final today, a repeatable partial-confirmation event, and a ledger sort key that ClickHouse will not let us alter. Relaying means opening that lifecycle.

**For ElevenLabs, brokering produces better billing data than relaying.** A relay would meter a conversation from its own wall clock and then disagree with the vendor invoice over rounding, minimums and silence discounts. The post-call webhook carries `cost_fiat` and a platform charge breakdown, which is the number the customer will be billed. Reading it is more accurate and costs less.

**Latency is charged on every turn.** Kong's voice cookbook puts natural turn latency under roughly 800 milliseconds end to end. A relay adds a round trip in each direction on every turn, and the region where our gateway runs may not match either the customer or the vendor. Voice quality degrades in a way a chat completion's added 40 milliseconds does not.

**Observability through the gateway is worth less for voice than it looks.** LiteLLM logs only `session.created`, `response.create` and `response.done` by default, and documents the reason as preventing dropped requests. Kong states that per-hop observability disappears by design with realtime APIs, because the vendor collapses speech-to-text, inference and text-to-speech into one opaque leg. Our own trace path already renders voice: the ingest extractor handles the OpenAI Realtime `input_audio` part shape, the trace drawer plays it back, and Scenario ships voice adapters. Production voice traces can arrive from the SDK, which is where our voice evaluation story already lives.

**What the gateway uniquely provides for voice is credential custody and budget admission.** Both are delivered by the broker. We take the governance value now at low cost, and we buy the enforcement and tracing value later, once we can hold a socket without dropping calls on every deploy.

**The trigger for this work is satisfied by the cheap option.** Routing our own continuous-integration ElevenLabs spend onto a virtual key needs the broker and nothing else. Building a relay to solve it would be the wrong size of answer.

## Alternatives considered

**Relay everything now, matching Portkey and Helicone.** Rejected for sequencing rather than for principle. It requires hijack support through three middleware wrappers, an amendment to ADR-053, a drain story, occupancy limits, a new aggregate lifecycle in the spend pipeline, and a decision about per-chunk guardrails, which currently make a synchronous control-plane call with a 50 millisecond budget for every chunk and would issue roughly 100 calls per second per call at voice frame rates. Each of those is tractable, but together they are not a first step.

**A unified cross-vendor realtime protocol where a customer swaps providers by changing one string.** Rejected as over-reach. It works for the model-over-socket family, and LiteLLM has already shipped exactly that scope. It cannot include ElevenLabs Conversational AI, because the thing at the other end is a vendor's agent runtime rather than a model. Audio sample rates, turn-detection tunables, interruption semantics and tool-calling shapes also diverge, and OpenAI's `conversation.item.truncate` requires an `audio_end_ms` describing how much audio the client actually played, which only the client knows and a proxy cannot synthesize.

**Meter from the SDK and leave the gateway out.** Rejected because it cannot enforce. A budget a customer can evade by not calling our SDK is not a budget, which is the same reason `ATTRIBUTED_USER` templates fail closed with `end_user_required`. The SDK remains the right place for voice traces, and this decision keeps it there.

**Proxy the vendor management REST APIs.** Rejected. They carry no inference and no spend, they differ completely between vendors, and proxying them would add a hop with nothing on the other side of the trade.

**Do nothing and keep the documented workaround.** Rejected. Voice spend stays outside every budget, a customer running voice agents gets no spend governance from us, and the competitive gap our own Kong benchmark records stays open.

## Consequences

**Positive.** Voice spend enters the budget system for the first time. Customer provider keys for voice vendors come under the same custody as every other credential. Our continuous-integration voice spend lands on a virtual key. The prerequisites fix a metering defect on shipped audio endpoints that exists today regardless of this decision. The gateway takes on no long-lived state, so no new failure mode reaches chat completions.

**Negative.** A brokered session cannot be terminated when its budget is crossed, so a voice budget admits at session start and reconciles afterwards. Overshoot for voice is bounded by session length rather than by one request, which is a materially weaker guarantee than the existing minute-scale bound and must be documented in those words. The gateway does not see conversation frames, so turn-level latency, interruptions and transcripts reach LangWatch only when the customer's SDK reports them. Usage for OpenAI Realtime under a broker depends on the vendor's usage API or the SDK, because the socket that carries `response.done.usage` does not pass through us.

**Neutral.** The gateway takes on one narrow vendor REST call per family, for session establishment. `agent_id` becomes part of the addressing for ElevenLabs, which is the same choice Cloudflare made. A brokered session needs a new spend record shape whose quantity is a duration, which is the unit-generic work listed as a prerequisite.

**Risks worth naming.** ADR-053 Track C forbids the direct dial that even the broker's mint call performs, though that call is short, bounded and shaped exactly like the envelope Track C describes, unlike a socket. Vendor usage reporting is the single point of truth for brokered billing, so a vendor webhook outage becomes a billing gap rather than a service outage, and it must fail visibly under the existing rule that losses are never silent. ElevenLabs publishes regional residency endpoints, so brokering must preserve the region the customer selected.

## Amendment (2026-08-21): the broker as built

The broker shipped in `langwatch/langwatch#7066`. Both mints, the client usage report and the vendor post-call webhook are live, and voice spend lands on a virtual key. This section records where the build differs from the design above. Everything not named here holds as written.

### The ElevenLabs post-call webhook is served by the gateway

The webhook is `POST /v1/convai/webhook/{model_provider_id}` on the gateway. That is the URL a customer registers in their own ElevenLabs workspace. The control plane keeps its own route mounted and unchanged, as the target the gateway relays to.

A webhook must be reachable from the vendor's network, so whatever serves it has to be public. The gateway is public by design. The LangWatch app is the admin UI, and self-hosted installs commonly keep it behind a VPN or an access proxy, so serving the webhook there would force a public hole in the admin surface. The route sits under the `/v1` prefix the gateway chart already publishes, so a self-hosted install that already exposes the gateway gets voice billing with no ingress change. Voice then needs one public component.

The gateway verifies nothing and reads nothing. It relays the raw request bytes and the `ElevenLabs-Signature` header exactly as received, because the vendor signs those bytes and any re-encoding would fail every delivery. The control plane holds the per-tenant secret and remains the only verifier. Its status is relayed unchanged, so a 404 for a provider id with no webhook configured keeps provider ids unprobeable.

A relay that cannot reach the control plane answers 502. Acknowledging a delivery the gateway never passed on would tell the vendor the report landed, and the count of consecutive failures is the only signal that the relay is broken. The reconciler below reads the same numbers back from the vendor, so the refusal loses no billing data.

### The route decides the vendor

Each mint route states its own providers through the surface descriptor added in `langwatch/langwatch#7049`, and the credential chain is trimmed to those providers before the model is resolved. `Surface` moved off `PassthroughRequest` onto `Request` so a mint can carry it alongside the raw-forward routes. There is no fallback walk, and the model string never selects the vendor. A session credential is bound to one vendor account, so a second credential would sign for an agent that does not exist there and the caller would get a URL that only fails once the socket opens.

### Gate 3 and all three prerequisites are closed

Prerequisite 1 is done. `langwatch/langwatch#6934` closed on 2026-08-16, so character-priced and second-priced audio calls debit.

Prerequisite 2 is done. The spend quantity vocabulary carries `input_chars` and `audio_ms` beside the token classes, so a voice session can state the duration it was charged for.

Prerequisite 3 and **gate 3** are done. Per-key concurrency limits shipped as `realtime.maxOpenSessions` on the virtual key. The open count and the session insert run in one Postgres transaction behind an advisory lock keyed on the project and the key, so two mints racing on the same key cannot both read a count of zero. Past the limit the mint answers 429 `realtime_session_limit`, and the refusal is written as a failed spend row so a blocked call stays visible. The limit is read inside that transaction rather than carried on the gateway config bundle, so an edit applies to the next mint instead of waiting on the config cache.

Gates 1, 2 and 4 are unchanged, so the media relay stays unbuilt.

### An OpenAI ephemeral secret authenticates a server-side socket

Measured against the live API on 2026-08-16. An `ek_` client secret opens a server-side websocket both as an `Authorization: Bearer` header and as the GA `openai-insecure-api-key.<secret>` subprotocol, and both reach `session.created`. Only the deprecated `openai-beta.realtime-v1` subprotocol is refused, and the vendor's error names the beta API rather than the credential. This was the open question the OpenAI arm of the decision rested on.

The negative consequence recorded above, that OpenAI usage under a broker depends on the vendor's usage API or the SDK, is narrower as built. The client posts what its own socket reported in `response.done` to `POST /v1/realtime/sessions/{id}/usage`, and that closes the session's spend record.

That figure is taken as reported. The report is bound to the session's own project and virtual key and a second report on a closed session is a no-op, so it cannot be replayed or written by another key, but nothing checks it against the vendor. An OpenAI session bills what its client says it used, and a session that reports nothing settles as cost unknown at the grace. The socket does not pass through the gateway, so there is no second reading to compare against until OpenAI exposes one.

### The webhook signature is checked against the vendor's published verifier, and never against a live delivery

The ElevenLabs workspace key available for this work lacks the `webhooks_write` scope, so no webhook could be registered and no vendor-signed delivery was ever received. The implementation was read against the verifier ElevenLabs ships in `@elevenlabs/elevenlabs-js@2.64.0` and matches it on every point that decides accept or reject: `t=<unix>,v0=<hex>`, HMAC-SHA256 over the timestamp, a literal dot, then the raw body, in lowercase hex. Our tolerance is two-sided over 30 minutes where the vendor's bounds only the past.

Read that as verified against the vendor's code. It is weaker evidence than a live delivery and stronger than the documentation.

### The reconciler makes the webhook optional

A control-plane worker polls sessions still open two minutes after their mint, at most 25 per tick on a 60-second tick, and reads each conversation back from the vendor by the id recorded at the mint.

The ElevenLabs post-call webhook is one slot per workspace, and a customer may already be using it for something else. Without the poller, giving up that slot would be a precondition for billing voice at all. With it, the webhook is an optimization: a fully private install with no inbound path still bills every call, because the poller is outbound only.

A session with no recorded conversation id is left alone. It settles as cost unknown when its grace expires, which is visible, rather than being charged whatever conversation happened to be nearby.

### A settled session emits a span

Budgets and the ledger read `gateway_spend`. The Usage page and the trace explorer read `trace_summaries`. A brokered call runs client to vendor, so the only span the gateway can emit is the mint, and a mint happens before the call has cost anything. The first dogfood run billed a call correctly and showed $0.00 on the Usage page.

The settlement now writes a `realtime.session.settled` span into the trace the mint opened, from `closeAndConfirmRealtimeSession` in the control plane. That is the one funnel the webhook, the reconciler and the client usage report all pass through, so both vendors converge on it.

Emission is gated on the conditional close. The session row moves to CLOSED only while it is still open, and the span is written only by the update that won that move. A resent webhook, a retried client report, and a late confirmation superseding a settled record all find the row closed and add nothing. The span id is derived from the session id, so a write that got past the gate would land on the same span rather than a second one. A settlement with an unknown cost writes no span, so a call never appears at zero.

### Properties of the broker the design did not state

**The mint admits and does not confirm.** The spend interceptor confirms on any successful dispatch for every other request type. For a mint that would close the record at zero dollars before the call started, and leave the settlement sweeper nothing to settle, so `realtime_session` defers its outcome. A refused or errored mint still emits a failure, because a session that never opened has no later report coming.

**The session booking fails closed**, against the budget fail-open doctrine. A budget precheck that cannot reach the control plane lets one bounded request through and reconciles afterwards. A voice session is neither bounded nor self-reporting, so an unbooked session is spend no ledger will ever see and a cap slot the next mint cannot count against. The mint already depends on the control plane to resolve the virtual key, so refusing costs no availability the caller had.

**Guardrails do not run on a voice session**, and the answer says so on `X-LangWatch-Guardrails-Not-Applied: realtime_session` and on the session's span as `langwatch.guardrail.not_applied`. A mint's body is a session declaration rather than a prompt, and its conversation goes from the client to the vendor. A socket the gateway relays (see the 2026-10-04 amendment) does carry the conversation, but as audio and live events no guardrail can judge, so it says so on its `101` answer (`langwatch/langwatch#11418`).

**A post-call report is matched exactly or not at all.** The conversation id recorded at the mint, then the session id a conversation echoed back, then the one session open for that credential in the window. Two candidates is a miss, and an unmatched call settles visibly as cost unknown, because charging a call to the wrong session is a wrong bill that reads as a right one.

**Regional residency is preserved.** A customer on an ElevenLabs residency endpoint sets `ELEVENLABS_BASE_URL` on the provider, and both the mint and the reconciler go there. The value is restricted to HTTPS on `elevenlabs.io` on write and again on read, because both paths send the customer's `xi-api-key` to that host.

## Amendment (2026-10-04): metering the client cannot skip, and the brokers that carry it

A consumer voice product puts one virtual key per end user behind a 5 USD monthly budget, under a 50 USD project budget. That is the named requirement gate 4 asked for. It exposed three holes in the broker as built: one report closed a session, so budgets saw nothing during a call; a session that never reported settled as cost unknown, which a per-user budget reads as zero; and nothing could end a call. This amendment closes them and records how far the relay gates moved.

### A usage report is its own spend record

The ledger key `(TenantId, BudgetId, GatewayRequestId)` cannot gain a tick dimension, and the debit process writes one debit per budget per request id. A second confirmation on the session's id updates the spend fold and never reaches a budget.

So the tick goes into the id. Each usage report is confirmed as a spend record of its own, `<session id>.<report key>`, with request type `realtime_response`. The report key is the vendor's `response.id`, a transcription `item_id`, or a duration checkpoint. The confirmation carries its own attribution, so it needs no admission. Redelivery collapses on the aggregate id, which makes a report idempotent per response with no extra machinery, and every budget on the key's chain is debited once per report while the call runs. No ClickHouse table changes.

The session's own record, admitted at the mint, carries money only for a legacy single report or the remainder of a reported total. Reports are also stored in Postgres (`GatewayRealtimeSessionReport`, unique per session and key) so the settlement span can state the session's summed usage exactly once.

The usage answer returns the rated cost and a budget verdict. A brokered client learns from that answer that its budget is spent; a gateway-held session acts on it.

### A session that never reports has no known cost

Amended 2026-12-27. A session the client meters, with no usage report by the end of the open window or by its close, settles as cost unknown. It records no spend, no tokens and no budget debit. The gateway does not see the media of such a session, so any figure would be invented: a token nobody used and a session that ran for an hour look the same.

The settlement span is a point at the start of the session, with no cost and `langwatch.usage_not_reported`. How long the call ran is not known either, so the trace does not claim a duration.

A report that arrives after the session closed is accepted while the session has none. It is recorded like any other report, except that a total with none before it is confirmed on the session's own record. It debits the budget period it arrives in, and it adds a span with the real cost and `langwatch.usage_reported_late` to the same trace. A report whose model has no price adds its quantities without either, so the trace's cost stays unknown. The report that carries the total, or `final`, ends this: later posts answer `already_closed`.

### A budget counts the sessions it knows no cost of

A direct connection can never be held to a budget in full. The gateway hands out a credential and the vendor bills whatever the client does with it, so the budget depends on the client's own reports. Only the routes the gateway measures itself, brokered calls and the relay, can be.

A key is not refused for it. An integration that mints credentials and never reported would stop working on an upgrade, in the middle of a budget period. So the count is shown instead, in two places: the budget's page states how many sessions in its scope have no usage report, with "Cost: Not known", and from the twentieth on a mint on a key with a blocking budget carries the count as a warning on its answer, a header and its span.

- A report that carries usage takes the session out of the count. A close with no usage does not, nor does a report of zero usage.
- Open and closed sessions both count, since a client that reports only at the end is, until then, the same as one that never will.
- Each budget counts from the start of its own period, or from its creation or last reset when that is later. A budget with no rolling period, or a longer one, counts the last 31 days. The mint states the highest count.
- A per-end-user budget counts that end user's sessions, from the last reset of their own spend. A budget that filters on a provider counts that provider's sessions.
- The mint's count runs after the booking and is bounded. If it fails, the session is booked with no warning.

A close and the only report can arrive at the same moment. The close takes effect only while the session has no report, and a report reads the session again after it is stored, so the later of the two settles the session at what was reported.

A session with reports that was never closed settles at what was recorded.

### Where the gateway meters without the client

Two vendor features make that possible without relaying media.

**OpenAI Live** (`gpt-live-1`) has no client credential at all: a server posts the client's SDP offer to `POST /v1/live/sessions` and returns the answer. The gateway is that server. It then attaches its own socket to the session (`/v1/live/sessions/{id}/attach`), which reports cumulative seconds and delegated backend token usage, and accepts `session.close`.

**OpenAI Realtime over WebRTC** has the same shape through `POST /v1/realtime/calls`: the call id comes back in the `Location` header, a server socket attaches with `?call_id=`, every `response.done` arrives on it, and `POST /v1/realtime/calls/{id}/hangup` ends the call.

In both, media runs client to vendor and the gateway adds one REST hop at call setup. The gateway reports usage as it arrives, ends the call when a budget on the key's chain is exhausted or the key is revoked, and ends it when its own socket cannot be re-attached, because a call the gateway cannot see must not keep running. A session whose gateway pod died is closed by the reconciler at what was recorded.

The mint (`POST /v1/realtime/client_secrets`) stays, for clients that want the vendor's own WebSocket with no gateway involvement after setup. It is client-metered, and the documentation says so.

### ElevenLabs single-use tokens

`POST /v1/single-use-token/{token_type}` mints a 15 minute, single-use token so a phone opens the speech or transcription socket directly. It is booked like the ConvAI mint and metered by client report: characters for speech, audio seconds for transcription. The vendor's sockets report no usage and the history API cannot attribute a generation to one end user when many share a provider key, so vendor read-back is not built. An unreported session settles as cost unknown and is counted as above.

### The relay gates

Gate 4 is met by the requirement above. Gate 3 was already closed.

Gate 2, draining, is closed for gateway-held server sockets: the gateway tracks them, stops booking new sessions on SIGTERM, supervises until the calls end or the drain budget runs out, then ends what is left and reports it.

It is closed for hijacked client sockets too. `http.Server.Shutdown` does not see a hijacked connection, so a relayed socket is tracked by the same supervisor, in the same slot count, as a brokered call. On SIGTERM an upgrade answers 503 with `Retry-After`. Open sockets keep relaying until the drain budget runs out, then each client is closed with code 1012 (service restart), which is the reconnect signal, and the final report is sent before the process exits. A voice session has no state the next pod could resume, so the client dials again and starts a new session.

Gate 1 is decided for the server sockets by this dated amendment: gateway pods may dial the OpenAI Realtime and Live hosts directly for an event socket, through the same endpoint policy the mint calls use. The socket carries events and no media, is bounded by the session's own lifetime, and the destination is the provider host the credential names. ADR-053 Track C still governs tenant-selected destinations.

Gate 1 is decided for the relay by the same amendment (2026-10-04): gateway pods may dial the vendor socket of a relayed session directly, on the OpenAI and ElevenLabs hosts the credential names, through that endpoint policy and with no redirects. These sockets carry media. The destination is still never tenant-selected beyond the provider base URL the mint calls already honour, so ADR-053 Track C is unchanged.

### The relay, and where it sits in the decision

The decision stands: media runs client to vendor by default. The mints and the WebRTC brokers are the first choice, because they add no hop to the audio.

The relay exists for one case the brokers cannot serve. A vendor's WebSocket transport authenticates the socket with the real API key, and OpenAI Live has no client credential at all, so a client on that transport can only reach the vendor through a party that holds the key. The gateway is that party: the client upgrades with its virtual key on the vendor's own path, and the gateway dials the vendor with the provider key and passes frames both ways. The ElevenLabs sockets are relayed on the same core, for clients that should hold no vendor credential and report no usage.

A relayed socket is a supervised session with `metering = gateway`. It is booked before the vendor is dialed and released if the dial fails, it reports through the same keyed queue, and it ends on an exhausted budget or a revoked key: the client gets a `budget_exceeded` error frame and close 1008, or close 1008 with reason `key_revoked`.

Client frames are never parsed or re-encoded, with three stated exceptions: the `session.start` frame of a Live socket, which carries the model; key fields in the first frame of an ElevenLabs socket, which are stripped; and the `text` and `audio_base_64` fields of ElevenLabs client frames, which are counted because those sockets state no usage. Vendor frames are passed on unchanged and read only for usage events. Audio and transcripts are not logged or stored, so ADR-017's payload capture does not apply to a relayed socket.

The hop costs about 11 microseconds per frame at the median and 20 at the 95th percentile on loopback (`services/aigateway/BENCHMARKS.md`), against a target of 5 ms. What a client pays is the network distance to the gateway, which is why the relay is not the default.

Input transcription is rated under the transcription model the session runs, which the vendor states on the socket and the mint reads from its body. Transcription usage that names no model, on the session or on the report, is recorded with its quantities and no price. The voice model's rate would be a wrong bill that reads as a right one.

## References

- Related Nexus pages (internal wiki): `gateway-spend-command-pipeline-adr`, `skai-gateway-replacement-adr`, `bench-gateway-kong`, `feature-ai-gateway`, `feature-gateway-virtual-keys`, `feature-voice-agent-testing`, `pain-voice-agent-testing-cost`
- Repo ADRs: [053-tenant-aware-egress-and-workload-isolation.md](./053-tenant-aware-egress-and-workload-isolation.md) (Proposed), [017-gateway-trace-payload-capture.md](./017-gateway-trace-payload-capture.md) (Accepted, and not the regime running in code), [016-scoped-model-providers.md](./016-scoped-model-providers.md), [021-multi-scope-targeting-and-tenancy.md](./021-multi-scope-targeting-and-tenancy.md), [018-governance-unified-observability-substrate.md](./018-governance-unified-observability-substrate.md)
- Scenario ADRs, in the `langwatch/scenario` repository: [docs/adr/002-voice-provider-state.md](https://github.com/langwatch/scenario/blob/main/docs/adr/002-voice-provider-state.md) (Proposed), [docs/adr/003-voice-internal-design.md](https://github.com/langwatch/scenario/blob/main/docs/adr/003-voice-internal-design.md) (Accepted)
- Shipped audio support: `langwatch/langwatch#6168`, [specs/ai-gateway/audio-endpoints.feature](../../../specs/ai-gateway/audio-endpoints.feature), [docs/ai-gateway/api/audio.mdx](../../../docs/ai-gateway/api/audio.mdx)
- The broker as built: `langwatch/langwatch#7066`, [specs/ai-gateway/realtime-sessions.feature](../../../specs/ai-gateway/realtime-sessions.feature), [docs/ai-gateway/api/realtime.mdx](../../../docs/ai-gateway/api/realtime.mdx), and `langwatch/scenario#935` for the two voice adapters that mint through it
- Vendor documentation: OpenAI Realtime websocket and costs guides, ElevenLabs Conversational AI websocket and authentication references, Google Gemini Live API and session management, Deepgram Voice Agent reference, Azure Voice Live how-to
- Competitor realtime support: Cloudflare AI Gateway realtime websockets, LiteLLM `/v1/realtime`, Portkey realtime API, Helicone realtime integration, Kong voice AI observability cookbook

### Doc changes this decision requires when it lands

- `docs/ai-gateway/api/audio.mdx`, the "Not yet supported" block, currently tells customers to connect directly to the provider. Done on 2026-08-21: the block now points at `docs/ai-gateway/api/realtime.mdx`.
- `bench-gateway-kong`, whose LangWatch route-type column predates `#6168`.

### Resolutions (2026-08-14)

1. Voice customers run server-side websockets for OpenAI Realtime today, so the broker reaches them with no WebRTC work. The WebRTC exclusion in the decision costs us nothing now.
2. Admission at session start is enough control for the enterprise governance buyer. Mid-session termination is not required, so the media relay stays behind its four gates.
3. The settlement grace stays at 30 minutes. A late vendor webhook supersedes a settled record by design, so a call that outlives the grace still settles at the cost the vendor reports.
