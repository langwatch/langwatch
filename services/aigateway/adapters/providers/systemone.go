package providers

import (
	"bytes"
	"context"
	"fmt"
	"io"
	"maps"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/tidwall/gjson"
	"github.com/tidwall/sjson"

	"github.com/langwatch/langwatch/pkg/herr"
	"github.com/langwatch/langwatch/services/aigateway/domain"
)

// The System One wire (TypeSafe's Jev, Microsoft's decision models on Azure),
// relayed as a plain passthrough: the model is rewritten to the resolved one,
// the virtual key swapped for the provider key, usage read off the answer;
// nothing else in the body is read, and no log line names it.
// specs/ai-gateway/systemone-endpoint.feature
const (
	typeSafeDefaultBaseURL = "https://api.typesafe.ai"
	typeSafeSystemOnePath  = "/v1/systemone"
	typeSafeModelPrefix    = "typesafe/"
	// azureSystemOnePath is where an Azure AI resource serves Microsoft's
	// decision models: no api-version, the deployment name in the model field.
	azureSystemOnePath = "/providers/microsoft/v1/systemone"
	// azureModelsHostSuffix is the host of a resource that serves that path;
	// its OpenAI host answers 404 there.
	azureModelsHostSuffix = ".services.ai.azure.com"
	// systemOneMaxAnswerBytes bounds an answer read into memory: a System One
	// answer is a few hundred bytes of probabilities.
	systemOneMaxAnswerBytes = 4 << 20
)

// newSystemOneClient builds the client for System One calls: it re-checks every
// dialed address against the endpoint policy and never follows a redirect,
// which would carry the provider key to another host.
func newSystemOneClient(policy customerEndpointPolicy) *http.Client {
	return &http.Client{
		Timeout: ProviderRequestTimeoutSeconds * time.Second,
		Transport: &http.Transport{
			DialContext:         policy.egress.Dialer(30 * time.Second).DialContext,
			MaxIdleConnsPerHost: 20,
			IdleConnTimeout:     90 * time.Second,
			ForceAttemptHTTP2:   true,
			HTTP2:               providerHTTP2Health(),
		},
		CheckRedirect: func(*http.Request, []*http.Request) error {
			return http.ErrUseLastResponse
		},
	}
}

// systemOneTarget is where one System One call goes: the provider's name for
// an error, the endpoint, the model name it takes and its auth header.
type systemOneTarget struct {
	provider  string
	url       string
	model     string
	keyHeader string
	keyValue  string
	// extra are the headers an Azure credential saved.
	extra map[string][]string
}

// systemOneCall is one System One call on the credential the walk chose.
type systemOneCall struct {
	req   *domain.Request
	model string
	cred  domain.Credential
}

// dispatchTypeSafe relays POST /v1/systemone to a TypeSafe credential.
func (r *BifrostRouter) dispatchTypeSafe(ctx context.Context, call systemOneCall) (*domain.Response, error) {
	if err := typeSafeServes(ctx, call.req.Type); err != nil {
		return nil, err
	}
	return r.relaySystemOne(ctx, call.req, systemOneTarget{
		provider:  "typesafe",
		url:       typeSafeEndpoint(call.cred),
		model:     strings.TrimPrefix(call.model, typeSafeModelPrefix),
		keyHeader: "Authorization",
		keyValue:  "Bearer " + call.cred.APIKey,
	})
}

// dispatchAzureSystemOne relays POST /v1/systemone to the deployment an Azure
// credential names for the model. The caller has checked that the credential
// holds a key and an endpoint.
func (r *BifrostRouter) dispatchAzureSystemOne(ctx context.Context, call systemOneCall) (*domain.Response, error) {
	deployment := call.model
	if mapped := call.cred.DeploymentMap[call.model]; mapped != "" {
		deployment = mapped
	}
	endpoint := azureSystemOneEndpoint(call.cred)
	// The endpoint may name another host of the resource than the one checked
	// with the credential, and this client cannot be pinned to a binding (ADR-203).
	if ep, bound := domain.PrivateEndpointFor(call.cred.PrivateEndpoints.List(), urlHost(endpoint)); bound {
		return nil, herr.NewLight(ctx, domain.ErrBadRequest, herr.M{
			"reason": "customer endpoint " + ep.Hostname + " is bound to a private endpoint, which azure credentials cannot use yet",
		})
	}
	return r.relaySystemOne(ctx, call.req, systemOneTarget{
		provider:  "azure",
		url:       endpoint,
		model:     deployment,
		keyHeader: "api-key",
		keyValue:  call.cred.APIKey,
		extra:     azureV1Headers(call.cred),
	})
}

// relaySystemOne sends the body to the target with its own model name and key,
// and returns the answer with its status; a non-2xx answer becomes an upstream
// error in the dispatch walk, as on every other lane.
func (r *BifrostRouter) relaySystemOne(ctx context.Context, req *domain.Request, target systemOneTarget) (*domain.Response, error) {
	if !gjson.ValidBytes(req.Body) || !gjson.ParseBytes(req.Body).IsObject() {
		return nil, herr.New(ctx, domain.ErrBadRequest, herr.M{"reason": "invalid JSON body: expected an object"})
	}
	body, err := sjson.SetBytes(req.Body, "model", target.model)
	if err != nil {
		return nil, herr.New(ctx, domain.ErrBadRequest, herr.M{"reason": fmt.Sprintf("rewrite model on body: %v", err)})
	}

	httpReq, err := http.NewRequestWithContext(ctx, http.MethodPost, target.url, bytes.NewReader(body))
	if err != nil {
		return nil, fmt.Errorf("%s request: %w", target.provider, err)
	}
	maps.Copy(httpReq.Header, target.extra)
	httpReq.Header.Set(target.keyHeader, target.keyValue)
	httpReq.Header.Set("Content-Type", "application/json")

	resp, err := r.systemOneClient.Do(httpReq)
	if err != nil {
		return nil, herr.New(ctx, domain.ErrProviderConnectionFailed, herr.M{
			"reason": fmt.Sprintf("%s dispatch: %v", target.provider, err),
		})
	}
	defer func() { _ = resp.Body.Close() }()
	raw, err := readSystemOneAnswer(ctx, target.provider, resp)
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

// readSystemOneAnswer reads a bounded answer body and refuses one past the
// limit or a 3xx, neither of which can be relayed as the provider sent it.
func readSystemOneAnswer(ctx context.Context, provider string, resp *http.Response) ([]byte, error) {
	raw, err := io.ReadAll(io.LimitReader(resp.Body, systemOneMaxAnswerBytes+1))
	if err != nil {
		return nil, herr.New(ctx, domain.ErrProviderError, herr.M{
			"reason": fmt.Sprintf("%s read body: %v", provider, err),
		})
	}
	if len(raw) > systemOneMaxAnswerBytes {
		if resp.StatusCode >= http.StatusBadRequest {
			// A refusal keeps its status and Retry-After; only its body is dropped.
			return []byte(`{"error":{"message":"` + provider + ` error body too large to relay"}}`), nil
		}
		// A cut answer would relay broken JSON as a 200 and lose its usage.
		return nil, herr.New(ctx, domain.ErrProviderError, herr.M{
			"reason": fmt.Sprintf("%s answer is larger than %d bytes", provider, systemOneMaxAnswerBytes),
		})
	}
	if resp.StatusCode >= http.StatusMultipleChoices && resp.StatusCode < http.StatusBadRequest {
		// The client follows no redirect, so a 3xx is an answer we cannot relay.
		return nil, herr.New(ctx, domain.ErrProviderError, herr.M{
			"reason": fmt.Sprintf("%s answered %d, a redirect the gateway does not follow", provider, resp.StatusCode),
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

// azureSystemOneEndpoint is the System One route of the credential's resource.
// The three hosts of one Azure resource share its name and key, and only
// services.ai.azure.com serves this route, so either of the others, with any
// path copied from the portal, is read as that one. A proxy keeps its own host,
// path and query, and the route is added to its path.
func azureSystemOneEndpoint(cred domain.Credential) string {
	endpoint := azureResourceEndpoint(credExtra(cred, "endpoint", "api_base"))
	u, err := url.Parse(endpoint)
	if err != nil {
		return endpoint + azureSystemOnePath
	}
	if !isAzureResourceHost(endpoint) {
		// A gateway may take its own key or tenant in the query.
		_, query := azureAddress(credExtra(cred, "endpoint", "api_base"))
		query.Del(azureVersionParam)
		u.RawQuery = query.Encode()
		return u.JoinPath(azureSystemOnePath).String()
	}
	resource, _, _ := strings.Cut(u.Hostname(), ".")
	return "https://" + resource + azureModelsHostSuffix + azureSystemOnePath
}

// systemOneUsage reads the token counts a System One answer reports.
func systemOneUsage(body []byte) domain.Usage {
	in := int(gjson.GetBytes(body, "usage.input_tokens").Int())
	out := int(gjson.GetBytes(body, "usage.output_tokens").Int())
	return domain.Usage{PromptTokens: in, CompletionTokens: out, TotalTokens: in + out}
}
