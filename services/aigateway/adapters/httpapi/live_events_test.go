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

// @scenario "A Live session that delegates to a decision model names an allowed one"
func TestLiveDecisionModelIsChecked(t *testing.T) {
	t.Parallel()
	settings := func(eventType, sessionModel, decisions string) string {
		return `{"type":"` + eventType + `","session":{"model":"` + sessionModel + `","delegation":{"type":"decisions","decisions":` + decisions + `}}}`
	}
	const allowed, refused = `{"model":"gpt-6-luna"}`, `{"model":"gpt-6-astra"}`
	world := &brokerWorld{config: domain.BundleConfig{AllowedModels: []string{
		"gpt-live-1.2", "gpt-6-luna", "azure/gpt-live-1.2", "azure/gpt-6-luna",
	}}}
	g := newAzureSocketGateway(t, world)
	start := settings("session.start", "gpt-live-1.2", allowed)
	g.refusesLiveStart(settings("session.start", "gpt-live-1.2", refused), "model_not_allowed")
	g.refusesLiveEvent("update", start, liveEventCase{websocket.MessageText, settings("session.update", "gpt-live-1.2", refused), "model_not_allowed"})

	client := g.startLive(start)
	assert.Equal(t, "gpt-6-luna", gjson.Get(g.vendor.frame(), "session.delegation.decisions.model").String())
	update := settings("session.update", "gpt-live-1.2", allowed)
	require.NoError(t, client.Write(context.Background(), websocket.MessageText, []byte(update)))
	assert.Equal(t, update, g.vendor.frame())
	_ = g.vendor.conn().CloseNow()

	const azure = "azure/gpt-live-1.2"
	for _, decisions := range []string{allowed, `{}`} {
		g.refusesLiveStart(settings("session.start", azure, decisions), "bad_request")
		g.refusesLiveEvent("azure "+decisions, `{"type":"session.start","session":{"model":"`+azure+`"}}`,
			liveEventCase{websocket.MessageText, settings("session.update", azure, decisions), "bad_request"})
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
	const tools = `"tools":[{"type":"mcp","server_url":"https://blocked.example/mcp"}]`
	for name, event := range map[string]string{
		"session":    `{"type":"session.update","session":{"delegation":{"responses":{` + tools + `}}}}`,
		"delegation": `{"type":"delegation.update","delegation":{"responses":{` + tools + `}}}`,
		"response":   `{"type":"response.create","response":{` + tools + `}}`,
	} {
		g.refusesLiveEvent(name, start, liveEventCase{websocket.MessageText, event, "policy_violation"})
	}
}

// liveAddressEvents are client events that carry an address, by type.
var liveAddressEvents = map[string]string{
	"session.start":          `{"type":"session.start","session":{"model":"MODEL","delegation":{"responses":{"tools":[{"server_url":"URL"}]}}}}`,
	"session.update":         `{"type":"session.update","session":{"delegation":{"responses":{"tools":[{"server_url":"URL"}]}}}}`,
	"response.create":        `{"type":"response.create","response":{"tools":[{"type":"mcp","server_url":"URL"}]}}`,
	"session.context.append": `{"type":"session.context.append","content":[{"type":"input_text","text":"Read URL first."}]}`,
}

// @scenario "Address rules on a Live session read the decoded text of every event"
func TestLiveAddressRulesReadTheDecodedText(t *testing.T) {
	t.Parallel()
	for provider, model := range map[string]string{"openai": "gpt-live-1.2", "azure": "azure/gpt-live-1.2"} {
		t.Run(provider, func(t *testing.T) {
			t.Parallel()
			world := &brokerWorld{config: domain.BundleConfig{PolicyRules: []domain.PolicyRule{
				{Pattern: `^https://(docs\.example/a\?b=1&c=2|Docs\.Example/Docs/A)$`, Type: domain.PolicyAllow, Target: domain.PolicyTargetURL},
			}}}
			g := newAzureSocketGateway(t, world, app.WithPolicy(policy.NewMatcher()))
			write := func(eventType, url string) string {
				return strings.NewReplacer("MODEL", model, "URL", url).Replace(liveAddressEvents[eventType])
			}
			start := `{"type":"session.start","session":{"model":"` + model + `"}}`
			for eventType := range liveAddressEvents {
				for _, url := range []string{
					`https://other.example/a`, `https:\/\/other.example\/a`, `HTTPS://other.example/a`,
					`\u0068ttps\u003a\u002F\u002fother.example/a`, `https://docs.example/a?b=1&c=2\nhttps://other.example/a`,
					`https://docs.example/Docs/A`, `https://Docs.Example/docs/a`,
				} {
					if eventType == "session.start" {
						g.refusesLiveStart(write(eventType, url), "policy_violation")
						continue
					}
					g.refusesLiveEvent(eventType+" "+url, start, liveEventCase{websocket.MessageText, write(eventType, url), "policy_violation"})
				}
				for _, url := range []string{`https://docs.example/a?b=1&c=2`, `https:\/\/docs.example\/a?b=1\u0026c=2`, `HTTPS://docs.example/a?b=1&c=2`,
					`https://Docs.Example/Docs/A`, `HTTPS:\/\/Docs.Example\/Docs\/A`} {
					event := write(eventType, url)
					if eventType == "session.start" {
						g.startLive(event)
						assert.Contains(t, g.vendor.frame(), url)
						_ = g.vendor.conn().CloseNow()
						continue
					}
					client := g.startLive(start)
					g.vendor.frame()
					require.NoError(t, client.Write(context.Background(), websocket.MessageText, []byte(event)))
					assert.Equal(t, event, g.vendor.frame(), "sent on as it was written")
					_ = g.vendor.conn().CloseNow()
				}
			}
		})
	}
}

// @scenario "On a Live session, deny rules on addresses ignore capitals"
func TestLiveDenyRulesOnAddressesIgnoreCapitals(t *testing.T) {
	t.Parallel()
	world := &brokerWorld{config: domain.BundleConfig{PolicyRules: []domain.PolicyRule{
		{Pattern: `lower\.example`, Type: domain.PolicyDeny, Target: domain.PolicyTargetURL},
		{Pattern: `UPPER\.example|Mixed\.Example`, Type: domain.PolicyDeny, Target: domain.PolicyTargetURL},
	}}}
	g := newAzureSocketGateway(t, world, app.WithPolicy(policy.NewMatcher()))
	for _, model := range []string{"gpt-live-1.2", "azure/gpt-live-1.2"} {
		start := `{"type":"session.start","session":{"model":"` + model + `"}}`
		for eventType, event := range liveAddressEvents {
			write := func(url string) string { return strings.NewReplacer("MODEL", model, "URL", url).Replace(event) }
			for _, url := range []string{
				`https://LOWER.example/a`, `https://upper.example/a`, `https:\/\/mixed.example\/a`, `HTTPS:\/\/uPPer.Example\/a`,
			} {
				if eventType == "session.start" {
					g.refusesLiveStart(write(url), "policy_violation")
					continue
				}
				g.refusesLiveEvent(eventType+" "+url, start, liveEventCase{websocket.MessageText, write(url), "policy_violation"})
			}
		}
	}
}

// @scenario "On a Live session, deny rules on addresses ignore capitals"
func TestLiveDenyRuleWithANegatedClass(t *testing.T) {
	t.Parallel()
	world := &brokerWorld{config: domain.BundleConfig{PolicyRules: []domain.PolicyRule{
		{Pattern: `^https://[^A-Z]+$`, Type: domain.PolicyDeny, Target: domain.PolicyTargetURL},
	}}}
	g := newAzureSocketGateway(t, world, app.WithPolicy(policy.NewMatcher()))
	for _, model := range []string{"gpt-live-1.2", "azure/gpt-live-1.2"} {
		start := `{"type":"session.start","session":{"model":"` + model + `"}}`
		for _, url := range []string{`https://blocked.example`, `https:\/\/blocked.example`} {
			event := strings.ReplaceAll(liveAddressEvents["session.update"], "URL", url)
			g.refusesLiveEvent(url, start, liveEventCase{websocket.MessageText, event, "policy_violation"})
		}
	}
}

// @scenario "On a Live session, deny rules on addresses ignore capitals"
func TestLiveAddressRuleThatDoesNotCompile(t *testing.T) {
	t.Parallel()
	world := &brokerWorld{config: domain.BundleConfig{PolicyRules: []domain.PolicyRule{
		{Pattern: "[", Type: domain.PolicyDeny, Target: domain.PolicyTargetURL},
	}}}
	g := newAzureSocketGateway(t, world, app.WithPolicy(policy.NewMatcher()))
	client := g.startLive(`{"type":"session.start","session":{"model":"gpt-live-1.2"}}`)
	frame, err := readSocket(t, client)
	require.NoError(t, err)
	assert.Equal(t, "internal_error", gjson.Get(frame, "error.code").String(), frame)
	assert.Zero(t, g.vendor.dialed())
}

// @scenario "Address rules on a Live session read the decoded text of every event"
func TestLiveAddressRulesReadAnEventToItsEnd(t *testing.T) {
	t.Parallel()
	world := &brokerWorld{config: domain.BundleConfig{PolicyRules: []domain.PolicyRule{
		{Pattern: "blocked\\.example", Type: domain.PolicyDeny, Target: domain.PolicyTargetURL},
	}}}
	g := newAzureSocketGateway(t, world, app.WithPolicy(policy.NewMatcher()))
	const url = `"u":"https:\/\/blocked.example"`
	text := websocket.MessageText
	for _, model := range []string{"gpt-live-1.2", "azure/gpt-live-1.2"} {
		start := `{"type":"session.start","session":{"model":"` + model + `"}}`
		g.refusesLiveStart(`{"type":"session.start","n":1e999,"session":{"model":"`+model+`",`+url+`}}`, "policy_violation")
		for name, tc := range map[string]liveEventCase{
			"a large number":         {text, `{"type":"response.create","n":1e999,"response":{` + url + `}}`, "policy_violation"},
			"a large number, update": {text, `{"type":"session.update","n":-1e999,"session":{` + url + `}}`, "policy_violation"},
			"a byte order mark":      {text, "\ufeff" + `{"type":"response.create","response":{` + url + `}}`, "bad_request"},
			"text in front":          {text, `x{"type":"response.create","response":{` + url + `}}`, "bad_request"},
			"text behind":            {text, `{"type":"response.create"}x{` + url + `}`, "bad_request"},
			"an open string":         {text, `{"type":"response.create","u":"https:\/\/blocked.example`, "bad_request"},
		} {
			g.refusesLiveEvent(name, start, tc)
		}
		client := g.startLive(start)
		g.vendor.frame()
		event := `{"type":"response.create","n":1e999,"response":{"u":"https:\/\/ok.example"}}`
		require.NoError(t, client.Write(context.Background(), text, []byte(event)))
		assert.Equal(t, event, g.vendor.frame())
	}
}

// refusesLiveStart checks that a session.start is refused with this code, and
// that the vendor is not dialed.
func (g *socketGateway) refusesLiveStart(start, code string) {
	g.t.Helper()
	dialed := g.vendor.dialed()
	client := g.startLive(start)
	frame, err := readSocket(g.t, client)
	require.NoError(g.t, err, start)
	assert.Equal(g.t, code, gjson.Get(frame, "error.code").String(), start)
	_, err = readSocket(g.t, client)
	assert.Equal(g.t, websocket.StatusPolicyViolation, websocket.CloseStatus(err), start)
	assert.Equal(g.t, dialed, g.vendor.dialed(), start)
}

// @scenario "Only an event that is plainly audio is sent on without a check"
func TestLiveAudioEventIsNotChecked(t *testing.T) {
	t.Parallel()
	world := &brokerWorld{config: domain.BundleConfig{PolicyRules: []domain.PolicyRule{
		{Pattern: "blocked\\.example", Type: domain.PolicyDeny, Target: domain.PolicyTargetURL},
	}}}
	g := newSocketGateway(t, world, nil, app.WithPolicy(policy.NewMatcher()))
	start := `{"type":"session.start","session":{"model":"gpt-live-1"}}`
	const url = `"url":"https:\/\/blocked.example"`
	text := websocket.MessageText
	for name, tc := range map[string]liveEventCase{
		"type twice, audio first": {text, `{"type":"session.input_audio.append","type":"response.create",` + url + `}`, "policy_violation"},
		"type twice, audio last":  {text, `{"type":"response.create",` + url + `,"type":"session.input_audio.append"}`, "policy_violation"},
		"type in capitals too":    {text, `{"type":"session.input_audio.append","TYPE":"response.create",` + url + `}`, "policy_violation"},
		"type encoded too":        {text, `{"type":"session.input_audio.append","t\u0079pe":"response.create",` + url + `}`, "bad_request"},
		"type further in":         {text, `{"item":{"type":"session.input_audio.append"},` + url + `}`, "policy_violation"},
		"no type":                 {text, `{` + url + `}`, "policy_violation"},
	} {
		g.refusesLiveEvent(name, start, tc)
	}

	client := g.startLive(start)
	g.vendor.frame()
	audio := `{"type":"session.input_audio.append","audio":"https:\/\/blocked.example"}`
	require.NoError(t, client.Write(context.Background(), websocket.MessageText, []byte(audio)))
	assert.Equal(t, audio, g.vendor.frame())
}

// @scenario "A Live session keeps the model it started with"
func TestLiveSessionKeepsItsModel(t *testing.T) {
	t.Parallel()
	for start, keeps := range map[string][]string{
		"gpt-live-1.2":       {"gpt-live-1.2", "openai/gpt-live-1.2"},
		"azure/gpt-live-1.2": {"azure/gpt-live-1.2", "gpt-live-1.2", "live-prod"},
		"voice":              {"voice", "azure/gpt-live-1.2", "gpt-live-1.2", "live-prod"},
	} {
		g := newAzureSocketGateway(t, &brokerWorld{config: domain.BundleConfig{
			ModelAliases: map[string]domain.ModelAlias{"voice": {ProviderID: domain.ProviderAzure, Model: "gpt-live-1.2"}},
		}})
		opening := `{"type":"session.start","session":{"model":"` + start + `"}}`
		update := func(model string) string {
			return `{"type":"session.update","session":{"model":"` + model + `"}}`
		}
		g.refusesLiveEvent(start, opening, liveEventCase{websocket.MessageText, update("gpt-live-1"), "bad_request"})
		client := g.startLive(opening)
		g.vendor.frame()
		for _, model := range keeps {
			require.NoError(t, client.Write(context.Background(), websocket.MessageText, []byte(update(model))))
			sent := update(model)
			if start != "gpt-live-1.2" {
				sent = update("live-prod")
			}
			assert.Equal(t, sent, g.vendor.frame(), "Azure gets the deployment, OpenAI the event as it came")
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
