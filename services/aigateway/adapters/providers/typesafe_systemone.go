package providers

import (
	"bytes"
	"context"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"

	"github.com/tidwall/gjson"
	"github.com/tidwall/sjson"

	"github.com/langwatch/langwatch/pkg/herr"
	"github.com/langwatch/langwatch/services/aigateway/domain"
)

// TypeSafe's Jev on its System One wire, relayed as a plain passthrough: the
// model is rewritten to the resolved version, the virtual key swapped for the
// provider key, usage read off the answer; nothing else in the body is read,
// and no log line names it. specs/ai-gateway/systemone-endpoint.feature
const (
	typeSafeDefaultBaseURL = "https://api.typesafe.ai"
	typeSafeSystemOnePath  = "/v1/systemone"
	typeSafeModelPrefix    = "typesafe/"
	// typeSafeMaxAnswerBytes bounds an answer read into memory: a System One
	// answer is a few hundred bytes of probabilities.
	typeSafeMaxAnswerBytes = 4 << 20
)

// newTypeSafeClient builds the client for TypeSafe calls: it re-checks every
// dialed address against the endpoint policy and never follows a redirect,
// which would carry the provider key to another host.
func newTypeSafeClient(policy customerEndpointPolicy) *http.Client {
	return &http.Client{
		Timeout: ProviderRequestTimeoutSeconds * time.Second,
		Transport: &http.Transport{
			DialContext:         policy.egress.Dialer(30 * time.Second).DialContext,
			MaxIdleConnsPerHost: 20,
			IdleConnTimeout:     90 * time.Second,
			ForceAttemptHTTP2:   true,
		},
		CheckRedirect: func(*http.Request, []*http.Request) error {
			return http.ErrUseLastResponse
		},
	}
}

// typeSafeDispatch is one System One call: the request as it arrived, the
// model the resolver settled on, and the TypeSafe credential.
type typeSafeDispatch struct {
	req   *domain.Request
	model string
	cred  domain.Credential
}

// dispatchTypeSafe relays POST /v1/systemone to the credential's endpoint and
// returns the answer with its status; a non-2xx answer becomes an upstream
// error in the dispatch walk, as on every other lane.
func (r *BifrostRouter) dispatchTypeSafe(ctx context.Context, call typeSafeDispatch) (*domain.Response, error) {
	req, model, cred := call.req, call.model, call.cred
	if err := typeSafeServes(ctx, req.Type); err != nil {
		return nil, err
	}
	if !gjson.ValidBytes(req.Body) || !gjson.ParseBytes(req.Body).IsObject() {
		return nil, herr.New(ctx, domain.ErrBadRequest, herr.M{"reason": "invalid JSON body: expected an object"})
	}
	body, err := sjson.SetBytes(req.Body, "model", strings.TrimPrefix(model, typeSafeModelPrefix))
	if err != nil {
		return nil, herr.New(ctx, domain.ErrBadRequest, herr.M{"reason": fmt.Sprintf("rewrite model on body: %v", err)})
	}

	httpReq, err := http.NewRequestWithContext(ctx, http.MethodPost, typeSafeEndpoint(cred), bytes.NewReader(body))
	if err != nil {
		return nil, fmt.Errorf("typesafe request: %w", err)
	}
	httpReq.Header.Set("Authorization", "Bearer "+cred.APIKey)
	httpReq.Header.Set("Content-Type", "application/json")

	resp, err := r.typeSafeClient.Do(httpReq)
	if err != nil {
		return nil, herr.New(ctx, domain.ErrProviderConnectionFailed, herr.M{
			"reason": fmt.Sprintf("typesafe dispatch: %v", err),
		})
	}
	defer func() { _ = resp.Body.Close() }()
	raw, err := readTypeSafeAnswer(ctx, resp)
	if err != nil {
		return nil, err
	}
	out := &domain.Response{
		Body:       raw,
		StatusCode: resp.StatusCode,
		Headers:    langWatchForwardHeaders(resp.Header),
	}
	if resp.StatusCode < http.StatusBadRequest {
		out.Usage = systemOneUsage(raw)
	}
	return out, nil
}

// readTypeSafeAnswer reads a bounded answer body and refuses one past the
// limit or a 3xx, neither of which can be relayed as the provider sent it.
func readTypeSafeAnswer(ctx context.Context, resp *http.Response) ([]byte, error) {
	raw, err := io.ReadAll(io.LimitReader(resp.Body, typeSafeMaxAnswerBytes+1))
	if err != nil {
		return nil, herr.New(ctx, domain.ErrProviderError, herr.M{
			"reason": fmt.Sprintf("typesafe read body: %v", err),
		})
	}
	if len(raw) > typeSafeMaxAnswerBytes {
		if resp.StatusCode >= http.StatusBadRequest {
			// A refusal keeps its status and Retry-After; only its body is dropped.
			return []byte(`{"error":{"message":"typesafe error body too large to relay"}}`), nil
		}
		// A cut answer would relay broken JSON as a 200 and lose its usage.
		return nil, herr.New(ctx, domain.ErrProviderError, herr.M{
			"reason": fmt.Sprintf("typesafe answer is larger than %d bytes", typeSafeMaxAnswerBytes),
		})
	}
	if resp.StatusCode >= http.StatusMultipleChoices && resp.StatusCode < http.StatusBadRequest {
		// The client follows no redirect, so a 3xx is an answer we cannot relay.
		return nil, herr.New(ctx, domain.ErrProviderError, herr.M{
			"reason": fmt.Sprintf("typesafe answered %d, a redirect the gateway does not follow", resp.StatusCode),
		})
	}
	return raw, nil
}

// typeSafeServes refuses every request type but System One on a TypeSafe
// credential, before a round trip is paid for it.
func typeSafeServes(ctx context.Context, reqType domain.RequestType) error {
	if reqType == domain.RequestTypeSystemOne {
		return nil
	}
	// Config-invalid rather than bad-request, so a fallback walk moves past it.
	return herr.New(ctx, domain.ErrProviderConfigInvalid, herr.M{
		"message": fmt.Sprintf("a TypeSafe credential serves POST /v1/systemone only; got %s", reqType),
		"fault":   "customer",
	})
}

// typeSafeEndpoint joins the System One path to the credential's base URL,
// written with or without /v1, or to TypeSafe's own when it names none.
func typeSafeEndpoint(cred domain.Credential) string {
	base := strings.TrimRight(strings.TrimSpace(credBaseURL(cred)), "/")
	if base == "" {
		base = typeSafeDefaultBaseURL
	}
	return strings.TrimSuffix(base, "/v1") + typeSafeSystemOnePath
}

// systemOneUsage reads the token counts a System One answer reports.
func systemOneUsage(body []byte) domain.Usage {
	in := int(gjson.GetBytes(body, "usage.input_tokens").Int())
	out := int(gjson.GetBytes(body, "usage.output_tokens").Int())
	return domain.Usage{PromptTokens: in, CompletionTokens: out, TotalTokens: in + out}
}
