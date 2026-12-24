// playground_proxy.go owns the inbound shape for /go/proxy/v1/*: read
// the OpenAI-shape body + x-litellm-* headers, route to the right
// dispatcher request type, stream the response back. This file is the
// HTTP-layer counterpart to gatewayproxy/headers.go (which owns the
// header → domain.Credential mapping).
package httpapi

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"

	"go.uber.org/zap"

	"github.com/langwatch/langwatch/pkg/clog"
	"github.com/langwatch/langwatch/pkg/herr"
	"github.com/langwatch/langwatch/pkg/logsafe"
	"github.com/langwatch/langwatch/services/aigateway/domain"
	"github.com/langwatch/langwatch/services/nlpgo/adapters/gatewayproxy"
	"github.com/langwatch/langwatch/services/nlpgo/adapters/litellm"
	nlpgodomain "github.com/langwatch/langwatch/services/nlpgo/domain"
)

// playgroundProxyRequest is the abstracted shape we hand to the
// PlaygroundProxy. We keep this distinct from dispatcher.Request so the
// handler doesn't take a transitive dependency on the aigateway package
// internals.
type playgroundProxyRequest struct {
	Type       domain.RequestType
	Model      string
	Body       []byte
	Credential domain.Credential
	// HTTPPath is the path-after-/v1 (e.g. /chat/completions or
	// /v1beta/models/gemini-2.0-flash:generateContent). Only consulted
	// when Type == RequestTypePassthrough.
	HTTPPath string
	// HTTPMethod / HTTPRawQuery / HTTPHeaders are populated only when
	// Type == RequestTypePassthrough so the dispatcher's Passthrough
	// branch can reconstruct the upstream call. Auth headers (the
	// langwatch-internal x-litellm-* set we already parsed into
	// Credential) are stripped by the handler before forwarding here.
	HTTPMethod   string
	HTTPRawQuery string
	HTTPHeaders  map[string]string
}

// playgroundProxyResponse mirrors *domain.Response but kept thin to
// avoid coupling the handler to the dispatcher's internals.
type playgroundProxyResponse struct {
	StatusCode int
	Body       []byte
	Headers    http.Header
}

// playgroundProxyStream is a minimal iterator over SSE chunks. The real
// dispatcher returns *domain.StreamIterator which has a richer API; we
// re-shape it here so the handler stays unaware of the dispatcher type.
type playgroundProxyStream interface {
	Next(ctx context.Context) bool
	Chunk() []byte
	Err() error
	Close() error
}

// playgroundProxyDispatch builds the http.HandlerFunc that runs an
// inbound /go/proxy/v1/* request through the dispatcher.
func playgroundProxyDispatch(proxy PlaygroundProxy, catalog litellm.OutputTokensLookup) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		ctx := r.Context()
		req, isStream, refused := buildPlaygroundProxyRequest(r, catalog)
		if refused != nil {
			writeHandlerError(ctx, w, *refused)
			return
		}
		if isStream {
			handleStream(ctx, w, proxy, req)
			return
		}
		handleSync(ctx, w, proxy, req)
	}
}

// buildPlaygroundProxyRequest reads an inbound /go/proxy/v1/* request into
// the dispatcher's shape, and whether it streams, or the 400 that refuses it.
func buildPlaygroundProxyRequest(r *http.Request, catalog litellm.OutputTokensLookup) (playgroundProxyRequest, bool, *herr.E) {
	ctx := r.Context()

	cred, err := gatewayproxy.ParseCredentialFromHeaders(r.Header)
	if err != nil {
		e := herr.New(ctx, nlpgodomain.ErrBadRequest, herr.M{
			"reason": "missing_provider",
		}, err)
		return playgroundProxyRequest{}, false, &e
	}

	// The organization's private endpoint bindings (ADR-203) describe the
	// caller, so they ride on the credential the dispatcher receives.
	privateEndpoints, refused := privateEndpointsFromHeader(r, "")
	if refused != nil {
		return playgroundProxyRequest{}, false, refused
	}
	cred.PrivateEndpoints = domain.NewPrivateEndpointSet(privateEndpoints)

	raw, err := io.ReadAll(r.Body)
	if err != nil {
		e := herr.New(ctx, nlpgodomain.ErrBadRequest, herr.M{
			"reason": "read_body",
		}, err)
		return playgroundProxyRequest{}, false, &e
	}

	logsafe.Hold(ctx, raw)
	prepared, refused := preparePlaygroundBody(ctx, raw, catalog)
	if refused != nil {
		return playgroundProxyRequest{}, false, refused
	}

	reqType, httpPath := classifyPath(r.URL.Path)

	req := playgroundProxyRequest{
		Type:       reqType,
		Model:      prepared.bareModel,
		Body:       prepared.body,
		Credential: cred,
		HTTPPath:   httpPath,
	}
	isStream := prepared.isStream

	// /v1beta/* (Gemini-native generateContent / streamGenerateContent
	// and friends, called by gemini-cli + the Google GenAI SDK) flows
	// through the dispatcher's passthrough mode rather than the typed
	// RequestType branches. Capture the inbound HTTP shape (method,
	// query, forwarded headers) so the dispatcher can reconstruct the
	// upstream call. Auth headers (x-litellm-* — already parsed into
	// Credential above; Authorization/X-Auth-Token — never expected
	// from a /v1beta caller in our deployment shape) are stripped so
	// they aren't double-applied or leaked to the upstream provider.
	if reqType == domain.RequestTypePassthrough {
		req.HTTPMethod = r.Method
		req.HTTPRawQuery = r.URL.RawQuery
		req.HTTPHeaders = filterPassthroughHeaders(r.Header)
		// Gemini-native streaming endpoints encode the stream/sync
		// distinction in the URL action suffix (e.g.
		// `:streamGenerateContent` vs `:generateContent`), NOT in the
		// OpenAI-style `"stream": true` body flag. peekBodyMetadata
		// only saw the latter, so streamGenerateContent calls
		// (gemini-cli + Google GenAI SDK) used to fall through to
		// handleSync and discard the SSE deltas. Promote isStream
		// when the path resolves to a stream-typed action.
		if isPassthroughStreamPath(req.HTTPPath) {
			isStream = true
		}
	}
	return req, isStream, nil
}

// playgroundBody is an inbound request body readied for dispatch.
type playgroundBody struct {
	body      []byte
	bareModel string
	isStream  bool
}

// preparePlaygroundBody reads the model and stream flag from the body (so
// the caller doesn't duplicate them in headers), sends the bare model id and
// applies the reasoning overrides, or returns the 400 that refuses it.
func preparePlaygroundBody(ctx context.Context, body []byte, catalog litellm.OutputTokensLookup) (playgroundBody, *herr.E) {
	model, isStream, err := peekBodyMetadata(body)
	if err != nil {
		e := herr.New(ctx, nlpgodomain.ErrBadRequest, herr.M{
			"reason": "invalid_json_body",
		}, err)
		return playgroundBody{}, &e
	}
	bareModel := gatewayproxy.BareModel(model)

	// Rewrite body.model to the BARE id before dispatch. The TS
	// callsites (Vercel AI SDK in modelProviders/utils.ts, the
	// playground tRPC route, model.factory.ts) ship the body with
	// `"model": "openai/gpt-5.2"` because the langwatch-internal
	// "<provider>/<model>" form is what those callers think in. Bifrost
	// raw-forwards OpenAI-shape bodies to OpenAI to preserve the
	// prompt-prefix auto-cache (bifrost_parser.go:50-58), and OpenAI
	// 400s on a model field with the langwatch prefix
	// (`{"error":"invalid model ID"}`). The bare id matches what the
	// internal-only llmexecutor.translatedModelOrInferred path already
	// puts on the wire for runSignature, which is why runSignature
	// works and /go/proxy/v1 didn't until this edit.
	if model != "" && bareModel != model {
		body, err = rewriteBodyModel(body, bareModel)
		if err != nil {
			e := herr.New(ctx, nlpgodomain.ErrBadRequest, herr.M{
				"reason": "rewrite_body_model",
			}, err)
			return playgroundBody{}, &e
		}
	}

	// OpenAI's reasoning-class models (gpt-5*, o1/o3/o4) reject
	// `max_tokens` ("Unsupported parameter: 'max_tokens' is not
	// supported with this model. Use 'max_completion_tokens'
	// instead.") and pin temperature to 1.0. The internal
	// runSignature path already runs the same migration via
	// litellm.ApplyReasoningOverrides; the playground proxy was
	// raw-forwarding bodies authored by Vercel AI SDK / playground
	// callers that emit `max_tokens`. Mirror the executor here so
	// /go/proxy/v1/chat/completions doesn't 400 on Studio Monaco
	// code-completion / playground / model.factory.ts traffic. The
	// model catalog decides the limit's name for every model it
	// marks, so it is asked by the provider-prefixed id.
	overrideID := reasoningOverridesModelID(model, bareModel, catalog)
	if litellm.NeedsReasoningOverrides(overrideID, catalog) {
		body, err = applyReasoningOverridesToBody(body, overrideID, catalog)
		if err != nil {
			e := herr.New(ctx, nlpgodomain.ErrBadRequest, herr.M{
				"reason": "apply_reasoning_overrides",
			}, err)
			return playgroundBody{}, &e
		}
	}
	return playgroundBody{body: body, bareModel: bareModel, isStream: isStream}, nil
}

// isPassthroughStreamPath reports whether a /v1beta-family relative
// path is a streaming endpoint. The Google GenAI surface signals
// streaming via the action suffix on `:` rather than via a body flag —
// `:streamGenerateContent`, `:streamRawPredict` etc. all stream;
// `:generateContent`, `:countTokens` etc. don't. We match a small
// allowlist of known stream actions today; anything else defaults to
// non-streaming so a typo on the inbound URL surfaces as a regular
// sync 4xx instead of an opened SSE stream that never closes.
func isPassthroughStreamPath(path string) bool {
	idx := strings.LastIndexByte(path, ':')
	if idx < 0 {
		return false
	}
	switch path[idx+1:] {
	case "streamGenerateContent", "streamRawPredict":
		return true
	}
	return false
}

// rewriteBodyModel sets body.model = newModel while preserving every
// other field, key ordering, and value formatting. We round-trip
// through encoding/json (decode → re-encode) rather than sjson because
// the proxy already takes that hit for peekBodyMetadata; an extra
// in-place rewrite is not worth a new dependency. JSON key ordering
// changes here are harmless — the prompt-prefix auto-cache hashes the
// `messages` array, not the surrounding envelope.
func rewriteBodyModel(body []byte, newModel string) ([]byte, error) {
	if len(body) == 0 {
		return body, nil
	}
	var raw map[string]json.RawMessage
	if err := json.Unmarshal(body, &raw); err != nil {
		return nil, err
	}
	encoded, err := json.Marshal(newModel)
	if err != nil {
		return nil, err
	}
	raw["model"] = encoded
	return json.Marshal(raw)
}

// reasoningOverridesModelID is the id the reasoning overrides are decided on:
// the provider-prefixed id when the catalog carries it, else the bare id, whose
// basename the name rule reads (`custom/openai/gpt-5` is `openai/gpt-5` bare).
func reasoningOverridesModelID(model, bareModel string, catalog litellm.OutputTokensLookup) string {
	if catalog != nil {
		if _, known := catalog.OutputTokensParameter(model); known {
			return model
		}
	}
	return bareModel
}

// applyReasoningOverridesToBody migrates max_tokens → max_completion_tokens
// and pins temperature to 1.0 for OpenAI reasoning-class models, mirroring
// the in-process llmexecutor path. The actual rewrite logic lives in
// litellm.ApplyReasoningOverrides (translator.go) — this is the
// raw-bytes-in / raw-bytes-out wrapper for the playground proxy.
//
// Only the top-level fields the overrides change are re-encoded; every other
// field keeps its value and nested key order. Decoding the whole body into map[string]any sorted
// every nested key, so a tool schema's `reasoning` property went after
// `label` and judges answered before justifying.
func applyReasoningOverridesToBody(body []byte, modelID string, catalog litellm.OutputTokensLookup) ([]byte, error) {
	if len(body) == 0 {
		return body, nil
	}
	var raw map[string]json.RawMessage
	if err := json.Unmarshal(body, &raw); err != nil {
		return nil, err
	}
	var generic map[string]any
	if err := json.Unmarshal(body, &generic); err != nil {
		return nil, err
	}
	if !litellm.ApplyReasoningOverrides(modelID, generic, catalog) {
		return body, nil
	}
	for key := range raw {
		if _, kept := generic[key]; !kept {
			delete(raw, key)
		}
	}
	for key, value := range generic {
		encoded, err := json.Marshal(value)
		if err != nil {
			return nil, err
		}
		if original, ok := raw[key]; ok && jsonEqual(original, encoded) {
			continue
		}
		raw[key] = encoded
	}
	return json.Marshal(raw)
}

// jsonEqual reports whether two encoded JSON values decode to the same value.
func jsonEqual(a, b []byte) bool {
	var left, right any
	if json.Unmarshal(a, &left) != nil || json.Unmarshal(b, &right) != nil {
		return false
	}
	leftCanon, errLeft := json.Marshal(left)
	rightCanon, errRight := json.Marshal(right)
	return errLeft == nil && errRight == nil && bytes.Equal(leftCanon, rightCanon)
}

// peekBodyMetadata reads the body once to extract the OpenAI-shape
// `model` field and the `stream` boolean. We don't json.Unmarshal into
// a typed struct because some providers add extension fields we want to
// forward verbatim — extra-field tolerance + raw forwarding is the
// whole point of a passthrough.
func peekBodyMetadata(body []byte) (model string, stream bool, err error) {
	if len(body) == 0 {
		return "", false, nil
	}
	var raw map[string]any
	if jsonErr := json.Unmarshal(body, &raw); jsonErr != nil {
		return "", false, jsonErr
	}
	if v, ok := raw["model"].(string); ok {
		model = v
	}
	if v, ok := raw["stream"].(bool); ok {
		stream = v
	}
	return model, stream, nil
}

// classifyPath maps an inbound URL path to a dispatcher RequestType.
// The known set covers OpenAI's /chat/completions, /embeddings,
// /responses, Anthropic's /messages, and a passthrough catch-all for
// Gemini's /v1beta/models/...:generateContent style paths.
//
// The returned suffix is the provider-relative path the dispatcher's
// passthrough adapter forwards (e.g. "/models/gemini-2.5-flash:generateContent"
// for Gemini, with the api-version segment stripped). For typed
// RequestType branches the suffix is informational only — the
// dispatcher recomputes the upstream URL from provider config.
func classifyPath(urlPath string) (domain.RequestType, string) {
	suffix := strings.TrimPrefix(urlPath, "/go/proxy")
	// Strip the api-version segment ("/v1" or "/v1beta") explicitly —
	// trimming "/v1" alone would also eat the "v1" in "/v1beta/...",
	// leaving a malformed "beta/models/..." path that breaks Gemini's
	// generateContent provider adapter.
	if strings.HasPrefix(suffix, "/v1beta") {
		suffix = strings.TrimPrefix(suffix, "/v1beta")
	} else if strings.HasPrefix(suffix, "/v1") {
		suffix = strings.TrimPrefix(suffix, "/v1")
	}
	switch {
	case strings.HasSuffix(suffix, "/chat/completions"):
		return domain.RequestTypeChat, suffix
	case strings.HasSuffix(suffix, "/messages"):
		return domain.RequestTypeMessages, suffix
	case strings.HasSuffix(suffix, "/embeddings"):
		return domain.RequestTypeEmbeddings, suffix
	case strings.HasSuffix(suffix, "/responses"):
		return domain.RequestTypeResponses, suffix
	default:
		return domain.RequestTypePassthrough, suffix
	}
}

// dispatchFailure is the herr a failed dispatch answers with. A refusal the
// dispatcher itself made of the caller (a rate limit, a budget, a model not
// allowed) keeps its own 4xx so the caller reads the reason; anything else is
// the gateway being unavailable.
func dispatchFailure(ctx context.Context, err error, reason string) herr.E {
	var refusal herr.E
	if errors.As(err, &refusal) {
		if status := herr.HTTPStatus(refusal); status >= 400 && status < 500 {
			return refusal
		}
	}
	return herr.New(ctx, nlpgodomain.ErrGatewayUnavailable, herr.M{"reason": reason}, err)
}

// wroteProviderRefusal answers a failed dispatch the provider itself refused
// (a rejected key, an unknown model, a rate limit) with its status and words,
// and reports whether it did: as gateway_unavailable the caller would retry
// it and never learn the cause.
func wroteProviderRefusal(ctx context.Context, w http.ResponseWriter, err error) bool {
	var upstream *domain.UpstreamError
	if !errors.As(err, &upstream) || upstream.StatusCode < http.StatusBadRequest {
		return false
	}
	content := logsafe.From(ctx)
	refusal := upstream.LogRefusal()
	refusal.Model = content.Model()
	fields := []zap.Field{
		zap.String("fault", "provider"),
		zap.Int("status", upstream.StatusCode),
		zap.String("message", content.Provider(upstream.StatusCode, upstream.Message)),
	}
	clog.Get(ctx).Info("provider_refused", append(fields, refusal.LogFields(content)...)...)
	for name, value := range upstream.Headers {
		w.Header().Set(name, value)
	}
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(upstream.StatusCode)
	_, _ = w.Write(upstreamErrorBody(upstream))
	return true
}

// upstreamErrorBody is the provider's own error body, or its message in the
// envelope both OpenAI and Anthropic clients read.
func upstreamErrorBody(upstream *domain.UpstreamError) []byte {
	if len(upstream.Body) > 0 && json.Valid(upstream.Body) {
		return upstream.Body
	}
	detail := map[string]string{"type": "provider_error", "message": upstream.Message}
	if upstream.ErrorType != "" {
		detail["type"] = upstream.ErrorType
	}
	if upstream.ErrorCode != "" {
		detail["code"] = upstream.ErrorCode
	}
	body, err := json.Marshal(map[string]any{"type": "error", "error": detail})
	if err != nil {
		return []byte(`{"type":"error","error":{"type":"provider_error"}}`)
	}
	return body
}

func handleSync(ctx context.Context, w http.ResponseWriter, proxy PlaygroundProxy, req playgroundProxyRequest) {
	resp, err := proxy.Dispatch(ctx, req)
	if err != nil {
		if !wroteProviderRefusal(ctx, w, err) {
			writeHandlerError(ctx, w, dispatchFailure(ctx, err, "dispatcher_error"))
		}
		return
	}
	// A typed route answers in its own OpenAI or Anthropic shape, never with a
	// redirect: a caller's SDK follows one and would carry the headers it sent
	// here (the engine credential among them) to wherever the upstream points.
	// Passthrough keeps the provider's answer verbatim.
	typed := req.Type != domain.RequestTypePassthrough
	if typed && resp.StatusCode >= 300 && resp.StatusCode < 400 {
		writeHandlerError(ctx, w, herr.New(ctx, nlpgodomain.ErrGatewayUnavailable,
			herr.M{"reason": "upstream_redirect", "upstream_status": resp.StatusCode},
			fmt.Errorf("upstream answered with a redirect (%d)", resp.StatusCode)))
		return
	}
	// Forward the upstream content-type so the playground sees JSON as JSON.
	for k, vv := range resp.Headers {
		// Skip hop-by-hop and length headers — net/http will recompute.
		switch strings.ToLower(k) {
		case "content-length", "transfer-encoding", "connection":
			continue
		case "location":
			if typed {
				continue
			}
		}
		for _, v := range vv {
			w.Header().Add(k, v)
		}
	}
	if w.Header().Get("Content-Type") == "" {
		w.Header().Set("Content-Type", "application/json")
	}
	statusCode := resp.StatusCode
	if statusCode == 0 {
		statusCode = http.StatusOK
	}
	w.WriteHeader(statusCode)
	_, _ = w.Write(resp.Body)
}

func handleStream(ctx context.Context, w http.ResponseWriter, proxy PlaygroundProxy, req playgroundProxyRequest) {
	iter, err := proxy.DispatchStream(ctx, req)
	if err != nil {
		if !wroteProviderRefusal(ctx, w, err) {
			writeHandlerError(ctx, w, dispatchFailure(ctx, err, "dispatcher_stream_error"))
		}
		return
	}
	defer func() { _ = iter.Close() }()

	flusher, _ := w.(http.Flusher)
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("X-Accel-Buffering", "no") // disable nginx buffering
	w.WriteHeader(http.StatusOK)
	if flusher != nil {
		flusher.Flush()
	}

	for iter.Next(ctx) {
		chunk := iter.Chunk()
		// The dispatcher hands us already-framed SSE bytes (data: …\n\n)
		// for OpenAI-shape providers and provider-native chunks for
		// passthrough — either way we forward verbatim. If a chunk
		// somehow lacks a final blank line, we don't try to repair it;
		// the playground parser is tolerant of either shape today.
		if _, err := w.Write(chunk); err != nil {
			return // client disconnected
		}
		if flusher != nil {
			flusher.Flush()
		}
	}
	if err := iter.Err(); err != nil {
		// Stream errored mid-flight — emit a final event the playground
		// parser will surface as a banner. We don't set an HTTP status
		// because headers are already on the wire.
		// The provider's text can quote the prompt, so the log keeps the status only.
		fields := []zap.Field{zap.String("fault", "provider")}
		var upstream *domain.UpstreamError
		if errors.As(err, &upstream) {
			fields = append(fields,
				zap.Int("status", upstream.StatusCode), zap.String("provider", upstream.Provider))
		}
		clog.Get(ctx).Warn("playground_stream_failed", fields...)
		errFrame := fmt.Sprintf("event: error\ndata: %s\n\n", jsonEscape(err.Error()))
		_, _ = w.Write([]byte(errFrame))
		if flusher != nil {
			flusher.Flush()
		}
	}
}

// jsonEscape produces a JSON string literal (with surrounding quotes)
// suitable for inclusion in an SSE data: line. Any encoding error
// degrades to a generic message rather than panicking — playground
// errors should never silently fail-open.
func jsonEscape(s string) string {
	b, err := json.Marshal(map[string]any{"message": s})
	if err != nil {
		return `{"message":"upstream stream error"}`
	}
	return string(bytes.TrimSpace(b))
}

// DispatcherShim adapts the in-process aigateway
// dispatcher to the PlaygroundProxy interface this handler consumes.
// It exists in this file (not cmd/root.go) so the cmd package doesn't
// need access to playgroundProxyRequest/Response which we keep unexported
// to discourage callers outside this package from coupling to those
// internal shapes.
//
// The DispatcherShim type is the minimal contract — *dispatcher.Dispatcher
// (services/aigateway/dispatcher) satisfies it without any wrapping.
type DispatcherShim interface {
	Dispatch(ctx context.Context, req DispatchRequest) (*DispatchResponse, error)
	DispatchStream(ctx context.Context, req DispatchRequest) (DispatchStream, error)
	Passthrough(ctx context.Context, req PassthroughDispatchRequest) (*DispatchResponse, error)
	PassthroughStream(ctx context.Context, req PassthroughDispatchRequest) (DispatchStream, error)
}

// DispatchRequest mirrors dispatcher.Request via re-export-by-shape so
// httpapi doesn't have to import the dispatcher package directly. The
// real dispatcher.Request is structurally identical; the adapter
// constructed in cmd/ does the field-by-field copy.
type DispatchRequest struct {
	Type       domain.RequestType
	Model      string
	Body       []byte
	Credential domain.Credential
}

// PassthroughDispatchRequest carries the typed Request fields plus the
// HTTP-shape fields a raw-forward path needs. Mirrors
// dispatcher.PassthroughRequest. The shim adapter in cmd/ does the
// field-by-field copy so this package keeps zero dispatcher imports.
type PassthroughDispatchRequest struct {
	DispatchRequest
	HTTPMethod   string
	HTTPPath     string
	HTTPRawQuery string
	HTTPHeaders  map[string]string
	Stream       bool
}

// DispatchResponse mirrors *domain.Response.
type DispatchResponse struct {
	StatusCode int
	Body       []byte
	Headers    http.Header
}

// DispatchStream mirrors domain.StreamIterator.
type DispatchStream interface {
	Next(ctx context.Context) bool
	Chunk() []byte
	Err() error
	Close() error
}

// shimAdapter adapts a DispatcherShim to PlaygroundProxy. It bridges
// the playgroundProxyRequest (with HTTPPath) → DispatchRequest for
// typed RequestType branches, and → PassthroughDispatchRequest for
// RequestTypePassthrough so /v1beta/* (Gemini-native) calls reach the
// dispatcher's raw-forward path.
type shimAdapter struct {
	shim DispatcherShim
}

// NewPlaygroundProxyFromShim returns a PlaygroundProxy that forwards
// to the given DispatcherShim. cmd/ wires this with a tiny adapter
// over *dispatcher.Dispatcher.
func NewPlaygroundProxyFromShim(shim DispatcherShim) PlaygroundProxy {
	return &shimAdapter{shim: shim}
}

func (a *shimAdapter) Dispatch(ctx context.Context, req playgroundProxyRequest) (*playgroundProxyResponse, error) {
	if req.Type == domain.RequestTypePassthrough {
		resp, err := a.shim.Passthrough(ctx, PassthroughDispatchRequest{
			DispatchRequest: DispatchRequest{
				Type:       req.Type,
				Model:      req.Model,
				Body:       req.Body,
				Credential: req.Credential,
			},
			HTTPMethod:   req.HTTPMethod,
			HTTPPath:     req.HTTPPath,
			HTTPRawQuery: req.HTTPRawQuery,
			HTTPHeaders:  req.HTTPHeaders,
			Stream:       false,
		})
		if err != nil {
			return nil, err
		}
		return &playgroundProxyResponse{
			StatusCode: resp.StatusCode,
			Body:       resp.Body,
			Headers:    resp.Headers,
		}, nil
	}
	resp, err := a.shim.Dispatch(ctx, DispatchRequest{
		Type:       req.Type,
		Model:      req.Model,
		Body:       req.Body,
		Credential: req.Credential,
	})
	if err != nil {
		return nil, err
	}
	return &playgroundProxyResponse{
		StatusCode: resp.StatusCode,
		Body:       resp.Body,
		Headers:    resp.Headers,
	}, nil
}

func (a *shimAdapter) DispatchStream(ctx context.Context, req playgroundProxyRequest) (playgroundProxyStream, error) {
	if req.Type == domain.RequestTypePassthrough {
		iter, err := a.shim.PassthroughStream(ctx, PassthroughDispatchRequest{
			DispatchRequest: DispatchRequest{
				Type:       req.Type,
				Model:      req.Model,
				Body:       req.Body,
				Credential: req.Credential,
			},
			HTTPMethod:   req.HTTPMethod,
			HTTPPath:     req.HTTPPath,
			HTTPRawQuery: req.HTTPRawQuery,
			HTTPHeaders:  req.HTTPHeaders,
			Stream:       true,
		})
		if err != nil {
			return nil, err
		}
		return iter, nil
	}
	iter, err := a.shim.DispatchStream(ctx, DispatchRequest{
		Type:       req.Type,
		Model:      req.Model,
		Body:       req.Body,
		Credential: req.Credential,
	})
	if err != nil {
		return nil, err
	}
	return iter, nil
}

// filterPassthroughHeaders returns a copy of the inbound HTTP headers
// suitable for forwarding to the upstream provider on a passthrough
// call. Strips:
//   - x-litellm-* — already parsed into domain.Credential by the handler;
//     forwarding them would leak provider keys to the upstream and could
//     cause double-application by Bifrost.
//   - Authorization / X-Auth-Token — never expected from a /v1beta caller
//     in our deployment shape; if present, it's almost certainly meant
//     for the LangWatch app surface, not the upstream.
//   - X-LangWatch-NLP-Secret — the credential the app authenticates this
//     hop with. It is consumed by RequireInternalSecret before the request
//     reaches here, and this list is a denylist over everything else, so
//     leaving it out would hand our own internal secret to whichever
//     provider or customer-configured endpoint the call fans out to.
//   - X-LangWatch-Private-Endpoints and X-LangWatch-Project-Id — the
//     organization's signed private endpoint bindings and the project they
//     are checked against, already parsed onto the credential. They name
//     addresses inside our network and must never reach a provider.
//   - Hop-by-hop headers per RFC 7230 §6.1.
//   - Host (the upstream provider sets its own).
//   - Content-Length (the dispatcher recomputes this for the outbound
//     request so the byte count matches whatever the parser emits).
func filterPassthroughHeaders(in http.Header) map[string]string {
	// Build the dynamic skip set first: RFC 7230 §6.1 lets the
	// `Connection` header name additional hop-by-hop tokens (e.g.
	// `Connection: Foo` makes `Foo: bar` hop-by-hop too). Forwarding
	// those would leak short-circuit framing details to the upstream
	// provider, so add them to the per-call denylist alongside the
	// canonical hop-by-hop set.
	dyn := map[string]struct{}{}
	for _, raw := range in.Values("Connection") {
		for _, tok := range strings.Split(raw, ",") {
			tok = strings.TrimSpace(strings.ToLower(tok))
			if tok != "" {
				dyn[tok] = struct{}{}
			}
		}
	}
	out := make(map[string]string, len(in))
	for k, vs := range in {
		lk := strings.ToLower(k)
		if strings.HasPrefix(lk, "x-litellm-") {
			continue
		}
		if _, ok := dyn[lk]; ok {
			continue
		}
		if strings.EqualFold(lk, InternalSecretHeader) {
			continue
		}
		// The bindings name staff-owned addresses and are consumed above;
		// they never go to a provider.
		if strings.EqualFold(lk, domain.PrivateEndpointsHeader) ||
			strings.EqualFold(lk, domain.PrivateEndpointsProjectHeader) {
			continue
		}
		switch lk {
		case "authorization", "x-auth-token",
			"connection", "keep-alive", "proxy-authenticate", "proxy-authorization",
			"te", "trailer", "transfer-encoding", "upgrade",
			"host", "content-length":
			continue
		}
		// Multi-value headers are joined with comma per RFC 7230 §3.2.2 —
		// matches what http.Client does on the way out anyway.
		if len(vs) > 0 {
			out[k] = strings.Join(vs, ", ")
		}
	}
	return out
}
