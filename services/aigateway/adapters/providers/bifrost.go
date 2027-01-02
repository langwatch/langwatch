// Package providers wraps bifrost as the provider dispatch engine.
// All AI providers (OpenAI, Anthropic, Azure, Bedrock, Vertex, Gemini)
// are handled by a single bifrost instance. Per-request credentials
// come from context via the Account interface.
package providers

import (
	"bytes"
	"cmp"
	"container/list"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"iter"
	"net/http"
	"net/url"
	"os"
	"path"
	"runtime"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/tidwall/gjson"
	"github.com/tidwall/sjson"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/bytedance/sonic"
	bifrost "github.com/maximhq/bifrost/core"
	bfanthropic "github.com/maximhq/bifrost/core/providers/anthropic"
	bfschemas "github.com/maximhq/bifrost/core/schemas"
	"go.opentelemetry.io/otel/attribute"
	"go.opentelemetry.io/otel/trace"
	"go.uber.org/zap"
	"go.uber.org/zap/zapcore"

	"github.com/langwatch/langwatch/pkg/herr"
	"github.com/langwatch/langwatch/pkg/logsafe"
	"github.com/langwatch/langwatch/pkg/ssrf"
	"github.com/langwatch/langwatch/services/aigateway/adapters/egress"
	"github.com/langwatch/langwatch/services/aigateway/app/pipeline"
	"github.com/langwatch/langwatch/services/aigateway/domain"
)

// BifrostRouter dispatches requests through bifrost.
// Implements app.ProviderRouter.
type BifrostRouter struct {
	bf     *bifrost.Bifrost
	logger *zap.Logger
	// egressProxy carries Bifrost's provider connections (see account).
	egressProxy *egress.ConnectProxy
	// voyageClient is the single HTTP client reused for every direct
	// Voyage request so connection pooling actually works. Building a
	// new http.Client per request would defeat keep-alive and risk
	// port exhaustion under embedding throughput.
	voyageClient   *http.Client
	endpointPolicy customerEndpointPolicy
	// anthropicCompat is the bounded registry of self-hosted Anthropic
	// endpoints behind derived provider keys; dispatch registers into it,
	// eviction tears down the bifrost provider behind the evicted key.
	anthropicCompat *anthropicCompatRegistry
	// discoveryOnce lazily builds the /v1/models discovery client and
	// cache. Lazy rather than constructor-built so a zero-value router
	// (used by tests and by any caller that only needs discovery) works
	// without a live Bifrost instance.
	discoveryOnce   sync.Once
	discoveryHTTP   *http.Client
	discoveryModels *modelsDiscoveryCache
	// hostedCatalogs overrides hostedModelCatalogs (tests only), pointing
	// hosted providers' catalog probes at local servers. nil means the
	// production table; an empty non-nil map disables hosted probes.
	hostedCatalogs map[domain.ProviderID]catalogProbe
	// codexClient streams against OpenAI's codex backend (no overall
	// timeout — turns run for minutes; cancellation rides the context).
	codexClient *http.Client
	// bedrockHTTP carries the calls to a Bedrock VPC endpoint; nil takes the
	// AWS SDK's own client.
	bedrockHTTP aws.HTTPClient
	// codexRefresher is the control-plane road for refreshing a 401'd
	// codex access token. Nil (e.g. in bare tests) degrades to reporting
	// the session as expired instead of retrying.
	codexRefresher  domain.CodexTokenRefresher
	codexBackendURL string
	// langWatchClient forwards calls to another LangWatch gateway for a
	// connected self-hosted install (no overall timeout, same reason as the
	// codex client: a streamed completion runs for minutes).
	langWatchClient *http.Client
	// systemOneClient carries POST /v1/systemone to TypeSafe and Azure. See
	// systemone.go.
	systemOneClient *http.Client
	// realtimeClient makes the one bounded REST call a voice session mint
	// needs. Its own client because the mint must not follow redirects and
	// re-checks every dialed address against the endpoint policy: it carries
	// the customer's provider key in a header Go does not strip across
	// hosts.
	realtimeClient *http.Client
	// elevenLabsClient serves the two ElevenLabs-native audio routes, which
	// Bifrost cannot forward. Its own client for the same reasons as the mint
	// above, with the gateway-wide provider timeout because synthesis and
	// transcription are real work rather than a mint.
	elevenLabsClient *http.Client
	// mistralClient serves the Mistral chat stream lane (mistral_stream.go).
	mistralClient *http.Client
	// mistralBaseURL replaces mistralEUBaseURL for that lane (tests only).
	mistralBaseURL string
	// mistralIdleTimeout ends that lane's stream after a silence this long.
	mistralIdleTimeout time.Duration
	// finishReasonUsageGrace overrides usageGraceAfterFinish in tests.
	finishReasonUsageGrace time.Duration
	// openAIBaseURL overrides OpenAI's host for the direct audio lanes
	// (tests only), the same override the Bifrost account carries.
	openAIBaseURL string
	// ambientAWS is BifrostOptions.AllowAmbientBedrockCredentials.
	ambientAWS bool
	// allowedBedrockRegions is BifrostOptions.BedrockAllowedRegions.
	allowedBedrockRegions []string
	// azureRoutes keeps which route an own Azure address answered on.
	azureRoutes *azureRouteMemory
	// azureEndpoints holds the own Azure addresses behind derived provider keys.
	azureEndpoints *anthropicCompatRegistry
	// privateProxy tunnels calls pinned to a private endpoint (ADR-203);
	// see private_endpoint_bifrost.go. Shared with the account.
	privateProxy *privateEndpointProxy
	// privateClients are the per-binding HTTP clients model discovery uses
	// for a bound base URL.
	privateClients *privateEndpointClients
}

// BifrostOptions configures the bifrost router.
type BifrostOptions struct {
	Logger                        *zap.Logger
	InitialPoolSize               int
	BlockLocalHTTPCalls           bool
	RequireHTTPSCustomerEndpoints bool
	AllowedEndpointHosts          []string
	// CodexRefresher wires the control-plane token refresh for the codex
	// provider (see adapters/providers/codex.go).
	CodexRefresher domain.CodexTokenRefresher
	// CodexBackendURL overrides the codex upstream (CODEX_API_BASE, and tests).
	CodexBackendURL string
	// OpenAIBackendURL overrides OpenAI's upstream (tests only). A credential
	// base_url reroutes to the vLLM chat-compat provider (see mapProvider);
	// this override instead keeps the request on bifrost's native OpenAI
	// provider, so tests can drive the real Responses stream pipeline against
	// a local server.
	OpenAIBackendURL string
	// MistralBackendURL overrides the EU endpoint of bifrost's native Mistral
	// provider (tests only), the same seam as OpenAIBackendURL.
	MistralBackendURL string
	// AllowAmbientBedrockCredentials lets a Bedrock credential with no access key
	// pair sign with this process's own AWS identity (instance role, IRSA, env).
	// Only for an install that serves one organization.
	AllowAmbientBedrockCredentials bool
	// BedrockAllowedRegions bounds the platform's own Bedrock credentials:
	// set, a platform credential in another region, or a model routed outside
	// these regions, is refused before dispatch. Customer credentials are not bound.
	BedrockAllowedRegions []string
	// lookup replaces the system resolver for the endpoint check and the
	// egress proxy alike (tests only).
	lookup ssrf.Lookup
	// privateEndpointSeam is a test-only override for private endpoint
	// bindings (loopback addresses, an extra CA). Zero in production.
	privateEndpointSeam privateEndpointSeam
}

// egressProxyDialTimeout bounds one provider connection through the proxy.
const egressProxyDialTimeout = 30 * time.Second

// NewBifrostRouter creates a provider router backed by bifrost.
func NewBifrostRouter(ctx context.Context, opts BifrostOptions) (*BifrostRouter, error) {
	pool := opts.InitialPoolSize
	if pool <= 0 {
		pool = 1000
	}
	compatEndpoints := newAnthropicCompatRegistry(anthropicCompatMaxEndpoints)
	azureEndpoints := newAnthropicCompatRegistry(azureMaxEndpoints)
	endpointPolicy := newCustomerEndpointPolicy(
		opts.BlockLocalHTTPCalls,
		opts.RequireHTTPSCustomerEndpoints,
		opts.AllowedEndpointHosts,
	)
	if opts.lookup != nil {
		endpointPolicy = endpointPolicy.withLookup(opts.lookup)
	}
	outboundProxy, ignored := egress.OutboundProxyFromEnvironment(opts.Logger)
	if len(ignored) > 0 {
		opts.Logger.Warn("outbound_proxy_ignored", zap.Strings("settings", ignored),
			zap.String("reason", "not an http or https proxy URL"))
	}
	endpointPolicy.egress = endpointPolicy.egress.WithOutboundProxy(outboundProxy)
	egressProxy, err := egress.StartConnectProxy(endpointPolicy.egress.Dialer(egressProxyDialTimeout), opts.Logger)
	if err != nil {
		return nil, fmt.Errorf("egress proxy: %w", err)
	}
	endpointPolicy.allowLoopbackPrivateEndpoints = opts.privateEndpointSeam.allowLoopback
	privateProxy := newPrivateEndpointProxy(compatEndpoints, opts.Logger, opts.privateEndpointSeam.allowLoopback)
	bf, err := bifrost.Init(ctx, bfschemas.BifrostConfig{
		Account: &account{
			anthropicCompat:          compatEndpoints,
			azureEndpoints:           azureEndpoints,
			openAIBaseURL:            opts.OpenAIBackendURL,
			mistralBaseURL:           opts.MistralBackendURL,
			egressProxy:              egressProxy,
			privateProxy:             privateProxy,
			privateEndpointCACertPEM: opts.privateEndpointSeam.caCertPEM,
		},
		InitialPoolSize: pool,
		Logger:          &bifrostLogger{logger: opts.Logger},
	})
	if err != nil {
		egressProxy.Close()
		return nil, fmt.Errorf("bifrost init: %w", err)
	}
	// Assigned after Init because the callback needs the bifrost instance;
	// safe because no dispatch (and therefore no eviction) can run before
	// NewBifrostRouter returns. Teardown runs on its own goroutine:
	// RemoveProvider waits for the evicted provider's in-flight requests
	// (up to the 14m request ceiling), which must not stall the dispatch
	// that triggered the eviction. RemoveProvider errors when the provider
	// was registered but never dispatched to (no pool exists) — nothing to
	// release, so only log it.
	for _, registry := range []*anthropicCompatRegistry{compatEndpoints, azureEndpoints} {
		registry.onEvict = func(key bfschemas.ModelProvider) {
			go registry.releaseEvicted(key, func(evictedKey bfschemas.ModelProvider) {
				if rmErr := bf.RemoveProvider(evictedKey); rmErr != nil {
					opts.Logger.Debug("derived provider teardown skipped",
						zap.String("provider", string(evictedKey)), zap.Error(rmErr))
				}
			})
		}
	}
	codexURL := opts.CodexBackendURL
	if codexURL == "" {
		codexURL = codexBackendDefaultURL
	}
	return &BifrostRouter{
		bf:              bf,
		egressProxy:     egressProxy,
		logger:          opts.Logger,
		voyageClient:    newVoyageClient(endpointPolicy),
		endpointPolicy:  endpointPolicy,
		anthropicCompat: compatEndpoints,
		codexClient:     newCodexClient(endpointPolicy),
		bedrockHTTP:     newBedrockHTTPClient(endpointPolicy),
		codexRefresher:  opts.CodexRefresher,
		codexBackendURL: codexURL,
		langWatchClient: newLangWatchClient(endpointPolicy),
		systemOneClient: newSystemOneClient(endpointPolicy),
		realtimeClient:  newRealtimeClient(endpointPolicy),

		elevenLabsClient:   newHostedProviderClient(endpointPolicy),
		mistralClient:      newMistralStreamClient(endpointPolicy),
		mistralIdleTimeout: ProviderRequestTimeoutSeconds * time.Second,
		mistralBaseURL:     opts.MistralBackendURL,
		openAIBaseURL:      opts.OpenAIBackendURL,
		ambientAWS:         opts.AllowAmbientBedrockCredentials,

		allowedBedrockRegions: opts.BedrockAllowedRegions,
		azureRoutes:           newAzureRouteMemory(),
		azureEndpoints:        azureEndpoints,
		privateProxy:          privateProxy,
		privateClients:        newPrivateEndpointClients(opts.privateEndpointSeam),
	}, nil
}

// newVoyageClient builds the direct Voyage HTTP client. Shares the
// gateway-wide request-timeout ceiling so no dispatch path keeps a shorter
// hidden limit.
func newVoyageClient(policy customerEndpointPolicy) *http.Client {
	return &http.Client{
		Timeout: ProviderRequestTimeoutSeconds * time.Second,
		Transport: &http.Transport{
			DialContext:         policy.operatorEgress().Dialer(30 * time.Second).DialContext,
			TLSHandshakeTimeout: 10 * time.Second,
			IdleConnTimeout:     90 * time.Second,
			ForceAttemptHTTP2:   true,
		},
	}
}

// Close releases the underlying Bifrost connection pool. Safe to call
// once at process shutdown; subsequent dispatches after Close return
// undefined results from Bifrost.
func (r *BifrostRouter) Close() {
	if r == nil || r.bf == nil {
		return
	}
	r.bf.Shutdown()
	r.egressProxy.Close()
	r.privateProxy.close()
}

// endpointRefusedMessage is what a caller reads: neither the host nor the
// setting, which only the server's log names.
const endpointRefusedMessage = "This server does not allow the model provider's address. Ask the server's administrator to allow it."

// logEndpointRefused names what an administrator needs to lift the refusal.
func (r *BifrostRouter) logEndpointRefused(cred domain.Credential, reason string) {
	if r.logger == nil {
		return
	}
	var hosts []string
	for _, endpoint := range credentialEndpointURLs(cred) {
		hosts = append(hosts, urlHost(endpoint))
	}
	r.logger.Warn("customer_endpoint_refused",
		zap.String("provider", string(cred.ProviderID)), zap.String("reason", reason),
		zap.Strings("hosts", hosts), zap.String("allow_with", "ALLOWED_PROXY_HOSTS"))
}

func (r *BifrostRouter) validateCredentialEndpoints(ctx context.Context, cred domain.Credential) error {
	err := validateCredentialEndpoints(ctx, cred, r.endpointPolicy)
	if err == nil && cred.ProviderID == domain.ProviderVertex {
		err = validateVertexCredential(cred)
	}
	if err != nil {
		code := domain.ErrBadRequest
		if isRetryableEndpointResolutionError(err) {
			code = domain.ErrProviderError
		}
		meta := herr.M{"reason": err.Error()}
		if refused := egress.RefusalReason(err); refused != "" {
			meta["message"] = endpointRefusedMessage
			r.logEndpointRefused(cred, refused)
		}
		return herr.NewLight(ctx, code, meta)
	}
	return nil
}

// Dispatch sends a non-streaming request through bifrost.
//
// For /v1/chat/completions (RequestTypeChat) the inbound body is
// OpenAI-shape; we parse it into Bifrost's normalized
// (Input, Params) pair and Bifrost translates to the provider's native
// wire format (Anthropic Messages API, Gemini generateContent, etc.)
// + un-normalizes the response back to OpenAI shape.
//
// For /v1/messages (RequestTypeMessages) the inbound body is already
// provider-native (Anthropic /v1/messages shape). Destinations that speak
// the Anthropic wire format keep Bifrost's raw-forward mode so the bytes
// pass through untouched; every other destination is translated through
// the neutral Responses request (see anthropic_translation.go), because
// forwarding an Anthropic body verbatim hands the provider JSON it
// cannot parse.
func (r *BifrostRouter) Dispatch(ctx context.Context, req *domain.Request, cred domain.Credential) (*domain.Response, error) {
	if isFirstBedrockTry(ctx, cred) {
		return withToolAttachments(ctx, func(ctx context.Context) (*domain.Response, error) { return r.Dispatch(ctx, req, cred) })
	}
	if err := r.validateCredentialEndpoints(ctx, cred); err != nil {
		return nil, err
	}
	// A realtime session mint is a bounded REST call to the vendor's own
	// mint endpoint, not an inference request: no Bifrost translation, no
	// model dispatch, no usage on the answer. It branches before the
	// provider mapping because the route already named the vendor.
	if req.Type == domain.RequestTypeRealtimeSession {
		if err := refuseBoundRealtimeEndpoint(ctx, cred); err != nil {
			return nil, err
		}
		return r.dispatchRealtimeSession(ctx, req, cred)
	}

	// ElevenLabs' own audio paths carry that vendor's wire, which Bifrost's
	// ElevenLabs provider answers with an unsupported-operation error, so the
	// gateway calls the vendor itself. The route pinned the provider, so the
	// credential here is already an ElevenLabs one.
	if elevenLabsNativeRoute(req) {
		if req.Type == domain.RequestTypeTranscription {
			return r.dispatchElevenLabsTranscription(ctx, req, cred)
		}
		iter, err := r.dispatchElevenLabsSpeechStream(ctx, req, cred)
		if err != nil {
			return nil, err
		}
		return drainAudioStream(ctx, iter)
	}

	model := req.Model
	if req.Resolved != nil {
		model = req.Resolved.ModelID
	}
	cred = domain.WithDeploymentSelfMap(cred, model)
	if err := azureNameGap(ctx, cred, azureNamedCall{model, req.Type}); err != nil {
		return nil, err
	}
	req = requestWithResolvedDeployment(req, cred, model)

	// Voyage is not a Bifrost ModelProvider (its enum doesn't include
	// Voyage). The gateway proxies directly to api.voyageai.com — wire
	// format is OpenAI-compatible so no body translation is required.
	// Voyage ships embeddings only; any other request type lands on a
	// clean unsupported-type error.
	if cred.ProviderID == domain.ProviderVoyage {
		return r.dispatchVoyageDirect(ctx, req, model, cred)
	}

	// The LangWatch provider is another LangWatch gateway. Both sides speak
	// the OpenAI-compatible wire, so the body goes over as it arrived and the
	// answer comes back as it came. See langwatch.go.
	if cred.ProviderID == domain.ProviderLangWatch {
		return r.dispatchLangWatch(ctx, langWatchDispatch{req: req, model: model, cred: cred})
	}

	// TypeSafe serves Jev's System One wire only, relayed directly: Bifrost
	// has no provider for it. See systemone.go.
	if cred.ProviderID == domain.ProviderTypeSafe {
		return r.dispatchTypeSafe(ctx, systemOneCall{req: req, model: model, cred: cred})
	}

	// Codex streams upstream always (the backend is SSE-only); the
	// non-streaming path aggregates to the completed Response. See codex.go.
	// The backend speaks the Responses dialect only, so /v1/messages is
	// translated first (anthropic_codex.go): raw-forwarding an Anthropic body
	// would be rejected before it ever left the gateway.
	if cred.ProviderID == domain.ProviderOpenAICodex {
		// The codex backend serves the Responses dialect only, so an image
		// request has no route on this lane and must not reach dispatchCodex,
		// which would send it as a Responses call.
		if err := imageEndpointOnCodex(ctx, req.Type); err != nil {
			return nil, err
		}
		if req.Type == domain.RequestTypeMessages {
			return r.dispatchMessagesTranslatedCodex(ctx, req, model, cred)
		}
		return r.dispatchCodex(ctx, req, model, cred)
	}

	provider := r.mapProviderForDispatch(cred)
	if err := credentialGap(ctx, credentialTarget{cred: cred, provider: provider, model: model, ambientAWS: r.ambientAWS, allowedBedrockRegions: r.allowedBedrockRegions}); err != nil {
		return nil, err
	}

	if req.Type == domain.RequestTypeResponses {
		if responsesNeedTranslation(cred, model) {
			return r.dispatchResponsesTranslated(ctx, translatedResponses{req: req, provider: provider, model: model, cred: cred})
		}
		return r.dispatchNativeResponses(ctx, translatedResponses{req: req, provider: provider, model: model, cred: cred})
	}

	if req.Type == domain.RequestTypeEmbeddings {
		return r.dispatchEmbeddings(ctx, req, provider, model, cred)
	}

	// Microsoft's decision models on Azure speak System One, on a route of the
	// resource Bifrost has no request for. See systemone.go.
	if req.Type == domain.RequestTypeSystemOne && cred.ProviderID == domain.ProviderAzure {
		return r.dispatchAzureSystemOne(ctx, systemOneCall{req: req, model: model, cred: cred})
	}

	if req.Type == domain.RequestTypeDecisions {
		return r.dispatchDecisions(ctx, req, provider, model, cred)
	}

	if req.Type == domain.RequestTypeSpeech {
		return r.dispatchSpeech(ctx, req, provider, model, cred)
	}

	if req.Type == domain.RequestTypeTranscription {
		return r.dispatchTranscription(ctx, req, provider, model, cred)
	}

	if req.Type == domain.RequestTypeImageGeneration {
		return r.dispatchImageGeneration(ctx, req, provider, model, cred)
	}

	if req.Type == domain.RequestTypeImageEdit {
		return r.dispatchImageEdit(ctx, req, provider, model, cred)
	}

	if req.Type == domain.RequestTypePassthrough {
		return r.dispatchPassthrough(ctx, req, provider, model, cred)
	}

	// /v1/messages to a destination that does not speak the Anthropic wire
	// format is translated rather than raw-forwarded. Forwarding verbatim
	// hands the provider a body it cannot parse and surfaces its own
	// "Unknown parameter: 'system'" back to the caller.
	if req.Type == domain.RequestTypeMessages && !isAnthropicWireProvider(provider) {
		return r.dispatchMessagesTranslated(ctx, req, provider, model, cred)
	}
	if req.Type == domain.RequestTypeMessages && forwardsEffort(req.Body, model) {
		return r.dispatchMessagesForwarded(ctx, forwardedMessages{req: req, provider: provider, model: model, cred: cred})
	}

	// Managed-Bedrock with a per-request runtime endpoint (the customer's
	// VPC endpoint) dispatches through the official AWS SDK bedrockruntime
	// client with BaseEndpoint pinned to that VPCE, so the request is
	// SigV4-signed for and sent to that host instead of the public AWS
	// endpoint. Without this, the customer's VPCE-conditioned IAM policy
	// rejects the InvokeModel with a 403. Gated to RequestTypeChat here:
	// /v1/messages took the translated lane above, which runs its own VPCE
	// intercept (anthropic_bedrock_vpce.go); embeddings/responses/passthrough
	// are handled above. OpenAI models on Bedrock take the same lane over the
	// public runtime host (see bedrockConverseEndpoint); any other Bedrock
	// request without a runtime endpoint stays on bifrost.
	if req.Type == domain.RequestTypeChat {
		if endpoint, err := bedrockConverseEndpoint(cred, model, r.endpointPolicy); err != nil {
			return nil, err
		} else if endpoint != "" {
			return r.dispatchBedrockVPCE(ctx, req, provider, model, cred, endpoint)
		}
	}

	bfReq, dispatchCtx, err := buildChatRequest(withCredential(ctx, cred), req, provider, model)
	if err != nil {
		return nil, classifyRequestBuildError(ctx, err)
	}
	asked, err := settleChatSchema(bfReq, bedrockModelID(model, cred))
	if err != nil {
		return nil, classifyRequestBuildError(ctx, err)
	}
	if err := prepareBedrockChat(dispatchCtx, bfReq, cred); err != nil {
		return nil, err
	}
	dropped := append(paramsDroppedFrom(dispatchCtx), mistralDrops(cred, req.Body)...)
	stampParamsDropped(ctx, dropped)

	bfCtx := bfschemas.NewBifrostContext(withCredential(dispatchCtx, cred), time.Time{})
	settleChatThinking(bfCtx, bfReq, bedrockModelID(model, cred))

	bfReq.Provider = r.pinnedProvider(cred, bfReq.Provider)
	if err := (mistralChat{bfCtx: bfCtx, bfReq: bfReq, cred: cred, inbound: req.Body, asked: req.Body}).settle(ctx); err != nil {
		return nil, err
	}
	resp, berr := r.completeChat(bfCtx, bfReq, cred)
	if berr != nil {
		// Raw-forward paths (/v1/messages, OpenAI-compat chat) ask Bifrost
		// to retain the provider's native response bytes on the error —
		// prefer those over the generic 504 provider_timeout mask when
		// present. Clients like claude-code / OpenAI SDK need the real
		// provider error envelope (rate-limit hints, overload signals,
		// billing errors) to surface correctly.
		if answer, ok := r.responseFromBifrostError(berr, bfCtx, req.Type); ok {
			return answer, nil
		}
		return nil, errFromBifrost(ctx, berr, bifrostResponseHeaders(bfCtx))
	}

	asked.liftChat(resp)

	// /v1/messages callers (Anthropic SDK, claude-code, ...) expect the
	// provider's native response shape — not Bifrost's OpenAI-normalized
	// BifrostChatResponse. When the raw-forward branch captured
	// ExtraFields.RawResponse (SendBackRawResponse=true in the context),
	// return those bytes verbatim instead of re-marshaling the normalized
	// struct. OpenAI-compat chat-completions callers keep the normalized
	// shape.
	if req.Type == domain.RequestTypeMessages {
		if rawBody, ok := rawResponseBytes(resp); ok {
			usage := extractUsage(resp)
			// The normalized usage struct has one flat cache-write count, so
			// the write's lifetime is only in the provider's own body. Read it
			// back off the bytes we are about to return, then reconcile: this
			// lane mixes the normalized struct's write total with a split read
			// from the raw bytes, and on Anthropic-native responses the struct
			// reports no writes at all.
			usage.CacheCreation1hTokens = anthropicCacheCreation1h(rawBody)
			usage.WebSearchRequests = webSearchRequestsFromRawJSON(rawBody, webSearchStepsOf(cred.ProviderID))
			usage = usage.ReconcileCacheWrites()
			return &domain.Response{
				Body:       rawBody,
				StatusCode: http.StatusOK,
				Usage:      usage,
			}, nil
		}
	}

	body := publicWireBody(resp)
	// Translated-lane response contract: a 200 must carry at least one
	// choice, and a policy drop must be visible on the envelope. Scoped to
	// the translated lanes: an OpenAI-compatible target can legitimately
	// answer 200 with an empty choices array when its safety system blocks
	// the output, and rewriting that into finish_reason "length" would
	// report a truncation that never happened.
	if _, translated := policyLaneFor(provider); translated {
		body = ensureChoicesPresent(body)
	}
	body = injectParamsDropped(body, dropped)
	return &domain.Response{
		Body:       body,
		StatusCode: http.StatusOK,
		Usage:      extractUsage(resp),
	}, nil
}

// ensureChoicesPresent repairs a 200 whose choices came back null or
// empty. The gemini translator skips candidates whose content has no
// parts (providers/gemini/chat.go, the thinking-exhausted-cap case), so
// a model that spent the whole completion budget on thinking produced an
// HTTP 200 with "choices": null, usage billed, and no signal anywhere: an
// empty success that also breaks strict OpenAI parsers. Synthesizing a
// finish_reason "length" choice with empty content makes the outcome what
// an OpenAI client understands: the cap truncated the answer.
func ensureChoicesPresent(body []byte) []byte {
	choices := gjson.GetBytes(body, "choices")
	if choices.IsArray() && len(choices.Array()) > 0 {
		return body
	}
	out, err := sjson.SetBytes(body, "choices", []map[string]any{{
		"index": 0,
		"message": map[string]any{
			"role":    "assistant",
			"content": "",
		},
		"finish_reason": "length",
	}})
	if err != nil {
		return body
	}
	return out
}

// injectParamsDropped records the parameter-policy drop list on the
// response envelope (extra_fields.params_dropped), alongside the
// X-LangWatch-Params-Dropped header and the span attribute, so a dropped
// parameter is observable from the response body alone.
func injectParamsDropped(body []byte, dropped []string) []byte {
	if len(dropped) == 0 {
		return body
	}
	out, err := sjson.SetBytes(body, "extra_fields.params_dropped", dropped)
	if err != nil {
		return body
	}
	return out
}

// dispatchResponses routes /v1/responses traffic through Bifrost's
// ResponsesRequest endpoint. The body is raw-forwarded — Bifrost's
// provider adapters (currently OpenAI + Azure) decode the native shape
// themselves. No need to normalize through the chat-completions parser.
func (r *BifrostRouter) dispatchResponses(
	ctx context.Context,
	req *domain.Request,
	provider bfschemas.ModelProvider,
	model string,
	cred domain.Credential,
) (*domain.Response, error) {
	bfReq := &bfschemas.BifrostResponsesRequest{
		Provider:       provider,
		Model:          model,
		RawRequestBody: req.Body,
		// Empty-slice (not nil) stub lets us bypass Bifrost's
		// makeResponsesRequest non-nil-Input guard at bifrost.go:778.
		// On the raw-forward path the provider adapter reads
		// req.RawRequestBody directly; Input is not consulted.
		Input: []bfschemas.ResponsesMessage{},
	}
	bfCtx := bfschemas.NewBifrostContext(rawForwardCtx(withCredential(ctx, cred)), time.Time{})

	bfReq.Provider = r.pinnedProvider(cred, bfReq.Provider)
	resp, berr := r.bf.ResponsesRequest(bfCtx, bfReq)
	if berr != nil {
		if answer, ok := r.responseFromBifrostError(berr, bfCtx, req.Type); ok {
			return answer, nil
		}
		return nil, errFromBifrost(ctx, berr, bifrostResponseHeaders(bfCtx))
	}

	// Prefer the provider's native response bytes so /v1/responses
	// clients (codex, OpenAI Responses SDK, ...) see the exact wire
	// frames the provider emitted. Falls back to the normalized
	// BifrostResponsesResponse marshal if RawResponse is absent.
	if rawBody, ok := rawResponseBytesResp(resp); ok {
		return &domain.Response{
			Body:       rawBody,
			StatusCode: http.StatusOK,
			Usage:      extractResponsesUsage(resp, webSearchStepsOf(cred.ProviderID)),
		}, nil
	}

	body := publicWireBody(resp)
	return &domain.Response{
		Body:       body,
		StatusCode: http.StatusOK,
		Usage:      extractResponsesUsage(resp, webSearchStepsOf(cred.ProviderID)),
	}, nil
}

// dispatchEmbeddings routes /v1/embeddings traffic through Bifrost's
// EmbeddingRequest endpoint. The inbound body is OpenAI-shape
// ({"model": "...", "input": "..."}); we parse it into Bifrost's
// EmbeddingInput one-of (Text / Texts / Embedding / Embeddings) and
// Bifrost translates to the provider's native wire format for
// OpenAI / Gemini / Cohere etc.
//
// Anthropic ships no embeddings API; if a caller routes embeddings to
// an Anthropic credential we let Bifrost surface the provider's reject
// directly (no special-casing here keeps the error surface honest).
func (r *BifrostRouter) dispatchEmbeddings(
	ctx context.Context,
	req *domain.Request,
	provider bfschemas.ModelProvider,
	model string,
	cred domain.Credential,
) (*domain.Response, error) {
	bfReq, err := buildEmbeddingRequest(req, provider, model)
	if err != nil {
		return nil, herr.New(ctx, domain.ErrBadRequest, herr.M{"reason": err.Error()})
	}
	bfCtx := bfschemas.NewBifrostContext(withCredential(ctx, cred), time.Time{})

	bfReq.Provider = r.pinnedProvider(cred, bfReq.Provider)
	call := azureDispatch{ctx: bfCtx, cred: cred, op: azureEmbeddingsOp, provider: &bfReq.Provider, model: &bfReq.Model}
	resp, berr := sendAzure(r, call, func() (*bfschemas.BifrostEmbeddingResponse, *bfschemas.BifrostError) {
		return r.bf.EmbeddingRequest(bfCtx, bfReq)
	})
	if berr != nil {
		if answer, ok := r.responseFromBifrostError(berr, bfCtx, req.Type); ok {
			return answer, nil
		}
		return nil, errFromBifrost(ctx, berr, bifrostResponseHeaders(bfCtx))
	}

	body := publicWireBody(resp)
	return &domain.Response{
		Body:       body,
		StatusCode: http.StatusOK,
		Usage:      extractEmbeddingUsage(resp),
	}, nil
}

// dispatchVoyageDirect proxies an embedding request directly to
// api.voyageai.com. Voyage isn't in Bifrost's ModelProvider enum, so
// the gateway bypasses Bifrost for Voyage-credentialed traffic. The
// Voyage wire format is OpenAI-compatible (same `{"input": ..., "model": ...}`
// shape, same `{"data": [{"embedding": [...]}], "usage": {...}}`
// response), so the gateway forwards the body verbatim and surfaces
// the upstream response as-is.
//
// Non-embedding request types fail cleanly here. Voyage ships no
// chat/messages/responses APIs.
func (r *BifrostRouter) dispatchVoyageDirect(
	ctx context.Context,
	req *domain.Request,
	model string,
	cred domain.Credential,
) (*domain.Response, error) {
	if req.Type != domain.RequestTypeEmbeddings {
		return nil, herr.New(ctx, domain.ErrBadRequest, herr.M{
			"reason": fmt.Sprintf("voyage credentials only accept embedding requests; got %s", req.Type),
		})
	}

	// Voyage accepts the OpenAI shape verbatim. If the model id in the
	// resolved cred is provider-prefixed (`voyage/voyage-3.5`), strip
	// the prefix — Voyage's API just wants the bare model name.
	bodyBytes := req.Body
	if model != "" {
		stripped := strings.TrimPrefix(model, "voyage/")
		// Rewrite the model field on the JSON body to the bare name —
		// keeps the gateway in control of which model lands at the
		// provider regardless of what the caller put in the body.
		var err error
		bodyBytes, err = sjson.SetBytes(bodyBytes, "model", stripped)
		if err != nil {
			return nil, herr.New(ctx, domain.ErrBadRequest, herr.M{"reason": fmt.Sprintf("rewrite model on body: %v", err)})
		}
	}

	httpReq, err := http.NewRequestWithContext(
		ctx,
		http.MethodPost,
		"https://api.voyageai.com/v1/embeddings",
		bytes.NewReader(bodyBytes),
	)
	if err != nil {
		return nil, fmt.Errorf("voyage direct request: %w", err)
	}
	httpReq.Header.Set("Authorization", "Bearer "+cred.APIKey)
	httpReq.Header.Set("Content-Type", "application/json")

	resp, err := r.voyageClient.Do(httpReq)
	if err != nil {
		return nil, fmt.Errorf("voyage direct dispatch: %w", err)
	}
	defer resp.Body.Close()
	raw, err := io.ReadAll(resp.Body)
	if err != nil {
		return nil, fmt.Errorf("voyage direct read body: %w", err)
	}

	// Pull usage off the response for the gateway's cost-accounting
	// pipeline. Voyage returns `usage: {total_tokens: N}` (no separate
	// prompt/completion split — embedding endpoints only consume
	// prompt tokens).
	usage := domain.Usage{}
	if resp.StatusCode == http.StatusOK {
		total := int(gjson.GetBytes(raw, "usage.total_tokens").Int())
		usage = domain.Usage{
			PromptTokens:     total,
			CompletionTokens: 0,
			TotalTokens:      total,
		}
	}

	return &domain.Response{
		Body:       raw,
		StatusCode: resp.StatusCode,
		Usage:      usage,
	}, nil
}

// DispatchStream sends a streaming request through bifrost. Routing
// semantics match Dispatch:
//
//   - RequestTypeChat: translate inbound OpenAI-shape body through Bifrost's
//     ChatCompletionStream, emit BifrostChatResponse (OpenAI-compatible)
//     chunks. OpenAI SDK clients decode these as `delta.choices`.
//   - RequestTypeMessages: raw-forward through Bifrost's PassthroughStream
//     so the provider's native SSE frames (`event: content_block_delta`,
//     `event: message_start`, etc.) reach the client unchanged. Anthropic
//     SDK clients (Vercel AI SDK anthropic, opencode) Zod-validate every
//     chunk against the Messages event union and reject any OpenAI-shape
//     `delta.choices` payload with `No matching discriminator on 'type'`.
//   - RequestTypeResponses: dedicated dispatchResponsesStream that emits
//     OpenAI Responses-API SSE frames verbatim.
//   - RequestTypePassthrough: dedicated dispatchPassthroughStream (Gemini
//     /v1beta/...:streamGenerateContent).
func (r *BifrostRouter) DispatchStream(ctx context.Context, req *domain.Request, cred domain.Credential) (domain.StreamIterator, error) {
	if isFirstBedrockTry(ctx, cred) {
		return withToolAttachments(ctx, func(ctx context.Context) (domain.StreamIterator, error) { return r.DispatchStream(ctx, req, cred) })
	}
	if err := r.validateCredentialEndpoints(ctx, cred); err != nil {
		return nil, err
	}
	model := req.Model
	if req.Resolved != nil {
		model = req.Resolved.ModelID
	}
	cred = domain.WithDeploymentSelfMap(cred, model)
	if err := azureNameGap(ctx, cred, azureNamedCall{model, req.Type}); err != nil {
		return nil, err
	}
	req = requestWithResolvedDeployment(req, cred, model)

	// The image routes answer with one JSON body, so no credential and no
	// provider lane streams them. This sits above every provider-specific
	// branch below, which return before any lane-neutral check further down.
	if req.Type == domain.RequestTypeImageGeneration || req.Type == domain.RequestTypeImageEdit {
		return nil, herr.New(ctx, domain.ErrBadRequest, herr.M{
			"message": "streaming image generation is not supported",
		})
	}

	// ElevenLabs' own synthesis paths, relayed from the vendor as they arrive.
	if elevenLabsNativeRoute(req) {
		if req.Type != domain.RequestTypeSpeech {
			return nil, herr.New(ctx, domain.ErrBadRequest, herr.M{
				"message": "this ElevenLabs route does not stream",
			})
		}
		return r.dispatchElevenLabsSpeechStream(ctx, req, cred)
	}

	// The OpenAI-wire audio routes. See audio_dispatch.go. An Azure credential
	// with no key is reported as such here, as on every other streamed route.
	if (req.Type == domain.RequestTypeSpeech || req.Type == domain.RequestTypeTranscription) &&
		cred.ProviderID == domain.ProviderAzure {
		if err := credentialGap(ctx, credentialTarget{cred: cred, provider: r.mapProviderForDispatch(cred), model: model}); err != nil {
			return nil, err
		}
	}
	if req.Type == domain.RequestTypeSpeech {
		return r.dispatchSpeechStream(ctx, audioCall{req: req, model: model, cred: cred})
	}
	if req.Type == domain.RequestTypeTranscription {
		return r.dispatchTranscriptionStream(ctx, audioCall{req: req, model: model, cred: cred})
	}

	// Codex bypasses Bifrost entirely: a direct SSE proxy to OpenAI's codex
	// backend with OAuth + one-shot token refresh. See codex.go. Its backend
	// speaks the Responses dialect only, so /v1/messages goes through the
	// translated codex lane (anthropic_codex.go) and comes back as the
	// Anthropic SSE union.
	if cred.ProviderID == domain.ProviderOpenAICodex {
		if req.Type == domain.RequestTypeMessages {
			return r.dispatchMessagesTranslatedCodexStream(ctx, req, model, cred)
		}
		return r.dispatchCodexStream(ctx, req, model, cred)
	}

	// The far LangWatch gateway streams the dialect the caller asked for, so
	// its frames are forwarded as they arrive. See langwatch.go.
	if cred.ProviderID == domain.ProviderLangWatch {
		return r.dispatchLangWatchStream(ctx, langWatchDispatch{req: req, model: model, cred: cred})
	}

	// System One never streams, and a TypeSafe credential serves nothing else.
	if cred.ProviderID == domain.ProviderTypeSafe || req.Type == domain.RequestTypeSystemOne {
		return nil, herr.New(ctx, domain.ErrBadRequest, herr.M{
			"message": "POST /v1/systemone does not stream, and a TypeSafe credential serves no other route",
			"fault":   "customer",
		})
	}

	provider := r.mapProviderForDispatch(cred)
	if err := credentialGap(ctx, credentialTarget{cred: cred, provider: provider, model: model, ambientAWS: r.ambientAWS, allowedBedrockRegions: r.allowedBedrockRegions}); err != nil {
		return nil, err
	}

	if req.Type == domain.RequestTypeResponses {
		if responsesNeedTranslation(cred, model) {
			return r.dispatchResponsesTranslatedStream(ctx, translatedResponses{req: req, provider: provider, model: model, cred: cred})
		}
		return r.dispatchNativeResponsesStream(ctx, translatedResponses{req: req, provider: provider, model: model, cred: cred})
	}

	if req.Type == domain.RequestTypePassthrough {
		return r.dispatchPassthroughStream(ctx, req, provider, model, cred)
	}

	if req.Type == domain.RequestTypeMessages {
		// Anthropic-wire destinations keep the raw-forward passthrough so the
		// provider's own SSE frames reach the client untouched. Everything
		// else is translated: PassthroughStream would POST /v1/messages to a
		// provider that has no such route, and the iterator would then block
		// on a channel yielding neither chunk nor error.
		if isAnthropicWireProvider(provider) {
			return r.dispatchMessagesStream(ctx, req, provider, model, cred)
		}
		return r.dispatchMessagesTranslatedStream(ctx, req, provider, model, cred)
	}

	// Managed-Bedrock with a per-request runtime endpoint streams through the
	// official Bedrock ConverseStream API over the customer's VPC endpoint —
	// same rationale as the non-streaming Dispatch intercept above. Gated to
	// RequestTypeChat because /v1/messages took its own lanes above, each
	// with its own VPCE handling. OpenAI models on Bedrock stream through the
	// same lane over the public runtime host.
	if req.Type == domain.RequestTypeChat {
		if endpoint, err := bedrockConverseEndpoint(cred, model, r.endpointPolicy); err != nil {
			return nil, err
		} else if endpoint != "" {
			return r.dispatchBedrockVPCEStream(ctx, req, provider, model, cred, endpoint)
		}
	}

	if req.Type == domain.RequestTypeChat && isOpenAICompatibleProvider(provider) {
		req.Body = ensureStreamIncludeUsage(req.Body)
	}

	bfReq, dispatchCtx, err := buildChatRequest(withCredential(ctx, cred), req, provider, model)
	if err != nil {
		return nil, classifyRequestBuildError(ctx, err)
	}
	asked, err := settleChatSchema(bfReq, bedrockModelID(model, cred))
	if err != nil {
		return nil, classifyRequestBuildError(ctx, err)
	}
	if err := prepareBedrockChat(dispatchCtx, bfReq, cred); err != nil {
		return nil, err
	}
	dropped := append(paramsDroppedFrom(dispatchCtx), mistralDrops(cred, req.Body)...)
	stampParamsDropped(ctx, dropped)

	bfCtx := bfschemas.NewBifrostContext(withCredential(dispatchCtx, cred), time.Time{})
	settleChatThinking(bfCtx, bfReq, bedrockModelID(model, cred))

	bfReq.Provider = r.pinnedProvider(cred, bfReq.Provider)
	if usesMistralStreamLane(cred, bfReq.Provider) {
		return r.dispatchMistralChatStream(ctx, mistralStreamCall{bfCtx: bfCtx, bfReq: bfReq, cred: cred, dropped: dropped, inbound: req.Body, asked: req.Body})
	}
	if usesFinishReasonStreamLane(bfCtx, cred, bfReq) {
		return r.dispatchFinishReasonStream(ctx, finishReasonCall{bfCtx: bfCtx, cred: cred, bfReq: bfReq, dropped: dropped, asked: asked.chatStream()})
	}
	if err := (mistralChat{bfCtx: bfCtx, bfReq: bfReq, cred: cred, stream: true, inbound: req.Body, asked: req.Body}).settle(ctx); err != nil {
		return nil, err
	}
	ch, berr := r.streamChat(bfCtx, bfReq, cred)
	if berr != nil {
		return nil, openError(ctx, berr, bifrostResponseHeaders(bfCtx))
	}
	if err := emptyStream(ch); err != nil {
		return nil, err
	}

	return &bifrostStreamIterator{ch: ch, paramsDropped: dropped, asked: asked.chatStream()}, nil
}

// classifyRequestBuildError turns a request-build failure (buildChatRequest,
// codexRequestBody) into the right client-facing 400: parameter-policy
// refusals carry the policy's full sentence under unsupported_parameter (the
// code OpenAI itself uses for parameter rejections), everything else is a
// malformed client body.
func classifyRequestBuildError(ctx context.Context, err error) error {
	var refusal *paramRefusalError
	if errors.As(err, &refusal) {
		return herr.New(ctx, domain.ErrUnsupportedParameter, herr.M{"message": refusal.msg, "fault": "customer"})
	}
	// Everything else buildChatRequest can reject is a client-body problem
	// (unparseable JSON, malformed params): classify it as a 400 the same
	// way the embeddings lane does, not an internal error.
	return herr.New(ctx, domain.ErrBadRequest, herr.M{"reason": err.Error()})
}

// recordParamsDropped puts a policy drop list on the response-header seam
// (the dispatch meta accumulator, which setMetaHeaders writes before the
// first byte on either lane) and on the request span. The chat parse path
// wires the same two seams itself inside buildChatRequest; lanes that build
// their own body (codex) call this instead.
func recordParamsDropped(ctx context.Context, dropped []string) {
	if len(dropped) == 0 {
		return
	}
	if meta := pipeline.MetaFromContext(ctx); meta != nil {
		droppedCopy := slices.Clone(dropped)
		meta.Update(func(m *pipeline.Meta) { m.ParamsDropped = droppedCopy })
	}
	stampParamsDropped(ctx, dropped)
}

// stampParamsDropped records the policy drop list on the gateway's
// request span so drops are visible on the trace, not only on the
// response envelope. Parameter names are shape metadata, never content.
func stampParamsDropped(ctx context.Context, dropped []string) {
	if len(dropped) == 0 {
		return
	}
	trace.SpanFromContext(ctx).SetAttributes(
		attribute.StringSlice("langwatch.gateway.params_dropped", dropped))
}

// dispatchMessagesStream raw-forwards a streaming /v1/messages request
// through Bifrost's PassthroughStream so the upstream provider's native
// SSE frames (Anthropic's `event: message_start / content_block_start /
// content_block_delta / message_delta / message_stop`) reach the client
// unchanged. Bifrost's ChatCompletionStream would emit OpenAI-shape
// `delta.choices` chunks instead, which Anthropic SDK clients (Vercel
// AI SDK, opencode) Zod-validate and reject with `No matching
// discriminator on 'type'`.
//
// The non-streaming /v1/messages path achieves the same effect through
// SendBackRawResponse + rawResponseBytes(); Bifrost's stream chunks
// don't expose a comparable raw-bytes hook on each frame, so the fix
// is to route through PassthroughStream instead. The provider's
// PassthroughStream impl (anthropic.go:2700) sets x-api-key +
// anthropic-version and forwards Method/Path/Body/Headers verbatim,
// then streams the raw fasthttp body back chunk-by-chunk — exactly
// what gemini's /v1beta passthrough already does for its native shape.
func (r *BifrostRouter) dispatchMessagesStream(
	ctx context.Context,
	req *domain.Request,
	provider bfschemas.ModelProvider,
	model string,
	cred domain.Credential,
) (domain.StreamIterator, error) {
	bfReq := &bfschemas.BifrostPassthroughRequest{
		Model:  model,
		Method: "POST",
		Path:   "/v1/messages",
		Body:   req.Body,
		SafeHeaders: map[string]string{
			"content-type": "application/json",
			"accept":       "text/event-stream",
		},
	}
	bfCtx := bfschemas.NewBifrostContext(withCredential(ctx, cred), time.Time{})

	ch, berr := r.bf.PassthroughStream(bfCtx, r.pinnedProvider(cred, provider), bfReq)
	if cutRead(berr) {
		return nil, emptyMessagesStream(nil)
	}
	if berr != nil {
		return nil, errFromBifrost(ctx, berr, bifrostResponseHeaders(bfCtx))
	}
	if err := emptyMessagesStream(ch); err != nil {
		return nil, err
	}
	return openPassthroughStream(ctx, &bifrostStreamIterator{
		ch:         ch,
		rawFraming: true,
		parseUsage: parseAnthropicPassthroughUsage,
		judgeRaw:   true,
	})
}

// forwardedMessages is a /v1/messages request whose effort the gateway keeps.
type forwardedMessages struct {
	req      *domain.Request
	provider bfschemas.ModelProvider
	model    string
	cred     domain.Credential
}

// dispatchMessagesForwarded builds the body and beta headers bifrost's raw lane
// would send, puts back the effort it took out, and sends that itself, the way
// the streamed lane does. The answer is the provider's own, as on the raw lane.
func (r *BifrostRouter) dispatchMessagesForwarded(ctx context.Context, call forwardedMessages) (*domain.Response, error) {
	inbound := stripDropTuningParams(call.req.Body)
	bfCtx := bfschemas.NewBifrostContext(rawForwardCtx(withCredential(ctx, call.cred)), time.Time{})
	body, berr := bfanthropic.BuildAnthropicChatRequestBody(bfCtx, &bfschemas.BifrostChatRequest{
		Provider: bfschemas.Anthropic, Model: call.model, RawRequestBody: inbound,
	}, bfanthropic.AnthropicRequestBuildConfig{Provider: bfschemas.Anthropic})
	if berr != nil {
		return nil, errFromBifrost(ctx, berr, nil)
	}
	body, err := sjson.SetRawBytes(body, "output_config.effort", []byte(gjson.GetBytes(inbound, "output_config.effort").Raw))
	if err != nil {
		return nil, classifyRequestBuildError(ctx, err)
	}
	headers := map[string]string{"content-type": "application/json", "accept": "application/json"}
	if betas := bfanthropic.FilterBetaHeadersForProvider(bfanthropic.MergeBetaHeaders(bfCtx, nil), bfschemas.Anthropic); len(betas) > 0 {
		headers[bfanthropic.AnthropicBetaHeader] = strings.Join(betas, ",")
	}
	resp, berr := r.bf.Passthrough(bfCtx, r.pinnedProvider(call.cred, call.provider), &bfschemas.BifrostPassthroughRequest{
		Model: call.model, Method: http.MethodPost, Path: "/v1/messages", Body: body, SafeHeaders: headers,
	})
	if berr != nil {
		return nil, errFromBifrost(ctx, berr, bifrostResponseHeaders(bfCtx))
	}
	out := &domain.Response{
		Body:       resp.Body,
		StatusCode: cmp.Or(resp.StatusCode, http.StatusOK),
		Headers:    forwardableUpstreamHeaders(resp.Headers),
	}
	if out.StatusCode < http.StatusMultipleChoices {
		out.Usage = anthropicStreamedUsage(gjson.GetBytes(resp.Body, "usage"))
		out.Usage.TotalTokens = out.Usage.PromptTokens + out.Usage.CompletionTokens
	}
	return out, nil
}

// maxPassthroughErrorBodyBytes bounds how much of a rejected passthrough
// stream's error body the gateway holds to forward. Provider error bodies are
// a few hundred bytes; anything past the cap is dropped, never buffered.
const maxPassthroughErrorBodyBytes = 64 * 1024

// openPassthroughStream waits for the first chunk, which carries the upstream
// status. Bifrost streams a rejected request's error body as ordinary chunks,
// so an Anthropic 400 (a spent credit balance) reached clients as a 200 event
// stream of bare JSON, which SDKs retried as a stream that ended early. A
// status of 400 or above becomes an UpstreamError, as on the non-stream lane.
func openPassthroughStream(ctx context.Context, it *bifrostStreamIterator) (domain.StreamIterator, error) {
	select {
	case <-ctx.Done():
		return nil, ctx.Err()
	case chunk, ok := <-it.ch:
		if !ok {
			it.done = true
			return it, nil
		}
		first := chunk.BifrostPassthroughResponse
		if chunk.BifrostError != nil || first == nil || first.StatusCode < http.StatusBadRequest {
			it.pending = chunk
			return it, nil
		}
		return nil, rejectedPassthroughStream(it.ch, first)
	}
}

// rejectedPassthroughStream reads the rest of a rejected stream's error body
// (bounded) and returns it as the upstream's own error. The channel is drained
// to its end so Bifrost's sender never blocks on a reader that left.
func rejectedPassthroughStream(ch chan *bfschemas.BifrostStreamChunk, first *bfschemas.BifrostPassthroughResponse) error {
	body := append([]byte(nil), first.Body...)
	for chunk := range ch {
		if next := chunk.BifrostPassthroughResponse; next != nil && len(body) < maxPassthroughErrorBodyBytes {
			body = append(body, next.Body...)
		}
	}
	if len(body) > maxPassthroughErrorBodyBytes {
		body = body[:maxPassthroughErrorBodyBytes]
	}
	return &domain.UpstreamError{
		StatusCode: first.StatusCode,
		Body:       body,
		Message:    gjson.GetBytes(body, "error.message").String(),
		ErrorType:  gjson.GetBytes(body, "error.type").String(),
		ErrorCode:  gjson.GetBytes(body, "error.code").String(),
		Headers:    forwardableUpstreamHeaders(first.Headers),
	}
}

// dispatchResponsesStream is the streaming sibling of dispatchResponses.
// Bifrost emits Responses-API-specific SSE event frames
// (response.created, response.output_item.added, response.output_text.delta,
// response.completed, ...); the gateway forwards each chunk's serialized
// BifrostResponsesResponse verbatim — clients using the OpenAI Responses
// SDK see the shape they expect.
func (r *BifrostRouter) dispatchResponsesStream(
	ctx context.Context,
	req *domain.Request,
	provider bfschemas.ModelProvider,
	model string,
	cred domain.Credential,
) (domain.StreamIterator, error) {
	bfReq := &bfschemas.BifrostResponsesRequest{
		Provider:       provider,
		Model:          model,
		RawRequestBody: req.Body,
		// Empty-slice (not nil) stub lets us bypass Bifrost's
		// makeResponsesRequest non-nil-Input guard at bifrost.go:778.
		// On the raw-forward path the provider adapter reads
		// req.RawRequestBody directly; Input is not consulted.
		Input: []bfschemas.ResponsesMessage{},
	}
	bfCtx := bfschemas.NewBifrostContext(rawForwardCtx(withCredential(ctx, cred)), time.Time{})

	bfReq.Provider = r.pinnedProvider(cred, bfReq.Provider)
	ch, berr := r.bf.ResponsesStreamRequest(bfCtx, bfReq)
	if berr != nil {
		return nil, openError(ctx, berr, bifrostResponseHeaders(bfCtx))
	}
	if err := emptyStream(ch); err != nil {
		return nil, notAPIAnswerError{err}
	}
	return &bifrostStreamIterator{ch: ch, searchSteps: webSearchStepsOf(cred.ProviderID)}, nil
}

// dispatchPassthrough routes /v1beta/models/... (Gemini-native shape,
// consumed by gemini-cli and the @google/genai SDK) through Bifrost's
// Passthrough endpoint. The request body is forwarded verbatim; Bifrost
// only rewrites auth (x-goog-api-key) and base URL. Response is the raw
// upstream body with preserved status + headers, suitable for clients
// that expect Google's native generateContent response shape.
func (r *BifrostRouter) dispatchPassthrough(
	ctx context.Context,
	req *domain.Request,
	provider bfschemas.ModelProvider,
	model string,
	cred domain.Credential,
) (*domain.Response, error) {
	bfReq := passthroughRequest(req, model)
	bfCtx := bfschemas.NewBifrostContext(withCredential(ctx, cred), time.Time{})

	resp, berr := r.bf.Passthrough(bfCtx, r.pinnedProvider(cred, provider), bfReq)
	if berr != nil {
		if answer, ok := r.responseFromBifrostError(berr, bfCtx, req.Type); ok {
			return answer, nil
		}
		return nil, errFromBifrost(ctx, berr, bifrostResponseHeaders(bfCtx))
	}

	status := resp.StatusCode
	if status == 0 {
		status = http.StatusOK
	}
	out := &domain.Response{
		Body:       resp.Body,
		StatusCode: status,
		Headers:    passthroughResponseHeaders(resp.Headers),
	}
	// Cost-enrichment downstream needs prompt/completion token counts on
	// the customer span. Bifrost's Passthrough adapter returns raw bytes
	// without a typed Usage struct, so extract Gemini's `usageMetadata`
	// here. Sibling logic in the stream iterator parses the same shape
	// per-chunk; this branch handles the synchronous :generateContent
	// (non-streaming) response.
	if u, ok := parseGeminiPassthroughUsage(resp.Body); ok {
		out.Usage = u
	}
	return out, nil
}

// dispatchPassthroughStream is the streaming sibling of dispatchPassthrough.
// Bifrost returns chunks whose Body is the raw SSE bytes emitted by the
// upstream (Google's streamGenerateContent already yields proper
// `event:/data:` framing); the iterator emits them unchanged so
// gemini-cli / @google/genai see the exact wire format they expect.
func (r *BifrostRouter) dispatchPassthroughStream(
	ctx context.Context,
	req *domain.Request,
	provider bfschemas.ModelProvider,
	model string,
	cred domain.Credential,
) (domain.StreamIterator, error) {
	bfReq := passthroughRequest(req, model)
	bfCtx := bfschemas.NewBifrostContext(withCredential(ctx, cred), time.Time{})

	ch, berr := r.bf.PassthroughStream(bfCtx, r.pinnedProvider(cred, provider), bfReq)
	if berr != nil {
		return nil, errFromBifrost(ctx, berr, bifrostResponseHeaders(bfCtx))
	}
	if err := emptyStream(ch); err != nil {
		return nil, err
	}
	return openPassthroughStream(ctx, &bifrostStreamIterator{ch: ch, rawFraming: true})
}

// passthroughRequest builds the Bifrost-side passthrough request from
// our domain.Request. Body, method, path, query, and forwarded client
// headers are carried verbatim; model + provider drive key selection.
func passthroughRequest(req *domain.Request, model string) *bfschemas.BifrostPassthroughRequest {
	p := req.Passthrough
	return &bfschemas.BifrostPassthroughRequest{
		Model:       model,
		Method:      p.Method,
		Path:        p.Path,
		RawQuery:    p.RawQuery,
		Body:        req.Body,
		SafeHeaders: p.Headers,
	}
}

// passthroughResponseHeaders returns headers safe to forward to the
// client. Content-Length and Content-Encoding are dropped since the
// body we forward may differ in framing from what the upstream sent.
func passthroughResponseHeaders(in map[string]string) map[string]string {
	if len(in) == 0 {
		return nil
	}
	out := make(map[string]string, len(in))
	for k, v := range in {
		switch {
		case strings.EqualFold(k, "Content-Length"),
			strings.EqualFold(k, "Content-Encoding"),
			// A provider must not be able to echo this header and have it
			// forwarded as if the gateway had authored the response.
			strings.EqualFold(k, herr.HandledErrorHeader):
			continue
		default:
			out[k] = v
		}
	}
	return out
}

// rawForwardCtx enriches a context with both Bifrost flags the
// raw-forward code path needs: UseRawRequestBody sends the inbound
// bytes unchanged to the provider adapter; SendBackRawResponse attaches
// the provider's native response bytes to ExtraFields.RawResponse so
// the gateway can emit them verbatim downstream.
func rawForwardCtx(ctx context.Context) context.Context {
	ctx = context.WithValue(ctx, bfschemas.BifrostContextKeyUseRawRequestBody, true)
	ctx = context.WithValue(ctx, bfschemas.BifrostContextKeySendBackRawResponse, true)
	return ctx
}

// paramsDroppedCtxKey carries the parameter-policy drop list from the
// parse layer to the response path, so the drop can be signaled on the
// response envelope, header, and span.
type paramsDroppedCtxKey struct{}

func withParamsDropped(ctx context.Context, dropped []string) context.Context {
	if len(dropped) == 0 {
		return ctx
	}
	return context.WithValue(ctx, paramsDroppedCtxKey{}, dropped)
}

// paramsDroppedFrom returns the drop list recorded by the parameter
// policy, nil when nothing was dropped.
func paramsDroppedFrom(ctx context.Context) []string {
	dropped, _ := ctx.Value(paramsDroppedCtxKey{}).([]string)
	return dropped
}

// rawResponseBytes extracts the provider's native chat-completion
// response bytes from BifrostResponseExtraFields.RawResponse. Bifrost
// populates this only when BifrostContextKeySendBackRawResponse is set
// on the dispatch context (see rawForwardCtx). Returns (nil, false) if
// the response or raw payload is absent.
func rawResponseBytes(resp *bfschemas.BifrostChatResponse) ([]byte, bool) {
	if resp == nil {
		return nil, false
	}
	return extractRawResponseBytes(resp.ExtraFields.RawResponse)
}

// rawResponseBytesResp is the Responses-API sibling of rawResponseBytes.
func rawResponseBytesResp(resp *bfschemas.BifrostResponsesResponse) ([]byte, bool) {
	if resp == nil {
		return nil, false
	}
	return extractRawResponseBytes(resp.ExtraFields.RawResponse)
}

// extractRawResponseBytes normalises the various concrete types
// Bifrost may stash into ExtraFields.RawResponse (typed `interface{}`)
// into a []byte suitable for writing to the HTTP response.
//
// Bifrost's providers/utils EnrichError stores RawResponse as
// json.RawMessage (a distinct type from []byte in Go's type switch,
// so we must match it explicitly before the generic []byte branch).
func extractRawResponseBytes(raw interface{}) ([]byte, bool) {
	switch v := raw.(type) {
	case nil:
		return nil, false
	case json.RawMessage:
		if len(v) == 0 {
			return nil, false
		}
		return []byte(v), true
	case []byte:
		if len(v) == 0 {
			return nil, false
		}
		return v, true
	case string:
		if v == "" {
			return nil, false
		}
		return []byte(v), true
	default:
		b, err := sonic.Marshal(raw)
		if err != nil || len(b) == 0 {
			return nil, false
		}
		return b, true
	}
}

// rawUpstreamBody is the provider's own response bytes carried on a
// BifrostError, with the HTTP status the gateway forwards them under and the
// usage read from them.
type rawUpstreamBody struct {
	body   []byte
	status int
	usage  domain.Usage
	// parseFailure is set when the provider answered 2xx and Bifrost could
	// not decode the body into its schema. The body is a valid provider
	// answer in that case, and the status is 200.
	parseFailure error
}

// rawResponseFromBifrostError peels the provider's native response bytes
// off a BifrostError. Bifrost attaches them when the dispatch context carries
// BifrostContextKeySendBackRawResponse=true (raw-forward paths). Returns
// ok=false when no body rides on the error.
//
// Three cases decide the status:
//
//   - The provider answered with a non-2xx status: that status and body are
//     forwarded as they are, so clients like claude-code / codex read the
//     provider's own error envelope (rate-limit hints, overload signals,
//     billing errors).
//   - The provider answered 2xx and Bifrost failed to decode the body into
//     its schema (ErrProviderResponseUnmarshal, no status): the body is the
//     provider's complete answer and goes out as HTTP 200, with the usage
//     read back from the raw JSON so the request is still metered. A schema
//     gap in the engine must not turn a good answer into a 502 with zero
//     spend.
//   - Anything else with no status: 502.
func rawResponseFromBifrostError(berr *bfschemas.BifrostError, reqType domain.RequestType, steps webSearchSteps) (rawUpstreamBody, bool) {
	if berr == nil {
		return rawUpstreamBody{}, false
	}
	body, ok := extractRawResponseBytes(berr.ExtraFields.RawResponse)
	if !ok {
		return rawUpstreamBody{}, false
	}
	if status := bfStatus(berr); status > 0 {
		return rawUpstreamBody{body: body, status: status}, true
	}
	if parseFailure, ok := bfSchemaParseFailure(berr); ok {
		body = bytes.TrimPrefix(body, []byte(byteOrderMark))
		return rawUpstreamBody{
			body:         body,
			status:       http.StatusOK,
			usage:        usageFromRawJSON(body, reqType, steps),
			parseFailure: parseFailure,
		}, true
	}
	return rawUpstreamBody{body: body, status: http.StatusBadGateway}, true
}

// bfSchemaParseFailure reports whether a BifrostError is the engine's own
// failure to decode a provider 2xx body (providers/utils HandleProviderResponse
// sets ErrProviderResponseUnmarshal with no status). The returned error is the
// decoder's message, which names the field that did not fit.
func bfSchemaParseFailure(berr *bfschemas.BifrostError) (error, bool) {
	if berr == nil || berr.Error == nil || bfStatus(berr) > 0 {
		return nil, false
	}
	if berr.Error.Message != bfschemas.ErrProviderResponseUnmarshal {
		return nil, false
	}
	if berr.Error.Error != nil {
		return berr.Error.Error, true
	}
	return errors.New(berr.Error.Message), true
}

// responseFromBifrostError turns a BifrostError that carries the provider's
// own body into the response the gateway forwards. ok=false means no body
// rides on the error, and the caller classifies it with errFromBifrost.
func (r *BifrostRouter) responseFromBifrostError(
	berr *bfschemas.BifrostError,
	bfCtx *bfschemas.BifrostContext,
	reqType domain.RequestType,
) (*domain.Response, bool) {
	if bfNotAPIAnswer(berr) && credentialFromContext(bfCtx).ProviderID == domain.ProviderAzure {
		return nil, false
	}
	raw, ok := rawResponseFromBifrostError(berr, reqType, webSearchStepsOf(credentialFromContext(bfCtx).ProviderID))
	if !ok {
		return nil, false
	}
	if raw.parseFailure != nil && r.logger != nil {
		r.logger.Warn("provider 2xx body did not fit the engine schema, forwarded as-is",
			zap.String("provider", string(berr.ExtraFields.RoutingInfo.Provider)),
			zap.String("model", berr.ExtraFields.RoutingInfo.Model),
			zap.Int("prompt_tokens", raw.usage.PromptTokens),
			zap.Int("completion_tokens", raw.usage.CompletionTokens),
			zap.Int("body_length", len(raw.body)),
			zap.String("cause", schemaMismatch(raw.parseFailure)))
	}
	return &domain.Response{
		Body:       raw.body,
		StatusCode: raw.status,
		Usage:      raw.usage,
		Headers:    forwardableUpstreamHeaders(bifrostResponseHeaders(bfCtx)),
	}, true
}

// schemaMismatch names the field that did not fit and never the value, which
// can be the model's answer.
func schemaMismatch(err error) string {
	var mismatch *json.UnmarshalTypeError
	if errors.As(err, &mismatch) && logsafe.Code(mismatch.Field) != "" {
		return "field " + mismatch.Field + " is not a " + mismatch.Type.String()
	}
	return logsafe.Cause(err)
}

// usageFromRawJSON reads the usage block off a provider body the engine could
// not decode. It covers the three OpenAI wire shapes the raw-forward lanes
// carry: Responses (input_tokens / output_tokens), chat completions
// (prompt_tokens / completion_tokens) and images (input_tokens / output_tokens
// with image_tokens and text_tokens details). Image counts are taken out of
// the totals on the same terms extractImageUsage states.
func usageFromRawJSON(body []byte, reqType domain.RequestType, steps webSearchSteps) domain.Usage {
	isImage := reqType == domain.RequestTypeImageGeneration || reqType == domain.RequestTypeImageEdit
	usage := gjson.GetBytes(body, "usage")
	if !usage.IsObject() {
		if isImage {
			return domain.Usage{ImageCount: imageCountFromRawJSON(body)}
		}
		return domain.Usage{WebSearchRequests: webSearchRequestsFromRawJSON(body, steps)}
	}
	if reqType == domain.RequestTypeMessages && gjson.GetBytes(body, "type").String() == "message" {
		u := anthropicStreamedUsage(usage)
		u.TotalTokens = u.PromptTokens + u.CompletionTokens
		return u
	}
	u := openAIUsage(usage)
	u.WebSearchRequests = webSearchRequestsFromRawJSON(body, steps)
	split := domain.ImageTokenSplit{
		InputImage:  int(usage.Get("input_tokens_details.image_tokens").Int()),
		InputText:   int(usage.Get("input_tokens_details.text_tokens").Int()),
		OutputImage: int(usage.Get("output_tokens_details.image_tokens").Int()),
		OutputText:  int(usage.Get("output_tokens_details.text_tokens").Int()),
	}
	if isImage {
		u.ImageCount = imageCountFromRawJSON(body)
		if !usage.Get("output_tokens_details").IsObject() {
			// An image model answers in image tokens. With no breakdown
			// stated, the whole output total is the image side, on the same
			// terms extractImageUsage applies to a decoded response.
			split.OutputImage = u.CompletionTokens
		}
	}
	if split == (domain.ImageTokenSplit{}) {
		return u
	}
	return u.SplitImageTokens(split)
}

// imageCountFromRawJSON counts the images on a provider body the engine could
// not decode. The images ride in the "data" array of the OpenAI images shape,
// which is what extractImageUsage counts on a decoded response.
func imageCountFromRawJSON(body []byte) int {
	data := gjson.GetBytes(body, "data")
	if !data.IsArray() {
		return 0
	}
	return len(data.Array())
}

// webSearchRequestsFromRawJSON counts the server-side web searches a raw
// provider body reports: the count the provider states, else the
// web_search_call items of a Responses answer its provider bills.
func webSearchRequestsFromRawJSON(body []byte, steps webSearchSteps) int {
	if n, ok := statedWebSearches(body); ok {
		return n
	}
	return steps.countRaw(gjson.GetBytes(body, "output"))
}

// openAIUsage reads an OpenAI usage object under the names of either dialect:
// Responses (input_tokens / output_tokens) or chat (prompt_tokens /
// completion_tokens). The input total includes the tokens read from the prompt
// cache and those written to it, and both are reported on their own too.
func openAIUsage(usage gjson.Result) domain.Usage {
	u := domain.Usage{
		PromptTokens:     firstInt(usage, "input_tokens", "prompt_tokens"),
		CompletionTokens: firstInt(usage, "output_tokens", "completion_tokens"),
		TotalTokens:      int(usage.Get("total_tokens").Int()),
		CacheReadTokens: firstInt(usage,
			"input_tokens_details.cached_tokens", "prompt_tokens_details.cached_tokens"),
		CacheCreationTokens: firstInt(usage,
			"input_tokens_details.cache_write_tokens", "prompt_tokens_details.cache_write_tokens"),
		ReasoningTokens: firstInt(usage,
			"output_tokens_details.reasoning_tokens", "completion_tokens_details.reasoning_tokens"),
	}
	if u.TotalTokens == 0 {
		u.TotalTokens = u.PromptTokens + u.CompletionTokens
	}
	return u
}

// firstInt returns the first of the paths that resolves to a number under
// the usage object, zero when none does.
func firstInt(usage gjson.Result, paths ...string) int {
	for _, path := range paths {
		if v := usage.Get(path); v.Exists() && v.Type == gjson.Number {
			return int(v.Int())
		}
	}
	return 0
}

// --- Bifrost Account (multi-tenant credential provider) ---

type credCtxKey struct{}

func withCredential(ctx context.Context, cred domain.Credential) context.Context {
	return withAzureExtraHeaders(context.WithValue(ctx, credCtxKey{}, cred), cred)
}

func credentialFromContext(ctx context.Context) domain.Credential {
	if v, ok := ctx.Value(credCtxKey{}).(domain.Credential); ok {
		return v
	}
	return domain.Credential{}
}

// account implements bfschemas.Account for multi-tenant credential dispatch.
type account struct {
	// anthropicCompat resolves derived anthropic-compat provider keys to
	// their endpoints. Shared with the router, which registers endpoints
	// at dispatch time.
	anthropicCompat *anthropicCompatRegistry
	// azureEndpoints is the same for the own Azure addresses, which have their
	// own bound. Shared with the router.
	azureEndpoints *anthropicCompatRegistry
	// openAIBaseURL redirects bifrost's native OpenAI provider to a local
	// server in tests. Empty in production. See BifrostOptions.OpenAIBackendURL.
	openAIBaseURL string
	// mistralBaseURL replaces mistralEUBaseURL in tests. Empty in production.
	mistralBaseURL string
	// egressProxy carries every provider connection. Bifrost's own dialer
	// resolves the host again and always admits loopback; a proxy dial
	// replaces it, so the egress policy is the only rule (allowlist included).
	egressProxy *egress.ConnectProxy
	// privateProxy is the CONNECT proxy providers pinned to a private
	// endpoint dial through. See private_endpoint_bifrost.go.
	privateProxy *privateEndpointProxy
	// privateEndpointCACertPEM is a test-only extra CA for pinned providers.
	privateEndpointCACertPEM string
}

func (a *account) GetConfiguredProviders() ([]bfschemas.ModelProvider, error) {
	return bfschemas.StandardProviders, nil
}

func (a *account) GetKeysForProvider(ctx context.Context, provider bfschemas.ModelProvider) ([]bfschemas.Key, error) {
	cred := credentialFromContext(ctx)
	if cred.ID == "" {
		return nil, fmt.Errorf("no credential on context for provider %s", provider)
	}
	keyProvider := provider
	if isPrivateEndpointProvider(provider) {
		// A pinned provider takes the key shape of the type it was derived
		// onto (see privateEndpointBaseEndpoint).
		if endpoint, ok := a.anthropicCompat.lookupPinned(string(provider)); ok {
			keyProvider = endpoint.baseType
		}
	}
	key := credentialToBifrostKey(cred, keyProvider)
	return []bfschemas.Key{key}, nil
}

// ProviderRequestTimeoutSeconds is the gateway-wide upstream request timeout,
// applied to every provider. Bifrost's built-in default is 30s, which long
// LLM completions (reasoning models, large generations) regularly exceed —
// in prod that surfaced as `upstream error (status 504): request timed out
// (default is 30 seconds)` on evaluator LLM calls. The gateway's
// longest-running callers are AWS Lambdas hard-capped at 15 minutes, so 14
// minutes is the useful ceiling: long enough for any realistic completion,
// one minute of margin under the caller's cap.
const ProviderRequestTimeoutSeconds = 14 * 60

// noEndpointRegistered starts the error of a derived provider whose endpoint is
// not, or no longer, registered.
const noEndpointRegistered = "no endpoint registered for URL-derived provider"

func (a *account) GetConfigForProvider(provider bfschemas.ModelProvider) (*bfschemas.ProviderConfig, error) {
	cfg := &bfschemas.ProviderConfig{}
	// bifrost v1.5 gates verbatim provider bytes behind SendBackRawRequest/Response
	// (default false); without them it returns only its normalized response and
	// drops the provider's native error/response body. The gateway forwards
	// provider bodies byte-for-byte (rawResponseFromBifrostError, the raw-forward
	// stream paths), so it needs both on for every provider — v1.4 always made the
	// raw bytes available. Per-request BifrostContextKeySendBackRaw* overrides
	// still layer on top of this for the paths that set them.
	cfg.SendBackRawRequest = true
	cfg.SendBackRawResponse = true
	// Every provider is sized explicitly, standard ones included. A zero here
	// is not "no opinion": CheckAndSetDefaults at the bottom of this function
	// replaces it with bifrost's own 1000 workers and 5000-slot queue, and
	// GetConfiguredProviders registers the whole standard list up front, so
	// leaving it zero bought a worker pool per provider whether or not this
	// install ever dispatches to it. See standardProviderConcurrency.
	cfg.ConcurrencyAndBufferSize = bfschemas.ConcurrencyAndBufferSize{
		Concurrency: standardProviderConcurrency,
		BufferSize:  standardProviderBufferSize,
	}
	if isURLDerivedProvider(provider) || isPrivateEndpointProvider(provider) {
		registry := a.anthropicCompat
		if strings.HasPrefix(string(provider), azureOwnPrefix) {
			registry = a.azureEndpoints
		}
		endpoint, ok := registry.lookup(string(provider))
		if !ok {
			return nil, fmt.Errorf("%s %q", noEndpointRegistered, provider)
		}
		cfg.NetworkConfig.BaseURL = endpoint.baseURL
		cfg.CustomProviderConfig = &bfschemas.CustomProviderConfig{
			BaseProviderType: endpoint.baseType,
			IsKeyLess:        endpoint.keyless,
		}
		if endpoint.chatOnly {
			cfg.CustomProviderConfig.AllowedRequests = allRequestsExceptResponses()
		}
		// Every compat endpoint gets its own bifrost worker pool, unlike the
		// OpenAI-compat path where all customer endpoints share the single
		// VLLM provider. Bifrost's defaults (1000 workers, 5000-slot queue)
		// are sized for a hosted provider fronting the whole gateway; taking
		// them per endpoint would let customer configuration multiply the
		// process's goroutine count several times over. A self-hosted server
		// saturates far below this, and a burst past the queue applies
		// backpressure rather than failing: bifrost only drops queued
		// requests under DropExcessRequests, which the gateway leaves off.
		cfg.ConcurrencyAndBufferSize = bfschemas.ConcurrencyAndBufferSize{
			Concurrency: anthropicCompatConcurrency,
			BufferSize:  anthropicCompatBufferSize,
		}
	}
	// Whole-gateway timeout ceiling. StreamIdleTimeoutInSeconds gets the
	// same value: its 60s default is a per-chunk gap limit, and reasoning
	// models can think for minutes before the first token without emitting
	// anything.
	cfg.NetworkConfig.DefaultRequestTimeoutInSeconds = ProviderRequestTimeoutSeconds
	cfg.NetworkConfig.StreamIdleTimeoutInSeconds = ProviderRequestTimeoutSeconds
	if provider == bfschemas.OpenAI && a.openAIBaseURL != "" {
		cfg.NetworkConfig.BaseURL = a.openAIBaseURL
	}
	if provider == bfschemas.Mistral {
		cfg.NetworkConfig.BaseURL = mistralEUBaseURL
		if a.mistralBaseURL != "" {
			cfg.NetworkConfig.BaseURL = a.mistralBaseURL
		}
	}
	cfg.ProxyConfig = a.egressProxyConfig()
	if isPrivateEndpointProvider(provider) {
		// Every connection of a pinned provider goes through the private
		// endpoint proxy, which dials the binding's registered addresses
		// only. The debug outbound proxy below must never replace it.
		proxy, err := a.privateProxy.proxyConfig(string(provider))
		if err != nil {
			return nil, err
		}
		cfg.ProxyConfig = proxy
		if a.privateEndpointCACertPEM != "" {
			ca := envVar(a.privateEndpointCACertPEM)
			cfg.NetworkConfig.CACertPEM = &ca
		}
	} else if proxyURL := outboundDebugProxy(); proxyURL != "" {
		// Debug-only: route outbound provider traffic through an HTTP proxy
		// (e.g. `http://localhost:8888` for mitmproxy). Lets operators
		// capture the exact request Bifrost sends to provider APIs —
		// unblocks outbound-delta diagnosis (headers, body) when a
		// provider-side behavior (e.g. Anthropic cache) fires on direct
		// curl but not through the gateway. Do NOT set in production.
		// bifrost v1.5 typed ProxyConfig.URL as a secret reference.
		proxyURLEnv := envVar(proxyURL)
		cfg.ProxyConfig = &bfschemas.ProxyConfig{
			Type: bfschemas.HTTPProxy,
			URL:  &proxyURLEnv,
		}
	}
	cfg.CheckAndSetDefaults()
	return cfg, nil
}

// outboundDebugProxy is LW_GATEWAY_OUTBOUND_PROXY, the debug-only proxy every
// provider call goes through when set (see GetConfigForProvider). Never set
// in production.
func outboundDebugProxy() string {
	return os.Getenv("LW_GATEWAY_OUTBOUND_PROXY")
}

// egressProxyConfig points Bifrost at the in-process egress proxy; nil (bare
// test accounts) leaves Bifrost's own dialer.
func (a *account) egressProxyConfig() *bfschemas.ProxyConfig {
	if a.egressProxy == nil {
		return nil
	}
	proxyURL, user, password := envVar(a.egressProxy.URL()), envVar(a.egressProxy.Username()), envVar(a.egressProxy.Password())
	return &bfschemas.ProxyConfig{Type: bfschemas.HTTPProxy, URL: &proxyURL, Username: &user, Password: &password}
}

// credentialToBifrostKey converts a domain.Credential into bifrost's Key
// format.
func credentialToBifrostKey(cred domain.Credential, provider bfschemas.ModelProvider) bfschemas.Key {
	k := bfschemas.Key{
		ID:     cred.ID,
		Name:   cred.ID,
		Weight: 1,
		// bifrost v1.5 flipped the empty-whitelist meaning: []=deny-all,
		// ["*"]=allow-all (was allow-all when empty in v1.4). GetKeysForProvider
		// hands bifrost one credential the gateway already selected by its own
		// model-eligibility gating, so this key must serve whatever model was
		// dispatched — an explicit ["*"] restores the v1.4 pass-through.
		Models: bfschemas.WhiteList{"*"},
	}

	switch provider {
	case bfschemas.Azure:
		k.Value = envVar(cred.APIKey)
		// Accept both endpoint names: the control-plane/VK path
		// (config.materialiser.ts / config_wire.go) sends "endpoint", but the
		// /go/proxy path (gatewayproxy.ParseCredentialFromHeaders) carries the
		// customer's Azure endpoint under the litellm-era "api_base" name. Reading
		// only "endpoint" left every Azure scenario/playground call dispatching
		// with an empty endpoint → Bifrost "endpoint not set" (#5760). Mirrors the
		// dual-name tolerance credBaseURL already applies to vLLM.
		endpoint := azureResourceEndpoint(credExtra(cred, "endpoint", "api_base"))
		// bifrost v1.5 moved model->deployment mapping off AzureKeyConfig onto
		// Key.Aliases, resolved uniformly via Aliases.Resolve.
		k.Aliases = keyAliases(cred.DeploymentMap)
		k.AzureKeyConfig = &bfschemas.AzureKeyConfig{
			Endpoint: envVar(endpoint),
		}

	case bfschemas.Bedrock:
		// Two nlpgo routes feed Bedrock creds under different key names: the
		// dispatcheradapter (Studio / workflows) translates to the canonical
		// access_key / secret_key / session_token / region, while the
		// gatewayproxy (/go/proxy) keeps the litellm aws_* names. Accept both
		// so neither route lands here with empty credentials.
		// bifrost v1.5 moved model->deployment mapping onto Key.Aliases (see Azure).
		k.Aliases = keyAliases(cred.DeploymentMap)
		cfg := &bfschemas.BedrockKeyConfig{
			AccessKey: envVar(credExtra(cred, "access_key", "aws_access_key_id")),
			SecretKey: envVar(credExtra(cred, "secret_key", "aws_secret_access_key")),
		}
		if st := credExtra(cred, "session_token", "aws_session_token"); st != "" {
			v := envVar(st)
			cfg.SessionToken = &v
		}
		if region := credExtra(cred, "region", "aws_region_name"); region != "" {
			v := envVar(region)
			cfg.Region = &v
		}
		k.BedrockKeyConfig = cfg

	case bfschemas.Vertex:
		fields := vertexKeyFieldsOf(cred)
		k.VertexKeyConfig = &bfschemas.VertexKeyConfig{
			ProjectID:       envVar(fields.ProjectID),
			ProjectNumber:   envVar(fields.ProjectNumber),
			Region:          envVar(fields.Region),
			AuthCredentials: envVar(fields.AuthCredentials),
		}

	case bfschemas.VLLM:
		// OpenAI-compatible endpoint hosted by the customer (vLLM,
		// LiteLLM proxy, ...). The base URL rides on the key — Bifrost's
		// vLLM provider has no provider-level URL fallback. The API key
		// may legitimately be empty (unauthenticated self-hosted server).
		k.Value = envVar(cred.APIKey)
		url := credBaseURL(cred)
		if url == "" {
			// DeepSeek and Doubleword ride the openai-compat path (no
			// Bifrost-native provider) but are hosted APIs, not customer
			// endpoints: customers configure only an API key, so default
			// the URL.
			url = hostedOpenAICompatBaseURLs[cred.ProviderID]
		}
		k.VLLMKeyConfig = &bfschemas.VLLMKeyConfig{
			URL: envVar(normalizeOpenAICompatBaseURL(url)),
		}

	default:
		// OpenAI, Anthropic, Gemini, etc. — plain API key.
		k.Value = envVar(cred.APIKey)
	}

	return k
}

// envVar carries a credential value as it is. It never goes through
// NewSecretVar, which reads an "env." or "vault." prefix as a reference.
func envVar(v string) bfschemas.SecretVar {
	return bfschemas.SecretVar{Val: v}
}

// keyAliases carries the model to deployment map of a credential.
func keyAliases(deployments map[string]string) bfschemas.KeyAliases {
	aliases := make(bfschemas.KeyAliases, len(deployments))
	for model, deployment := range deployments {
		aliases[model] = bfschemas.AliasConfig{ModelID: deployment}
	}
	return aliases
}

// --- Provider mapping ---

// mapProviderForDispatch maps the credential to its bifrost provider key
// and, for Anthropic credentials with a base-URL override, records the
// endpoint in the bounded registry so GetConfigForProvider can resolve it —
// refreshing LRU recency on every dispatch so actively used endpoints are
// never the ones evicted.
func (r *BifrostRouter) mapProviderForDispatch(cred domain.Credential) bfschemas.ModelProvider {
	provider := mapProvider(cred)
	if isURLDerivedProvider(provider) {
		return r.anthropicCompat.register(cred)
	}
	return provider
}

// responsesProvider picks the bifrost provider for a /v1/responses request.
//
// An OpenAI credential with a base URL maps to the vLLM provider, bifrost's
// chat-completions adapter, which has no Responses route: it posts whatever it
// is handed to /v1/chat/completions. The Responses lane forwards the caller's
// body as it arrived, so that endpoint received a Responses body with no
// "messages" and refused it, for every request and every base URL, the
// default https://api.openai.com/v1 included.
//
// A credential filed under OpenAI names an endpoint that speaks OpenAI's own
// API, so the request goes to that endpoint's /v1/responses through a derived
// provider whose wire format is OpenAI's. Chat completions and every other
// request type keep the vLLM mapping.
func (r *BifrostRouter) responsesProvider(cred domain.Credential, provider bfschemas.ModelProvider) bfschemas.ModelProvider {
	if cred.ProviderID != domain.ProviderOpenAI || provider != bfschemas.VLLM {
		return provider
	}
	endpoint, key := openAIResponsesEndpointForCred(cred)
	return r.anthropicCompat.registerEndpoint(endpoint, key)
}

// credentialGap reports what a credential is missing to make any call at all,
// before a request is built.
//
// Without it the same credential reaches bifrost's key selection, which drops
// a key with no value or no endpoint and answers "no keys found that support
// model". That sentence is also what bifrost says about a key that lists other
// models, so nothing downstream could tell a provider saved without its API
// key from a model the provider does not serve, and the customer was told to
// check their models and deployments.
//
// The rules are bifrost's own (validateKey and CanProviderKeyValueBeEmpty in
// its key selection): a keyless endpoint and the providers that authenticate
// without an API key are left alone.
func credentialGap(ctx context.Context, target credentialTarget) error {
	if err := bedrockResidencyGap(ctx, target); err != nil {
		return err
	}
	problem := credentialProblem(target.cred, target.provider, target.ambientAWS)
	if problem == "" {
		return nil
	}
	meta := herr.M{
		"message":  configProblemMessage(problem, target.model),
		"problem":  string(problem),
		"provider": string(target.cred.ProviderID),
	}
	if target.model != "" {
		meta["model"] = bfClampMetaValue(target.model)
	}
	return herr.New(ctx, domain.ErrProviderConfigInvalid, meta)
}

type credentialTarget struct {
	cred     domain.Credential
	provider bfschemas.ModelProvider
	model    string
	// ambientAWS lets a Bedrock credential with no key pair sign as this process.
	ambientAWS bool
	// allowedBedrockRegions bounds the platform's own Bedrock credentials.
	allowedBedrockRegions []string
}

// credentialProblem names what a credential is missing. A Bedrock credential with
// no key pair is refused unless ambientAWS is set: bifrost would sign it with the
// AWS identity this process runs as. An Azure credential needs its own key, as a
// Bedrock one needs its key pair.
func credentialProblem(cred domain.Credential, provider bfschemas.ModelProvider, ambientAWS bool) domain.ConfigProblem {
	base := provider
	if isURLDerivedProvider(provider) {
		endpoint, _ := compatEndpointForCred(cred)
		if endpoint.keyless {
			return ""
		}
		base = endpoint.baseType
	}
	key := credentialToBifrostKey(cred, provider)
	if endpointRequiredAndMissing(base, key) {
		return domain.ConfigProblemEndpointMissing
	}
	if base == bfschemas.Bedrock && !ambientAWS && !bedrockKeyPairSet(key) {
		return domain.ConfigProblemAPIKeyMissing
	}
	if base == bfschemas.Azure && strings.TrimSpace(key.Value.GetValue()) == "" {
		return domain.ConfigProblemAPIKeyMissing
	}
	if strings.TrimSpace(key.Value.GetValue()) == "" && !bifrost.CanProviderKeyValueBeEmpty(base) {
		return domain.ConfigProblemAPIKeyMissing
	}
	return ""
}

// bedrockKeyPairSet reports whether a Bedrock key carries its own access key pair.
func bedrockKeyPairSet(key bfschemas.Key) bool {
	cfg := key.BedrockKeyConfig
	return cfg != nil &&
		strings.TrimSpace(cfg.AccessKey.GetValue()) != "" &&
		strings.TrimSpace(cfg.SecretKey.GetValue()) != ""
}

// endpointRequiredAndMissing covers the two providers reached at a URL the
// customer supplies, which bifrost's key validation refuses without one.
func endpointRequiredAndMissing(base bfschemas.ModelProvider, key bfschemas.Key) bool {
	if base == bfschemas.Azure {
		return key.AzureKeyConfig == nil || strings.TrimSpace(key.AzureKeyConfig.Endpoint.GetValue()) == ""
	}
	if base == bfschemas.VLLM {
		return key.VLLMKeyConfig == nil || strings.TrimSpace(key.VLLMKeyConfig.URL.GetValue()) == ""
	}
	return false
}

func mapProvider(cred domain.Credential) bfschemas.ModelProvider {
	switch cred.ProviderID {
	case domain.ProviderAzure:
		return bfschemas.Azure
	case domain.ProviderBedrock:
		return bfschemas.Bedrock
	case domain.ProviderVertex:
		// A base-URL override (a local stand-in such as llmsim) leaves the
		// stock Vertex provider, which pins its Google host, for the derived
		// Gemini-type provider that speaks the same publishers path.
		if credBaseURL(cred) != "" && credentialIsAgentPlatform(cred) {
			return geminiCompatProviderKey(cred)
		}
		return bfschemas.Vertex
	case domain.ProviderGemini:
		// A credential carrying a project and region is an Agent Platform
		// key — Gemini's second door. It dispatches through a derived
		// custom provider (base type Gemini) whose base URL names the
		// project and location, because the stock Gemini provider is
		// pinned to generativelanguage.googleapis.com, where such a key
		// is refused by its own restrictions.
		if credentialIsAgentPlatform(cred) || credBaseURL(cred) != "" {
			return geminiCompatProviderKey(cred)
		}
		return bfschemas.Gemini
	case domain.ProviderAnthropic:
		// Anthropic with a base-URL override (self-hosted server speaking
		// the Anthropic Messages API natively — vLLM >= 0.24, Claude-
		// compatible proxies) must not hit api.anthropic.com. Bifrost's
		// Anthropic key has no per-key URL slot, so derive a per-endpoint
		// custom provider (base type Anthropic) whose config carries the
		// URL; bifrost creates it lazily on first dispatch.
		if credBaseURL(cred) != "" {
			return anthropicCompatProviderKey(cred)
		}
		return bfschemas.Anthropic
	case domain.ProviderMistral:
		// The stock provider dials mistralEUBaseURL (GetConfigForProvider).
		// Bifrost refuses Mistral as a custom provider's base type, so a
		// base-URL override takes the OpenAI-compatible vLLM route instead.
		if credBaseURL(cred) != "" {
			return bfschemas.VLLM
		}
		return bfschemas.Mistral
	case domain.ProviderDeepSeek, domain.ProviderDoubleword:
		// DeepSeek and Doubleword are not in Bifrost's ModelProvider enum;
		// their APIs are OpenAI-compatible, so route them through the vLLM
		// adapter. The base URL defaults to the provider's public endpoint
		// in credentialToBifrostKey.
		return bfschemas.VLLM
	case domain.ProviderCustom:
		// Customer-hosted OpenAI-compatible endpoint. Bifrost's vLLM
		// provider is its generic OpenAI-compat adapter with a per-key
		// base URL — exactly the shape a custom provider needs.
		return bfschemas.VLLM
	case domain.ProviderOpenAI:
		// OpenAI with a base-URL override (self-hosted vLLM / LiteLLM
		// arriving via the custom→openai translation in the nlpgo proxy
		// path) must not hit api.openai.com. Bifrost's OpenAI key has no
		// per-key URL slot, so route through the vLLM provider, which
		// speaks the same wire format and carries the URL on the key.
		if credBaseURL(cred) != "" {
			return bfschemas.VLLM
		}
		return bfschemas.OpenAI
	default:
		// Bifrost-native providers whose enum value matches our
		// ProviderID string verbatim (xai, groq, cerebras, ...).
		return bfschemas.ModelProvider(string(cred.ProviderID))
	}
}

// deepseekBaseURL is DeepSeek's public OpenAI-compatible endpoint, used
// when a DeepSeek credential arrives without an explicit base URL.
const deepseekBaseURL = "https://api.deepseek.com"

// doublewordBaseURL is Doubleword's public OpenAI-compatible endpoint, used
// when a Doubleword credential arrives without an explicit base URL.
const doublewordBaseURL = "https://api.doubleword.ai"

// hostedOpenAICompatBaseURLs maps the hosted providers that dispatch through
// the vLLM (openai-compat) adapter to their public endpoint. Each URL is the
// host root: Bifrost's vLLM provider appends "/v1/..." itself.
var hostedOpenAICompatBaseURLs = map[domain.ProviderID]string{
	domain.ProviderDeepSeek:   deepseekBaseURL,
	domain.ProviderDoubleword: doublewordBaseURL,
}

// credBaseURL returns the customer-configured endpoint override for
// OpenAI-compatible credentials. The control-plane wire names it
// "base_url" (config.materialiser.ts), the litellm-era nlpgo paths name
// it "api_base" — accept both.
func credBaseURL(cred domain.Credential) string {
	return credExtra(cred, "base_url", "api_base")
}

// anthropicCompatPrefix namespaces the provider keys derived for Anthropic
// credentials with a base-URL override. The prefix keeps the keys out of
// Bifrost's ModelProvider enum, so each endpoint gets its own lazily-created
// provider instance (base type Anthropic) instead of mutating the shared
// stock Anthropic provider.
const anthropicCompatPrefix = "anthropic-url-"

type anthropicCompatEndpoint struct {
	baseURL string
	// keyless marks credentials without an API key (unauthenticated
	// self-hosted servers). Bifrost's key selection filters out
	// empty-value keys for base provider Anthropic and fails the
	// dispatch; CustomProviderConfig.IsKeyLess skips selection entirely.
	keyless bool
	// baseType is the bifrost provider whose wire format the endpoint
	// speaks: Anthropic for self-hosted Anthropic-compatible servers,
	// Gemini for the Agent Platform door (a Gemini credential carrying a
	// project and location — see geminiAgentPlatformEndpointForCred). The
	// registry that holds these entries is shared by both; only the
	// derivation and the prefix differ.
	baseType bfschemas.ModelProvider
	// pin is the private endpoint binding a "private-url-" provider dials
	// (ADR-203). Nil for every other derived provider.
	pin *domain.PrivateEndpoint
	// chatOnly keeps an OpenAI-type provider derived from the vLLM one on
	// vLLM's routes: Responses calls fall back to chat completions instead
	// of reaching a /v1/responses route the endpoint may not serve.
	chatOnly bool
}

// anthropicCompatMaxEndpoints bounds the endpoint registry. Every distinct
// endpoint behind a derived provider key costs a bifrost worker pool, so the
// bound is what keeps endpoint rotation across tenants from leaking pools for
// the life of the process. Sized well above the number of self-hosted
// Anthropic endpoints a single gateway process realistically serves
// concurrently; an endpoint that rotates out is torn down and transparently
// re-created on its next dispatch.
const anthropicCompatMaxEndpoints = 32

// anthropicCompatConcurrency and anthropicCompatBufferSize size the worker
// pool bifrost creates per compat endpoint. Together with the endpoint bound
// they cap what customer configuration can cost the process: 32 endpoints of
// 128 workers instead of the 32k goroutines bifrost's own per-provider
// defaults would produce.
const (
	anthropicCompatConcurrency = 128
	anthropicCompatBufferSize  = 1024
)

// standardProviderConcurrency and standardProviderBufferSize size the worker
// pool bifrost creates for each entry in bfschemas.StandardProviders.
//
// GetConfiguredProviders returns that whole list, because a virtual key may
// name any provider and bifrost resolves config by provider key alone. Left
// unset, each of the 23 entries took bifrost's own defaults — 1000 workers
// and a 5000-slot queue, sized for a deployment where one provider fronts the
// entire gateway. Paid 23 times over, that was ~21,000 permanently parked
// goroutines per pod in production (99.85% of the process's goroutines), for
// providers most installs never dispatch to. Their only measurable effect was
// making the GC rescan 21,000 stacks on every mark cycle and the profiler
// serialize them every 15 seconds.
//
// 128 is the figure the compat path above already arrived at, for the same
// reason: the pool bounds in-flight upstream requests, and a burst past it
// queues rather than fails — bifrost drops queued requests only under
// DropExcessRequests, which the gateway leaves off. Across the production
// pods that is several hundred concurrent upstream requests per provider,
// far above what the gateway's own request ceiling makes reachable.
const (
	standardProviderConcurrency = 128
	standardProviderBufferSize  = 1024
)

// anthropicCompatRegistry maps derived provider keys to their endpoints.
// Bifrost resolves provider config by provider key alone — GetConfigForProvider
// has no credential context — so dispatch records the endpoint here before
// enqueueing, and config resolution looks it up.
//
// The registry is LRU-bounded: every dispatch refreshes its endpoint's
// recency, and inserting beyond capacity evicts the least-recently-dispatched
// endpoint, firing onEvict so the router can release the bifrost provider
// (worker pool + queue) behind the evicted key. Without eviction, every base
// URL ever dispatched to — including endpoints rotated away in the control
// plane — would retain a live worker pool forever.
type anthropicCompatRegistry struct {
	mu      sync.Mutex
	cap     int
	entries map[string]*list.Element
	order   *list.List // front = most recently dispatched
	// onEvict releases the bifrost provider behind an evicted key. Assigned
	// once in NewBifrostRouter before any dispatch can run; called outside
	// the registry lock.
	onEvict func(key bfschemas.ModelProvider)
	// draining keeps an evicted private endpoint's binding until Bifrost has
	// drained its provider: a request still running there may open a new
	// tunnel, and the proxy authorizes it by key. Counted per eviction.
	draining map[string]*drainingPin
	// leaving counts the teardowns running per key. Bifrost holds a key's lock
	// until its last call ends, so a new call to that endpoint takes another key.
	leaving map[string]int
}

type drainingPin struct {
	endpoint  anthropicCompatEndpoint
	evictions int
}

type anthropicCompatEntry struct {
	key      string
	endpoint anthropicCompatEndpoint
}

func newAnthropicCompatRegistry(capacity int) *anthropicCompatRegistry {
	return &anthropicCompatRegistry{
		cap:      capacity,
		entries:  make(map[string]*list.Element),
		order:    list.New(),
		draining: make(map[string]*drainingPin),
		leaving:  make(map[string]int),
	}
}

// register records the credential's endpoint under its derived provider key,
// refreshes LRU recency, and returns the key. Evicts beyond capacity.
func (reg *anthropicCompatRegistry) register(cred domain.Credential) bfschemas.ModelProvider {
	endpoint, key := compatEndpointForCred(cred)
	return reg.registerEndpoint(endpoint, key)
}

// registerEndpoint is register for an endpoint the caller derived itself. The
// key it returns differs from the given one while that one is torn down.
func (reg *anthropicCompatRegistry) registerEndpoint(endpoint anthropicCompatEndpoint, key bfschemas.ModelProvider) bfschemas.ModelProvider {
	reg.mu.Lock()
	for derived, n := key, 2; reg.leaving[string(key)] > 0; n++ {
		key = bfschemas.ModelProvider(fmt.Sprintf("%s-%d", derived, n))
	}
	if el, ok := reg.entries[string(key)]; ok {
		reg.order.MoveToFront(el)
		reg.mu.Unlock()
		return key
	}
	reg.entries[string(key)] = reg.order.PushFront(anthropicCompatEntry{
		key:      string(key),
		endpoint: endpoint,
	})
	var evicted []string
	for len(reg.entries) > reg.cap {
		back := reg.order.Back()
		entry := back.Value.(anthropicCompatEntry)
		reg.order.Remove(back)
		delete(reg.entries, entry.key)
		evicted = append(evicted, entry.key)
		if entry.endpoint.pin != nil && reg.onEvict != nil {
			d := reg.draining[entry.key]
			if d == nil {
				d = &drainingPin{endpoint: entry.endpoint}
				reg.draining[entry.key] = d
			}
			d.evictions++
		}
	}
	onEvict := reg.onEvict
	reg.mu.Unlock()

	if onEvict != nil {
		for _, k := range evicted {
			onEvict(bfschemas.ModelProvider(k))
		}
	}
	return key
}

// releaseEvicted runs release for an evicted key, unless a dispatch put the
// same endpoint back in the live set between the eviction and this call.
// Releasing then would close the bifrost queue that dispatch is about to
// enqueue on, and bifrost answers those requests with "provider is shutting
// down" instead of routing them; leaving the provider alone costs nothing
// because the next eviction of that key schedules the teardown again.
func (reg *anthropicCompatRegistry) releaseEvicted(key bfschemas.ModelProvider, release func(bfschemas.ModelProvider)) {
	defer reg.drained(string(key))
	if !reg.leave(string(key)) {
		return
	}
	defer reg.left(string(key))
	release(key)
}

// leave starts the teardown of a key that is not in the live set.
func (reg *anthropicCompatRegistry) leave(key string) bool {
	reg.mu.Lock()
	defer reg.mu.Unlock()
	if _, live := reg.entries[key]; live {
		return false
	}
	reg.leaving[key]++
	return true
}

func (reg *anthropicCompatRegistry) left(key string) {
	reg.mu.Lock()
	defer reg.mu.Unlock()
	if reg.leaving[key]--; reg.leaving[key] <= 0 {
		delete(reg.leaving, key)
	}
}

// drained ends one eviction's hold on a private endpoint binding.
func (reg *anthropicCompatRegistry) drained(key string) {
	reg.mu.Lock()
	defer reg.mu.Unlock()
	if d := reg.draining[key]; d != nil {
		if d.evictions--; d.evictions <= 0 {
			delete(reg.draining, key)
		}
	}
}

// lookupPinned is lookup that also finds an evicted private endpoint whose
// provider is still draining. Only the proxy and key selection use it; config
// resolution must not, so no new provider is built for an evicted key. Both
// sets are read under one lock: a key re-registered between two reads
// could otherwise be missed in both.
func (reg *anthropicCompatRegistry) lookupPinned(key string) (anthropicCompatEndpoint, bool) {
	if reg == nil {
		return anthropicCompatEndpoint{}, false
	}
	reg.mu.Lock()
	defer reg.mu.Unlock()
	if el, ok := reg.entries[key]; ok {
		return el.Value.(anthropicCompatEntry).endpoint, true
	}
	if d := reg.draining[key]; d != nil {
		return d.endpoint, true
	}
	return anthropicCompatEndpoint{}, false
}

// lookup resolves a derived provider key to its endpoint. Nil-safe so an
// account without a registry (bare unit-test construction) degrades to
// "not registered" instead of panicking.
func (reg *anthropicCompatRegistry) lookup(key string) (anthropicCompatEndpoint, bool) {
	if reg == nil {
		return anthropicCompatEndpoint{}, false
	}
	reg.mu.Lock()
	defer reg.mu.Unlock()
	el, ok := reg.entries[key]
	if !ok {
		return anthropicCompatEndpoint{}, false
	}
	return el.Value.(anthropicCompatEntry).endpoint, true
}

// anthropicCompatEndpointForCred derives the endpoint identity and provider
// key for an Anthropic credential with a base-URL override. The key is a
// hash of the endpoint identity (URL + keyless-ness), so the same endpoint
// always lands on the same bifrost worker pool, distinct endpoints never
// collide, and rotating the API key value alone does not spawn a new
// provider. Pure derivation — registration happens at dispatch time via
// anthropicCompatRegistry.register.
func anthropicCompatEndpointForCred(cred domain.Credential) (anthropicCompatEndpoint, bfschemas.ModelProvider) {
	endpoint := anthropicCompatEndpoint{
		// Same "/v1"-stripping as the OpenAI-compat path: Bifrost's
		// Anthropic provider appends the full "/v1/messages" path itself.
		baseURL:  normalizeOpenAICompatBaseURL(credBaseURL(cred)),
		keyless:  strings.TrimSpace(cred.APIKey) == "",
		baseType: bfschemas.Anthropic,
	}
	sum := sha256.Sum256([]byte(fmt.Sprintf("%s|keyless=%t", endpoint.baseURL, endpoint.keyless)))
	return endpoint, bfschemas.ModelProvider(anthropicCompatPrefix + hex.EncodeToString(sum[:8]))
}

// anthropicCompatProviderKey derives the provider key for an Anthropic
// credential with a base-URL override.
func anthropicCompatProviderKey(cred domain.Credential) bfschemas.ModelProvider {
	_, key := anthropicCompatEndpointForCred(cred)
	return key
}

// geminiCompatPrefix namespaces derived provider keys for Gemini credentials
// served through the Agent Platform door, the way anthropicCompatPrefix does
// for self-hosted Anthropic endpoints. A distinct prefix keeps the two
// derivations from ever colliding in the shared registry.
const geminiCompatPrefix = "gemini-url-"

// geminiAgentPlatformEndpointForCred derives the endpoint identity and
// provider key for a Gemini credential carrying a project and location — an
// Agent Platform key, Gemini's second door. Bifrost's Gemini provider
// appends "/models/{model}:generateContent" to its base URL and sends the
// key as `x-goog-api-key`, both verified to be exactly what Agent Platform
// serves, so the whole door is a base-URL prefix naming the project and
// location. See specs/model-providers/google-agent-platform.feature.
func geminiAgentPlatformEndpointForCred(cred domain.Credential) (anthropicCompatEndpoint, bfschemas.ModelProvider) {
	endpoint := anthropicCompatEndpoint{
		baseURL: geminiCompatBaseURL(cred),
		// A Vertex credential's key slot holds service-account JSON, never an API key.
		keyless:  cred.ProviderID == domain.ProviderVertex,
		baseType: bfschemas.Gemini,
	}
	sum := sha256.Sum256([]byte(fmt.Sprintf("%s|keyless=%t", endpoint.baseURL, endpoint.keyless)))
	return endpoint, bfschemas.ModelProvider(geminiCompatPrefix + hex.EncodeToString(sum[:8]))
}

// geminiCompatBaseURL is the derived Gemini provider's base: the Agent Platform
// publishers path for a project and location, else the Gemini API root. A
// base-URL override replaces Google's host, as it does for Anthropic.
func geminiCompatBaseURL(cred domain.Credential) string {
	host := strings.TrimRight(credBaseURL(cred), "/")
	if !credentialIsAgentPlatform(cred) {
		if strings.HasSuffix(host, "/v1beta") || strings.HasSuffix(host, "/v1") {
			return host
		}
		return host + "/v1beta"
	}
	if host == "" {
		host = "https://aiplatform.googleapis.com"
	}
	host = strings.TrimSuffix(strings.TrimSuffix(host, "/v1beta"), "/v1")
	return fmt.Sprintf(
		"%s/v1/projects/%s/locations/%s/publishers/google",
		host,
		url.PathEscape(cred.Extra["project_id"]),
		url.PathEscape(cred.Extra["region"]),
	)
}

// geminiCompatProviderKey derives the provider key for a Gemini credential
// with Agent Platform routing fields.
func geminiCompatProviderKey(cred domain.Credential) bfschemas.ModelProvider {
	_, key := geminiAgentPlatformEndpointForCred(cred)
	return key
}

// openAICompatPrefix namespaces the provider keys derived for OpenAI
// credentials with a base-URL override on the Responses lane, the way
// anthropicCompatPrefix does for self-hosted Anthropic endpoints.
const openAICompatPrefix = "openai-url-"

// openAIResponsesEndpointForCred derives the endpoint identity and provider
// key for an OpenAI credential with a base-URL override. Bifrost's OpenAI
// provider appends the full "/v1/responses" path itself, hence the same
// "/v1"-stripping as every other derived endpoint.
func openAIResponsesEndpointForCred(cred domain.Credential) (anthropicCompatEndpoint, bfschemas.ModelProvider) {
	endpoint := anthropicCompatEndpoint{
		baseURL:  normalizeOpenAICompatBaseURL(credBaseURL(cred)),
		keyless:  strings.TrimSpace(cred.APIKey) == "",
		baseType: bfschemas.OpenAI,
	}
	sum := sha256.Sum256([]byte(fmt.Sprintf("%s|keyless=%t", endpoint.baseURL, endpoint.keyless)))
	return endpoint, bfschemas.ModelProvider(openAICompatPrefix + hex.EncodeToString(sum[:8]))
}

// mistralEUBaseURL is Mistral's EU endpoint. Bifrost's Mistral provider
// defaults to the global api.mistral.ai; the gateway sends Mistral traffic to
// the EU endpoint instead so processing stays in the EU.
const mistralEUBaseURL = "https://api.eu.mistral.ai"

// isURLDerivedProvider reports whether a provider key was derived from a
// credential's endpoint rather than taken from bifrost's provider list. Such a
// key resolves its config through the endpoint registry.
func isURLDerivedProvider(provider bfschemas.ModelProvider) bool {
	return strings.HasPrefix(string(provider), anthropicCompatPrefix) ||
		strings.HasPrefix(string(provider), geminiCompatPrefix) ||
		strings.HasPrefix(string(provider), openAICompatPrefix) ||
		strings.HasPrefix(string(provider), azureOwnPrefix)
}

// credentialIsAgentPlatform reports whether a Gemini credential names the
// Agent Platform door: both routing fields present, per the materialiser's
// contract (config.materialiser.ts emits project_id and region together or
// not at all).
func credentialIsAgentPlatform(cred domain.Credential) bool {
	return cred.Extra["project_id"] != "" && cred.Extra["region"] != ""
}

// compatEndpointForCred picks the derivation matching the credential — the
// registry stores both kinds of derived endpoint, and the credential's
// provider says which one this is.
func compatEndpointForCred(cred domain.Credential) (anthropicCompatEndpoint, bfschemas.ModelProvider) {
	if cred.ProviderID == domain.ProviderGemini || cred.ProviderID == domain.ProviderVertex {
		return geminiAgentPlatformEndpointForCred(cred)
	}
	return anthropicCompatEndpointForCred(cred)
}

// normalizeOpenAICompatBaseURL strips a trailing "/v1" (and trailing
// slashes) from a customer-configured base URL. OpenAI-compatible
// endpoints are conventionally configured as "http://host:8000/v1", but
// Bifrost's vLLM provider appends the full "/v1/chat/completions" path
// itself — forwarding the URL verbatim would produce ".../v1/v1/...".
func normalizeOpenAICompatBaseURL(u string) string {
	u = strings.TrimRight(u, "/")
	u = strings.TrimSuffix(u, "/v1")
	return strings.TrimRight(u, "/")
}

// --- Usage extraction ---

func extractUsage(resp *bfschemas.BifrostChatResponse) domain.Usage {
	if resp == nil || resp.Usage == nil {
		return domain.Usage{}
	}
	u := domain.Usage{
		PromptTokens:     resp.Usage.PromptTokens,
		CompletionTokens: resp.Usage.CompletionTokens,
		TotalTokens:      resp.Usage.TotalTokens,
	}
	var split domain.AudioTokenSplit
	if d := resp.Usage.PromptTokensDetails; d != nil {
		u.CacheReadTokens = d.CachedReadTokens
		u.CacheCreationTokens = d.CachedWriteTokens
		if d.CachedWriteTokenDetails != nil {
			u.CacheCreation1hTokens = d.CachedWriteTokenDetails.CachedWriteTokens1h
		}
		split.InputAudio = d.AudioTokens
		split.InputText = d.TextTokens
	}
	if d := resp.Usage.CompletionTokensDetails; d != nil {
		u.ReasoningTokens = d.ReasoningTokens
		if d.NumSearchQueries != nil {
			u.WebSearchRequests = *d.NumSearchQueries
		}
		split.OutputAudio = d.AudioTokens
		split.OutputText = d.TextTokens
	}
	var searches searchTally
	searches.read(rawResponseBytes(resp))
	return searches.settle(u).SplitAudioTokens(split)
}

// extractResponsesUsage maps the Responses-API usage block onto the
// gateway's neutral domain.Usage. The Responses API uses
// input/output/total_tokens (not prompt/completion) — same numeric
// content, different names.
func extractResponsesUsage(resp *bfschemas.BifrostResponsesResponse, steps webSearchSteps) domain.Usage {
	if resp == nil {
		return domain.Usage{}
	}
	var searches searchTally
	searches.read(rawResponseBytesResp(resp))
	if resp.Usage == nil {
		return searches.settle(domain.Usage{WebSearchRequests: steps.count(resp.Output)})
	}
	u := domain.Usage{
		PromptTokens:      resp.Usage.InputTokens,
		CompletionTokens:  resp.Usage.OutputTokens,
		TotalTokens:       resp.Usage.TotalTokens,
		WebSearchRequests: steps.count(resp.Output),
	}
	var split domain.AudioTokenSplit
	if d := resp.Usage.InputTokensDetails; d != nil {
		u.CacheReadTokens = d.CachedReadTokens
		u.CacheCreationTokens = d.CachedWriteTokens
		if d.CachedWriteTokenDetails != nil {
			u.CacheCreation1hTokens = d.CachedWriteTokenDetails.CachedWriteTokens1h
		}
		split.InputAudio = d.AudioTokens
		split.InputText = d.TextTokens
	}
	if d := resp.Usage.OutputTokensDetails; d != nil {
		u.ReasoningTokens = d.ReasoningTokens
		if d.NumSearchQueries != nil {
			// A stated count wins over the items, as in webSearchRequestsFromRawJSON.
			u.WebSearchRequests = *d.NumSearchQueries
		}
		split.OutputAudio = d.AudioTokens
		split.OutputText = d.TextTokens
	}
	return searches.settle(u).ReconcileCacheWrites().SplitAudioTokens(split)
}

// extractEmbeddingUsage maps Bifrost's embedding usage block. Embedding
// endpoints only consume input tokens (no output text), so
// CompletionTokens stays zero and the prompt total goes into both
// PromptTokens and TotalTokens to keep the cost math simple downstream.
func extractEmbeddingUsage(resp *bfschemas.BifrostEmbeddingResponse) domain.Usage {
	if resp == nil || resp.Usage == nil {
		return domain.Usage{}
	}
	return domain.Usage{
		PromptTokens:     resp.Usage.PromptTokens,
		CompletionTokens: 0,
		TotalTokens:      resp.Usage.TotalTokens,
	}
}

// --- Stream iterator ---

type bifrostStreamIterator struct {
	ch      chan *bfschemas.BifrostStreamChunk
	current []byte
	usage   domain.Usage
	err     error
	done    bool
	// rawFraming is set on passthrough streams where each chunk.Body is
	// already formatted SSE bytes from the upstream (Gemini streamGenerateContent
	// yields proper `event:/data:` framing). Router.writeSSE inspects this
	// to skip the default `data: <chunk>\n\n` re-wrap.
	rawFraming bool
	// parseUsage extracts provider-native usage telemetry off raw SSE
	// chunk bytes on the passthrough path. Each provider's stream shape
	// differs (Gemini's `usageMetadata`, Anthropic's `message_start` +
	// `message_delta` events, etc.) so the dispatcher injects the
	// right parser at iterator-construction time. When nil, the
	// iterator skips usage extraction (final Usage() reports zeros).
	parseUsage func([]byte) (domain.Usage, bool)
	// roleSeenByChoice tracks which chat choice indices have emitted their
	// first delta, driving the leading-role repair in ensureLeadingRoleDelta
	// (see chat_stream_role.go). Lazily allocated on the first chat chunk.
	roleSeenByChoice map[int]bool
	// paramsDropped is the parameter-policy drop list for this request;
	// injected into the final usage-bearing chunk so streamed responses
	// carry the same extra_fields.params_dropped signal as sync ones.
	// Never set on raw-framing passthrough streams.
	paramsDropped []string
	// cancel stops a stream the gateway reads itself (mistral_stream.go).
	cancel context.CancelFunc
	// asked reads the answer out of a schema tool the gateway sent itself.
	asked *askedChatStream
	// usageTail carries the unterminated remainder of the previous
	// passthrough chunk. Bifrost's passthrough adapter forwards raw
	// socket reads, not whole SSE events, so a usage-bearing frame can
	// straddle two chunks; the tail is prepended to the next chunk
	// before usage parsing so a split frame still counts. Capped at
	// maxUsageTailBytes so a stream that never closes a frame cannot
	// grow it without bound.
	usageTail []byte
	// pending is a chunk already taken off ch (openPassthroughStream reads
	// the first one for its status), handed out before ch is read again.
	pending *bfschemas.BifrostStreamChunk
	// searchSteps is which web_search_call items of a Responses stream count.
	searchSteps webSearchSteps
	// finished marks that the stream's final event arrived (stream_end.go).
	finished bool
	// judgeRaw has a passthrough stream judged on its final event too. Off for
	// the Gemini-native passthrough, which forwards Google's stream unjudged.
	judgeRaw bool
	// searches is the search count the provider states on the chunks' raw events.
	searches searchTally
}

func (it *bifrostStreamIterator) Next(ctx context.Context) bool {
	for !it.done {
		chunk, open := it.receive(ctx)
		switch {
		case it.done:
			return false
		case !open || (it.judged() && cutRead(chunk.BifrostError)):
			return it.closed(ctx)
		case !it.take(chunk):
			return false
		case !it.judgeRaw || len(it.current) > 0:
			return true
		}
	}
	return false
}

// receive hands out the chunk already taken off ch, else the next one.
func (it *bifrostStreamIterator) receive(ctx context.Context) (*bfschemas.BifrostStreamChunk, bool) {
	if chunk := it.pending; chunk != nil {
		it.pending = nil
		return chunk, true
	}
	select {
	case <-ctx.Done():
		it.err = ctx.Err()
		it.done = true
		it.readHeld()
		return nil, false
	case chunk, ok := <-it.ch:
		return chunk, ok
	}
}

// judged reports a stream whose end is judged: every stream but a raw
// passthrough the gateway forwards unjudged (judgeRaw off).
func (it *bifrostStreamIterator) judged() bool { return !it.rawFraming || it.judgeRaw }

// closed ends the stream when ch closes. A judged raw stream that ended whole
// gives the bytes it still held; one that ended early drops its cut event.
func (it *bifrostStreamIterator) closed(ctx context.Context) bool {
	if it.showHeld(nil) {
		return true
	}
	it.done = true
	held := it.readHeld()
	it.err = endedEarly(ctx, it.finished)
	if it.err != nil || !it.judgeRaw || len(held) == 0 {
		return false
	}
	it.current = held
	return true
}

// readHeld reads usage off the bytes a passthrough stream still holds without
// their blank line, once, whichever way the stream ends, and hands them back.
func (it *bifrostStreamIterator) readHeld() []byte {
	held := it.usageTail
	it.usageTail = nil
	if len(held) > 0 {
		it.readPassthroughFrames(held)
	}
	return held
}

// showHeld gives the words an asked schema tool still held when the stream ends
// on an error, or on none. It keeps the error for the next call.
func (it *bifrostStreamIterator) showHeld(failed *bfschemas.BifrostStreamChunk) bool {
	held := it.asked.cut()
	if held == nil {
		return false
	}
	it.pending = failed
	return it.show(&bfschemas.BifrostStreamChunk{BifrostChatResponse: held})
}

// take makes one received chunk the iterator's current one.
func (it *bifrostStreamIterator) take(chunk *bfschemas.BifrostStreamChunk) bool {
	if chunk.BifrostError != nil && it.showHeld(chunk) {
		return true
	}
	if chunk.BifrostError != nil {
		it.err = upstreamStreamError(chunk.BifrostError)
		it.done = true
		it.readHeld()
		return false
	}
	it.finished = it.finished || chunkEnds(chunk)
	if chunk.BifrostChatResponse != nil {
		it.asked.take(chunk.BifrostChatResponse)
	}
	return it.show(chunk)
}

// show renders a chunk as the current one.
func (it *bifrostStreamIterator) show(chunk *bfschemas.BifrostStreamChunk) bool {
	if chunk.BifrostChatResponse != nil {
		it.ensureLeadingRoleDelta(chunk.BifrostChatResponse)
		data := publicWireBody(chunk.BifrostChatResponse)
		if chunk.BifrostChatResponse.Usage != nil {
			it.usage = extractUsage(chunk.BifrostChatResponse)
			// The usage-bearing final chunk carries the policy drop
			// signal, mirroring extra_fields.params_dropped on sync
			// responses.
			data = injectParamsDropped(data, it.paramsDropped)
		}
		it.current = data
		it.searches.readEvent(chunk.BifrostChatResponse.ExtraFields.RawResponse)
		it.usage = it.searches.settle(it.usage)
	} else if chunk.BifrostResponsesStreamResponse != nil {
		// Responses API stream frames (response.created /
		// response.output_text.delta / response.completed / ...).
		// Marshal verbatim — clients using the OpenAI Responses SDK
		// decode these by `type`. Final usage appears on the
		// response.completed event's nested Response object.
		data := publicWireBody(chunk.BifrostResponsesStreamResponse)
		it.current = data
		//nolint:staticcheck // explicit embedded-field reference matches the parallel branches above for readability.
		if resp := chunk.BifrostResponsesStreamResponse.Response; resp != nil && resp.Usage != nil {
			it.usage = extractResponsesUsage(resp, it.searchSteps)
		} else if resp != nil {
			// A final response with no usage block still lists its searches.
			it.usage.WebSearchRequests = max(it.usage.WebSearchRequests, it.searchSteps.count(resp.Output))
		}
		it.searches.readEvent(chunk.BifrostResponsesStreamResponse.ExtraFields.RawResponse)
		it.usage = it.searches.settle(it.usage)
	} else if chunk.BifrostPassthroughResponse != nil {
		//nolint:staticcheck // explicit embedded-field reference matches the parallel branches above for readability.
		it.takePassthrough(chunk.BifrostPassthroughResponse.Body)
	}
	return true
}

// takePassthrough forwards a passthrough chunk's raw upstream bytes verbatim
// (the writer does not re-wrap them when rawFraming is set) and reads usage
// off them. A chunk boundary is a socket read, not an SSE frame, so a frame is
// parsed once, when a read completes it; closed parses a last unended one.
func (it *bifrostStreamIterator) takePassthrough(body []byte) {
	from := max(len(it.usageTail)-3, 0)
	it.usageTail = append(it.usageTail, body...)
	scan := it.usageTail
	end := passthroughFramesEnd(scan, from)
	it.current = body
	it.finished = it.finished || !it.judgeRaw
	if end < 0 {
		if len(scan) > maxUsageTailBytes {
			// Past the cap the cut frame is given up: forwarded, never parsed.
			it.usageTail = nil
			if it.judgeRaw {
				it.current = scan
				it.finished = it.finished || sseEnds(scan)
			}
		} else if it.judgeRaw {
			it.current = nil
		}
		return
	}
	whole := scan[:end]
	it.usageTail = nil
	if end < len(scan) && len(scan)-end <= maxUsageTailBytes {
		it.usageTail = append([]byte(nil), scan[end:]...)
	}
	if it.judgeRaw {
		// A judged stream forwards whole events only and holds the rest back.
		it.current = whole
		if it.usageTail == nil {
			it.current = scan
		}
	}
	it.readPassthroughFrames(whole)
}

// readPassthroughFrames reads usage, searches and the stream's end off whole
// frames.
func (it *bifrostStreamIterator) readPassthroughFrames(whole []byte) {
	parser := it.parseUsage
	if parser == nil {
		parser = parseGeminiPassthroughUsage
	}
	if it.judgeRaw && !it.finished {
		it.finished = sseEnds(whole)
	}
	if u, ok := parser(whole); ok {
		it.mergePassthroughUsage(u)
	}
	// Searches are counted over the whole events of the stream, never a part.
	for frame := range sseDataFrames(whole) {
		it.searches.read(frame, true)
	}
	it.usage = it.searches.settle(it.usage)
}

// mergePassthroughUsage adds one chunk's counts to the running usage.
func (it *bifrostStreamIterator) mergePassthroughUsage(u domain.Usage) {
	mergeStreamedUsage(&it.usage, u)
}

// mergeStreamedUsage keeps the last non-zero value of each counter: Anthropic
// may state prompt and cache tokens on message_start only. The prompt never
// falls, so a message_delta that leaves its cached tokens out keeps the larger
// count. Gemini states the full usage on every chunk that has it.
func mergeStreamedUsage(total *domain.Usage, u domain.Usage) {
	total.PromptTokens = max(total.PromptTokens, u.PromptTokens)
	keepNonZero(&total.CompletionTokens, u.CompletionTokens)
	keepNonZero(&total.CacheReadTokens, u.CacheReadTokens)
	keepNonZero(&total.CacheCreationTokens, u.CacheCreationTokens)
	keepNonZero(&total.CacheCreation1hTokens, u.CacheCreation1hTokens)
	// A chunk that reports no audio tokens must not clear an earlier count,
	// or a streamed audio turn prices at the text rate.
	keepNonZero(&total.InputAudioTokens, u.InputAudioTokens)
	keepNonZero(&total.OutputAudioTokens, u.OutputAudioTokens)
	keepNonZero(&total.ReasoningTokens, u.ReasoningTokens)
	// Search counts are a running total: the largest wins across reads.
	total.WebSearchRequests = max(total.WebSearchRequests, u.WebSearchRequests)
	// Prefer the parser's total: Gemini's totalTokenCount can exceed
	// prompt+completion (thinking tokens). Anthropic reports none on the wire.
	if u.TotalTokens > 0 {
		total.TotalTokens = u.TotalTokens
	} else if u.PromptTokens > 0 || u.CompletionTokens > 0 {
		// A chunk with no token counts (a search-only frame) leaves the total.
		total.TotalTokens = total.PromptTokens + total.CompletionTokens
	}
	// The two cache-write counters merge independently across
	// chunks, so keep the running usage obeying the rule that the
	// hour-long count is a portion of the total.
	*total = total.ReconcileCacheWrites()
}

func keepNonZero(dst *int, v int) {
	if v > 0 {
		*dst = v
	}
}

// maxUsageTailBytes caps the carry-over buffer between passthrough chunks.
// It fits a grounded Gemini frame with a long answer, so its usage and searches
// still count; a stream that never closes a frame cannot grow the tail without
// bound: past the cap the tail is dropped, losing at worst that frame's usage.
const maxUsageTailBytes = 1024 * 1024

// passthroughFramesEnd returns where the last complete SSE frame in scan ends:
// past its blank-line terminator ("\n\n", or "\r\n\r\n" on CRLF wires),
// looking only at scan[from:], or -1 when no frame ends there.
func passthroughFramesEnd(scan []byte, from int) int {
	end := -1
	if i := bytes.LastIndex(scan[from:], []byte("\n\n")); i >= 0 {
		end = from + i + 2
	}
	if i := bytes.LastIndex(scan[from:], []byte("\r\n\r\n")); i >= 0 && from+i+4 > end {
		end = from + i + 4
	}
	return end
}

// parseGeminiPassthroughUsage reads Gemini's usageMetadata off a whole
// generateContent body or a streamed read of `data: {...}` frames. A read may
// hold several frames: the last usage wins and the searches are counted over
// all of them. ok is false when no frame states either.
func parseGeminiPassthroughUsage(body []byte) (domain.Usage, bool) {
	// A frame starts a line, and no line of a JSON body starts with "data:",
	// so answer text that says "data:" never reads as a frame.
	if !bytes.HasPrefix(bytes.TrimSpace(body), []byte("data:")) && !bytes.Contains(body, []byte("\ndata:")) {
		return geminiFrameUsage(body)
	}
	var usage domain.Usage
	var matched bool
	var searches searchTally
	for frame := range sseDataFrames(body) {
		searches.read(frame, true)
		if u, ok := geminiFrameUsage(frame); ok && u.TotalTokens > 0 {
			usage, matched = u, true
		}
	}
	if n, ok := searches.stated(); ok {
		usage.WebSearchRequests, matched = n, true
	}
	return usage, matched
}

// sseDataFrames yields the payload of each `data:` line of a stream read.
func sseDataFrames(body []byte) iter.Seq[[]byte] {
	return func(yield func([]byte) bool) {
		for line := range bytes.Lines(body) {
			if frame, isData := bytes.CutPrefix(line, []byte("data:")); isData && !yield(frame) {
				return
			}
		}
	}
}

// geminiFrameUsage reads the usage and the search queries of the one JSON
// object a Gemini frame starts with. A grounded frame may carry no usage, and a
// usage-only frame no grounding; ok is false when it states neither.
func geminiFrameUsage(frame []byte) (domain.Usage, bool) {
	scan := frame
	if i := bytes.IndexByte(scan, '{'); i > 0 {
		scan = scan[i:]
	}
	searches, _ := statedWebSearches(scan)
	usage := gjson.GetBytes(scan, "usageMetadata")
	prompt := int(usage.Get("promptTokenCount").Int())
	// Google bills thinking tokens at the output rate and reports them outside
	// candidatesTokenCount, so the completion total carries them.
	thoughts := int(usage.Get("thoughtsTokenCount").Int())
	completion := int(usage.Get("candidatesTokenCount").Int()) + thoughts
	total := int(usage.Get("totalTokenCount").Int())
	if prompt == 0 && completion == 0 && total == 0 {
		return domain.Usage{WebSearchRequests: searches}, searches > 0
	}
	if total == 0 {
		total = prompt + completion
	}
	// Gemini folds cachedContentTokenCount into promptTokenCount, so it rides
	// inside PromptTokens; surfacing it as CacheReadTokens lets the span report
	// the fresh input separately. Gemini bills no distinct cache-write tokens.
	return domain.Usage{
		PromptTokens:     prompt,
		CompletionTokens: completion,
		TotalTokens:      total,
		CacheReadTokens:  int(usage.Get("cachedContentTokenCount").Int()),
		// The reported subset of the completion total, never priced on its own.
		ReasoningTokens:   thoughts,
		WebSearchRequests: searches,
	}, true
}

// anthropicCacheCreation1h reads how many of a response's cache writes bought
// an hour-long entry, from Anthropic's own `usage.cache_creation` breakdown.
// Zero when the field is absent, which is what a request that did not ask for
// the extended TTL looks like, and prices the writes short-lived.
func anthropicCacheCreation1h(body []byte) int {
	if len(body) == 0 {
		return 0
	}
	return int(gjson.GetBytes(body, "usage.cache_creation.ephemeral_1h_input_tokens").Int())
}

// parseAnthropicPassthroughUsage extracts Anthropic's usage block from a
// raw /v1/messages SSE chunk. Anthropic's streaming protocol emits
// usage data twice:
//
//	event: message_start
//	data: {"type":"message_start","message":{"usage":{"input_tokens":N,
//	       "cache_creation_input_tokens":N,"cache_read_input_tokens":N,
//	       "cache_creation":{"ephemeral_5m_input_tokens":N,
//	                         "ephemeral_1h_input_tokens":N},
//	       "output_tokens":1, ...}}}
//
//	event: message_delta
//	data: {"type":"message_delta","usage":{"output_tokens":N}}
//
// Input counts stand on message_start, and again on message_delta when the
// answer read more on its way (a web search). Returns (Usage{}, false) for any
// other event, so the iterator keeps what it has read.
func parseAnthropicPassthroughUsage(body []byte) (domain.Usage, bool) {
	// One socket read may hold several `event: ... / data: ...` frames.
	var usage domain.Usage
	var matched bool
	scan := body
	for {
		i := bytes.Index(scan, []byte("data: {"))
		if i < 0 {
			break
		}
		// gjson parses a leading object regardless of what follows it.
		scan = scan[i+len("data: "):]
		if counts := anthropicEventUsage(scan); counts.Exists() {
			mergeStreamedUsage(&usage, anthropicStreamedUsage(counts))
			matched = true
		}
	}
	// A message_delta alone holds no prompt, so the total is the iterator's
	// to compute from the merged counts.
	usage.TotalTokens = 0
	return usage, matched
}

// anthropicEventUsage is the usage block of one Anthropic stream event.
func anthropicEventUsage(event []byte) gjson.Result {
	switch gjson.GetBytes(event, "type").String() {
	case "message_start":
		return gjson.GetBytes(event, "message.usage")
	case "message_delta":
		return gjson.GetBytes(event, "usage")
	}
	return gjson.Result{}
}

// anthropicStreamedUsage reads one Anthropic usage block. Anthropic states the
// cached tokens beside input_tokens, and domain.Usage holds them inside
// PromptTokens, as the lanes Bifrost decodes do.
func anthropicStreamedUsage(counts gjson.Result) domain.Usage {
	u := domain.Usage{
		CompletionTokens:    int(counts.Get("output_tokens").Int()),
		CacheReadTokens:     int(counts.Get("cache_read_input_tokens").Int()),
		CacheCreationTokens: int(counts.Get("cache_creation_input_tokens").Int()),
		// Present only when the request asked for the hour-long lifetime;
		// absent leaves it zero and the writes price short-lived.
		CacheCreation1hTokens: int(counts.Get("cache_creation.ephemeral_1h_input_tokens").Int()),
		WebSearchRequests:     max(int(counts.Get("server_tool_use.web_search_requests").Int()), 0),
	}.ReconcileCacheWrites()
	u.PromptTokens = int(counts.Get("input_tokens").Int()) + u.CacheReadTokens + u.CacheCreationTokens
	return u
}

func (it *bifrostStreamIterator) RawFraming() bool { return it.rawFraming }

func (it *bifrostStreamIterator) Chunk() []byte       { return it.current }
func (it *bifrostStreamIterator) Usage() domain.Usage { return it.usage }
func (it *bifrostStreamIterator) Err() error          { return it.err }

// Close cancels a lane that owns its stream (the Mistral lane), so its
// reader stops; Bifrost's own streams end with the request context.
func (it *bifrostStreamIterator) Close() error {
	if it.cancel != nil {
		it.cancel()
	}
	return nil
}

// --- Bifrost logger adapter ---

type bifrostLogger struct {
	logger *zap.Logger
}

func (l *bifrostLogger) Debug(msg string, args ...any) { l.write(zapcore.DebugLevel, msg, args) }
func (l *bifrostLogger) Info(msg string, args ...any)  { l.write(zapcore.InfoLevel, msg, args) }
func (l *bifrostLogger) Warn(msg string, args ...any)  { l.write(zapcore.WarnLevel, msg, args) }
func (l *bifrostLogger) Error(msg string, args ...any) { l.write(zapcore.ErrorLevel, msg, args) }
func (l *bifrostLogger) Fatal(msg string, args ...any) { l.write(zapcore.FatalLevel, msg, args) }

// write states where Bifrost logged and never what: its messages quote the
// provider's answers, and most reach us already formatted.
func (l *bifrostLogger) write(level zapcore.Level, msg string, args []any) {
	entry := l.logger.Check(level, "bifrost_log")
	if entry == nil {
		return
	}
	at := ""
	if _, file, line, ok := runtime.Caller(2); ok {
		at = fmt.Sprintf("%s:%d", path.Join(path.Base(path.Dir(file)), path.Base(file)), line)
	}
	entry.Write(zap.String("bifrost_source", at), zap.Int("message_length", len(msg)), zap.Int("message_args", len(args)))
}

func (l *bifrostLogger) SetLevel(_ bfschemas.LogLevel)              {}
func (l *bifrostLogger) SetOutputType(_ bfschemas.LoggerOutputType) {}
func (l *bifrostLogger) LogHTTPRequest(_ bfschemas.LogLevel, _ string) bfschemas.LogEventBuilder {
	return bfschemas.NoopLogEvent
}
