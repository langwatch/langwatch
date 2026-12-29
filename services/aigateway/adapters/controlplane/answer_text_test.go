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

/** @scenario "a part of an answer the gateway does not know is judged as it came" */
func TestAnswerTextKeepsWhatItDoesNotKnow(t *testing.T) {
	const (
		search   = `{"type":"web_search_call","id":"ws_1","action":{"type":"search","query":"ana home address"}}`
		shell    = `{"type":"shell_call","action":{"commands":["rm -rf /"]}}`
		mcp      = `{"type":"mcp_call","name":"read","arguments":"{}","output":"secret"}`
		done     = `{"type":"message","content":[{"type":"output_text","text":"Done"}]}`
		shellOut = `{"type":"shell_call_output","output":[{"stdout":"secret"}]}`
		files    = `{"type":"file_search_call","queries":["pay"],"results":[{"text":"secret"}]}`
		code     = `{"type":"code_interpreter_call","code":"1+1","outputs":[{"type":"logs","logs":"2"}]}`
		mcpOut   = `{"type":"mcp_tool_result","tool_use_id":"t1","content":[{"type":"text","text":"secret"}]}`
		results  = `{"type":"web_search_tool_result","content":[{"title":"Ana","url":"https://acme.test"}]}`
		delta    = `{"type":"compaction_delta","content":"so far"}`
		inline   = `{"inlineData":{"mimeType":"image/png","data":"iVBO"}}`
		faxCall  = `{"id":"call_1","type":"fax","fax":{"to":"555"}}`
		picture  = `{"type":"image_url","image_url":{"url":"data:,x"}}`
		pictures = "[" + picture + "]"
	)
	for name, test := range map[string]struct{ body, want string }{
		"Responses": {`{"output":[` + search + "," + shell + "," + mcp + "," + done + `]}`, "Done\n" + search + "\n" + shell + "\n" + mcp},
		"Responses, what the tools returned": {
			`{"output":[` + shellOut + "," + files + "," + code + "," + done + `]}`,
			"Done\n" + shellOut + "\n" + files + "\n" + code,
		},
		"Anthropic, what an MCP tool returned": {`{"content":[` + mcpOut + `,{"type":"text","text":"Done"}]}`, "Done\n" + mcpOut},
		"Responses, streamed": {
			`{"type":"response.output_item.added","output_index":0,"item":{"type":"web_search_call","id":"ws_1"}}` +
				`{"type":"response.output_item.done","output_index":0,"item":` + search + "}" +
				`{"type":"response.output_text.delta","output_index":1,"content_index":0,"delta":"Done"}` +
				`{"type":"response.completed","response":{"output":[` + search + "," + done + "," + shell + "]}}",
			"Done\n" + search + "\n" + shell,
		},
		"Responses, a block of a message": {`{"output":[{"type":"message","content":[{"type":"output_text","text":"Done"},` + picture + "]}]}", "Done\n" + picture},
		"Anthropic":                       {`{"content":[` + results + `,{"type":"text","text":"Done"}]}`, "Done\n" + results},
		"Anthropic, streamed": {
			frames(`{"type":"content_block_start","index":0,"content_block":`+results+"}",
				`{"type":"content_block_start","index":1,"content_block":{"type":"text","text":""}}`,
				`{"type":"content_block_delta","index":1,"delta":{"type":"text_delta","text":"Done"}}`,
				`{"type":"content_block_delta","index":2,"delta":`+delta+"}"),
			"Done\n" + results + "\n" + delta,
		},
		"Gemini": {`{"candidates":[{"content":{"parts":[` + inline + `,{"text":"Done"},{"thoughtSignature":"s"}]}}]}`, "Done\n" + inline},
		"Gemini, streamed": {
			frames(`{"candidates":[{"content":{"parts":[{"text":"Do"}]}}]}`, `{"candidates":[{"content":{"parts":[`+inline+"]}}]}",
				`{"candidates":[{"content":{"parts":[{"text":"ne"}]}}]}`), "Done\n" + inline,
		},
		"chat, streamed": {
			frames(`{"choices":[{"delta":{"content":"Do"}}]}`, `{"choices":[{"delta":{"tool_calls":[`+faxCall+"]}}]}",
				`{"choices":[{"delta":{"content":"ne"}}]}`), "Done\n" + faxCall,
		},
		"chat, a tool call":        {`{"choices":[{"message":{"content":"Done","tool_calls":[` + faxCall + "]}}]}", "Done\n" + faxCall},
		"chat, a block":            {`{"choices":[{"message":{"content":[{"type":"text","text":"Done"},` + picture + "]}}]}", "Done\n" + picture},
		"chat, beside the content": {`{"choices":[{"message":{"content":"Done","images":` + pictures + `,"annotations":[{"type":"url_citation"}]}}]}`, "Done\n" + pictures},
	} {
		t.Run(name, func(t *testing.T) {
			if got := answerText([]byte(test.body)); got != test.want {
				t.Errorf("judged %q, want %q", got, test.want)
			}
		})
	}
}

func TestAnswerTextReadsEveryKindOfPart(t *testing.T) {
	for name, test := range map[string]struct{ body, want string }{
		"a chat refusal":           {`{"choices":[{"message":{"content":null,"refusal":"I cannot"}}]}`, "I cannot"},
		"a chat audio transcript":  {`{"choices":[{"message":{"audio":{"data":"x","transcript":"Hello"}}}]}`, "Hello"},
		"a chat function call":     {`{"choices":[{"message":{"function_call":{"name":"send","arguments":"{}"}}}]}`, "send\n{}"},
		"a chat custom tool":       {`{"choices":[{"message":{"tool_calls":[{"type":"custom","custom":{"name":"sql","input":"SELECT 1"}}]}}]}`, "sql\nSELECT 1"},
		"a list of chat blocks":    {`{"choices":[{"message":{"content":[{"type":"thinking","thinking":"hm"},{"type":"text","text":"Mail "},{"type":"text","text":"ana"}]}}]}`, "Mail ana"},
		"a Responses refusal":      {`{"output":[{"type":"message","content":[{"type":"refusal","refusal":"I cannot"}]}]}`, "I cannot"},
		"a streamed refusal":       {`{"type":"response.refusal.delta","delta":"I "}{"type":"response.refusal.delta","delta":"cannot"}`, "I cannot"},
		"a Responses custom tool":  {`{"output":[{"type":"custom_tool_call","name":"sql","input":"SELECT 1"}]}`, "sql\nSELECT 1"},
		"a streamed custom tool":   {`{"type":"response.output_item.added","item":{"type":"custom_tool_call","name":"sql","input":""}}{"type":"response.custom_tool_call_input.delta","delta":"SELECT 1"}`, "sql\nSELECT 1"},
		"two texts of one message": {`{"output":[{"type":"message","content":[{"type":"output_text","text":"Mail "},{"type":"output_text","text":"ana"}]}]}`, "Mail ana"},
		"two messages":             {`{"output":[{"type":"message","content":[{"type":"output_text","text":"a"}]},{"type":"message","content":[{"type":"output_text","text":"b"}]}]}`, "a\nb"},
		"texts cut by citations":   {`{"content":[{"type":"text","text":"Mail "},{"type":"text","text":"ana","citations":[{"type":"char_location"}]}]}`, "Mail ana"},
		"streamed, cut by citations": {
			frames(`{"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Mail "}}`,
				`{"type":"content_block_delta","index":1,"delta":{"type":"citations_delta","citation":{}}}`,
				`{"type":"content_block_delta","index":1,"delta":{"type":"text_delta","text":"ana"}}`), "Mail ana",
		},
		"Gemini's code and its result": {
			`{"candidates":[{"content":{"parts":[{"executableCode":{"code":"1+1"}},{"codeExecutionResult":{"output":"2"}}]}}]}`,
			`{"executableCode":{"code":"1+1"}}` + "\n" + `{"codeExecutionResult":{"output":"2"}}`,
		},
		"a transcription": {
			frames(`{"type":"transcript.text.delta","delta":"Hel"}`, `{"type":"transcript.text.delta","delta":"lo"}`,
				`{"type":"transcript.text.done","text":"Hello"}`), "Hello",
		},
		"a transcription only at its end": {frames(`{"type":"transcript.text.done","text":"Hello"}`), "Hello"},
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
