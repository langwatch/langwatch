package providers

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/bytedance/sonic"
	bfschemas "github.com/maximhq/bifrost/core/schemas"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"github.com/tidwall/gjson"

	"github.com/langwatch/langwatch/services/aigateway/domain"
)

// Spec: specs/ai-gateway/azure-own-addresses.feature

// ownAnswer is what a route of a stand-in address answers.
type ownAnswer struct {
	status      int
	contentType string
	retryAfter  string
	body        string
}

func (a ownAnswer) write(w http.ResponseWriter) {
	w.Header().Set("Content-Type", a.contentType)
	if a.retryAfter != "" {
		w.Header().Set("Retry-After", a.retryAfter)
	}
	w.WriteHeader(a.status)
	_, _ = io.WriteString(w, a.body)
}

func refusal(status int, code, retryAfter string) ownAnswer {
	return ownAnswer{status: status, contentType: "application/json", retryAfter: retryAfter,
		body: fmt.Sprintf(`{"error":{"code":%q,"message":"refused"}}`, code)}
}

// answeringAddress answers each route as told, the first that is part of the path.
func answeringAddress(t *testing.T, answers map[string]ownAnswer) (string, func() []string) {
	t.Helper()
	var mu sync.Mutex
	var paths []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		paths = append(paths, r.URL.Path)
		mu.Unlock()
		for route, answer := range answers {
			if strings.Contains(r.URL.Path, route) {
				answer.write(w)
				return
			}
		}
		w.WriteHeader(http.StatusTeapot)
	}))
	t.Cleanup(srv.Close)
	return srv.URL, func() []string {
		mu.Lock()
		defer mu.Unlock()
		taken := paths
		paths = nil
		return taken
	}
}

// dispatchOwn is the status and Retry-After a caller gets, streamed or not.
func dispatchOwn(router *BifrostRouter, req *domain.Request, cred domain.Credential, streamed bool) (status int, retryAfter string) {
	if !streamed {
		resp, err := router.Dispatch(context.Background(), req, cred)
		if err != nil {
			return azureAnswerStatus(nil, err), ""
		}
		return resp.StatusCode, resp.Headers["Retry-After"]
	}
	req.Body = []byte(strings.Replace(string(req.Body), "{", `{"stream":true,`, 1))
	stream, err := router.DispatchStream(context.Background(), req, cred)
	var upstream *domain.UpstreamError
	switch {
	case errors.As(err, &upstream):
		return upstream.StatusCode, upstream.Headers["Retry-After"]
	case err != nil:
		return azureAnswerStatus(nil, err), ""
	}
	defer func() { _ = stream.Close() }()
	for stream.Next(context.Background()) {
	}
	if err := stream.Err(); err != nil && !errors.Is(err, io.EOF) {
		return azureAnswerStatus(nil, err), ""
	}
	return http.StatusOK, ""
}

// @scenario "When no route answers the error of the route that exists is returned"
// @scenario "Retry-After comes from the route whose error is returned"
func TestAzureOwnAddress_ReturnsTheErrorOfTheRouteThatExists(t *testing.T) {
	for _, c := range []struct {
		name           string
		deployment, v1 ownAnswer
		want           int
		retryAfter     string
	}{
		{"429 beside 401", refusal(401, "", "99"), refusal(429, "", "7"), 429, "7"},
		{"429 beside 403", refusal(403, "", "99"), refusal(429, "", "7"), 429, "7"},
		{"503 beside 404", refusal(503, "", "7"), refusal(404, "", "99"), 503, "7"},
		{"503 beside 400", refusal(400, "", "99"), refusal(503, "", "7"), 503, "7"},
		{"500 beside 401", refusal(500, "", ""), refusal(401, "", ""), 500, ""},
		{"model error beside 401", refusal(400, "context_length_exceeded", ""), refusal(401, "", ""), 400, ""},
		{"model error beside 405", refusal(405, "", ""), refusal(400, "content_filter", ""), 400, ""},
		{"no such deployment beside 401", refusal(404, "DeploymentNotFound", ""), refusal(401, "", ""), 404, ""},
		{"401 beside 404", refusal(404, "404", ""), refusal(401, "", ""), 401, ""},
		{"401 beside 403", refusal(403, "", ""), refusal(401, "", ""), 401, ""},
	} {
		for _, streamed := range []bool{false, true} {
			t.Run(fmt.Sprintf("%s streamed=%v", c.name, streamed), func(t *testing.T) {
				address, paths := answeringAddress(t, map[string]ownAnswer{"/deployments/": c.deployment, "/openai/v1/": c.v1})
				got, retryAfter := dispatchOwn(azureRouter(t), azureLunaRequest(domain.RequestTypeChat, ownAddressChatBody), ownAddressCred(address, nil), streamed)
				if got == azureNoDeployment {
					got = http.StatusNotFound
				}
				assert.Equal(t, c.want, got)
				assert.Equal(t, c.retryAfter, retryAfter)
				assert.Len(t, paths(), 2)
			})
		}
	}
}

func syntaxErrorOf(body string) error {
	var out map[string]any
	return sonic.UnmarshalString(body, &out)
}

var ownPages = map[string]ownAnswer{
	"a page":                     {status: 200, contentType: "text/html", body: "<!doctype html><html><body>Sign in to continue</body></html>"},
	"a page after an empty line": {status: 200, contentType: "text/html; charset=utf-8", body: "\n\n<!doctype html><html><body>Sign in to continue</body></html>"},
	"a page sent as JSON":        {status: 200, contentType: "application/json", body: "<html><body>Sign in to continue</body></html>"},
	"plain text":                 {status: 200, contentType: "text/plain", body: "OK, the proxy is up"},
	"nothing":                    {status: 200, contentType: "text/plain"},
}

// @scenario "A 200 that is no API answer does not count as one"
func TestAzureOwnAddress_APageIsNoAnswer(t *testing.T) {
	bodies := map[domain.RequestType]string{
		domain.RequestTypeChat:      ownAddressChatBody,
		domain.RequestTypeResponses: `{"model":"gpt-6-luna","input":"Is the sky blue?"}`,
		domain.RequestTypeMessages:  `{"model":"gpt-6-luna","max_tokens":50,"messages":[{"role":"user","content":"Is the sky blue?"}]}`,
	}
	for name, page := range ownPages {
		for kind, body := range bodies {
			for _, streamed := range []bool{false, true} {
				t.Run(fmt.Sprintf("%s %s streamed=%v", name, kind, streamed), func(t *testing.T) {
					good := ownAnswer{status: 200, contentType: "application/json", body: azureLunaChatAnswer}
					if streamed {
						good = ownAnswer{status: 200, contentType: "text/event-stream", body: azureChatStream}
					}
					first, served := "/openai/v1/responses", "/deployments/"
					if kind == domain.RequestTypeChat {
						first, served = served, "/openai/v1/chat/completions"
					}
					address, paths := answeringAddress(t, map[string]ownAnswer{first: page, served: good})
					router, cred := azureRouter(t), ownAddressCred(address, nil)

					got, _ := dispatchOwn(router, azureLunaRequest(kind, body), cred, streamed)
					assert.Equal(t, http.StatusOK, got)
					assert.Len(t, paths(), 2)
					got, _ = dispatchOwn(router, azureLunaRequest(kind, body), cred, streamed)
					assert.Equal(t, http.StatusOK, got)
					assert.Len(t, paths(), 1, "the route that answered is kept")

					address, paths = answeringAddress(t, map[string]ownAnswer{"/": page})
					cred = ownAddressCred(address, nil)
					for range 2 {
						got, _ = dispatchOwn(router, azureLunaRequest(kind, body), cred, streamed)
						assert.NotEqual(t, http.StatusOK, got)
						assert.GreaterOrEqual(t, len(paths()), 2, "a page is not kept")
					}
				})
			}
		}
	}
}

// @scenario "An API answer with another content type still counts"
func TestAzureOwnAddress_AnswersWithAnotherContentType(t *testing.T) {
	for _, contentType := range []string{"", "text/plain", "application/octet-stream"} {
		for _, streamed := range []bool{false, true} {
			answer := ownAnswer{status: 200, contentType: contentType, body: azureLunaChatAnswer}
			if streamed {
				answer.body = azureChatStream
			}
			address, paths := answeringAddress(t, map[string]ownAnswer{"/": answer})
			got, _ := dispatchOwn(azureRouter(t), azureLunaRequest(domain.RequestTypeChat, ownAddressChatBody), ownAddressCred(address, nil), streamed)
			assert.Equal(t, http.StatusOK, got, "%q streamed=%v", contentType, streamed)
			assert.Len(t, paths(), 1)
		}
	}
	cut := func(body string) *bfschemas.BifrostError {
		return &bfschemas.BifrostError{Error: &bfschemas.ErrorField{Message: bfschemas.ErrProviderResponseUnmarshal, Error: syntaxErrorOf(body)}}
	}
	assert.False(t, bfNotAPIAnswer(cut(`{"id":"c1","choices":[`)), "a cut answer was still an answer")
	assert.False(t, bfNotAPIAnswer(cut("data: {}")), "an event stream is one too")
	assert.True(t, bfNotAPIAnswer(cut("OK")))
}

// @scenario "A long call does not hold up others when its address is pushed out"
func TestAzureOwnAddress_ALongCallHoldsUpNoOther(t *testing.T) {
	release, started := make(chan struct{}), make(chan struct{}, 1)
	unblock := sync.OnceFunc(func() { close(release) })
	defer unblock()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		if strings.Contains(string(body), "wait") {
			started <- struct{}{}
			<-release
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, azureLunaChatAnswer)
	}))
	t.Cleanup(srv.Close)
	router := azureRouter(t)
	call := func(ctx context.Context, team, text string) error {
		body := `{"model":"gpt-6-luna","messages":[{"role":"user","content":"` + text + `"}]}`
		_, err := router.Dispatch(ctx, azureLunaRequest(domain.RequestTypeChat, body), ownAddressCred(srv.URL+"/"+team, nil))
		return err
	}
	long := make(chan error, 1)
	go func() { long <- call(context.Background(), "first", "wait") }()
	<-started
	for i := range azureMaxEndpoints + 1 {
		require.NoError(t, call(context.Background(), fmt.Sprintf("team%d", i), "hi"))
	}

	for range 3 {
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		require.NoError(t, call(ctx, "first", "hi"))
		cancel()
	}
	unblock()
	require.NoError(t, <-long)
}

// @scenario "A long call does not hold up others when its address is pushed out"
func TestEndpointRegistry_AKeyBeingTornDownIsNotReused(t *testing.T) {
	for _, reg := range []*anthropicCompatRegistry{newAnthropicCompatRegistry(anthropicCompatMaxEndpoints), newAnthropicCompatRegistry(azureMaxEndpoints)} {
		draining, begun := make(chan struct{}), make(chan struct{})
		done := make(chan struct{})
		go func() {
			defer close(done)
			reg.releaseEvicted("azure-url-a", func(bfschemas.ModelProvider) {
				close(begun)
				<-draining
			})
		}()
		<-begun
		other := reg.registerEndpoint(anthropicCompatEndpoint{baseURL: "https://a.example"}, "azure-url-a")
		assert.NotEqual(t, bfschemas.ModelProvider("azure-url-a"), other)
		endpoint, found := reg.lookup(string(other))
		assert.True(t, found)
		assert.Equal(t, "https://a.example", endpoint.baseURL)
		close(draining)
		<-done
		assert.Equal(t, bfschemas.ModelProvider("azure-url-a"), reg.registerEndpoint(anthropicCompatEndpoint{}, "azure-url-a"))
	}
}

// @scenario "A Messages call sent as a chat completion keeps its user and cache key"
func TestAzureOwnAddress_MessagesKeepUserAndCacheKey(t *testing.T) {
	long := strings.Repeat("u", 80)
	for _, route := range []string{"/deployments/", "/openai/v1/chat/completions"} {
		for _, stream := range []string{"", `"stream":true,`} {
			for user, want := range map[string]string{"user-1": "user-1", long: ""} {
				address := newOwnAddress(t, route)
				body := fmt.Sprintf(`{%s"model":"gpt-6-luna","max_tokens":50,"metadata":{"user_id":%q},"messages":[{"role":"user","content":"hi"}]}`, stream, user)
				req, cred := azureLunaRequest(domain.RequestTypeMessages, body), ownAddressCred(address.srv.URL, nil)
				if stream == "" {
					_, err := azureRouter(t).Dispatch(context.Background(), req, cred)
					require.NoError(t, err)
				} else {
					it, err := azureRouter(t).DispatchStream(context.Background(), req, cred)
					drainOwnStream(t, it, err)
				}
				calls := address.taken()
				sent := gjson.ParseBytes(calls[len(calls)-1].body)
				assert.Contains(t, calls[len(calls)-1].path, "/chat/completions")
				assert.Equal(t, want, sent.Get("user").String(), route)
				assert.NotEmpty(t, sent.Get("prompt_cache_key").String(), route)
				assert.LessOrEqual(t, len(sent.Get("prompt_cache_key").String()), 64)
			}
		}
	}
}
