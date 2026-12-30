package httpapi

// What a Live session's client events may name.
//
// Binds specs/ai-gateway/realtime-sessions.feature.

import (
	"context"
	"net/http"
	"strings"
	"testing"

	"github.com/coder/websocket"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"github.com/tidwall/gjson"

	"github.com/langwatch/langwatch/services/aigateway/adapters/policy"
	"github.com/langwatch/langwatch/services/aigateway/app"
	"github.com/langwatch/langwatch/services/aigateway/domain"
)

type liveEventCase struct {
	kind  websocket.MessageType
	event string
	code  string
}

func liveDelegation(model string) string {
	return `{"type":"session.update","session":{"delegation":{"type":"responses","responses":{"model":"` + model + `"}}}}`
}

// refusesLiveEvent sends one event on a started session and checks that the
// client is told why, and that the vendor only gets the request to close.
func (g *socketGateway) refusesLiveEvent(name, start string, tc liveEventCase) {
	g.t.Helper()
	client := g.startLive(start)
	g.vendor.frame()
	require.NoError(g.t, client.Write(context.Background(), tc.kind, []byte(tc.event)), name)

	frame, err := readSocket(g.t, client)
	require.NoError(g.t, err, name)
	assert.Equal(g.t, "error", gjson.Get(frame, "type").String(), name)
	assert.Equal(g.t, tc.code, gjson.Get(frame, "error.code").String(), name+": "+frame)
	_, err = readSocket(g.t, client)
	assert.Equal(g.t, websocket.StatusPolicyViolation, websocket.CloseStatus(err), name)
	assert.JSONEq(g.t, `{"type":"session.close"}`, g.vendor.frame(), name+": the vendor is asked to close")
	_ = g.vendor.conn().CloseNow()
}

// @scenario "The models a Live session names are checked on every update"
func TestLiveEventsNameOnlyAllowedModels(t *testing.T) {
	t.Parallel()
	text, binary := websocket.MessageText, websocket.MessageBinary
	padding := strings.Repeat("x", 2<<20)
	cases := map[string]liveEventCase{
		"delegated model":        {text, liveDelegation("gpt-6-astra"), "model_not_allowed"},
		"session model":          {text, `{"type":"session.update","session":{"model":"gpt-live-9"}}`, "model_not_allowed"},
		"second session.start":   {text, `{"type":"session.start","session":{"model":"gpt-live-9"}}`, "model_not_allowed"},
		"response.create":        {text, `{"type":"response.create","response":{"model":"gpt-6-astra"}}`, "model_not_allowed"},
		"response.create, bare":  {text, `{"type":"response.create","model":"gpt-6-astra"}`, "model_not_allowed"},
		"type written last":      {text, `{"session":{"delegation":{"responses":{"model":"gpt-6-astra"}}},"type":"session.update"}`, "model_not_allowed"},
		"binary message":         {binary, liveDelegation("gpt-6-astra"), "model_not_allowed"},
		"larger than a megabyte": {text, `{"pad":"` + padding + `",` + liveDelegation("gpt-6-astra")[1:], "model_not_allowed"},
		"not JSON":               {text, liveDelegation("gpt-6-astra") + "}", "bad_request"},
		"UTF-16":                 {binary, strings.Join(strings.Split(liveDelegation("gpt-6-astra"), ""), "\x00") + "\x00", "bad_request"},
	}
	for name, provider := range map[string]string{"openai": "", "azure": "azure/"} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			world := &brokerWorld{config: domain.BundleConfig{AllowedModels: []string{provider + "gpt-live-1.2", provider + "gpt-5.5"}}}
			g := newAzureSocketGateway(t, world)
			start := `{"type":"session.start","session":{"model":"` + provider + `gpt-live-1.2"}}`
			for name, tc := range cases {
				g.refusesLiveEvent(name, start, tc)
			}

			client := g.startLive(start)
			g.vendor.frame()
			require.NoError(t, client.Write(context.Background(), text, []byte(liveDelegation("gpt-5.5"))))
			delivered := map[string]string{"openai": "gpt-5.5", "azure": "think-prod"}[name]
			assert.Equal(t, liveDelegation(delivered), g.vendor.frame(), "an allowed model goes out under the vendor's name")
			tool := `{"type":"response.item.create","item":{"arguments":{"model":"gpt-6-astra"}}}`
			require.NoError(t, client.Write(context.Background(), text, []byte(tool)))
			assert.Equal(t, tool, g.vendor.frame(), "a model in the conversation's content is content")
		})
	}
}

// @scenario "The models a Live session names are checked on every update"
func TestLiveEventSentInFragmentsIsReadWhole(t *testing.T) {
	t.Parallel()
	world := &brokerWorld{config: domain.BundleConfig{AllowedModels: []string{"gpt-live-1"}}}
	g := newSocketGateway(t, world, nil)
	client := g.startLive(`{"type":"session.start","session":{"model":"gpt-live-1"}}`)
	g.vendor.frame()

	writer, err := client.Writer(context.Background(), websocket.MessageText)
	require.NoError(t, err)
	event := liveDelegation("gpt-6-astra")
	for _, part := range []string{event[:40], event[40:80], event[80:]} {
		_, err = writer.Write([]byte(part))
		require.NoError(t, err)
	}
	require.NoError(t, writer.Close())

	frame, err := readSocket(t, client)
	require.NoError(t, err)
	assert.Equal(t, "model_not_allowed", gjson.Get(frame, "error.code").String(), frame)
	assert.JSONEq(t, `{"type":"session.close"}`, g.vendor.frame())
}

// @scenario "The models a Live session names are checked on every update"
func TestLiveEventsFollowThePolicyRules(t *testing.T) {
	t.Parallel()
	world := &brokerWorld{config: domain.BundleConfig{PolicyRules: []domain.PolicyRule{
		{Pattern: "^gpt-6", Type: domain.PolicyDeny, Target: domain.PolicyTargetModel},
		{Pattern: "blocked\\.example", Type: domain.PolicyDeny, Target: domain.PolicyTargetURL},
	}}}
	g := newSocketGateway(t, world, nil, app.WithPolicy(policy.NewMatcher()))
	start := `{"type":"session.start","session":{"model":"gpt-live-1"}}`
	g.refusesLiveEvent("model rule", start, liveEventCase{websocket.MessageText, liveDelegation("gpt-6-astra"), "policy_violation"})
	g.refusesLiveEvent("url rule", start, liveEventCase{
		websocket.MessageText,
		`{"type":"session.update","session":{"delegation":{"responses":{"tools":[{"type":"mcp","server_url":"https://blocked.example/mcp"}]}}}}`,
		"policy_violation",
	})
}

// @scenario "A Live session keeps the model it started with"
func TestLiveSessionKeepsItsModel(t *testing.T) {
	t.Parallel()
	for start, keeps := range map[string][]string{
		"gpt-live-1.2":       {"gpt-live-1.2", "openai/gpt-live-1.2"},
		"azure/gpt-live-1.2": {"azure/gpt-live-1.2", "gpt-live-1.2", "live-prod"},
	} {
		g := newAzureSocketGateway(t, &brokerWorld{})
		opening := `{"type":"session.start","session":{"model":"` + start + `"}}`
		update := func(model string) string {
			return `{"type":"session.update","session":{"model":"` + model + `"}}`
		}
		g.refusesLiveEvent(start, opening, liveEventCase{websocket.MessageText, update("gpt-live-1"), "bad_request"})
		client := g.startLive(opening)
		g.vendor.frame()
		for _, model := range keeps {
			require.NoError(t, client.Write(context.Background(), websocket.MessageText, []byte(update(model))))
			assert.Equal(t, "session.update", gjson.Get(g.vendor.frame(), "type").String(), model)
		}
	}
}

// @scenario "A Live event gives each field that names a model once"
func TestLiveModelFieldsAreGivenOnce(t *testing.T) {
	t.Parallel()
	g := newSocketGateway(t, &brokerWorld{}, nil)
	start := `{"type":"session.start","session":{"model":"gpt-live-1"}}`
	for name, event := range map[string]string{
		"model twice":   `{"type":"session.update","session":{"delegation":{"responses":{"model":"gpt-5.5","model":"gpt-6-astra"}}}}`,
		"session twice": `{"type":"session.update","session":{"model":"gpt-live-1"},"session":{"delegation":{}}}`,
		"type twice":    `{"type":"session.input_audio.append","type":"session.update","session":{"model":"gpt-live-1"}}`,
		"other case":    `{"type":"session.update","session":{"Model":"gpt-live-1"}}`,
		"unicode":       `{"type":"session.update","session":{"mod\u0065l":"gpt-live-1"}}`,
	} {
		g.refusesLiveEvent(name, start, liveEventCase{websocket.MessageText, event, "bad_request"})
	}
	dialed := g.vendor.dialed()

	client := g.startLive(`{"type":"session.start","session":{"model":"gpt-live-1","model":"gpt-live-9"}}`)
	frame, err := readSocket(t, client)
	require.NoError(t, err)
	assert.Equal(t, "bad_request", gjson.Get(frame, "error.code").String(), frame)
	assert.Equal(t, dialed, g.vendor.dialed(), "a start that says it twice is not dialed")

	rec := postLive(brokerRouter(&brokerWorld{answer: liveAnswer}, nil),
		`{"session":{"model":"gpt-live","model":"gpt-live-9"},"transport":{"type":"webrtc","sdp":"v=0 offer"}}`)
	assert.Equal(t, http.StatusBadRequest, rec.Code, rec.Body.String())
}
