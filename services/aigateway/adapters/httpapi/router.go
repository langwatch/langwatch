// Package httpapi is the driving adapter (HTTP transport) for the AI Gateway.
package httpapi

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime/multipart"
	"net/http"
	"net/url"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/bytedance/sonic"
	"github.com/go-chi/chi/v5"
	"github.com/tidwall/gjson"
	"go.uber.org/zap"

	"github.com/langwatch/langwatch/pkg/clog"
	"github.com/langwatch/langwatch/pkg/config"
	"github.com/langwatch/langwatch/pkg/customertracebridge"
	"github.com/langwatch/langwatch/pkg/health"
	"github.com/langwatch/langwatch/pkg/herr"
	"github.com/langwatch/langwatch/pkg/httpmiddleware"
	"github.com/langwatch/langwatch/pkg/logsafe"
	"github.com/langwatch/langwatch/services/aigateway/adapters/controlplane"
	"github.com/langwatch/langwatch/services/aigateway/adapters/gatewaymetrics"
	"github.com/langwatch/langwatch/services/aigateway/adapters/gatewaytracer"
	"github.com/langwatch/langwatch/services/aigateway/adapters/ottlserver"
	"github.com/langwatch/langwatch/services/aigateway/adapters/voicesession"
	"github.com/langwatch/langwatch/services/aigateway/app"
	"github.com/langwatch/langwatch/services/aigateway/domain"
)

// RouterDeps are the dependencies for the HTTP router.
type RouterDeps struct {
	App    *app.App
	Logger *zap.Logger
	Health *health.Registry
	// Metrics backs the request middleware. Optional; when nil no metrics
	// are recorded.
	Metrics               *gatewaymetrics.Recorder
	Version               string
	TraceRegistry         *customertracebridge.Registry
	DefaultExportEndpoint string
	// OTTLServer handles /internal/validate-ottl and /internal/transform.
	// Optional; when nil, those two routes are not mounted. The service
	// runs without it for backwards-compat with old configs that don't
	// expect ingestion-source OTTL traffic.
	OTTLServer *ottlserver.Server
	// InternalSecret is the HMAC shared secret protecting /internal/*.
	// Empty refuses every /internal/* request (fail closed).
	InternalSecret string
	// InternalSecretPrev is also accepted on /internal/* while a rotation
	// is under way. Empty accepts InternalSecret alone.
	InternalSecretPrev string
	// MaxRequestBodyBytes caps the per-request body size. 0 falls back to
	// config.DefaultMaxRequestBodyBytes (32 MiB), which fits a 1M-context
	// multimodal payload. Raise it on a deployment that legitimately sends
	// more, lower it on a public edge deployment to tighten DDoS
	// protection.
	MaxRequestBodyBytes int64
	// HeartbeatInterval sets how often a non-streaming response writes a
	// keep-alive byte while dispatch is still in flight, so a large-context
	// completion that legitimately runs long doesn't sit silent long enough
	// for an edge proxy (e.g. Cloudflare's ~100s default) to kill the
	// connection with a 524 — see
	// specs/ai-gateway/non-streaming-time-to-first-byte.feature and
	// https://github.com/langwatch/langwatch/issues/4806. 0 falls back to
	// config.DefaultNonStreamingHeartbeatInterval (45s); negative disables
	// heartbeating entirely.
	HeartbeatInterval time.Duration
	// Status backs the public GET /health status-page endpoint
	// (specs/ai-gateway/gateway-health.feature). Optional in the type so a
	// router can be built without it, but a nil reporter makes /health
	// answer 503: a gateway that cannot observe its control plane must not
	// report itself healthy to a public status page.
	Status StatusReporter
	// CORSAllowedOrigins are the browser origins allowed to call /v1, from
	// ParseCORSAllowedOrigins. Empty sends no CORS headers at all.
	CORSAllowedOrigins []string
	// ControlPlaneBaseURL is the resolved control-plane target this
	// gateway process ships spend, budget and auth traffic to. Surfaced
	// read-only on the signed GET /internal/control-plane so the app's
	// checkup can tell a gateway pointed at another install apart from
	// its own (specs/setup/aigateway-control-plane-target.feature).
	ControlPlaneBaseURL string
	// WebhookRelay forwards a vendor post-call delivery to the control
	// plane, which owns the per-tenant secret that verifies it. Optional;
	// when nil the webhook route is not mounted and a customer bills voice
	// through the reconciler alone.
	WebhookRelay WebhookRelay
	// VoiceRelay relays vendor voice sockets for clients on the WebSocket
	// transport. Optional; when nil the socket routes are not mounted.
	VoiceRelay *voicesession.Manager
	// A2A proxies agent-to-agent calls under /a2a/{target}
	// (specs/ai-gateway/a2a-proxy.feature). Optional; when nil the route is
	// not mounted.
	A2A http.Handler
}

// WebhookRelay hands one vendor delivery to the control plane byte for byte.
// The gateway never verifies or parses a delivery: the secret is per tenant
// and lives in the control plane's database.
type WebhookRelay interface {
	ForwardElevenLabsWebhook(
		ctx context.Context, relay controlplane.WebhookRelay,
	) (controlplane.WebhookRelayResult, error)
}

// NewRouter creates the chi router with all gateway routes mounted.
func NewRouter(deps RouterDeps) http.Handler {
	registerErrorStatuses()

	r := chi.NewRouter()

	r.Use(httpmiddleware.RequestID)
	// Metrics sit outside Recover so a panic is counted as the 500 the
	// recovery middleware turns it into, not as whatever status had been
	// written before the stack unwound. Probes and the scrape endpoint
	// exclude themselves from the counters.
	r.Use(gatewaymetrics.Middleware(deps.Metrics))
	r.Use(httpmiddleware.Recover())
	// OUTSIDE Telemetry, and that ordering is load-bearing. Telemetry captures
	// its context up front (`ctx := clog.With(r.Context(), ...)`) and logs
	// `request_completed` with that same value AFTER the inner chain returns,
	// so anything a later middleware adds to a DERIVED context is invisible to
	// it. Registered after Telemetry, the tracer's trace_id/span_id landed on a
	// context the access log never reads: 0 of 10,762 gateway records carried a
	// trace_id, against 98.7% for langyagent, which wires the same two
	// middlewares the other way round and says so in a comment.
	r.Use(gatewaytracer.Middleware(gatewaytracer.DefaultSpanName))
	r.Use(httpmiddleware.Telemetry())
	if deps.Version != "" {
		r.Use(httpmiddleware.Version("X-LangWatch-Gateway-Version", deps.Version))
	}

	if deps.Health != nil {
		r.Get("/healthz", deps.Health.Liveness)
		r.Get("/readyz", deps.Health.Readiness)
		r.Get("/startupz", deps.Health.Startup)
	}

	// Public status-page surface, distinct from the k8s probes above: the
	// probes gate pod lifecycle in-cluster, while /health is exposed
	// through the ingress for status.langwatch.ai. HEAD is registered
	// explicitly because chi does not fall HEAD back to GET, and uptime
	// monitors commonly probe with HEAD.
	statusRoute := statusHandler(deps.Status)
	r.Get("/health", statusRoute)
	r.Head("/health", statusRoute)

	// /metrics is not served here: the scrape has its own listener (ADR-175).

	r.Route("/v1", func(v1 chi.Router) {
		// Opt-in, and first so a preflight never reaches auth and a refusal
		// (401, 402, 429) still carries the headers a page needs to read it.
		if len(deps.CORSAllowedOrigins) > 0 {
			v1.Use(CORSMiddleware(deps.CORSAllowedOrigins))
		}
		// The ElevenLabs post-call webhook, and the one route under /v1 that
		// carries no virtual key. The caller is ElevenLabs, which has no key
		// and never will; the delivery authenticates itself with the HMAC the
		// control plane checks against the tenant's stored secret.
		//
		// Under /v1 rather than a path of its own so that a self-hosted
		// install that already publishes the gateway gets voice billing with
		// no ingress change: the chart allowlists /v1 as a prefix. It is on
		// the gateway rather than the control plane because a webhook has to
		// be reachable from the vendor's network, the gateway is public by
		// design, and the control plane is the admin surface that self-hosted
		// customers keep behind a VPN.
		if deps.WebhookRelay != nil {
			v1.Post("/convai/webhook/{model_provider_id}", elevenLabsWebhookHandler(deps))
		}

		v1.Group(func(v1 chi.Router) {
			v1.Use(AuthMiddleware(deps.App.Auth()))
			v1.Use(LangWatchModelsReachMiddleware(deps.Logger))
			v1.Use(DispatchMetaMiddleware())
			v1.Use(IdempotencyKeyMiddleware())
			v1.Use(CustomerTraceMiddleware())
			v1.Use(TraceRegistryMiddleware(deps.TraceRegistry, deps.DefaultExportEndpoint))
			v1.Post("/chat/completions", chatHandler(deps))
			v1.Post("/messages", messagesHandler(deps))
			v1.Post("/responses", responsesHandler(deps))
			v1.Post("/embeddings", embeddingsHandler(deps))
			v1.Post("/decisions", decisionsHandler(deps))
			v1.Post("/systemone", systemOneRouteHandler(deps))
			v1.Post("/audio/speech", speechHandler(deps))
			v1.Post("/audio/transcriptions", transcriptionsHandler(deps))
			v1.Post("/images/generations", imageGenerationsHandler(deps))
			v1.Post("/images/edits", imageEditsHandler(deps))
			v1.Get("/models", modelsHandler(deps))
			// Realtime voice session mints (ADR-097). Both paths mirror the
			// vendor's own, so a vendor SDK pointed at the gateway base URL
			// mints through us with no code change. The media socket the
			// credential opens goes client to vendor and never comes here.
			v1.Post("/realtime/client_secrets", openAIRealtimeSessionHandler(deps))
			v1.Get("/convai/conversation/get-signed-url", elevenLabsSignedURLHandler(deps))
			v1.Post("/single-use-token/{token_type}", elevenLabsSingleUseTokenHandler(deps))
			// Brokered voice calls: the gateway makes the WebRTC call setup
			// and meters the call from its own server-side socket.
			v1.Post("/live/sessions", openAILiveSessionHandler(deps))
			v1.Post("/realtime/calls", openAIRealtimeCallHandler(deps))
			if deps.VoiceRelay != nil {
				mountVoiceRelayRoutes(v1, deps)
			}
			// ElevenLabs' own audio paths, mirrored for the same reason the
			// mint above is: an ElevenLabs SDK reaches them by base URL alone,
			// so a customer already using that SDK gets metering, budgets and
			// traces without rewriting their calls into the OpenAI shape the
			// /v1/audio routes take.
			v1.Post("/text-to-speech/{voice_id}", elevenLabsSpeechHandler(deps, domain.ElevenLabsSpeechPlain))
			v1.Post("/text-to-speech/{voice_id}/stream", elevenLabsSpeechHandler(deps, domain.ElevenLabsSpeechStream))
			v1.Post("/text-to-speech/{voice_id}/stream/with-timestamps",
				elevenLabsSpeechHandler(deps, domain.ElevenLabsSpeechStreamWithTimestamps))
			v1.Post("/speech-to-text", elevenLabsTranscriptionHandler(deps))
			// The OpenAI socket reports its usage to the client, not to us, so
			// the client posts it back to close the session's spend record.
			v1.Post("/realtime/sessions/{session_id}/usage", realtimeUsageHandler(deps))
			v1.Post("/realtime/sessions/{session_id}/close", realtimeCloseHandler(deps))
			// Hosted services (ADR-139). Open to a license token and to a
			// virtual key alike; what each may do is decided by the control
			// plane, which knows whether the key belongs to a license.
			v1.Post("/instant-evals/classify", hostedServiceHandler(deps, domain.HostedInstantEvalsClassify))
			v1.Get("/usage", hostedServiceHandler(deps, domain.HostedUsage))
			v1.Put("/budget", hostedServiceHandler(deps, domain.HostedBudget))
			v1.Post("/pii/detect", hostedModelsHandler(deps, domain.HostedModelsPIIDetect))
			v1.Post("/pii/redact", hostedModelsHandler(deps, domain.HostedModelsPIIRedact))
		})
	})

	if deps.A2A != nil {
		r.Route("/a2a", func(a2a chi.Router) {
			a2a.Use(noStoreMiddleware)
			a2a.Use(AuthMiddleware(deps.App.Auth()))
			a2a.Use(LangWatchModelsReachMiddleware(deps.Logger))
			a2a.Use(CustomerTraceMiddleware())
			a2a.Use(TraceRegistryMiddleware(deps.TraceRegistry, deps.DefaultExportEndpoint))
			a2a.Handle("/*", deps.A2A)
		})
	}

	// Gemini-native surface. gemini-cli (GOOGLE_GEMINI_BASE_URL) and the
	// @google/genai SDK POST to `/v1beta/models/{model}:generateContent`
	// and `:streamGenerateContent`. We raw-forward to Bifrost's Gemini
	// Passthrough endpoint, which prepends the provider's BaseURL and
	// swaps our VK secret for the real x-goog-api-key on the way out.
	// Any path under /v1beta (including :countTokens, :batchEmbedContents,
	// cachedContents/*) is accepted by the same handler.
	r.Route("/v1beta", func(v1beta chi.Router) {
		v1beta.Use(AuthMiddleware(deps.App.Auth()))
		v1beta.Use(LangWatchModelsReachMiddleware(deps.Logger))
		v1beta.Use(DispatchMetaMiddleware())
		v1beta.Use(CustomerTraceMiddleware())
		v1beta.Use(TraceRegistryMiddleware(deps.TraceRegistry, deps.DefaultExportEndpoint))
		// Google's Decisions API names its model in the body, so it cannot go
		// through the path-model passthrough below. chi matches the static
		// route before the wildcard.
		v1beta.Post("/decisions", geminiDecisionsHandler(deps))
		if deps.VoiceRelay != nil {
			v1beta.Get(geminiInteractionsPath, geminiInteractionsHandler(deps))
		}
		v1beta.HandleFunc("/*", geminiPassthroughHandler(deps))
	})

	// Internal control-plane channel, protected by the shared HMAC secret
	// (`LW_GATEWAY_INTERNAL_SECRET`). The OTTL routes serve the governance
	// ingestion pipeline (client: enterprise/modules/governance/process/src/
	// channels/http/http.ottl-transform.channel.ts); /control-plane serves the
	// app's checkup and is on no unsigned route.
	r.Route("/internal", func(in chi.Router) {
		in.Use(InternalAuthMiddleware(deps.InternalSecret, deps.InternalSecretPrev))
		in.Get("/control-plane", controlPlaneTargetHandler(deps.ControlPlaneBaseURL))
		if deps.OTTLServer != nil {
			in.Post("/validate-ottl", deps.OTTLServer.HandleValidate)
			in.Post("/transform", deps.OTTLServer.HandleTransform)
		}
	})

	return r
}

var (
	bodyPool = sync.Pool{
		New: func() any {
			b := new(bytes.Buffer)
			b.Grow(32 * 1024)
			return b
		},
	}
)

func chatHandler(deps RouterDeps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		bundle, ok := requireBundle(w, r, deps.Logger)
		if !ok {
			return
		}

		body, ok := readFullBody(deps.Logger, w, r, deps.MaxRequestBodyBytes)
		if !ok {
			return
		}

		model := app.PeekModel(body)
		if bundle.LangWatchModelsOnly || app.IsLicenceHostedModelCall(bundle, model) {
			answerHostedModelsCall(deps, domain.HostedModelsChat, readCall{w: w, r: r, bundle: bundle, body: body})
			return
		}
		if app.PeekStream(body) {
			result, err := deps.App.HandleChatStream(r.Context(), bundle, bytes.NewReader(body), model)
			if err != nil {
				writeError(deps.Logger, w, r.Context(), err)
				return
			}
			setMetaHeaders(w, result.Meta)
			writeSSE(r.Context(), w, result.Iterator)
		} else {
			result, hw, err := withHeartbeat(r.Context(), w, deps.HeartbeatInterval, func() (*app.CompletionResult, error) {
				return deps.App.HandleChat(r.Context(), bundle, bytes.NewReader(body), model)
			})
			if err != nil {
				writeError(deps.Logger, hw, r.Context(), err)
				return
			}
			setMetaHeaders(hw, result.Meta)
			writeJSONResponse(hw, result.Response)
		}
	}
}

func messagesHandler(deps RouterDeps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		bundle, ok := requireBundle(w, r, deps.Logger)
		if !ok {
			return
		}

		body, ok := readFullBody(deps.Logger, w, r, deps.MaxRequestBodyBytes)
		if !ok {
			return
		}

		// One-off DEBUG dump of the inbound /v1/messages body — enabled by
		// LW_LOG_MESSAGE_BODY=1. Lets operators see exactly what
		// claude-code / Anthropic SDK clients send when debugging
		// shape-specific provider rejections (e.g. fields that trigger
		// HTML 5xx from Anthropic's edge). Must NOT be left on in prod —
		// dumps full request content including potentially sensitive
		// prompts.
		if os.Getenv("LW_LOG_MESSAGE_BODY") == "1" {
			deps.Logger.Info("/v1/messages request body",
				zap.Int("body_bytes", len(body)),
				zap.String("body", string(body)),
			)
		}

		model := app.PeekModel(body)
		if app.PeekStream(body) {
			result, err := deps.App.HandleMessagesStream(r.Context(), bundle, bytes.NewReader(body), model)
			if err != nil {
				writeError(deps.Logger, w, r.Context(), err)
				return
			}
			setMetaHeaders(w, result.Meta)
			writeSSE(r.Context(), w, result.Iterator)
		} else {
			result, hw, err := withHeartbeat(r.Context(), w, deps.HeartbeatInterval, func() (*app.CompletionResult, error) {
				return deps.App.HandleMessages(r.Context(), bundle, bytes.NewReader(body), model)
			})
			if err != nil {
				writeError(deps.Logger, hw, r.Context(), err)
				return
			}
			setMetaHeaders(hw, result.Meta)
			writeJSONResponse(hw, result.Response)
		}
	}
}

// responsesHandler terminates POST /v1/responses — OpenAI's Responses API
// (used by codex 0.122+, which dropped wire_api="chat" support). The
// request body is Responses-API-shape (input[] / instructions / tools
// with native type, stream event frames distinct from chat.completion).
// We raw-forward to Bifrost's ResponsesRequest endpoint; Bifrost's
// OpenAI/Azure adapters handle the native wire call.
func responsesHandler(deps RouterDeps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		bundle, ok := requireBundle(w, r, deps.Logger)
		if !ok {
			return
		}

		// codex 0.122+ and opencode send ~35-60 KiB bodies (full tool
		// schemas + multi-turn developer input arrays) where the top-level
		// `stream` field lands at the tail. Detecting it from a prefix peek
		// misroutes a streaming request through the non-streaming handler,
		// turns OpenAI's 200+SSE response into a Bifrost unmarshal failure,
		// and surfaces as a 502 with the SSE frames as the error body — so
		// scan the full body, not a fixed window.
		body, ok := readFullBody(deps.Logger, w, r, deps.MaxRequestBodyBytes)
		if !ok {
			return
		}

		// Same one-off DEBUG body dump as /v1/messages — gated on
		// LW_LOG_MESSAGE_BODY=1. Helpful for diagnosing codex/opencode
		// /v1/responses failures where Bifrost's adapter rejects
		// codex-shaped tools[] or other Responses-API features.
		if os.Getenv("LW_LOG_MESSAGE_BODY") == "1" {
			deps.Logger.Info("/v1/responses request body",
				zap.Int("body_bytes", len(body)),
				zap.String("body", string(body)),
			)
		}

		model := app.PeekModel(body)
		if bundle.LangWatchModelsOnly || app.IsLicenceHostedModelCall(bundle, model) {
			answerHostedModelsCall(deps, domain.HostedModelsResponses, readCall{w: w, r: r, bundle: bundle, body: body})
			return
		}
		if app.PeekStream(body) {
			result, err := deps.App.HandleResponsesStream(r.Context(), bundle, bytes.NewReader(body), model)
			if err != nil {
				writeError(deps.Logger, w, r.Context(), err)
				return
			}
			setMetaHeaders(w, result.Meta)
			writeSSE(r.Context(), w, result.Iterator)
		} else {
			result, hw, err := withHeartbeat(r.Context(), w, deps.HeartbeatInterval, func() (*app.CompletionResult, error) {
				return deps.App.HandleResponses(r.Context(), bundle, bytes.NewReader(body), model)
			})
			if err != nil {
				writeError(deps.Logger, hw, r.Context(), err)
				return
			}
			setMetaHeaders(hw, result.Meta)
			writeJSONResponse(hw, result.Response)
		}
	}
}

func embeddingsHandler(deps RouterDeps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		bundle, ok := requireBundle(w, r, deps.Logger)
		if !ok {
			return
		}

		peek, body, release, ok := readAndPeekBody(w, r, deps.MaxRequestBodyBytes)
		if !ok {
			return
		}
		defer release()

		result, hw, err := withHeartbeat(r.Context(), w, deps.HeartbeatInterval, func() (*app.EmbeddingResult, error) {
			return deps.App.HandleEmbeddings(r.Context(), bundle, body, app.PeekModel(peek))
		})
		if err != nil {
			writeError(deps.Logger, hw, r.Context(), err)
			return
		}
		setMetaHeaders(hw, result.Meta)
		writeJSONResponse(hw, result.Response)
	}
}

// decisionsHandler terminates POST /v1/decisions (OpenAI Decisions API) for
// both of its callers, as /v1/systemone does. A LangWatch key, or a body
// naming a langwatch/* model, goes to LangWatch's own hosted models as
// operation "decisions"; any other call is relayed to the key's OpenAI
// provider as it came. Never streams.
func decisionsHandler(deps RouterDeps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		bundle, ok := requireBundle(w, r, deps.Logger)
		if !ok {
			return
		}
		limit := deps.MaxRequestBodyBytes
		if bundle.LangWatchModelsOnly {
			limit = maxHostedServiceBodyBytes
		}
		body, ok := readFullBody(deps.Logger, w, r, limit)
		if !ok {
			return
		}
		call := readCall{w: w, r: r, bundle: bundle, body: body}
		model := app.PeekModel(body)
		if app.ForwardsLangWatchModel(bundle, model) {
			answerRelayedJSON(deps, deps.App.HandleForwardedDecisions, call)
			return
		}
		if !app.IsLangWatchModelsCall(bundle, model) {
			answerRelayedJSON(deps, deps.App.HandleDecisions, call)
			return
		}
		if err := app.RefuseHostedDecisionsEndUser(r.Context(), customertracebridge.EndUserID(r.Context())); err != nil {
			writeError(deps.Logger, w, r.Context(), err)
			return
		}
		answerHostedModelsCall(deps, domain.HostedModelsDecisions, call)
	}
}

// geminiDecisionsHandler terminates POST /v1beta/decisions (Google's Decisions
// API) the way decisionsHandler terminates its OpenAI twin: the model comes
// from the body, the call runs the shared auth, budget, spend, guardrail and
// trace path, and the key's Gemini provider answers it as it came. A LangWatch
// key never gets here: the reach middleware refuses it first. Never streams.
func geminiDecisionsHandler(deps RouterDeps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		bundle, ok := requireBundle(w, r, deps.Logger)
		if !ok {
			return
		}
		body, ok := readFullBody(deps.Logger, w, r, deps.MaxRequestBodyBytes)
		if !ok {
			return
		}
		answerRelayedJSON(deps, deps.App.HandleGeminiDecisions, readCall{w: w, r: r, bundle: bundle, body: body})
	}
}

// systemOneRouteHandler serves POST /v1/systemone for both of its callers. A
// LangWatch key, or a body naming a langwatch/* model, goes to LangWatch's own
// hosted models; any other call is relayed to the key's TypeSafe or Azure provider
// (the System One wire, with no heartbeat: a 429 or 401 reads as the provider sent it).
func systemOneRouteHandler(deps RouterDeps) http.HandlerFunc {
	deps.HeartbeatInterval = -1
	return func(w http.ResponseWriter, r *http.Request) {
		bundle, ok := requireBundle(w, r, deps.Logger)
		if !ok {
			return
		}
		limit := deps.MaxRequestBodyBytes
		if bundle.LangWatchModelsOnly {
			limit = maxHostedServiceBodyBytes
		}
		body, ok := readFullBody(deps.Logger, w, r, limit)
		if !ok {
			return
		}
		call := readCall{w: w, r: r, bundle: bundle, body: body}
		model := app.PeekModel(body)
		if app.ForwardsLangWatchModel(bundle, model) {
			answerRelayedJSON(deps, deps.App.HandleForwardedSystemOne, call)
			return
		}
		if app.IsLangWatchModelsCall(bundle, model) {
			answerHostedModelsCall(deps, domain.HostedModelsSystemOne, call)
			return
		}
		answerRelayedJSON(deps, deps.App.HandleSystemOne, call)
	}
}

// answerRelayedJSON hands a read JSON body to one passthrough Handle method
// and writes the provider's answer as it came.
func answerRelayedJSON(
	deps RouterDeps,
	handle func(context.Context, *domain.Bundle, []byte, string) (*app.CompletionResult, error),
	c readCall,
) {
	ctx := c.r.Context()
	result, hw, err := withHeartbeat(ctx, c.w, deps.HeartbeatInterval, func() (*app.CompletionResult, error) {
		return handle(ctx, c.bundle, c.body, app.PeekModel(c.body))
	})
	if err != nil {
		writeError(deps.Logger, hw, ctx, err)
		return
	}
	setMetaHeaders(hw, result.Meta)
	writeJSONResponse(hw, result.Response)
}

// speechHandler terminates POST /v1/audio/speech (OpenAI-wire TTS). The
// request body is small JSON; the response is the provider's body relayed as
// it arrives: audio bytes, or SSE when the caller sent stream_format "sse".
func speechHandler(deps RouterDeps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		bundle, ok := requireBundle(w, r, deps.Logger)
		if !ok {
			return
		}
		body, ok := readFullBody(deps.Logger, w, r, deps.MaxRequestBodyBytes)
		if !ok {
			return
		}
		result, err := deps.App.HandleSpeechStream(r.Context(), bundle, body, app.PeekModel(body))
		if err != nil {
			writeError(deps.Logger, w, r.Context(), err)
			return
		}
		writeAudioStream(r.Context(), w, result)
	}
}

// writeAudioStream relays a provider's audio or event stream to the caller,
// flushing every chunk. The response head leaves as soon as the provider has
// answered, before the first chunk.
//
// A stream that fails after the head is committed cannot change its status.
// An event stream gets a terminal error event; a binary one has its
// connection aborted, so the caller sees a broken transfer and not a
// complete file that is short.
func writeAudioStream(ctx context.Context, w http.ResponseWriter, result *app.StreamResult) {
	iter := result.Iterator
	defer func() { _ = iter.Close() }()

	events := writeAudioStreamHead(w, result)
	flusher, _ := w.(http.Flusher)
	if flusher != nil {
		flusher.Flush()
	}
	if !relayAudioChunks(ctx, w, iter) || iter.Err() == nil || ctx.Err() != nil {
		return
	}
	if !events {
		panic(http.ErrAbortHandler)
	}
	_, _ = w.Write(sseErrorPrefix)
	_, _ = w.Write(streamErrorFrame(iter.Err()))
	_, _ = w.Write(sseDoubleNL)
	if flusher != nil {
		flusher.Flush()
	}
}

// writeAudioStreamHead commits the 200 with the provider's headers and
// reports whether the body is an event stream.
func writeAudioStreamHead(w http.ResponseWriter, result *app.StreamResult) (events bool) {
	for name, value := range domain.StreamHeadersOf(result.Iterator) {
		w.Header().Set(name, value)
	}
	w.Header().Del(herr.HandledErrorHeader)
	contentType := w.Header().Get("Content-Type")
	if contentType == "" {
		contentType = "application/octet-stream"
		w.Header().Set("Content-Type", contentType)
	}
	events = strings.HasPrefix(strings.ToLower(contentType), "text/event-stream")
	if events {
		w.Header().Set("Cache-Control", "no-cache")
	}
	setMetaHeaders(w, result.Meta)
	w.WriteHeader(http.StatusOK)
	return events
}

// relayAudioChunks writes and flushes each chunk. It reports false when the
// caller went away, after one more Next under a canceled context so the
// iterator records the cut before it is closed.
func relayAudioChunks(ctx context.Context, w http.ResponseWriter, iter domain.StreamIterator) bool {
	flusher, _ := w.(http.Flusher)
	relayCtx, stop := context.WithCancel(ctx)
	defer stop()
	for iter.Next(relayCtx) {
		if _, err := w.Write(iter.Chunk()); err != nil {
			stop()
			iter.Next(relayCtx)
			return false
		}
		if flusher != nil {
			flusher.Flush()
		}
	}
	return true
}

// maxTranscriptionBodyBytes caps a /v1/audio/transcriptions upload. OpenAI's
// own endpoint accepts at most 25 MB of audio; one extra MB covers multipart
// framing and the small text fields. Requests over the cap get 413 before any
// provider is contacted.
const maxTranscriptionBodyBytes = 26 << 20

// transcriptionForm is a parsed /v1/audio/transcriptions body.
type transcriptionForm struct {
	model  string
	upload *domain.TranscriptionUpload
}

// readTranscriptionForm reads the multipart body part by part, which keeps
// the caller's text parts in the order they were sent. The gateway owns two
// parts, model and file; every other text part is carried to the provider
// under its own name, so a new provider option needs no gateway change.
func readTranscriptionForm(r *http.Request) (*transcriptionForm, error) {
	reader, err := r.MultipartReader()
	if err != nil {
		return nil, malformedTranscriptionForm(r.Context(), err)
	}
	form := &transcriptionForm{upload: &domain.TranscriptionUpload{Params: map[string]string{}}}
	hasFile := false
	for {
		part, err := reader.NextPart()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			return nil, malformedTranscriptionForm(r.Context(), err)
		}
		data, err := io.ReadAll(part)
		if err != nil {
			return nil, malformedTranscriptionForm(r.Context(), err)
		}
		hasFile = form.add(part, data) || hasFile
	}
	if !hasFile {
		return nil, herr.New(r.Context(), domain.ErrBadRequest, herr.M{
			"message": `missing required multipart field: "file"`,
		})
	}
	return form, nil
}

// add files one part, and reports whether it was the audio.
func (f *transcriptionForm) add(part *multipart.Part, data []byte) (isFile bool) {
	name := part.FormName()
	switch {
	case name == "file" && part.FileName() != "":
		f.upload.File, f.upload.Filename = data, part.FileName()
		return true
	case part.FileName() != "" || name == "":
		// A second upload under another name is not part of this wire.
	case name == "model":
		f.model = string(data)
	default:
		f.upload.Fields = append(f.upload.Fields, domain.FormField{Name: name, Value: string(data)})
		if bare := strings.TrimSuffix(name, "[]"); f.upload.Params[bare] == "" {
			f.upload.Params[bare] = string(data)
		}
	}
	return false
}

func malformedTranscriptionForm(ctx context.Context, err error) error {
	if bodyReadErrorCode(err) == domain.ErrPayloadTooLarge {
		return herr.New(ctx, domain.ErrPayloadTooLarge, herr.M{
			"message": "audio upload exceeds the 25 MB transcription limit",
		})
	}
	return herr.New(ctx, domain.ErrBadRequest, herr.M{
		"message": "malformed multipart/form-data body: " + err.Error(),
	})
}

// transcriptionsHandler terminates POST /v1/audio/transcriptions (OpenAI-wire
// multipart STT). Unlike every other v1 route the body is multipart/form-data,
// so the handler parses the form here, the only layer with the *http.Request,
// and hands the app a normalized upload. With stream=true the provider's
// transcript events are relayed as they arrive; otherwise one body.
func transcriptionsHandler(deps RouterDeps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		bundle, ok := requireBundle(w, r, deps.Logger)
		if !ok {
			return
		}
		if err := prepareRequestBody(w, r, maxTranscriptionBodyBytes); err != nil {
			writeError(deps.Logger, w, r.Context(), err)
			return
		}
		form, err := readTranscriptionForm(r)
		if err != nil {
			writeError(deps.Logger, w, r.Context(), err)
			return
		}

		if form.upload.Streams() {
			stream, err := deps.App.HandleTranscriptionStream(r.Context(), bundle, form.upload, form.model)
			if err != nil {
				writeError(deps.Logger, w, r.Context(), err)
				return
			}
			writeAudioStream(r.Context(), w, stream)
			return
		}

		result, hw, err := withHeartbeat(r.Context(), w, transcriptionHeartbeat(deps, form.upload), func() (*app.CompletionResult, error) {
			return deps.App.HandleTranscription(r.Context(), bundle, form.upload, form.model)
		})
		if err != nil {
			writeError(deps.Logger, hw, r.Context(), err)
			return
		}
		setMetaHeaders(hw, result.Meta)
		writeJSONResponse(hw, result.Response)
	}
}

// transcriptionHeartbeat turns the keep-alive off for the text, srt and vtt
// formats. The keep-alive is leading JSON whitespace under a JSON content
// type, which would corrupt a body that is not JSON.
func transcriptionHeartbeat(deps RouterDeps, upload *domain.TranscriptionUpload) time.Duration {
	switch strings.ToLower(upload.Params["response_format"]) {
	case "text", "srt", "vtt":
		return -1
	}
	return deps.HeartbeatInterval
}

// imageGenerationsHandler terminates POST /v1/images/generations (OpenAI-wire
// image generation). The request body is small JSON; the response is the
// OpenAI images JSON, whose data[] entries carry the base64 images. Never
// streams.
func imageGenerationsHandler(deps RouterDeps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		bundle, ok := requireBundle(w, r, deps.Logger)
		if !ok {
			return
		}

		peek, body, release, ok := readAndPeekBody(w, r, deps.MaxRequestBodyBytes)
		if !ok {
			return
		}
		defer release()

		if err := rejectImageStreaming(r.Context(),
			gjson.GetBytes(peek, "stream").Bool(),
			int(gjson.GetBytes(peek, "partial_images").Int())); err != nil {
			writeError(deps.Logger, w, r.Context(), err)
			return
		}

		result, hw, err := withHeartbeat(r.Context(), w, deps.HeartbeatInterval, func() (*app.CompletionResult, error) {
			return deps.App.HandleImageGeneration(r.Context(), bundle, body, app.PeekModel(peek))
		})
		if err != nil {
			writeError(deps.Logger, hw, r.Context(), err)
			return
		}
		setMetaHeaders(hw, result.Meta)
		writeJSONResponse(hw, result.Response)
	}
}

// maxImageEditBodyBytes caps a /v1/images/edits upload. OpenAI accepts at
// most 50 MB per input image on the gpt-image family, and the SDK sends up to
// 16 of them; 64 MiB holds a realistic multi-image edit with its mask and
// multipart framing. Requests over the cap get 413 before any provider is
// contacted.
const maxImageEditBodyBytes = 64 << 20

// imageEditFormFields are the OpenAI-wire optional text fields forwarded to
// the provider. Anything else in the form is dropped rather than sent blind.
var imageEditFormFields = []string{
	"prompt", "n", "size", "quality", "background", "input_fidelity",
	"output_format", "output_compression", "response_format", "user",
}

// imageEditFileFields are the form fields a source image arrives under. The
// OpenAI Node SDK posts an array of files as "image[]"; a caller sending a
// single file, and curl, use "image". Only one of the two may carry files:
// the parsed form states no order across fields, so a request using both has
// no order the gateway can honor, and it is refused rather than guessed.
var imageEditFileFields = []string{"image[]", "image"}

// imageEditsHandler terminates POST /v1/images/edits (OpenAI-wire multipart
// image edit). Like /v1/audio/transcriptions the body is multipart/form-data,
// so the handler parses the form here, the only layer with the *http.Request,
// and hands the app a normalized upload. Never streams.
func imageEditsHandler(deps RouterDeps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		bundle, ok := requireBundle(w, r, deps.Logger)
		if !ok {
			return
		}

		if err := parseImageEditMultipart(w, r); err != nil {
			writeError(deps.Logger, w, r.Context(), err)
			return
		}
		form, err := imageEditFormFrom(r)
		if err != nil {
			writeError(deps.Logger, w, r.Context(), err)
			return
		}

		result, hw, err := withHeartbeat(r.Context(), w, deps.HeartbeatInterval, func() (*app.CompletionResult, error) {
			return deps.App.HandleImageEdit(r.Context(), bundle, form.upload, form.model)
		})
		if err != nil {
			writeError(deps.Logger, hw, r.Context(), err)
			return
		}
		setMetaHeaders(hw, result.Meta)
		writeJSONResponse(hw, result.Response)
	}
}

// imageEditForm is one parsed /v1/images/edits body: the upload the dispatcher
// sends, and the model it resolves under. The prompt and the end user ride on
// the upload's own parameters.
type imageEditForm struct {
	upload *domain.ImageEditUpload
	model  string
}

// parseImageEditMultipart applies the size cap and parses the form, turning a
// parse failure into the status the caller should see.
func parseImageEditMultipart(w http.ResponseWriter, r *http.Request) error {
	if err := prepareRequestBody(w, r, maxImageEditBodyBytes); err != nil {
		return err
	}
	// Memory threshold: files up to 10 MB stay in memory, larger ones spill
	// to a temp file ParseMultipartForm cleans up on r.Body close.
	//nolint:gosec // G120: prepareRequestBody already wrapped r.Body in a MaxBytesReader at maxImageEditBodyBytes
	err := r.ParseMultipartForm(10 << 20)
	if err == nil {
		return nil
	}
	if bodyReadErrorCode(err) == domain.ErrPayloadTooLarge {
		return herr.New(r.Context(), domain.ErrPayloadTooLarge, herr.M{
			"message": "image upload exceeds the 64 MiB edit limit",
		})
	}
	return herr.New(r.Context(), domain.ErrBadRequest, herr.M{
		"message": "malformed multipart/form-data body: " + err.Error(),
	})
}

// imageEditFormFrom reads the parsed form into the normalized shape the app
// layer takes, refusing a request the provider could only reject.
func imageEditFormFrom(r *http.Request) (*imageEditForm, error) {
	images, err := readImageEditFiles(r)
	if err != nil {
		return nil, herr.New(r.Context(), domain.ErrBadRequest, herr.M{"message": err.Error()})
	}
	if len(images) == 0 {
		return nil, herr.New(r.Context(), domain.ErrBadRequest, herr.M{
			"message": `missing required multipart field: "image"`,
		})
	}

	mask, err := readMultipartFile(r, "mask")
	if err != nil {
		return nil, herr.New(r.Context(), domain.ErrBadRequest, herr.M{"message": err.Error()})
	}

	prompt := r.FormValue("prompt")
	if prompt == "" {
		return nil, herr.New(r.Context(), domain.ErrBadRequest, herr.M{
			"message": `missing required multipart field: "prompt"`,
		})
	}

	partial, _ := strconv.Atoi(r.FormValue("partial_images"))
	if err := rejectImageStreaming(r.Context(), r.FormValue("stream") == "true", partial); err != nil {
		return nil, err
	}

	params := make(map[string]string, len(imageEditFormFields))
	for _, f := range imageEditFormFields {
		if v := r.FormValue(f); v != "" {
			params[f] = v
		}
	}

	return &imageEditForm{
		upload: &domain.ImageEditUpload{Images: images, Mask: mask, Params: params},
		model:  r.FormValue("model"),
	}, nil
}

// readImageEditFiles reads every source image out of the parsed form, in the
// order the caller sent them.
func readImageEditFiles(r *http.Request) ([][]byte, error) {
	if r.MultipartForm == nil {
		return nil, nil
	}
	var used string
	var headers []*multipart.FileHeader
	for _, field := range imageEditFileFields {
		found := r.MultipartForm.File[field]
		if len(found) == 0 {
			continue
		}
		if used != "" {
			return nil, fmt.Errorf(
				"send the source images under %q or under %q, not both", used, field)
		}
		used, headers = field, found
	}
	images := make([][]byte, 0, len(headers))
	for _, header := range headers {
		data, err := readMultipartHeader(header)
		if err != nil {
			return nil, err
		}
		images = append(images, data)
	}
	return images, nil
}

// readMultipartHeader reads one file part into memory.
func readMultipartHeader(header *multipart.FileHeader) ([]byte, error) {
	file, err := header.Open()
	if err != nil {
		return nil, fmt.Errorf("failed opening uploaded file: %w", err)
	}
	defer func() { _ = file.Close() }()
	data, err := io.ReadAll(file)
	if err != nil {
		return nil, fmt.Errorf("failed reading uploaded file: %w", err)
	}
	return data, nil
}

// readMultipartFile reads one optional file part, nil when the caller sent
// none.
func readMultipartFile(r *http.Request, field string) ([]byte, error) {
	file, _, err := r.FormFile(field)
	if errors.Is(err, http.ErrMissingFile) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("failed reading uploaded %s: %w", field, err)
	}
	defer func() { _ = file.Close() }()
	data, err := io.ReadAll(file)
	if err != nil {
		return nil, fmt.Errorf("failed reading uploaded %s: %w", field, err)
	}
	return data, nil
}

// rejectImageStreaming refuses a request that asks for a streamed image. The
// image routes answer with one JSON body, so a caller expecting partial-image
// events would otherwise wait for frames that never come.
func rejectImageStreaming(ctx context.Context, stream bool, partialImages int) error {
	if stream {
		return herr.New(ctx, domain.ErrBadRequest, herr.M{
			"message": "streaming image generation is not supported; omit \"stream\" or set it to false",
		})
	}
	if partialImages > 0 {
		return herr.New(ctx, domain.ErrBadRequest, herr.M{
			"message": "streaming image generation is not supported; omit \"partial_images\" or set it to 0",
		})
	}
	return nil
}

// maxRealtimeMintBodyBytes caps a session-mint body. An OpenAI session
// declaration carries instructions, a tool list and turn-detection settings;
// 256 KiB is far past any real one and well short of a payload worth
// forwarding to a vendor by mistake.
const maxRealtimeMintBodyBytes = 256 << 10

// openAIRealtimeSessionHandler terminates POST /v1/realtime/client_secrets,
// OpenAI's own mint path. The caller's session declaration is forwarded to
// OpenAI as they wrote it, with the resolved model written back into
// session.model, and the ephemeral secret comes back verbatim.
//
// The route states its own vendor through domain.OpenAIRealtimeSurface(). No
// other provider serves this wire, and the body carries a customer's
// instructions and tool definitions, so it must never reach a vendor the
// caller did not name.
func openAIRealtimeSessionHandler(deps RouterDeps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		bundle, ok := requireBundle(w, r, deps.Logger)
		if !ok {
			return
		}
		body, ok := readFullBody(deps.Logger, w, r, maxRealtimeMintBodyBytes)
		if !ok {
			return
		}
		if len(bytes.TrimSpace(body)) == 0 {
			body = []byte(`{}`)
		}
		model := gjson.GetBytes(body, "session.model").String()

		result, err := deps.App.HandleRealtimeSession(r.Context(), bundle, app.RealtimeMintDispatch{
			Body:    body,
			Model:   model,
			Session: domain.RealtimeSessionRequest{Vendor: domain.RealtimeVendorOpenAI},
			Surface: domain.OpenAIRealtimeSurface(),
		})
		if err != nil {
			writeError(deps.Logger, w, r.Context(), err)
			return
		}
		setMetaHeaders(w, result.Meta)
		writeJSONResponse(w, result.Response)
	}
}

// elevenLabsSignedURLHandler terminates
// GET /v1/convai/conversation/get-signed-url, ElevenLabs' own mint path.
//
// The request carries no body, so the handler synthesizes one naming the
// catalog model this session bills under, the same way the transcription
// route does, and the body-reading stages of the pipeline see well-formed
// JSON instead of a query string.
func elevenLabsSignedURLHandler(deps RouterDeps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		bundle, ok := requireBundle(w, r, deps.Logger)
		if !ok {
			return
		}
		agentID := strings.TrimSpace(r.URL.Query().Get("agent_id"))
		if agentID == "" {
			writeError(deps.Logger, w, r.Context(), herr.New(r.Context(), domain.ErrBadRequest, herr.M{
				"message": "agent_id query parameter is required: a signed URL is bound to one agent",
				"fault":   "customer",
			}))
			return
		}
		// Marshaled rather than concatenated: agent_id is a raw query
		// parameter, and strconv.Quote emits Go escapes such as \x01 for a
		// control byte, which is not JSON. Every stage downstream parses
		// this body.
		body, err := sonic.Marshal(map[string]string{
			"model":    domain.ElevenLabsConvAIModel,
			"agent_id": agentID,
		})
		if err != nil {
			writeError(deps.Logger, w, r.Context(), herr.New(r.Context(), domain.ErrInternal, herr.M{
				"message": "could not build the session request body",
				"fault":   "gateway",
			}))
			return
		}

		result, err := deps.App.HandleRealtimeSession(r.Context(), bundle, app.RealtimeMintDispatch{
			Body:  body,
			Model: domain.ElevenLabsConvAIModel,
			Session: domain.RealtimeSessionRequest{
				Vendor:  domain.RealtimeVendorElevenLabs,
				AgentID: agentID,
			},
			Surface: domain.ElevenLabsConvAISurface(),
		})
		if err != nil {
			writeError(deps.Logger, w, r.Context(), err)
			return
		}
		setMetaHeaders(w, result.Meta)
		writeJSONResponse(w, result.Response)
	}
}

// maxElevenLabsSpeechBodyBytes caps a native synthesis body. The vendor's own
// text limit is tens of thousands of characters, and the rest of the body is
// voice settings, so a megabyte is far past any real request and well short of
// a payload worth forwarding by mistake.
const maxElevenLabsSpeechBodyBytes = 1 << 20

// maxElevenLabsUploadBytes caps a native transcription upload, at the same
// 26 MB the OpenAI-wire transcription route uses so the two audio routes agree.
//
// It is its own constant rather than the gateway-wide request ceiling because
// this upload is held in memory twice: once as the parsed file, and again in
// the multipart body rebuilt for the vendor, for as long as the vendor call
// runs. The vendor accepts far larger files, and a caller who has one sends a
// cloud_storage_url part instead, which ElevenLabs fetches itself and which
// costs this process nothing.
const maxElevenLabsUploadBytes = maxTranscriptionBodyBytes

// elevenLabsSpeechHandler terminates ElevenLabs' own synthesis paths: POST
// /v1/text-to-speech/{voice_id}, and its /stream and /stream/with-timestamps
// variants.
//
// The body reaches the vendor as the caller wrote it. Only the model is read
// here, so the virtual key's aliases, allowlist, budgets and spend record all
// apply to it, and the response is the vendor's bytes relayed as they arrive.
func elevenLabsSpeechHandler(deps RouterDeps, variant domain.ElevenLabsSpeechVariant) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		bundle, ok := requireBundle(w, r, deps.Logger)
		if !ok {
			return
		}
		body, ok := readFullBody(deps.Logger, w, r, maxElevenLabsSpeechBodyBytes)
		if !ok {
			return
		}
		if gjson.GetBytes(body, "text").String() == "" {
			writeError(deps.Logger, w, r.Context(), herr.New(r.Context(), domain.ErrBadRequest, herr.M{
				"message": `text is required: ElevenLabs synthesis takes the text to speak in a top-level "text" field`,
				"fault":   "customer",
			}))
			return
		}
		// Absent means the vendor's own default, so the gateway names that
		// model rather than leaving the request unmetered and ungated.
		model := gjson.GetBytes(body, domain.ElevenLabsModelField).String()
		if model == "" {
			model = domain.ElevenLabsDefaultSpeechModel
		}

		result, err := deps.App.HandleElevenLabsSpeechStream(r.Context(), bundle, app.ElevenLabsAudioDispatch{
			Model: model,
			Body:  body,
			Route: domain.ElevenLabsAudioRequest{
				VoiceID:  chi.URLParam(r, "voice_id"),
				RawQuery: r.URL.RawQuery,
				Variant:  variant,
			},
		})
		if err != nil {
			writeError(deps.Logger, w, r.Context(), err)
			return
		}
		writeAudioStream(r.Context(), w, result)
	}
}

// elevenLabsTranscriptionHandler terminates POST /v1/speech-to-text,
// ElevenLabs' own transcription path.
//
// Multipart like the OpenAI-wire transcription route, and parsed here for the
// same reason: this is the only layer holding the *http.Request. Every text
// part is carried through to the vendor rather than filtered to a known list,
// because on a route that mirrors a vendor's own path the caller's settings
// are the request.
func elevenLabsTranscriptionHandler(deps RouterDeps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		bundle, ok := requireBundle(w, r, deps.Logger)
		if !ok {
			return
		}
		upload, ok := parseElevenLabsUpload(deps, w, r)
		if !ok {
			return
		}
		// Not defaulted: ElevenLabs has no default transcription model, so a
		// request without one is incomplete and guessing would bill a model
		// the caller never chose. An empty value is refused by the resolver,
		// which is the one place that says where each surface names its model.
		result, hw, err := withHeartbeat(r.Context(), w, deps.HeartbeatInterval, func() (*app.CompletionResult, error) {
			return deps.App.HandleElevenLabsTranscription(r.Context(), bundle, app.ElevenLabsAudioDispatch{
				Model:  upload.Params[domain.ElevenLabsModelField],
				Upload: upload,
				Route:  domain.ElevenLabsAudioRequest{RawQuery: r.URL.RawQuery},
			})
		})
		if err != nil {
			writeError(deps.Logger, hw, r.Context(), err)
			return
		}
		setMetaHeaders(hw, result.Meta)
		writeJSONResponse(hw, result.Response)
	}
}

// parseElevenLabsUpload reads the native transcription form into the shared
// upload shape.
//
// The audio part is optional, because this vendor also accepts a
// cloud_storage_url it fetches itself; a request with neither is refused here
// rather than at the vendor. The size cap is the gateway's own request
// ceiling: the vendor accepts far larger files through that URL, and a
// multi-gigabyte upload through this process is not something to hold in
// memory.
func parseElevenLabsUpload(deps RouterDeps, w http.ResponseWriter, r *http.Request) (*domain.TranscriptionUpload, bool) {
	if err := readElevenLabsForm(w, r); err != nil {
		writeError(deps.Logger, w, r.Context(), err)
		return nil, false
	}
	upload, err := elevenLabsUploadFromForm(r)
	if err != nil {
		writeError(deps.Logger, w, r.Context(), err)
		return nil, false
	}
	return upload, true
}

// readElevenLabsForm caps the body and parses the multipart envelope.
func readElevenLabsForm(w http.ResponseWriter, r *http.Request) error {
	maxBytes := int64(maxElevenLabsUploadBytes)
	if err := prepareRequestBody(w, r, maxBytes); err != nil {
		return err
	}
	// Memory threshold: parts up to 10 MB stay in memory, larger ones spill to
	// a temp file ParseMultipartForm cleans up on r.Body close.
	//nolint:gosec // G120: prepareRequestBody already wrapped r.Body in a MaxBytesReader at maxBytes
	if err := r.ParseMultipartForm(10 << 20); err != nil {
		if bodyReadErrorCode(err) == domain.ErrPayloadTooLarge {
			return herr.New(r.Context(), domain.ErrPayloadTooLarge, herr.M{
				"message": fmt.Sprintf(
					"the audio upload exceeds this gateway's %d byte limit; "+
						"send a cloud_storage_url part instead for a file this large", maxBytes),
			})
		}
		return herr.New(r.Context(), domain.ErrBadRequest, herr.M{
			"message": "malformed multipart/form-data body: " + err.Error(),
		})
	}
	return nil
}

// elevenLabsUploadFromForm lifts the parsed form into the shared upload shape.
func elevenLabsUploadFromForm(r *http.Request) (*domain.TranscriptionUpload, error) {
	upload := &domain.TranscriptionUpload{Params: elevenLabsFormValues(r)}
	if err := refuseElevenLabsAsyncTranscription(r, upload.Params); err != nil {
		return nil, err
	}
	file, header, err := r.FormFile("file")
	if err != nil {
		// No audio uploaded is a complete request when the caller named a
		// cloud_storage_url, which this vendor fetches itself.
		if upload.Params["cloud_storage_url"] != "" {
			return upload, nil
		}
		return nil, herr.New(r.Context(), domain.ErrBadRequest, herr.M{
			"message": `missing audio: send a "file" part, or a "cloud_storage_url" part for the provider to fetch`,
			"fault":   "customer",
		})
	}
	defer func() { _ = file.Close() }()
	data, err := io.ReadAll(file)
	if err != nil {
		return nil, herr.New(r.Context(), domain.ErrBadRequest, herr.M{
			"message": "failed reading uploaded file: " + err.Error(),
		})
	}
	upload.File = data
	upload.Filename = header.Filename
	return upload, nil
}

// elevenLabsFormValues collects every text part the caller sent. They are all
// carried through rather than filtered to a known list, because on a route
// that mirrors a vendor's own path the caller's settings are the request, and
// an allowlist goes stale the moment the vendor adds a parameter.
func elevenLabsFormValues(r *http.Request) map[string]string {
	values := map[string]string{}
	if r.MultipartForm == nil {
		return values
	}
	for name, part := range r.MultipartForm.Value {
		if len(part) > 0 {
			values[name] = part[0]
		}
	}
	return values
}

// refuseElevenLabsAsyncTranscription rejects the vendor's own asynchronous
// mode on this route.
//
// With a webhook part, ElevenLabs answers before it has transcribed anything
// and delivers the result to a workspace webhook later. That first answer
// carries no duration and no word timings, so the call would confirm its spend
// record at zero seconds and bill nothing for audio the customer was charged
// for. The gateway has no settlement path for those deliveries either: the
// existing /v1/convai/webhook relay is for Conversational AI post-call
// reports, which are a different payload keyed on a different id.
//
// Refusing says so, rather than billing zero and looking like it worked. The
// synchronous request the caller can send instead is the one line of the fix.
func refuseElevenLabsAsyncTranscription(r *http.Request, params map[string]string) error {
	// The vendor names this parameter "webhook" and reports it back as
	// `"param": "webhook"` on its own validation errors (measured against the
	// live API, 2026-08-21). Any truthy spelling is refused, because the
	// spelling that gets through is the one that bills nothing.
	if value, ok := params["webhook"]; !ok || !isTruthyFormValue(value) {
		return nil
	}
	return herr.New(r.Context(), domain.ErrBadRequest, herr.M{
		"message": "webhook=true is not supported on this gateway route: the vendor answers " +
			"before it has transcribed anything, so the call carries no duration to bill. " +
			"Send the request without the webhook part and read the transcript from the response",
		"fault": "customer",
	})
}

// isTruthyFormValue reads a boolean the way a form part spells one.
func isTruthyFormValue(value string) bool {
	switch strings.ToLower(strings.TrimSpace(value)) {
	case "true", "1", "yes", "on":
		return true
	default:
		return false
	}
}

// maxRealtimeUsageBodyBytes caps a usage report: one socket event, or a
// batch of at most a hundred of them with their transcripts attached.
const maxRealtimeUsageBodyBytes = 1 << 20

// realtimeUsageHandler terminates
// POST /v1/realtime/sessions/{session_id}/usage.
//
// The vendor reports a session's usage over the socket, and that socket runs
// client to vendor. The client posts what it read back here, once per
// response or in batches, and the control plane records each as spend.
//
// Deliberately outside the dispatch pipeline: this is a report about a
// request that was already admitted, not a new one. Running it through the
// chain would admit a second spend record, and the report itself calls no
// provider, so there is nothing for a budget or a guardrail to gate.
func realtimeUsageHandler(deps RouterDeps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		bundle, ok := requireBundle(w, r, deps.Logger)
		if !ok {
			return
		}
		sessionID := chi.URLParam(r, "session_id")
		body, ok := readFullBody(deps.Logger, w, r, maxRealtimeUsageBodyBytes)
		if !ok {
			return
		}
		report := app.RealtimeUsagePost{SessionID: sessionID, Body: body}
		answer, err := deps.App.ReportRealtimeUsage(r.Context(), bundle, report)
		if err != nil {
			writeError(deps.Logger, w, r.Context(), err)
			return
		}
		writeRealtimeUsageAnswer(w, answer)
	}
}

// elevenLabsWebhookHandler terminates
// POST /v1/convai/webhook/{model_provider_id}, the URL a customer pastes into
// their own ElevenLabs dashboard (ADR-097).
//
// It relays and nothing else. The body is streamed to the control plane
// exactly as received, because the vendor's HMAC covers those raw bytes and
// any re-encoding here would fail every delivery. The gateway does not parse
// the body, does not hold the tenant's secret, and does not decide whether the
// delivery is genuine.
//
// A failure to reach the control plane answers 502, which is deliberate even
// though the vendor may not retry. Acknowledging a delivery this gateway never
// passed on would tell the vendor the report landed when it did not, and the
// count of consecutive failures is what eventually disables the webhook, so
// hiding them removes the only signal that the relay is broken. Nothing is
// lost by the honest answer: the reconciler reads the same numbers back from
// the vendor on its own schedule and bills the call regardless.
func elevenLabsWebhookHandler(deps RouterDeps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		result, err := deps.WebhookRelay.ForwardElevenLabsWebhook(
			r.Context(),
			controlplane.WebhookRelay{
				ModelProviderID: chi.URLParam(r, "model_provider_id"),
				Signature:       r.Header.Get("ElevenLabs-Signature"),
				ContentType:     r.Header.Get("Content-Type"),
				Body:            r.Body,
			},
		)
		if err != nil {
			// An oversized delivery is the caller's shape, not our outage,
			// and relaying a truncated one would fail its own HMAC and read
			// as a forgery. 413 says which it is.
			if errors.Is(err, controlplane.ErrWebhookTooLarge) {
				w.Header().Set("Content-Type", "application/json")
				w.WriteHeader(http.StatusRequestEntityTooLarge)
				_, _ = w.Write([]byte(`{"error":"the delivery is too large to relay"}`))
				return
			}
			deps.Logger.Warn("an ElevenLabs post-call delivery could not be relayed to the control plane",
				zap.Error(err))
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusBadGateway)
			_, _ = w.Write([]byte(`{"error":"the delivery could not be relayed"}`))
			return
		}
		// The control plane's own status, unchanged: 404 keeps provider ids
		// unprobeable, 401 is a real signature failure, and 200 is an
		// acknowledgement it issued rather than one this hop invented.
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(result.StatusCode)
		_, _ = w.Write(result.Body)
	}
}

// geminiPassthroughHandler terminates any POST /v1beta/... request.
// Specifically targets the Gemini-native shape used by gemini-cli
// (`GOOGLE_GEMINI_BASE_URL=http://…/gateway`) and the @google/genai
// SDK: `/v1beta/models/{model}:generateContent` and its streaming
// sibling `:streamGenerateContent`. Raw-forwards body, method, and
// query to Bifrost's Gemini Passthrough; client auth (already parsed
// via x-goog-api-key or Authorization: Bearer in the middleware) maps
// to the VK's Gemini provider credential inside Bifrost. The gateway
// doesn't translate body shape — the upstream response is proxied
// back verbatim. Streaming paths get raw SSE chunks (upstream already
// emits `event:`/`data:` framing).
//
// The handler states its own vendor through domain.GeminiSurface(). The
// model id comes from the URL path and so carries no provider prefix; left
// to the credential chain, a key with no Google credential forwarded the
// body to whichever vendor came first.
func geminiPassthroughHandler(deps RouterDeps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		bundle, ok := requireBundle(w, r, deps.Logger)
		if !ok {
			return
		}

		// Match chat/responses — bodies from coding-agent clients run 30-60 KiB
		// and we must fit flags like action suffix discovery into the peek.
		peek, body, release, ok := readAndPeekBodyLarge(w, r, deps.MaxRequestBodyBytes)
		if !ok {
			return
		}
		defer release()

		path := strings.TrimPrefix(r.URL.Path, "/v1beta")
		if path == "" {
			path = "/"
		}
		model := geminiModelFromPath(path)
		isStream := strings.HasSuffix(path, ":streamGenerateContent") ||
			strings.HasSuffix(path, ":streamGenerateAnswer")
		_ = peek // body peek not needed beyond MaterializeBody; kept for parity

		meta := domain.PassthroughRequest{
			Method:   r.Method,
			Path:     path,
			RawQuery: forwardedPassthroughQuery(r.URL.RawQuery),
			Headers:  forwardedPassthroughHeaders(r.Header),
			Stream:   isStream,
		}
		dispatch := app.PassthroughDispatch{
			Body:    body,
			Model:   model,
			Meta:    meta,
			Surface: domain.GeminiSurface(),
		}

		if isStream {
			result, err := deps.App.HandlePassthroughStream(r.Context(), bundle, dispatch)
			if err != nil {
				writeError(deps.Logger, w, r.Context(), err)
				return
			}
			setMetaHeaders(w, result.Meta)
			writeGeminiSSE(r.Context(), w, result.Iterator)
			return
		}

		result, hw, err := withHeartbeat(r.Context(), w, deps.HeartbeatInterval, func() (*app.CompletionResult, error) {
			return deps.App.HandlePassthrough(r.Context(), bundle, dispatch)
		})
		if err != nil {
			writeError(deps.Logger, hw, r.Context(), err)
			return
		}
		setMetaHeaders(hw, result.Meta)
		writeJSONResponse(hw, result.Response)
	}
}

// geminiModelFromPath extracts the model id from a Gemini path like
// `/models/gemini-2.5-flash:generateContent`. Returns "" when the path
// doesn't contain a `/models/<id>:<action>` segment (e.g. cachedContents
// or tuning endpoints where model-by-URL isn't the convention).
func geminiModelFromPath(path string) string {
	const prefix = "/models/"
	i := strings.Index(path, prefix)
	if i < 0 {
		return ""
	}
	rest := path[i+len(prefix):]
	if j := strings.IndexByte(rest, ':'); j >= 0 {
		return rest[:j]
	}
	if j := strings.IndexByte(rest, '/'); j >= 0 {
		return rest[:j]
	}
	return rest
}

// forwardedPassthroughHeaders selects client headers safe to forward
// upstream. Every header a virtual key may arrive in, and cookies, are dropped (the
// gateway already resolved the VK secret and Bifrost injects the real
// provider key). Hop-by-hop headers are dropped per RFC 7230 §6.1.
func forwardedPassthroughHeaders(h http.Header) map[string]string {
	if len(h) == 0 {
		return nil
	}
	out := make(map[string]string, len(h))
	for k, vals := range h {
		if len(vals) == 0 {
			continue
		}
		switch strings.ToLower(k) {
		case "authorization",
			"x-api-key",
			"x-goog-api-key",
			"xi-api-key",
			"cookie",
			"x-langwatch-instance",
			"host",
			"content-length",
			"connection",
			"proxy-authorization",
			"proxy-connection",
			"te",
			"trailer",
			"transfer-encoding",
			"upgrade",
			"keep-alive":
			continue
		}
		out[k] = vals[0]
	}
	return out
}

// forwardedPassthroughQuery drops every `key` parameter, where a client may
// carry its virtual key; the provider's real key is injected upstream. Both
// `&` and `;` separate pairs, and every other byte is forwarded as sent.
func forwardedPassthroughQuery(raw string) string {
	var b strings.Builder
	sep, rest, kept := "", raw, false
	for {
		i := strings.IndexAny(rest, "&;")
		segment := rest
		if i >= 0 {
			segment = rest[:i]
		}
		if !namesKeyParameter(segment) {
			if kept {
				b.WriteString(sep)
			}
			b.WriteString(segment)
			kept = true
		}
		if i < 0 {
			return b.String()
		}
		sep, rest = rest[i:i+1], rest[i+1:]
	}
}

// namesKeyParameter reports whether a query pair is named `key` in any case or
// escaping. A name that does not unescape is treated as one, so it is dropped.
func namesKeyParameter(segment string) bool {
	name, _, _ := strings.Cut(segment, "=")
	unescaped, err := url.QueryUnescape(name)
	return err != nil || strings.EqualFold(unescaped, "key")
}

func modelsHandler(deps RouterDeps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		bundle, ok := requireBundle(w, r, deps.Logger)
		if !ok {
			return
		}

		models, gaps, err := deps.App.ListModels(r.Context(), bundle)
		if err != nil {
			writeError(deps.Logger, w, r.Context(), err)
			return
		}

		// Discovery gaps make an empty or partial list diagnosable from
		// the response itself: a provider the key can dispatch to that
		// contributed no models is named here with the reason, instead of
		// silently reading as "no models". A header rather than a body
		// field so the payload stays exactly the OpenAI list shape.
		if len(gaps) > 0 {
			w.Header().Set("X-Langwatch-Models-Discovery-Incomplete", formatDiscoveryGaps(gaps))
		}

		// OpenAI list shape: model-picker clients (OpenWebUI, LibreChat,
		// SDKs) expect every field of the Model object and an always-
		// present data array (null breaks some parsers). `created` and
		// `owned_by` are required by the OpenAI SDK types, so omitting
		// them leaves strict clients with a null where they expect an
		// int / string.
		data := make([]map[string]any, 0, len(models))
		for _, m := range models {
			entry := map[string]any{
				"id":     m.ID,
				"object": "model",
				// A gateway model list has no creation date to report:
				// aliases are config, and upstream catalogs rarely carry
				// one. 0 keeps the field present and typed rather than
				// inventing a timestamp that would churn on every call.
				"created":  0,
				"owned_by": modelOwnedBy(m),
			}
			if m.Pricing != nil {
				entry["pricing"] = listedPricing(*m.Pricing)
			}
			data = append(data, entry)
		}
		w.Header().Set("Content-Type", "application/json")
		_ = sonic.ConfigDefault.NewEncoder(w).Encode(map[string]any{
			"object": "list",
			"data":   data,
		})
	}
}

// modelOwnedBy names the owner of a listed model. Models that carry no
// provider (an allowlist entry on a multi-provider credential chain, for
// instance) are attributed to the gateway rather than to an empty string:
// `owned_by` is a required string in the OpenAI Model object, and a
// blank one renders as an unlabelled row in model pickers.
//
// This stays the provider FAMILY even for an instance carrying a routing
// handle. `owned_by` is the vendor a client groups the picker by, so putting
// a handle here would file an Anthropic model under "europe". The handle
// belongs in the id, which is what a caller sends, and Model.ListingSpelling
// puts it there.
func modelOwnedBy(m domain.Model) string {
	if m.ProviderID == "" {
		return "langwatch"
	}
	return string(m.ProviderID)
}

// listedPricing is the pricing object of a LangWatch model in the list: only
// the prices its unit has, an explicit 0 kept, and whether they are averages.
func listedPricing(p domain.HostedModelPricing) map[string]any {
	out := map[string]any{"is_average": p.IsAverage}
	if p.PricingVersion != "" {
		out["pricing_version"] = p.PricingVersion
	}
	if p.InputPer1MTokensUSD != nil {
		out["input_per_1m_tokens_usd"] = *p.InputPer1MTokensUSD
	}
	if p.OutputPer1MTokensUSD != nil {
		out["output_per_1m_tokens_usd"] = *p.OutputPer1MTokensUSD
	}
	if p.Per1MCharactersUSD != nil {
		out["per_1m_characters_usd"] = *p.Per1MCharactersUSD
	}
	if len(p.Tiers) > 0 {
		out["tiers"] = listedTiers(p.Tiers)
	}
	return out
}

// listedTiers is a tiered price's steps as listed, each with only the fields it names.
func listedTiers(tiers []domain.HostedModelPriceTier) []map[string]any {
	out := make([]map[string]any, 0, len(tiers))
	for _, tier := range tiers {
		step := map[string]any{"input_per_1m_tokens_usd": tier.InputPer1MTokensUSD}
		if tier.BelowInputTokens != nil {
			step["below_input_tokens"] = *tier.BelowInputTokens
		}
		if tier.PricingVersion != "" {
			step["pricing_version"] = tier.PricingVersion
		}
		if tier.ChargedFrom != "" {
			step["charged_from"] = tier.ChargedFrom
		}
		out = append(out, step)
	}
	return out
}

// formatDiscoveryGaps renders gaps as "provider:reason" tokens, comma
// separated ("bedrock:not-enumerable,openai:probe-failed"). The adapter
// returns them deduped and sorted, so the header is deterministic.
func formatDiscoveryGaps(gaps []domain.ModelDiscoveryGap) string {
	tokens := make([]string, 0, len(gaps))
	for _, gap := range gaps {
		tokens = append(tokens, string(gap.ProviderID)+":"+string(gap.Reason))
	}
	return strings.Join(tokens, ",")
}

func requireBundle(w http.ResponseWriter, r *http.Request, logger *zap.Logger) (*domain.Bundle, bool) {
	bundle := BundleFromContext(r.Context())
	if bundle == nil {
		logger.Error("no auth bundle on context")
		herr.WriteHTTP(w, herr.New(r.Context(), domain.ErrInternal, nil, fmt.Errorf("auth middleware did not attach bundle to context")))
		return nil, false
	}
	return bundle, true
}

// Prefix-peek sizes for endpoints that do NOT decide streaming from a
// body field: /v1/embeddings (never streams) uses the 32 KiB default,
// and the Gemini passthrough (streaming decided by the URL suffix, peek
// only locates the model) uses the 256 KiB variant for its larger
// generate-content bodies. The chat / messages / responses dispatch
// endpoints do NOT use these — they read the full body (readFullBody)
// because their top-level `stream` flag lands at the tail, past any
// fixed window, and a miss misroutes a streaming request to the
// non-streaming handler (502 SSE-in-error-body).
const (
	defaultPeekBytes = 32 * 1024
	largePeekBytes   = 256 * 1024
)

func readAndPeekBody(w http.ResponseWriter, r *http.Request, maxBytes int64) ([]byte, io.Reader, func(), bool) {
	return readAndPeekBodySized(w, r, maxBytes, defaultPeekBytes)
}

// readAndPeekBodyLarge peeks 256 KiB instead of the 32 KiB default.
// Use on /v1/responses where coding-agent payloads (codex, opencode)
// routinely push `stream` and other flags past the standard window —
// a miss there mis-routes a streaming request to the non-streaming
// handler, surfacing as a 502 SSE-in-error-body to the client.
func readAndPeekBodyLarge(w http.ResponseWriter, r *http.Request, maxBytes int64) ([]byte, io.Reader, func(), bool) {
	return readAndPeekBodySized(w, r, maxBytes, largePeekBytes)
}

// readFullBody materializes the entire request body (capped at maxBytes)
// so stream/model detection scans the whole payload instead of a prefix.
// The top-level `stream` flag on chat / messages / responses bodies sits
// at the tail, after the unbounded messages/input array — Claude Code
// emits it dead last and its offset grows with every conversation turn,
// so any fixed-size peek window misses it once the body outgrows the
// window. A miss routes a streaming request through the non-streaming
// handler; the provider answers 200+SSE, Bifrost cannot unmarshal the
// SSE frames as a single JSON object, and the client gets a 502 with the
// SSE as the error body. The body is read in full to forward upstream
// regardless, so scanning all of it adds no extra I/O on the hot path.
func readFullBody(logger *zap.Logger, w http.ResponseWriter, r *http.Request, maxBytes int64) ([]byte, bool) {
	ctx := r.Context()
	if maxBytes <= 0 {
		maxBytes = config.DefaultMaxRequestBodyBytes
	}
	if err := prepareRequestBody(w, r, maxBytes); err != nil {
		writeError(logger, w, ctx, err)
		return nil, false
	}
	body, err := io.ReadAll(r.Body)
	if err != nil {
		writeError(logger, w, ctx, herr.New(ctx, bodyReadErrorCode(err), herr.M{"message": err.Error()}))
		return nil, false
	}
	return body, true
}

func readAndPeekBodySized(w http.ResponseWriter, r *http.Request, maxBytes int64, peekSize int) ([]byte, io.Reader, func(), bool) {
	// Cap body size to prevent OOM on drive-by scans while leaving headroom
	// for 1M-context LLM workloads (multi-MB prompts, vision images, long
	// tool-result blocks). Zero / unset → fall back to the shared default
	// so integration tests + misconfigured deployments still get a sensible
	// ceiling.
	if maxBytes <= 0 {
		maxBytes = config.DefaultMaxRequestBodyBytes
	}
	if err := prepareRequestBody(w, r, maxBytes); err != nil {
		writeError(clog.Get(r.Context()), w, r.Context(), err)
		return nil, nil, func() {}, false
	}

	peeked := make([]byte, peekSize)
	n, err := io.ReadFull(r.Body, peeked)
	// A body shorter than the peek window is the normal case and reports EOF.
	// Any other failure comes from the decoder or one of the size ceilings, and
	// swallowing it would peek at a truncated payload and then surface the real
	// cause as a downstream application error instead of a 400 / 413.
	if err != nil && !errors.Is(err, io.EOF) && !errors.Is(err, io.ErrUnexpectedEOF) {
		writeError(clog.Get(r.Context()), w, r.Context(),
			herr.New(r.Context(), bodyReadErrorCode(err), herr.M{"message": err.Error()}))
		return nil, nil, func() {}, false
	}
	peeked = peeked[:n]

	// OpenAI clients write `model` after `input`, so a large body can carry it
	// past the window; the whole body is materialized for the provider anyway.
	if n == peekSize && app.PeekModel(peeked) == "" {
		rest, err := io.ReadAll(r.Body)
		if err != nil {
			writeError(clog.Get(r.Context()), w, r.Context(),
				herr.New(r.Context(), bodyReadErrorCode(err), herr.M{"message": err.Error()}))
			return nil, nil, func() {}, false
		}
		peeked = append(peeked, rest...)
	}

	buf := bodyPool.Get().(*bytes.Buffer)
	body := io.MultiReader(bytes.NewReader(peeked), r.Body)

	// Since we need to materialize for bifrost anyway, we still use the pool
	// but we only fill it if/when MaterializeBody is called in the pipeline.
	// For now, to keep it simple and satisfy the "staged approach", we pass
	// a reader that will fill the pooled buffer when read.

	var once sync.Once
	materializedBody := &lazyPooledBody{
		ctx:    r.Context(),
		reader: body,
		buf:    buf,
		release: func() {
			once.Do(func() {
				buf.Reset()
				bodyPool.Put(buf)
			})
		},
	}

	return peeked, materializedBody, materializedBody.release, true
}

type lazyPooledBody struct {
	ctx     context.Context
	reader  io.Reader
	buf     *bytes.Buffer
	release func()
}

func (l *lazyPooledBody) Read(p []byte) (n int, err error) {
	n, err = l.reader.Read(p)
	if n > 0 {
		l.buf.Write(p[:n])
	}
	// This reader is handed to the application pipeline, which materializes it
	// well past the transport. The rest of the body can still fail there — a
	// decoded payload only crosses its ceiling once enough of it has been read
	// — and an unclassified error at that depth answers 500 instead of the
	// 400 / 413 the transport already knows the request earned. Classifying it
	// as a herr here keeps that answer intact: MaterializeBody wraps with %w,
	// so writeError still unwraps to the gateway code.
	if err != nil && !errors.Is(err, io.EOF) {
		return n, herr.New(l.ctx, bodyReadErrorCode(err), herr.M{"message": err.Error()})
	}
	return n, err
}

// heartbeatByte is a single RFC 8259 §2 insignificant-whitespace byte.
// Every conformant JSON parser skips whitespace before the top-level
// value, so writing one periodically keeps the connection producing bytes
// without corrupting the eventual response body.
var heartbeatByte = []byte{' '}

// heartbeatWriter tracks whether anything has reached the transport yet.
// Once a heartbeat has flushed, the HTTP status is irrevocably committed
// (net/http sends an implicit 200 on the first Write); a later real
// WriteHeader call from writeError/writeJSONResponse would otherwise log a
// "superfluous WriteHeader" warning for no effect, so it's turned into a
// harmless no-op here — the body write immediately after it still goes
// through and reaches the client normally.
type heartbeatWriter struct {
	http.ResponseWriter
	started bool
}

func (h *heartbeatWriter) WriteHeader(statusCode int) {
	if h.started {
		return
	}
	h.started = true
	h.ResponseWriter.WriteHeader(statusCode)
}

func (h *heartbeatWriter) Write(p []byte) (int, error) {
	h.started = true
	return h.ResponseWriter.Write(p)
}

func (h *heartbeatWriter) Flush() {
	if f, ok := h.ResponseWriter.(http.Flusher); ok {
		f.Flush()
	}
}

func (h *heartbeatWriter) Unwrap() http.ResponseWriter {
	return h.ResponseWriter
}

// withHeartbeat runs dispatch on a background goroutine and, while it is
// still in flight, periodically writes a heartbeat byte to w and flushes
// it. This resets the idle-connection timer of any proxy/CDN sitting in
// front of the gateway (e.g. Cloudflare's ~100s default) so a large-context
// completion that legitimately runs long doesn't go silent long enough to
// get killed before it can finish. See
// specs/ai-gateway/non-streaming-time-to-first-byte.feature and
// https://github.com/langwatch/langwatch/issues/4806.
//
// Requests that finish inside the first interval are byte-for-byte
// unaffected — the returned writer just proxies to w. Once a heartbeat has
// fired, the HTTP status is irrevocably committed to 200 (the same
// trade-off the streaming path already accepts for errors that surface
// mid-stream — see streaming.feature): if dispatch ultimately errors after
// heartbeating has started, the caller's writeError call still produces
// the correct structured error body via the returned writer, but the wire
// status can no longer be changed to the real 4xx/5xx. A client that
// checks the response body (not just the status) still gets the accurate
// error. interval of zero resolves to config.DefaultNonStreamingHeartbeatInterval;
// negative disables heartbeating entirely.
//
// dispatch runs on a background goroutine so the select loop below stays
// free to write heartbeats while it's in flight. That goroutine is outside
// httpmiddleware.Recover()'s reach — Recover's defer/recover only guards
// the goroutine that calls ServeHTTP, not one spawned from inside a
// handler — so a panic in dispatch is recovered here explicitly and turned
// into the same internal_error 500 Recover() would have produced for a
// synchronous panic, instead of crashing the whole process.
func withHeartbeat[T any](ctx context.Context, w http.ResponseWriter, interval time.Duration, dispatch func() (T, error)) (T, http.ResponseWriter, error) {
	hw := &heartbeatWriter{ResponseWriter: w}

	type outcome struct {
		val T
		err error
	}
	resultCh := make(chan outcome, 1)
	go func() {
		defer func() {
			if v := recover(); v != nil {
				clog.LogPanic(ctx, v)
				var zero T
				resultCh <- outcome{val: zero, err: herr.New(ctx, domain.ErrInternal, nil)}
			}
		}()
		val, err := dispatch()
		resultCh <- outcome{val, err}
	}()

	if interval == 0 {
		interval = config.DefaultNonStreamingHeartbeatInterval
	}
	if interval <= 0 {
		r := <-resultCh
		return r.val, hw, r.err
	}

	ticker := time.NewTicker(interval)
	defer ticker.Stop()
	heartbeatFired := false
	for {
		select {
		case r := <-resultCh:
			return r.val, hw, r.err
		case <-ticker.C:
			if !heartbeatFired {
				heartbeatFired = true
				// Every non-streaming JSON response is application/json
				// whatever the eventual outcome — set it before the first
				// heartbeat write so it's still part of the header block if
				// this response commits early. writeJSONResponse still
				// overwrites this with the more precise upstream content
				// type for the common (fast, no-heartbeat) case.
				hw.Header().Set("Content-Type", "application/json")
				// Once a heartbeat fires, status 200 is committed even if
				// dispatch later errors — there is no way to change it
				// after bytes are on the wire. This header is the only way
				// a client can distinguish "this 200 is real" from "this
				// 200 is a committed-early status masking a later error,
				// check the body for an error key." Tied to the first
				// actual heartbeat tick, not just to heartbeating being
				// enabled — every request has interval > 0 by default, so
				// setting this any earlier would put it on every response
				// regardless of whether a heartbeat ever fired, making it
				// useless as a signal.
				hw.Header().Set("X-LangWatch-Heartbeat-Active", "true")
				// Last chance to send response metadata: the write below
				// commits the header block, so anything the handler adds
				// after dispatch returns is silently dropped. Everything the
				// interceptor chain decides before the provider call —
				// budget warnings, cache mode, request id — is already
				// accumulated, and a long enough call to heartbeat is
				// exactly when a customer needs to see it.
				if meta := app.DispatchMetaFrom(ctx); meta != nil {
					setMetaHeaders(hw, meta.Snapshot())
				}
			}
			_, _ = hw.Write(heartbeatByte)
			hw.Flush()
		}
	}
}

func writeJSONResponse(w http.ResponseWriter, resp *domain.Response) {
	// Forward upstream headers when the dispatcher attached them (Gemini
	// passthrough path). Content-Type rides through so Google's
	// `application/json; charset=UTF-8` reaches the client untouched;
	// Content-Length is already stripped by the dispatcher because our
	// body may differ from what upstream framed.
	ct := "application/json"
	for k, v := range resp.Headers {
		if strings.EqualFold(k, "Content-Type") {
			ct = v
			continue
		}
		w.Header().Set(k, v)
	}
	w.Header().Set("Content-Type", ct)
	// A provider must not be able to make its body look LangWatch-authored —
	// same rule as writeUpstreamError. This lane forwards resp.Headers
	// wholesale, so an upstream echoing this header must not survive.
	w.Header().Del(herr.HandledErrorHeader)
	if resp.StatusCode > 0 {
		w.WriteHeader(resp.StatusCode)
	}
	_, _ = w.Write(resp.Body)
}

// setMetaHeaders writes the response metadata headers. Called up to twice per
// non-streaming request — once from the keep-alive before it commits the
// header block, once after dispatch returns — so it Sets rather than Adds and
// the second call refreshes the values instead of appending duplicates.
func setMetaHeaders(w http.ResponseWriter, meta app.DispatchMeta) {
	h := w.Header()
	if meta.GatewayRequestID != "" {
		h.Set("X-LangWatch-Gateway-Request-Id", meta.GatewayRequestID)
	}
	if meta.FallbackCount > 0 {
		h.Set("X-LangWatch-Fallback-Count", strconv.Itoa(meta.FallbackCount))
	}
	if len(meta.BudgetWarnings) > 0 {
		h.Set("X-LangWatch-Budget-Warning", strings.Join(meta.BudgetWarnings, ","))
	}
	if meta.CacheMode != "" {
		h.Set("X-LangWatch-Cache-Mode", meta.CacheMode)
	}
	if len(meta.ParamsDropped) > 0 {
		h.Set("X-LangWatch-Params-Dropped", strings.Join(meta.ParamsDropped, ","))
	}
	if meta.CustomerTraceparent != "" {
		h.Set("Traceparent", meta.CustomerTraceparent)
		// The stored trace is the customer one; the ops ids set earlier name another.
		if parts := strings.Split(meta.CustomerTraceparent, "-"); len(parts) == 4 {
			h.Set(gatewaytracer.HeaderTraceID, parts[1])
			h.Set(gatewaytracer.HeaderSpanID, parts[2])
		}
	}
	if meta.GuardrailsNotApplied != "" {
		h.Set("X-LangWatch-Guardrails-Not-Applied", meta.GuardrailsNotApplied)
	}
	if meta.RealtimeSessionID != "" {
		h.Set("X-LangWatch-Session-Id", meta.RealtimeSessionID)
	}
	if meta.UnreportedSessions > 0 {
		h.Set("X-LangWatch-Usage-Warning", fmt.Sprintf("realtime_unreported_sessions:%d", meta.UnreportedSessions))
	}
}

// Pre-allocated SSE framing bytes — three w.Write calls instead of one
// fmt.Fprintf avoids allocating a format buffer per chunk.
var (
	sseDataPrefix  = []byte("data: ")
	sseDoubleNL    = []byte("\n\n")
	sseNL          = []byte("\n")
	sseErrorPrefix = []byte("event: error\ndata: ")
	sseDone        = []byte("data: [DONE]\n\n")
	// SSE comment line (RFC 9110 text/event-stream): spec clients ignore
	// lines starting with a colon, while curl -N and log scrapers still see
	// the diagnostic. Strict OpenAI-compatible clients schema-validate every
	// data: payload against chunk | error, so the note must never ride one.
	sseUsageWarnComment = []byte(": provider_did_not_report_usage_on_stream\n\n")
)

// streamErrorFrame builds the data payload for a terminal `event: error`.
// SDK clients (OpenAI Responses, Vercel AI SDK) schema-validate every data
// payload, so the frame must be the documented error-event OBJECT, a bare
// string under an "error" key matches nothing and crashes the client with a
// parse error instead of surfacing the failure.
//
// Provider-origin errors that carried their own event body (UpstreamError
// with Body, e.g. OpenAI's mid-stream {"type":"error","error":{...}}) are
// forwarded verbatim: the gateway is a conduit, not an error rewriter
// (specs/ai-gateway/error-transparency.feature). Everything else gets the
// standard {"type":"error","error":{"type":"provider_error","message":...}}
// object.
//
// A handled error never reaches the frame through err.Error(): herr.E renders
// its whole Meta map and every wrapped reason into that string, so a frame
// built from it carried the engine's internal cause — the one the JSON
// boundary deliberately keeps to the log line — straight to the caller. The
// customer copy the classifier wrote is used instead, so a failure reads the
// same whether it arrives before the stream opens or during it.
func streamErrorFrame(err error) []byte {
	var ue *domain.UpstreamError
	if errors.As(err, &ue) && len(ue.Body) > 0 && sonic.Valid(ue.Body) {
		return ue.Body
	}
	msg := err.Error()
	errType := "provider_error"
	var e herr.E
	if errors.As(err, &e) {
		// Never err.Error() for a handled error: it renders the whole Meta map
		// and every wrapped reason. The code is the floor, the customer copy
		// the classifier wrote is the message when there is one.
		errType = string(e.Code)
		msg = string(e.Code)
		if text, ok := e.Meta["message"].(string); ok && text != "" {
			msg = text
		}
	}
	if ue != nil {
		if ue.Message != "" {
			msg = ue.Message
		}
		// Keep the provider's own error discriminant when the adapter parsed
		// one, so SDK clients that dispatch on error.type still recognize
		// e.g. insufficient_quota without the native event body.
		if ue.ErrorType != "" {
			errType = ue.ErrorType
		} else if ue.ErrorCode != "" {
			errType = ue.ErrorCode
		}
	}
	frame, marshalErr := sonic.Marshal(sseErrorPayload{
		Type:  "error",
		Error: sseErrorDetail{Type: errType, Message: msg},
	})
	if marshalErr != nil {
		return []byte(`{"type":"error","error":{"type":"provider_error","message":"stream failed"}}`)
	}
	return frame
}

type sseErrorPayload struct {
	Type  string         `json:"type"`
	Error sseErrorDetail `json:"error"`
}

type sseErrorDetail struct {
	Type    string `json:"type"`
	Message string `json:"message"`
}

func writeSSE(ctx context.Context, w http.ResponseWriter, iter domain.StreamIterator) {
	eventStream{w: w}.write(ctx, iter)
}

// writeGeminiSSE is writeSSE for /v1beta. A mid-stream failure is a bare
// JSON error line so @google/genai raises ApiError, matching Google's wire.
func writeGeminiSSE(ctx context.Context, w http.ResponseWriter, iter domain.StreamIterator) {
	eventStream{w: w, geminiJSON: true}.write(ctx, iter)
}

type eventStream struct {
	w          http.ResponseWriter
	geminiJSON bool
}

func (s eventStream) write(ctx context.Context, iter domain.StreamIterator) {
	s.w.Header().Set("Content-Type", "text/event-stream")
	s.w.Header().Set("Cache-Control", "no-cache")
	s.w.Header().Set("Connection", "keep-alive")
	s.w.WriteHeader(http.StatusOK)

	flusher, _ := s.w.(http.Flusher)
	raw := streamIsRaw(iter)
	last := byte('\n')

	for iter.Next(ctx) {
		chunk := iter.Chunk()
		writeStreamChunk(s.w, chunk, raw)
		last = lastStreamByte(chunk, raw, last)
		flushSSE(flusher)
	}

	if err := iter.Err(); err != nil {
		writeGeminiLineBoundary(s.w, s.geminiJSON, last)
		writeStreamTerminator(s.w, err, s.geminiJSON)
		flushSSE(flusher)
	}

	writeStreamTrailer(s.w, iter, raw || s.geminiJSON)
	flushSSE(flusher)
	_ = iter.Close()
}

func streamIsRaw(iter domain.StreamIterator) bool {
	rf, ok := iter.(domain.RawFramer)
	return ok && rf.RawFraming()
}

func writeStreamChunk(w http.ResponseWriter, chunk []byte, raw bool) {
	if raw {
		_, _ = w.Write(chunk)
		return
	}
	_, _ = w.Write(sseDataPrefix)
	_, _ = w.Write(chunk)
	_, _ = w.Write(sseDoubleNL)
}

func lastStreamByte(chunk []byte, raw bool, prev byte) byte {
	if !raw {
		return '\n'
	}
	if n := len(chunk); n > 0 {
		return chunk[n-1]
	}
	return prev
}

func writeGeminiLineBoundary(w http.ResponseWriter, geminiJSON bool, last byte) {
	if geminiJSON && last != '\n' {
		_, _ = w.Write(sseNL)
	}
}

func writeStreamTrailer(w http.ResponseWriter, iter domain.StreamIterator, skip bool) {
	if skip {
		return
	}
	if iter.Usage().TotalTokens == 0 {
		_, _ = w.Write(sseUsageWarnComment)
	}
	_, _ = w.Write(sseDone)
}

func flushSSE(flusher http.Flusher) {
	if flusher != nil {
		flusher.Flush()
	}
}

func writeStreamTerminator(w http.ResponseWriter, err error, geminiJSON bool) {
	if geminiJSON {
		_, _ = w.Write(geminiStreamErrorLine(err))
		return
	}
	_, _ = w.Write(sseErrorPrefix)
	_, _ = w.Write(streamErrorFrame(err))
	_, _ = w.Write(sseDoubleNL)
}

type geminiErrorLine struct {
	Error geminiErrorBody `json:"error"`
}

type geminiErrorBody struct {
	Code    int    `json:"code"`
	Message string `json:"message"`
	Status  string `json:"status"`
}

// geminiStreamErrorLine is Google's mid-stream error: a JSON object on its
// own line starting with {"error":, not an SSE event: error frame.
func geminiStreamErrorLine(err error) []byte {
	var ue *domain.UpstreamError
	if errors.As(err, &ue) {
		if line, ok := geminiNativeErrorLine(ue.Body); ok {
			return line
		}
	}
	return synthesizedGeminiErrorLine(err, ue)
}

func synthesizedGeminiErrorLine(err error, ue *domain.UpstreamError) []byte {
	msg := geminiErrorMessage(err)
	code := http.StatusInternalServerError
	if ue != nil {
		if ue.Message != "" {
			msg = ue.Message
		}
		if ue.StatusCode != 0 {
			code = ue.StatusCode
		}
	}
	line, marshalErr := sonic.Marshal(geminiErrorLine{
		Error: geminiErrorBody{Code: code, Message: msg, Status: "UNKNOWN"},
	})
	if marshalErr != nil {
		return []byte(`{"error":{"code":500,"message":"stream failed","status":"UNKNOWN"}}` + "\n")
	}
	return jsonLine(line)
}

func geminiErrorMessage(err error) string {
	msg := err.Error()
	var e herr.E
	if !errors.As(err, &e) {
		return msg
	}
	msg = string(e.Code)
	if text, ok := e.Meta["message"].(string); ok && text != "" {
		return text
	}
	return msg
}

func geminiNativeErrorLine(body []byte) ([]byte, bool) {
	trimmed := bytes.TrimSpace(body)
	if len(trimmed) == 0 {
		return nil, false
	}
	var envelope struct {
		Error json.RawMessage `json:"error"`
	}
	if sonic.Unmarshal(trimmed, &envelope) != nil || len(envelope.Error) == 0 {
		return nil, false
	}
	return compactJSONLine(trimmed), true
}

func compactJSONLine(b []byte) []byte {
	var buf bytes.Buffer
	if err := json.Compact(&buf, b); err != nil {
		return jsonLine(b)
	}
	return jsonLine(buf.Bytes())
}

func jsonLine(b []byte) []byte {
	if len(b) > 0 && b[len(b)-1] == '\n' {
		return b
	}
	out := make([]byte, len(b)+1)
	copy(out, b)
	out[len(b)] = '\n'
	return out
}

// writeError sends a herr directly to the client. For unexpected (non-herr)
// errors it logs the details and returns a generic internal error.
func writeError(logger *zap.Logger, w http.ResponseWriter, ctx context.Context, err error) {
	// Every error response is logged with fault attribution before it is
	// written, so failures are visible in CloudWatch even when the response
	// correctly forwards the provider's error to the client.
	err = abandonedOnClientCancel(ctx, err)
	logWriteError(logger, ctx, err)
	var ue *domain.UpstreamError
	if errors.As(err, &ue) {
		writeUpstreamError(w, ue)
		return
	}
	var e herr.E
	if errors.As(err, &e) {
		answer := domain.Remediate(withFault(e))
		herr.WriteHTTPRecorded(w, answer, logsafe.Handled(answer))
		return
	}
	herr.WriteHTTP(w, domain.Remediate(withFault(herr.New(ctx, domain.ErrInternal, nil))))
}

// abandonedOnClientCancel names a raw context.Canceled for what it is: the
// caller went away. Unnamed, it would be written and logged as an unhandled
// internal error, a platform fault on the line operators page on. A handled
// error or a forwarded provider answer already says what happened and is
// left alone. Both cancels must hold: a handler can raise a Canceled of its
// own while the request is still live, and that one is ours.
func abandonedOnClientCancel(ctx context.Context, err error) error {
	if !errors.Is(err, context.Canceled) || !errors.Is(ctx.Err(), context.Canceled) {
		return err
	}
	var e herr.E
	var ue *domain.UpstreamError
	if errors.As(err, &e) || errors.As(err, &ue) {
		return err
	}
	return herr.New(ctx, domain.ErrRequestAbandoned, herr.M{
		"message": "the caller went away before the request finished",
	}, err)
}

// withFault stamps the error's fault attribution onto the envelope, from the
// one fault table the log line already uses.
//
// Attribution has to travel WITH the error. The gateway authors most of its
// failures rather than forwarding a provider response, so there is no upstream
// status for a client, an agent or a support conversation to infer "whose
// problem is this" from. Doing it here, at the single write choke point, is
// what makes it impossible for a gateway error to reach a client unattributed
// — and keeps faultForCode as the only place the question is answered, rather
// than asking every construction site to remember.
//
// An explicit fault already in meta wins: a construction site that knows
// better than the code-level default (budget.go, classifyRequestBuildError)
// has said so deliberately.
func withFault(e herr.E) herr.E {
	if _, ok := e.Meta["fault"]; ok {
		return e
	}
	meta := make(herr.M, len(e.Meta)+1)
	for k, v := range e.Meta {
		meta[k] = v
	}
	meta["fault"] = string(faultForCode(e.Code))
	e.Meta = meta
	return e
}

// writeUpstreamError forwards a provider's terminal response to the client.
// The provider's native error body is written byte-for-byte when it is JSON
// or came with its own Content-Type, so the client sees the exact upstream
// envelope under the upstream's real status code (not a masked 502) and can
// tell terminal from retryable. A body that is neither moves into the
// minimal envelope's message, since it would otherwise be served as broken
// JSON. When the native body is unavailable, the minimal envelope still preserves the
// error's identity: the provider's own error type/code (insufficient_quota,
// overloaded_error, ...) when the adapter parsed them, and a generic
// provider_error only when nothing better is known. The originating provider
// rides a response header either way, since the verbatim body cannot be
// tampered with to carry it.
func writeUpstreamError(w http.ResponseWriter, ue *domain.UpstreamError) {
	status := ue.StatusCode
	if status <= 0 {
		status = http.StatusBadGateway
	}
	// Forward the upstream's retry-signaling headers (Retry-After,
	// x-should-retry) so the client can honor the provider's backoff and
	// terminal-vs-retryable hint, not just the status code. Passthrough
	// lanes forward the upstream's headers wholesale, including its exact
	// Content-Type (e.g. Google's "application/json; charset=UTF-8"), so
	// only default the Content-Type when the upstream did not provide one.
	for k, v := range ue.Headers {
		w.Header().Set(k, v)
	}
	// A provider must not be able to make its body look LangWatch-authored.
	// herr.WriteHTTP sets this marker only for our handled envelopes.
	w.Header().Del(herr.HandledErrorHeader)
	if ue.Provider != "" {
		w.Header().Set("X-LangWatch-Provider", ue.Provider)
	}
	upstreamContentType := w.Header().Get("Content-Type") != ""
	if !upstreamContentType {
		w.Header().Set("Content-Type", "application/json")
	}
	body, message := ue.Body, ue.Message
	// A body without a Content-Type of its own is served as JSON, so a
	// plain-text body (e.g. "Account balance too low.") goes inside the
	// envelope instead of reaching the client as broken JSON. A message
	// already set on the error wins over the body text: the governance
	// re-message for account exhaustion is set there, and the provider's
	// billing text must not replace it.
	if len(body) > 0 && !upstreamContentType && !gjson.ValidBytes(body) {
		if message == "" {
			message = strings.TrimSpace(string(body))
		}
		body = nil
	}
	w.WriteHeader(status)
	if len(body) > 0 {
		_, _ = w.Write(body)
		return
	}
	errType := ue.ErrorType
	if errType == "" {
		errType = ue.ErrorCode
	}
	if errType == "" {
		errType = "provider_error"
	}
	errCode := ue.ErrorCode
	if errCode == "" {
		errCode = errType
	}
	meta := map[string]any{"status": status}
	if ue.Provider != "" {
		meta["provider"] = ue.Provider
	}
	envelope, _ := sonic.Marshal(map[string]any{
		"error": map[string]any{
			"type":    errType,
			"code":    errCode,
			"message": message,
			"meta":    meta,
		},
	})
	_, _ = w.Write(envelope)
}

// errorsRegisteredOnce guards a write into herr's package-level status map.
// Every NewRouter reaches it, and the test binary builds routers from parallel
// tests, so a plain bool here is a data race the race detector reports.
var errorsRegisteredOnce sync.Once

func registerErrorStatuses() {
	errorsRegisteredOnce.Do(registerErrorStatusesOnce)
}

func registerErrorStatusesOnce() {
	herr.RegisterStatus(domain.ErrInvalidAPIKey, http.StatusUnauthorized)
	herr.RegisterStatus(domain.ErrKeyRevoked, http.StatusForbidden)
	herr.RegisterStatus(domain.ErrKeyDisabled, http.StatusForbidden)
	herr.RegisterStatus(domain.ErrKeyExpired, http.StatusForbidden)
	herr.RegisterStatus(domain.ErrConnectInstanceRequired, http.StatusBadRequest)
	herr.RegisterStatus(domain.ErrConnectLicenseNotRegistered, http.StatusUnauthorized)
	herr.RegisterStatus(domain.ErrConnectLicenseRevoked, http.StatusForbidden)
	herr.RegisterStatus(domain.ErrConnectLicenseExpired, http.StatusForbidden)
	herr.RegisterStatus(domain.ErrConnectWrongInstance, http.StatusForbidden)
	herr.RegisterStatus(domain.ErrConnectCredentialPending, http.StatusServiceUnavailable)
	herr.RegisterStatus(domain.ErrConnectServiceNotEntitled, http.StatusForbidden)
	herr.RegisterStatus(domain.ErrHostedServiceUnavailable, http.StatusServiceUnavailable)
	herr.RegisterStatus(domain.ErrRateLimited, http.StatusTooManyRequests)
	herr.RegisterStatus(domain.ErrBudgetExceeded, http.StatusPaymentRequired)
	herr.RegisterStatus(domain.ErrCreditsRequired, http.StatusPaymentRequired)
	herr.RegisterStatus(domain.ErrCreditsExhausted, http.StatusPaymentRequired)
	herr.RegisterStatus(domain.ErrGuardrailBlocked, http.StatusForbidden)
	herr.RegisterStatus(domain.ErrGuardrailUpstreamUnavailable, http.StatusServiceUnavailable)
	herr.RegisterStatus(domain.ErrPolicyViolation, http.StatusForbidden)
	herr.RegisterStatus(domain.ErrModelNotAllowed, http.StatusBadRequest)
	herr.RegisterStatus(domain.ErrOperationUnsupported, http.StatusBadRequest)
	herr.RegisterStatus(domain.ErrPermissionDenied, http.StatusForbidden)
	herr.RegisterStatus(domain.ErrProjectRequired, http.StatusBadRequest)
	herr.RegisterStatus(domain.ErrProviderNotBound, http.StatusBadRequest)
	herr.RegisterStatus(domain.ErrModelNotRecognized, http.StatusBadRequest)
	herr.RegisterStatus(domain.ErrProviderError, http.StatusBadGateway)
	herr.RegisterStatus(domain.ErrProviderTimeout, http.StatusGatewayTimeout)
	// The three terminal provider-setup failures. 400, like their siblings
	// no_provider_configured and model_provider_not_bound: the request cannot
	// be served until something in the customer's model provider settings
	// changes, and a 5xx here is what made agent clients retry a dead
	// credential ten times before giving up.
	herr.RegisterStatus(domain.ErrProviderCredentialInvalid, http.StatusBadRequest)
	herr.RegisterStatus(domain.ErrProviderConfigInvalid, http.StatusBadRequest)
	// 401: the provider itself refused the credential, and forwarding its own
	// verdict is what error-transparency promises.
	herr.RegisterStatus(domain.ErrProviderCredentialRejected, http.StatusUnauthorized)
	// 502: the provider was never reached. Retryable, unlike the three above.
	herr.RegisterStatus(domain.ErrProviderConnectionFailed, http.StatusBadGateway)
	// 499 is nginx's "client closed request": the caller hung up before a
	// response was written. net/http has no constant for it because it is not
	// an IANA status — it exists to be LOGGED, which is exactly what makes it
	// right here. The alternatives both lie: 504 blames a provider that was
	// answering, and a 2xx credits a request nobody received. Written as a
	// literal because herrgen reads these registrations statically.
	herr.RegisterStatus(domain.ErrRequestAbandoned, 499)
	herr.RegisterStatus(domain.ErrBadRequest, http.StatusBadRequest)
	herr.RegisterStatus(domain.ErrMissingModel, http.StatusBadRequest)
	// Fail-closed attribution: the request is missing a required field
	// (the end-user id) while a per-end-user template is active. A
	// request-shape error like the two around it, so 400 per the house
	// table; unregistered it fell to 500 and read as a platform bug.
	herr.RegisterStatus(domain.ErrEndUserRequired, http.StatusBadRequest)
	herr.RegisterStatus(domain.ErrUnsupportedParameter, http.StatusBadRequest)
	herr.RegisterStatus(domain.ErrPayloadTooLarge, http.StatusRequestEntityTooLarge)
	herr.RegisterStatus(domain.ErrChainExhausted, http.StatusBadGateway)
	// 503, not 500: an open breaker is the gateway declining to hit an
	// upstream that has been failing, a retryable provider-side condition.
	// Unregistered it would default to 500 internal_error, which reads as a
	// gateway bug and hides that the provider is the thing to look at.
	herr.RegisterStatus(domain.ErrCircuitOpen, http.StatusServiceUnavailable)
	herr.RegisterStatus(domain.ErrNotFound, http.StatusNotFound)
	herr.RegisterStatus(domain.ErrInternal, http.StatusInternalServerError)
	herr.RegisterStatus(domain.ErrNoProviderConfigured, http.StatusBadRequest)
	herr.RegisterStatus(domain.ErrCodexSessionExpired, http.StatusUnauthorized)
	// Retryable by contract: the control plane failed us, not the caller.
	// A 5xx keeps client SDKs retrying instead of bubbling a config error.
	herr.RegisterStatus(domain.ErrAuthUpstream, http.StatusServiceUnavailable)
	// 429, like the rate limit above it: the key is at a cap that a call
	// ending will clear, so a client should back off and try again rather
	// than treat the refusal as terminal.
	herr.RegisterStatus(domain.ErrRealtimeSessionLimit, http.StatusTooManyRequests)
	// 503: the control plane could not record the session, which is our
	// fault and passes.
	herr.RegisterStatus(domain.ErrRealtimeRegistryUnavailable, http.StatusServiceUnavailable)
	// 503 with Retry-After: this instance is draining or full, another is not.
	herr.RegisterStatus(domain.ErrVoiceBrokerUnavailable, http.StatusServiceUnavailable)
}

// noStoreMiddleware marks every /a2a answer uncacheable before any handler
// runs, so a refusal the auth middleware writes carries it too.
func noStoreMiddleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		next.ServeHTTP(w, r)
	})
}
