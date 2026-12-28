package httpapi

// Guardrails on the relayed live sockets, which book their session after the
// upgrade. Binds specs/ai-gateway/realtime-sessions.feature.

import (
	"context"
	"net/http"
	"sync"
	"sync/atomic"
	"testing"

	"github.com/coder/websocket"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/langwatch/langwatch/services/aigateway/app"
	"github.com/langwatch/langwatch/services/aigateway/domain"
)

const guardrailsNotAppliedHeader = "X-LangWatch-Guardrails-Not-Applied"

// blockingGuardrails blocks every check and counts the ones it was asked.
type blockingGuardrails struct{ checks atomic.Int64 }

func (g *blockingGuardrails) EvaluatePre(context.Context, *domain.Bundle, *domain.Request) (domain.GuardrailVerdict, error) {
	g.checks.Add(1)
	return domain.GuardrailVerdict{Action: domain.GuardrailBlock, Message: "blocked"}, nil
}

func (g *blockingGuardrails) EvaluatePost(context.Context, *domain.Bundle, *domain.Request, *domain.Response) (domain.GuardrailVerdict, error) {
	g.checks.Add(1)
	return domain.GuardrailVerdict{Action: domain.GuardrailBlock, Message: "blocked"}, nil
}

func (g *blockingGuardrails) EvaluateChunk(context.Context, *domain.Bundle, *domain.Request, []byte) (domain.GuardrailVerdict, error) {
	g.checks.Add(1)
	return domain.GuardrailVerdict{Action: domain.GuardrailBlock, Message: "blocked"}, nil
}

type liveSocketOpening struct {
	route, first string
	header       http.Header
	subprotocols []string
}

// liveSocketOpenings is every way a client opens the two live sockets.
func liveSocketOpenings() map[string]liveSocketOpening {
	googleKey := http.Header{}
	googleKey.Set("X-Goog-Api-Key", socketVirtualKey)
	return map[string]liveSocketOpening{
		"openai live, bearer": {route: "/v1/live/sessions", header: bearer(socketVirtualKey),
			first: `{"type":"session.start","session":{"model":"gpt-live-1","instructions":"blocked words"}}`},
		"openai live, key subprotocol": {route: "/v1/live/sessions",
			subprotocols: []string{"realtime", socketKeySubprotocol + socketVirtualKey},
			first:        `{"type":"session.start","session":{"model":"gpt-live-1"}}`},
		"gemini create, google key header": {route: interactionsRoute, header: googleKey,
			first: `{"event_type":"interaction.create","model":"gemini-live-duplex-1","system_instruction":"blocked words"}`},
		"gemini connect, bearer": {route: interactionsRoute + "?model=gemini/gemini-live-duplex-1", header: bearer(socketVirtualKey),
			first: `{"event_type":"interaction.connect","id":"int_1"}`},
	}
}

// @scenario "A live socket's upgrade answer says guardrails were not applied"
func TestLiveSocketsSayGuardrailsWereNotApplied(t *testing.T) {
	t.Parallel()
	for name, direction := range map[string]domain.GuardrailsConfig{
		"request":      {Pre: []domain.GuardrailEntry{{ID: "gr_1", Evaluator: "acme/block"}}},
		"response":     {Post: []domain.GuardrailEntry{{ID: "gr_1", Evaluator: "acme/block"}}},
		"stream chunk": {StreamChunk: []domain.GuardrailEntry{{ID: "gr_1", Evaluator: "acme/block"}}},
	} {
		for opening, socket := range liveSocketOpenings() {
			t.Run(name+"/"+opening, func(t *testing.T) {
				t.Parallel()
				guardrails := &blockingGuardrails{}
				g := newSocketGateway(t, &brokerWorld{config: domain.BundleConfig{Guardrails: direction}}, nil,
					app.WithGuardrails(guardrails))

				client, resp, err := g.dial(socket.route, socket.header, socket.subprotocols...)
				require.NoError(t, err)
				assert.Equal(t, http.StatusSwitchingProtocols, resp.StatusCode)
				assert.Equal(t, "realtime_session", resp.Header.Get(guardrailsNotAppliedHeader),
					"the caller is told in the upgrade answer, before any frame")
				require.NoError(t, client.Write(context.Background(), websocket.MessageText, []byte(socket.first)))

				assert.NotEmpty(t, g.vendor.frame(), "the session opens")
				assert.Zero(t, guardrails.checks.Load(), "no guardrail runs on a live session")
			})
		}
	}
}

// @scenario "A live socket on a key without guardrails carries no skip header"
func TestLiveSocketsWithoutGuardrailsCarryNoSkipHeader(t *testing.T) {
	t.Parallel()
	for opening, socket := range liveSocketOpenings() {
		t.Run(opening, func(t *testing.T) {
			t.Parallel()
			g := newSocketGateway(t, &brokerWorld{}, nil, app.WithGuardrails(&blockingGuardrails{}))

			client, resp, err := g.dial(socket.route, socket.header, socket.subprotocols...)
			require.NoError(t, err)
			_, present := resp.Header[http.CanonicalHeaderKey(guardrailsNotAppliedHeader)]
			assert.False(t, present, "a key without guardrails skipped nothing")
			require.NoError(t, client.Write(context.Background(), websocket.MessageText, []byte(socket.first)))
			assert.NotEmpty(t, g.vendor.frame())
		})
	}
}

func TestRealtimeSocketStillSaysGuardrailsWereNotApplied(t *testing.T) {
	t.Parallel()
	guardrails := &blockingGuardrails{}
	g := newSocketGateway(t, &brokerWorld{config: domain.BundleConfig{Guardrails: domain.GuardrailsConfig{
		Pre: []domain.GuardrailEntry{{ID: "gr_1", Evaluator: "acme/block"}},
	}}}, nil, app.WithGuardrails(guardrails))

	_, resp, err := g.dial("/v1/realtime?model=gpt-realtime", bearer(socketVirtualKey))
	require.NoError(t, err)
	assert.Equal(t, []string{"realtime_session"}, resp.Header.Values(guardrailsNotAppliedHeader), "sent once, not twice")
	assert.Zero(t, guardrails.checks.Load())
}

// spanRecorder keeps the parameters every customer span ended with.
type spanRecorder struct {
	mu    sync.Mutex
	ended []domain.AITraceParams
}

func (s *spanRecorder) BeginSpan(ctx context.Context, _ string, _ domain.RequestType) (context.Context, string) {
	return ctx, ""
}

func (s *spanRecorder) EndSpan(_ context.Context, params domain.AITraceParams) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.ended = append(s.ended, params)
}

func (s *spanRecorder) only(t *testing.T) domain.AITraceParams {
	t.Helper()
	s.mu.Lock()
	defer s.mu.Unlock()
	require.Len(t, s.ended, 1)
	return s.ended[0]
}

// @scenario "The session's span records that guardrails were not applied"
func TestLiveSocketSpanRecordsGuardrailsNotApplied(t *testing.T) {
	t.Parallel()
	for name, tc := range map[string]struct {
		guardrails domain.GuardrailsConfig
		want       string
	}{
		"key with guardrails":    {domain.GuardrailsConfig{Pre: []domain.GuardrailEntry{{ID: "gr_1", Evaluator: "acme/block"}}}, "realtime_session"},
		"key without guardrails": {domain.GuardrailsConfig{}, ""},
	} {
		for opening, socket := range liveSocketOpenings() {
			t.Run(name+"/"+opening, func(t *testing.T) {
				t.Parallel()
				spans := &spanRecorder{}
				g := newSocketGateway(t, &brokerWorld{config: domain.BundleConfig{Guardrails: tc.guardrails}}, nil,
					app.WithGuardrails(&blockingGuardrails{}), app.WithTraces(spans))
				client, _, err := g.dial(socket.route, socket.header, socket.subprotocols...)
				require.NoError(t, err)
				require.NoError(t, client.Write(context.Background(), websocket.MessageText, []byte(socket.first)))
				require.NotEmpty(t, g.vendor.frame())

				assert.Equal(t, tc.want, spans.only(t).GuardrailsNotApplied)
			})
		}
	}
}
