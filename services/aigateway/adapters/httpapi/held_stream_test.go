package httpapi

import (
	"bytes"
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"go.uber.org/zap"

	"github.com/langwatch/langwatch/pkg/health"
	"github.com/langwatch/langwatch/services/aigateway/app"
	"github.com/langwatch/langwatch/services/aigateway/domain"
)

// slowGuardrail answers a response check after wait.
type slowGuardrail struct {
	wait    time.Duration
	verdict domain.GuardrailVerdict
	err     error
	stopped chan struct{}
	// started is closed when the check of the answer starts.
	started chan struct{}
	// until holds the check open until it is closed.
	until chan struct{}
}

func (slowGuardrail) EvaluatePre(context.Context, *domain.Bundle, *domain.Request) (domain.GuardrailVerdict, error) {
	return domain.GuardrailVerdict{Action: domain.GuardrailAllow}, nil
}

func (g slowGuardrail) EvaluatePost(ctx context.Context, _ *domain.Bundle, _ *domain.Request, _ *domain.Response) (domain.GuardrailVerdict, error) {
	if g.started != nil {
		close(g.started)
	}
	if g.until != nil {
		<-g.until
	}
	select {
	case <-time.After(g.wait):
		return g.verdict, g.err
	case <-ctx.Done():
		if g.stopped != nil {
			close(g.stopped)
		}
		return domain.GuardrailVerdict{}, ctx.Err()
	}
}

func (slowGuardrail) EvaluateChunk(context.Context, *domain.Bundle, *domain.Request, []byte) (domain.GuardrailVerdict, error) {
	return domain.GuardrailVerdict{}, errors.New("no chunk guardrail is attached")
}

var (
	passes = domain.GuardrailVerdict{Action: domain.GuardrailAllow}
	blocks = domain.GuardrailVerdict{Action: domain.GuardrailBlock, Message: "too rude"}
)

// streamedRoute is one streaming endpoint and the chunks its provider sends.
type streamedRoute struct {
	path, body string
	// contentType is the request's, when not JSON.
	contentType string
	chunks      []string
	raw         bool
	// sent is the whole answer as the caller gets it; beat is the keep-alive.
	sent, beat string
	// refused is how an error after the headers starts.
	refused string
}

const (
	chatChunk       = `{"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"function":{"arguments":"{}"}}]},"finish_reason":"tool_calls"}],"usage":{"total_tokens":3}}`
	anthropicChunk  = "event: message_stop\ndata: {\"type\":\"message_stop\"}\n\n"
	transcriptChunk = "data: {\"type\":\"transcript.text.done\",\"text\":\"hi\"}\n\n"
	geminiChunk     = "data: {\"candidates\":[{\"content\":{\"parts\":[{\"text\":\"hi\"}]},\"finishReason\":\"STOP\"}]}\r\n\r\n"
)

var streamedRoutes = map[string]streamedRoute{
	"chat completions": {
		path: "/v1/chat/completions", body: `{"model":"gpt-4","messages":[],"stream":true}`, chunks: []string{chatChunk},
		sent: "data: " + chatChunk + "\n\n" + "data: [DONE]\n\n", beat: ": keep-alive\n", refused: "event: error\ndata: ",
	},
	"messages": {
		path: "/v1/messages", body: `{"model":"gpt-4","messages":[],"stream":true}`, chunks: []string{anthropicChunk},
		raw: true, sent: anthropicChunk, beat: ": keep-alive\n", refused: "event: error\ndata: ",
	},
	"responses": {
		path: "/v1/responses", body: `{"model":"gpt-4","input":"hi","stream":true}`, chunks: []string{"{\"type\":\"response.completed\"}"},
		sent: "data: {\"type\":\"response.completed\"}\n\ndata: [DONE]\n\n", beat: ": keep-alive\n", refused: "event: error\ndata: ",
	},
	"transcriptions": {
		path: "/v1/audio/transcriptions", contentType: "multipart/form-data; boundary=part",
		body: "--part\r\nContent-Disposition: form-data; name=\"model\"\r\n\r\ngpt-4o-transcribe\r\n" +
			"--part\r\nContent-Disposition: form-data; name=\"stream\"\r\n\r\ntrue\r\n" +
			"--part\r\nContent-Disposition: form-data; name=\"file\"; filename=\"a.wav\"\r\n\r\nRIFF\r\n--part--\r\n",
		chunks: []string{transcriptChunk}, raw: true, sent: transcriptChunk, beat: ": keep-alive\n", refused: "event: error\ndata: ",
	},
	"Gemini": {
		path: "/v1beta/models/gemini-2.5-flash:streamGenerateContent?alt=sse", body: `{"contents":[]}`, chunks: []string{geminiChunk},
		raw: true, sent: geminiChunk, beat: "\n", refused: "{\"error\":{\"code\":403,",
	},
}

// eventStreamIter states the provider's own content type.
type eventStreamIter struct{ chunkStreamIter }

func (*eventStreamIter) StreamHeaders() map[string]string {
	return map[string]string{"Content-Type": "text/event-stream"}
}

func (route streamedRoute) router(guardrail slowGuardrail, heartbeat time.Duration) http.Handler {
	bundle := geminiBundle()
	bundle.Config.Guardrails.Post = []domain.GuardrailEntry{{ID: "guard_1"}}
	reg := health.New("test")
	reg.MarkStarted()
	return NewRouter(RouterDeps{
		App: app.New(
			app.WithAuth(&mockAuth{resolveFn: func(context.Context, string) (*domain.Bundle, error) { return bundle, nil }}),
			app.WithProviders(&mockProvider{streamFn: func(context.Context, *domain.Request, domain.Credential) (domain.StreamIterator, error) {
				chunks := make([][]byte, 0, len(route.chunks))
				for _, chunk := range route.chunks {
					chunks = append(chunks, []byte(chunk))
				}
				return &eventStreamIter{chunkStreamIter{chunks: chunks, isRaw: route.raw, usage: domain.Usage{TotalTokens: 3}}}, nil
			}}),
			app.WithGuardrails(guardrail),
			app.WithLogger(zap.NewNop()),
		),
		Logger: zap.NewNop(), Health: reg, HeartbeatInterval: heartbeat,
	})
}

func (route streamedRoute) request() *http.Request {
	req := httptest.NewRequest(http.MethodPost, route.path, bytes.NewReader([]byte(route.body)))
	if route.contentType != "" {
		req.Header.Set("Content-Type", route.contentType)
	}
	req.Header.Set("Authorization", "Bearer vk-lw-test")
	req.Header.Set("x-goog-api-key", "vk-lw-test")
	return req
}

func (route streamedRoute) serve(guardrail slowGuardrail, heartbeat time.Duration) *httptest.ResponseRecorder {
	rec := httptest.NewRecorder()
	route.router(guardrail, heartbeat).ServeHTTP(rec, route.request())
	return rec
}

// serveTwoBeats answers the check once the caller has had two keep-alives.
func (route streamedRoute) serveTwoBeats(verdict domain.GuardrailVerdict) *httptest.ResponseRecorder {
	rec := &beatRecorder{ResponseRecorder: httptest.NewRecorder(), second: make(chan struct{})}
	route.router(slowGuardrail{until: rec.second, verdict: verdict}, time.Millisecond).ServeHTTP(rec, route.request())
	return rec.ResponseRecorder
}

// beatRecorder closes second at the second flush.
type beatRecorder struct {
	*httptest.ResponseRecorder
	flushes int
	second  chan struct{}
}

func (r *beatRecorder) Flush() {
	r.ResponseRecorder.Flush()
	r.flushes++
	if r.flushes == 2 {
		close(r.second)
	}
}

// @scenario "a passing check releases the streamed answer unchanged"
func TestHeldStreamIsSentUnchanged(t *testing.T) {
	for name, route := range streamedRoutes {
		t.Run(name, func(t *testing.T) {
			rec := route.serve(slowGuardrail{verdict: passes}, 0)
			assert.Equal(t, http.StatusOK, rec.Code)
			assert.Equal(t, "text/event-stream", rec.Header().Get("Content-Type"))
			assert.Equal(t, route.sent, rec.Body.String())
			assert.Empty(t, rec.Header().Get("X-LangWatch-Heartbeat-Active"))
		})
	}
}

// @scenario "a failed check refuses the streamed answer before any of it is sent"
func TestHeldStreamRefusedKeepsItsStatus(t *testing.T) {
	for name, route := range streamedRoutes {
		t.Run(name, func(t *testing.T) {
			blocked := route.serve(slowGuardrail{verdict: blocks}, 0)
			assert.Equal(t, http.StatusForbidden, blocked.Code)
			assert.Contains(t, blocked.Header().Get("Content-Type"), "application/json")
			assert.Contains(t, blocked.Body.String(), "too rude")
			assert.NotContains(t, blocked.Body.String(), route.chunks[0])

			unjudged := route.serve(slowGuardrail{err: errors.New("no verdict in 12s")}, 0)
			assert.Equal(t, http.StatusServiceUnavailable, unjudged.Code)
			assert.Contains(t, unjudged.Body.String(), "guardrail_upstream_unavailable")
		})
	}
}

// @scenario "a long hold is kept alive, and refused inside the stream"
func TestLongHoldIsKeptAlive(t *testing.T) {
	for name, route := range streamedRoutes {
		t.Run(name, func(t *testing.T) {
			released := route.serveTwoBeats(passes)
			assert.Equal(t, http.StatusOK, released.Code)
			assert.Equal(t, "text/event-stream", released.Header().Get("Content-Type"))
			assert.Equal(t, "true", released.Header().Get("X-LangWatch-Heartbeat-Active"))
			beats, rest := strings.CutSuffix(released.Body.String(), route.sent)
			require.True(t, rest, released.Body.String())
			assert.GreaterOrEqual(t, strings.Count(beats, route.beat), 2)
			assert.Empty(t, strings.ReplaceAll(beats, route.beat, ""))

			blocked := route.serveTwoBeats(blocks)
			assert.Equal(t, http.StatusOK, blocked.Code)
			ending := strings.TrimLeft(strings.ReplaceAll(blocked.Body.String(), route.beat, ""), "\n")
			assert.True(t, strings.HasPrefix(ending, route.refused), ending)
			assert.Contains(t, ending, "too rude")
			assert.Contains(t, ending, "guardrail_blocked")
			assert.NotContains(t, blocked.Body.String(), route.chunks[0])
		})
	}
}

// @scenario "a caller that hangs up stops the check"
func TestHangUpStopsTheCheck(t *testing.T) {
	guardrail := slowGuardrail{wait: time.Minute, started: make(chan struct{}), stopped: make(chan struct{})}
	route := streamedRoutes["chat completions"]
	ctx, cancel := context.WithCancel(context.Background())
	done := serveAsync(route.router(guardrail, 0), httptest.NewRecorder(), route.request().WithContext(ctx))
	waitOrFatal(t, guardrail.started, "the answer was never checked")
	cancel()
	waitOrFatal(t, guardrail.stopped, "the check went on after the caller hung up")
	waitOrFatal(t, done, "the request went on after the caller hung up")
}

func TestGoogleErrorKeepsTheProvidersOwn(t *testing.T) {
	own := &domain.UpstreamError{StatusCode: 429, Body: []byte("{\n \"error\": {\"code\": 429, \"status\": \"RESOURCE_EXHAUSTED\"}\n}")}
	line := string(googleError(own))
	assert.JSONEq(t, string(own.Body), line)
	assert.Equal(t, len(line)-1, strings.Index(line, "\n"), "the error is one line")
}

func TestUnexpectedErrorsStayPrivate(t *testing.T) {
	refusal := string(errorEvent(publicError(context.Background(), errors.New("dial tcp 10.0.0.7: refused"))))
	assert.NotContains(t, refusal, "10.0.0.7")
	assert.Contains(t, refusal, "internal_error")
}

// brokenStream sends its chunks and then fails.
type brokenStream struct {
	chunkStreamIter
	err error
}

func (s *brokenStream) Err() error { return s.err }

// @scenario "a Gemini stream that breaks off ends with the error its clients raise on"
func TestBrokenStreamEndsAsItsClientsReadIt(t *testing.T) {
	failed := &domain.UpstreamError{StatusCode: 503, Body: []byte("{\"error\": {\"code\": 503, \"status\": \"UNAVAILABLE\"}}")}
	send := func(chunk string, format streamFormat) string {
		rec := httptest.NewRecorder()
		stream := &brokenStream{chunkStreamIter: chunkStreamIter{chunks: [][]byte{[]byte(chunk)}, isRaw: true}, err: failed}
		format.writeSSE(context.Background(), rec, stream)
		return rec.Body.String()
	}
	assert.Equal(t, geminiChunk+"{\"error\":{\"code\":503,\"status\":\"UNAVAILABLE\"}}\n", send(geminiChunk, geminiStream))
	assert.True(t, strings.HasPrefix(send(anthropicChunk, anthropicStream), anthropicChunk+"event: error\ndata: "))
}
