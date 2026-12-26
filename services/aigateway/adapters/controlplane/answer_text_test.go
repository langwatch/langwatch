package controlplane

import (
	"strings"
	"testing"
)

// frames writes a streamed answer the way the provider sends it.
func frames(events ...string) string {
	return "data: " + strings.Join(events, "\n\ndata: ") + "\n\n"
}

const (
	answerWords    = "Mail ana@acme.test"
	answerCall     = `{"to":"ana@acme.test"}`
	answerCallText = `"{\"to\":\"ana@acme.test\"}"`
)

// sameAnswer is one text and one tool call in every format the gateway serves.
var sameAnswer = map[string]string{
	"chat": `{"id":"c1","model":"m","choices":[{"index":0,"message":{"role":"assistant","content":"` + answerWords + `",
		"reasoning_content":"hidden","tool_calls":[{"id":"call_1","type":"function",
		"function":{"name":"send","arguments":` + answerCallText + `}}]}}],"usage":{"total_tokens":9}}`,
	"chat, streamed": `{"id":"c1","choices":[{"index":0,"delta":{"role":"assistant","content":""}}]}` +
		`{"choices":[{"index":0,"delta":{"content":"Mail ana"}}]}{"choices":[{"index":0,"delta":{"content":"@acme.test"}}]}` +
		`{"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":"call_1","function":{"name":"send","arguments":""}}]}}]}` +
		`{"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"function":{"arguments":"{\"to\":\"ana"}}]}}]}` +
		`{"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"function":{"arguments":"@acme.test\"}"}}]}}]}` +
		`{"choices":[],"usage":{"total_tokens":9}}`,
	"Responses": `{"id":"r1","object":"response","output":[{"type":"reasoning","summary":[{"text":"hidden"}]},
		{"type":"message","content":[{"type":"output_text","text":"` + answerWords + `"}]},
		{"type":"function_call","call_id":"call_1","name":"send","arguments":` + answerCallText + `}]}`,
	"Responses, streamed": `{"type":"response.created","response":{"id":"r1","output":[]}}` +
		`{"type":"response.reasoning_summary_text.delta","output_index":0,"delta":"hidden"}` +
		`{"type":"response.output_text.delta","output_index":1,"content_index":0,"delta":"Mail ana"}` +
		`{"type":"response.output_text.delta","output_index":1,"content_index":0,"delta":"@acme.test"}` +
		`{"type":"response.output_text.done","output_index":1,"content_index":0,"text":"` + answerWords + `"}` +
		`{"type":"response.output_item.added","output_index":2,"item":{"type":"function_call","name":"send","arguments":""}}` +
		`{"type":"response.function_call_arguments.delta","output_index":2,"delta":` + answerCallText + `}` +
		`{"type":"response.completed","response":{"output":[{"type":"reasoning"},{"type":"message","content":[
			{"type":"output_text","text":"` + answerWords + `"}]},{"type":"function_call","name":"send","arguments":` + answerCallText + `}]}}`,
	"Responses, streamed with the answer only at its end": `{"type":"response.completed","response":{"output":[
		{"type":"message","content":[{"type":"output_text","text":"` + answerWords + `"}]},
		{"type":"function_call","name":"send","arguments":` + answerCallText + `}]}}`,
	"Anthropic": `{"id":"m1","type":"message","content":[{"type":"thinking","thinking":"hidden","signature":"s"},
		{"type":"text","text":"` + answerWords + `"},{"type":"tool_use","id":"t1","name":"send","input":` + answerCall + `}]}`,
	"Anthropic, streamed": "event: message_start\n" + frames(`{"type":"message_start","message":{"id":"m1","content":[]}}`) +
		": ping\n\n" + frames(
		`{"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":"hidden"}}`,
		`{"type":"content_block_start","index":1,"content_block":{"type":"text","text":""}}`,
		`{"type":"content_block_delta","index":1,"delta":{"type":"text_delta","text":"Mail ana"}}`,
		`{"type":"content_block_delta","index":1,"delta":{"type":"text_delta","text":"@acme.test"}}`,
		`{"type":"content_block_start","index":2,"content_block":{"type":"tool_use","id":"t1","name":"send","input":{}}}`,
		`{"type":"content_block_delta","index":2,"delta":{"type":"input_json_delta","partial_json":`+answerCallText+`}}`,
		`{"type":"message_stop"}`),
	"Gemini": `{"candidates":[{"content":{"parts":[{"text":"hidden","thought":true},{"text":"` + answerWords + `"},
		{"functionCall":{"name":"send","args":` + answerCall + `}}]}}]}`,
	"Gemini, streamed": frames(
		`{"candidates":[{"content":{"parts":[{"text":"Mail ana"}]}}]}`,
		`{"candidates":[{"content":{"parts":[{"text":"@acme.test"}]}}]}`,
		`{"candidates":[{"content":{"parts":[{"functionCall":{"name":"send","args":`+answerCall+`}}]}}]}`),
	"Gemini, streamed as a list": `[{"candidates":[{"content":{"parts":[{"text":"Mail ana"}]}}]},
		{"candidates":[{"content":{"parts":[{"text":"@acme.test"},{"functionCall":{"name":"send","args":` + answerCall + `}}]}}]}]`,
}

/** @scenario "a response guardrail reads the text and the tool calls of every format" */
/** @scenario "a streamed answer is read as the same answer in one piece" */
func TestAnswerTextIsTheSameInEveryFormat(t *testing.T) {
	const want = answerWords + "\nsend\n" + answerCall
	for name, body := range sameAnswer {
		t.Run(name, func(t *testing.T) {
			if got := answerText([]byte(body)); got != want {
				t.Errorf("judged %q, want %q", got, want)
			}
		})
	}
}

func TestAnswerTextReadsEveryChoiceWhole(t *testing.T) {
	streamed := `{"choices":[{"index":0,"delta":{"content":"a"}},{"index":1,"delta":{"content":"b"}}]}` +
		`{"choices":[{"index":1,"delta":{"content":"2"}}]}{"choices":[{"index":0,"delta":{"content":"1"}}]}`
	if got := answerText([]byte(streamed)); got != "a1\nb2" {
		t.Errorf("judged %q", got)
	}
}

/** @scenario "the tools the model ran itself are judged like any other call" */
func TestAnswerTextReadsBuiltInCalls(t *testing.T) {
	const action = `{"type":"search","query":"ana home address"}`
	const said = `{"type":"message","content":[{"type":"output_text","text":"Done"}]}`
	search := `{"type":"web_search_call","id":"ws_1","status":"completed","action":` + action + `}`
	for name, test := range map[string]struct{ body, want string }{
		"a web search": {`{"output":[` + search + `,` + said + `]}`, "Done\nweb_search\n" + action},
		"a web search, streamed": {
			`{"type":"response.output_item.added","output_index":0,"item":{"type":"web_search_call","id":"ws_1","status":"in_progress"}}` +
				`{"type":"response.output_item.done","output_index":0,"item":` + search + `}` +
				`{"type":"response.output_text.delta","output_index":1,"content_index":0,"delta":"Done"}` +
				`{"type":"response.completed","response":{"output":[` + search + `,` + said + `]}}`,
			"Done\nweb_search\n" + action,
		},
		"a file search": {`{"output":[{"type":"file_search_call","queries":["salary"],"results":null}]}`, "file_search\n[\"salary\"]"},
		"code":          {`{"output":[{"type":"code_interpreter_call","code":"1+1","outputs":null}]}`, "code_interpreter\n1+1"},
		"a picture":     {`{"output":[{"type":"image_generation_call","id":"ig_1","status":"completed","result":"iVBO"}]}`, "image_generation"},
		"an unknown tool": {
			`{"output":[{"type":"fax_call","number":"555"},` + said + `]}`,
			"Done\nfax\n" + `{"type":"fax_call","number":"555"}`,
		},
	} {
		t.Run(name, func(t *testing.T) {
			if got := answerText([]byte(test.body)); got != test.want {
				t.Errorf("judged %q, want %q", got, test.want)
			}
		})
	}
}

func TestAnswerTextPutsCallsAfterTheText(t *testing.T) {
	for name, body := range map[string]string{
		"whole": `{"content":[{"type":"tool_use","name":"send","input":{}},{"type":"text","text":"Done"}]}`,
		"streamed": frames(
			`{"type":"content_block_start","index":0,"content_block":{"type":"tool_use","name":"send","input":{}}}`,
			`{"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":""}}`,
			`{"type":"content_block_start","index":1,"content_block":{"type":"text","text":""}}`,
			`{"type":"content_block_delta","index":1,"delta":{"type":"text_delta","text":"Done"}}`),
	} {
		t.Run(name, func(t *testing.T) {
			if got := answerText([]byte(body)); got != "Done\nsend\n{}" {
				t.Errorf("judged %q", got)
			}
		})
	}
}

/** @scenario "an answer the gateway cannot read is judged as it came" */
func TestAnswerTextFallsBackToTheWholeBody(t *testing.T) {
	for name, body := range map[string]string{
		"an unknown shape":       `{"unexpected":true}`,
		"only reasoning":         `{"content":[{"type":"thinking","thinking":"hm"}]}`,
		"a cut answer":           `{"choices":[{"delta":{"content":"a"}}]}{"choices":[{"del`,
		"a cut frame":            frames(`{"candidates":[{"content":{"parts":[{"text":"a"}]}}]}`, `{"candidates":[{"co`),
		"plain text":             "1\n00:00:01,000 --> 00:00:02,000\nHello\n",
		"a line that is not SSE": "data: {\"choices\":[{\"delta\":{\"content\":\"a\"}}]}\n\nsecret text",
	} {
		t.Run(name, func(t *testing.T) {
			if got := answerText([]byte(body)); got != body {
				t.Errorf("judged %q, want the body as it is", got)
			}
		})
	}
}
