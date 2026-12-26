package providers

import (
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"github.com/tidwall/gjson"

	"github.com/langwatch/langwatch/services/aigateway/domain"
)

// Spec: specs/model-providers/mistral-provider.feature

// @scenario "Mistral's own string forms are kept behind a base URL"
func TestMistral_StringFormsAreKeptBehindABaseURL(t *testing.T) {
	const fields = `"messages":[{"role":"user","content":[{"type":"image_url","image_url":"https://x.test/a.png"},{"type":"input_audio","input_audio":"AAAA"}]}]`
	sent, err := sentToMistral(t, mistralSend{kind: domain.RequestTypeChat, model: "mistral-5-nano", fields: fields, baseURL: true})
	require.NoError(t, err)
	want := `{"model":"mistral-5-nano","stream":false,` + fields + `}`
	if sent != want {
		t.Errorf("sent %s, want %s", sent, want)
	}

	sent, err = sentToMistral(t, mistralSend{kind: domain.RequestTypeChat, model: "mistral-5-nano", fields: fields})
	require.ErrorIs(t, err, domain.ErrBadRequest)
	assert.Empty(t, sent)
}

// @scenario "Earlier turns keep only what Mistral reads"
func TestMistral_HistoryKeepsMistralsOwnFields(t *testing.T) {
	const (
		call     = `{"id":"abc123def","type":"function","function":{"name":"f","arguments":"{}"}}`
		thinking = `{"type":"thinking","thinking":[{"type":"text","text":"hm"}]}`
		cite     = `{"type":"reference","reference_ids":[1]}`
		user     = `{"role":"user","content":"hi"}`
	)
	cases := []struct{ name, message, want string }{
		{"prefix", `{"role":"assistant","content":"yo","prefix":true}`, `{"role":"assistant","content":"yo","prefix":true}`},
		{"tool name", `{"role":"tool","tool_call_id":"abc123def","name":"f","content":"x"}`, `{"role":"tool","tool_call_id":"abc123def","name":"f","content":"x"}`},
		{"thinking and references", `{"role":"assistant","reasoning_content":"hm","content":[` + thinking + `,` + cite + `]}`, `{"role":"assistant","content":[` + thinking + `,` + cite + `]}`},
		{"thinking in a system turn", `{"role":"developer","content":[` + thinking + `]}`, `{"role":"system","content":[` + thinking + `]}`},
		{
			"another provider's tool call fields",
			`{"role":"assistant","content":"","tool_calls":[{"id":"abc123def","type":"function","function":{"name":"f","arguments":"{}"},"extra_content":{"google":{"thought_signature":"x"}}}]}`,
			`{"role":"assistant","content":"","tool_calls":[` + call + `]}`,
		},
		{"a turn with reasoning alone", `{"role":"assistant","reasoning_content":"hm"}`, ""},
		{"a turn with reasoning and null content", `{"role":"assistant","content":null,"reasoning_content":"hm"}`, ""},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			eachMistralRoute(t, func(t *testing.T, stream, baseURL bool) {
				t.Helper()
				sent, err := sentToMistral(t, mistralSend{
					kind: domain.RequestTypeChat, model: "mistral-5-nano", stream: stream, baseURL: baseURL,
					fields: `"messages":[` + user + `,` + c.message + `,` + user + `]`,
				})
				require.NoError(t, err)
				want := "[" + user + "," + c.want + "," + user + "]"
				if c.want == "" {
					want = "[" + user + "," + user + "]"
				}
				// Bifrost numbers the tool calls it converts, which Mistral takes.
				settled := strings.ReplaceAll(gjson.Get(sent, "messages").Raw, `"index":0,`, "")
				assert.JSONEq(t, want, settled)
			})
		})
	}
}

// @scenario "A converted call keeps its other parameters"
func TestMistral_ConvertedCallKeepsItsOtherParameters(t *testing.T) {
	const (
		schema   = `{"type":"object","properties":{"q":{"type":"string"}},"required":["q"]}`
		messages = `"messages":[{"role":"user","content":[` + mistralPDF + `]}]`
		tools    = `"tools":[{"type":"function","function":{"name":"look","parameters":` + schema + `}}]`
		file     = `"filename":"document.pdf","file_data":"` + pdfDataURL + `"`
	)
	cases := []struct {
		kind         domain.RequestType
		fields, want string
	}{
		{
			domain.RequestTypeChat,
			`"messages":[{"role":"user","content":[{"type":"file","file":{` + file + `}}]}],` + tools + `,"tool_choice":"auto","parallel_tool_calls":false,"max_completion_tokens":300,"temperature":0.2,"top_p":0.9,"frequency_penalty":0.1,"presence_penalty":0.3,"stop":["END"],"reasoning_effort":"low","response_format":{"type":"json_object"}`,
			`{"model":"mistral-5-nano",` + messages + `,` + tools + `,"tool_choice":"auto","parallel_tool_calls":false,"max_tokens":300,"temperature":0.2,"top_p":0.9,"frequency_penalty":0.1,"presence_penalty":0.3,"stop":["END"],"reasoning_effort":"high","response_format":{"type":"json_object"}}`,
		},
		{
			domain.RequestTypeResponses,
			`"input":[{"role":"user","content":[{"type":"input_file",` + file + `}]}],"tools":[{"type":"function","name":"look","parameters":` + schema + `}],"tool_choice":"auto","parallel_tool_calls":false,"max_output_tokens":300,"temperature":0.2,"top_p":0.9,"reasoning":{"effort":"low"},"text":{"format":{"type":"json_object"}}`,
			`{"model":"mistral-5-nano",` + messages + `,` + tools + `,"tool_choice":"auto","parallel_tool_calls":false,"max_tokens":300,"temperature":0.2,"top_p":0.9,"reasoning_effort":"high","response_format":{"type":"json_object"}}`,
		},
		{
			domain.RequestTypeMessages,
			`"messages":[{"role":"user","content":[{"type":"document","title":"document.pdf","source":{"type":"base64","media_type":"application/pdf","data":"JVBERi0xLjQK"}}]}],"tools":[{"name":"look","input_schema":` + schema + `}],"tool_choice":{"type":"auto"},"max_tokens":300,"temperature":0.2,"top_p":0.9,"stop_sequences":["END"]`,
			`{"model":"mistral-5-nano",` + messages + `,` + tools + `,"tool_choice":"auto","max_tokens":300,"temperature":0.2,"top_p":0.9,"stop":["END"]}`,
		},
	}
	for _, c := range cases {
		t.Run(string(c.kind), func(t *testing.T) {
			for _, baseURL := range []bool{false, true} {
				sent, err := sentToMistral(t, mistralSend{kind: c.kind, model: "mistral-5-nano", fields: c.fields, baseURL: baseURL})
				require.NoError(t, err)
				want := c.want
				if baseURL {
					want = strings.NewReplacer(`"max_tokens"`, `"max_completion_tokens"`, `"reasoning_effort":"high"`, `"reasoning_effort":"low"`).Replace(want)
				}
				if baseURL && c.kind == domain.RequestTypeChat {
					want = `{"stream":false,` + want[1:]
				}
				assert.JSONEq(t, want, sent)
			}
		})
	}
}

// @scenario "A cache marker on a whole message is left out"
func TestMistral_MessageCacheMarkerIsLeftOut(t *testing.T) {
	const marker = `"content":"yo","cache_control":{"type":"ephemeral"}}`
	eachMistralRoute(t, func(t *testing.T, stream, baseURL bool) {
		t.Helper()
		sent, err := sentToMistral(t, mistralSend{
			kind: domain.RequestTypeChat, model: "mistral-5-nano", stream: stream, baseURL: baseURL,
			fields: `"messages":[{"role":"system",` + marker + `,{"role":"user",` + marker + `]`,
		})
		require.NoError(t, err)
		content := `[{"type":"text","text":"yo"}]`
		if baseURL {
			content = `"yo"`
		}
		assert.JSONEq(t, `[{"role":"system","content":`+content+`},{"role":"user","content":`+content+`}]`, gjson.Get(sent, "messages").Raw)
	})
}

// @scenario "Behind a base URL the caller's limits and effort go out as sent"
func TestMistral_LimitsAndEffortBehindABaseURL(t *testing.T) {
	const fields = `"messages":[{"role":"user","content":"hi"}],"max_tokens":10,"max_completion_tokens":20,"reasoning_effort":"low"`
	for baseURL, want := range map[bool]string{
		true:  `{"model":"mistral-5-nano","stream":false,` + fields + `}`,
		false: `{"model":"mistral-5-nano","messages":[{"role":"user","content":"hi"}],"max_tokens":20,"reasoning_effort":"high"}`,
	} {
		sent, err := sentToMistral(t, mistralSend{kind: domain.RequestTypeChat, model: "mistral-5-nano", fields: fields, baseURL: baseURL})
		require.NoError(t, err)
		assert.JSONEq(t, want, sent)
	}
}
