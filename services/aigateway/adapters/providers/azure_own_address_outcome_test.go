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
	"go.uber.org/zap"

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
	var answer strings.Builder
	for stream.Next(context.Background()) {
		answer.Write(stream.Chunk())
	}
	if err := stream.Err(); err != nil && !errors.Is(err, io.EOF) {
		return azureAnswerStatus(nil, err), ""
	}
	if !strings.Contains(answer.String(), "yes") {
		return http.StatusNoContent, ""
	}
	return http.StatusOK, ""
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
	router, err := NewBifrostRouter(context.Background(), BifrostOptions{Logger: zap.NewNop()})
	require.NoError(t, err)
	t.Cleanup(func() {
		// A call that is held up holds up the close as well.
		closed := make(chan struct{})
		go func() { defer close(closed); router.Close() }()
		select {
		case <-closed:
		case <-time.After(5 * time.Second):
		}
	})
	call := func(team, text string) error {
		body := `{"model":"gpt-6-luna","messages":[{"role":"user","content":"` + text + `"}]}`
		_, err := router.Dispatch(context.Background(), azureLunaRequest(domain.RequestTypeChat, body), ownAddressCred(srv.URL+"/"+team, nil))
		return err
	}
	// in fails the test when a call does not end, also where it ignores its context.
	in := func(done <-chan error) {
		t.Helper()
		select {
		case err := <-done:
			require.NoError(t, err)
		case <-time.After(5 * time.Second):
			require.FailNow(t, "a call was held up")
		}
	}
	start := func(team, text string) <-chan error {
		done := make(chan error, 1)
		go func() { done <- call(team, text) }()
		return done
	}
	long := start("first", "wait")
	select {
	case <-started:
	case err := <-long:
		require.FailNow(t, "the long call ended early", err)
	}
	for i := range azureMaxEndpoints + 1 {
		in(start(fmt.Sprintf("team%d", i), "hi"))
	}

	for range 3 {
		in(start("first", "hi"))
	}
	unblock()
	in(long)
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

// @scenario "A Messages call sent as a chat completion keeps its stop sequences"
func TestAzureOwnAddress_MessagesKeepStopSequences(t *testing.T) {
	for _, metadata := range []string{"", `"metadata":{"user_id":"user-1"},`} {
		for _, stream := range []string{"", `"stream":true,`} {
			address := newOwnAddress(t, "/openai/v1/chat/completions")
			body := `{` + stream + metadata + `"model":"gpt-6-luna","max_tokens":50,"stop_sequences":["END"],"top_k":5,"messages":[{"role":"user","content":"hi"}]}`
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
			assert.JSONEq(t, `["END"]`, sent.Get("stop").Raw, metadata+stream)
			assert.False(t, sent.Get("top_k").Exists(), "a parameter chat completions do not have is left out")
			assert.Equal(t, metadata != "", sent.Get("user").Exists())
		}
	}
}
