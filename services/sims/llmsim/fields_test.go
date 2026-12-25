package llmsim

import (
	"encoding/json"
	"net/http"
	"testing"
)

const verdictTool = `{"type":"function","function":{"name":"evaluation","parameters":{"type":"object","required":["reasoning","result"],"properties":{"reasoning":{"type":"string"},"result":{"type":"boolean"},"label":{"type":"string","enum":["a","b"]}}}}}`

func verdictArgs(t *testing.T, content string) map[string]any {
	t.Helper()
	srv := newTestServer(t)
	quoted, _ := json.Marshal(content)
	out := chat(t, srv, `{"model":"markov-small","tool_choice":{"type":"function","function":{"name":"evaluation"}},"tools":[`+verdictTool+`],"messages":[{"role":"user","content":`+string(quoted)+`}]}`, nil)
	if len(out.Choices[0].Message.ToolCalls) != 1 {
		t.Fatalf("no forced call: %+v", out.Choices[0])
	}
	var args map[string]any
	if err := json.Unmarshal([]byte(out.Choices[0].Message.ToolCalls[0].Function.Arguments), &args); err != nil {
		t.Fatal(err)
	}
	return args
}

// @scenario "A fields script fills the properties it names and leaves the rest to the model"
func TestFieldsScriptFillsAForcedTool(t *testing.T) {
	for _, want := range []bool{true, false} {
		value, _ := json.Marshal(want)
		args := verdictArgs(t, "# Input\nhello /fields {\"result\": "+string(value)+", \"label\": \"b\", \"unknown\": 1}\n# Task\nJudge it.")
		if args["result"] != want || args["label"] != "b" {
			t.Errorf("result %v: args %v", want, args)
		}
		if _, ok := args["reasoning"].(string); !ok {
			t.Errorf("a property the script does not name is still required: %v", args)
		}
		if _, ok := args["unknown"]; ok {
			t.Errorf("the script added a property the schema does not have: %v", args)
		}
	}
}

// @scenario "A fields script fills the properties it names and leaves the rest to the model"
func TestFieldsScriptReadsQuotedText(t *testing.T) {
	args := verdictArgs(t, `{"input":"hello /fields {\"result\": false}"} and {"input":"hello /fields {\"result\": true}"}`)
	if args["result"] != true {
		t.Errorf("the last script of a prompt that quotes the text as JSON: %v", args)
	}
}

// @scenario "A fields script fills the properties it names and leaves the rest to the model"
func TestFieldsScriptNeverBreaksTheSchema(t *testing.T) {
	args := verdictArgs(t, `judge /fields {"result": "yes", "label": "z"}`)
	if _, ok := args["result"].(bool); !ok {
		t.Errorf("a value of another type replaced the property: %v", args)
	}
	if args["label"] == "z" {
		t.Errorf("a value outside the enum replaced the property: %v", args)
	}
}

// @scenario "A fields script gives a prompt's own JSON shape an answer"
func TestFieldsScriptAnswersThePromptsShape(t *testing.T) {
	srv := newTestServer(t)
	ask := func(extra, content string) map[string]any {
		t.Helper()
		quoted, _ := json.Marshal(content)
		out := chat(t, srv, `{"model":"markov-small",`+extra+`"messages":[{"role":"user","content":`+string(quoted)+`}]}`, nil)
		if calls := out.Choices[0].Message.ToolCalls; len(calls) == 1 {
			var args map[string]any
			_ = json.Unmarshal([]byte(calls[0].Function.Arguments), &args)
			return args
		}
		var answer map[string]any
		if err := json.Unmarshal([]byte(text(out)), &answer); err != nil {
			t.Fatalf("not JSON: %q", text(out))
		}
		return answer
	}
	schema := `Return a JSON format that complies with the following schema as specified in JSON Schema:
{"type":"object","properties":{"statements":{"type":"array","items":{"type":"object","properties":{"verdict":{"type":"integer"}},"required":["verdict"]}}},"required":["statements"]}
Do not use single quotes.`
	items, _ := ask("", schema+` /fields {"verdict":1,"statements":["one"]}`)["statements"].([]any)
	if len(items) == 0 {
		t.Fatal("a scripted answer left the list empty")
	}
	for _, item := range items {
		if verdict, _ := item.(map[string]any)["verdict"].(float64); verdict != 1 {
			t.Errorf("item %v", item)
		}
	}
	if answer := ask(`"response_format":{"type":"json_object"},`, `/fields {"is_correct":"True"}`); answer["is_correct"] != "True" {
		t.Errorf("a json_object call without a schema: %v", answer)
	}
	if args := ask(`"tools":[`+verdictTool+`],`, `/fields {"result":true}`); args["result"] != true {
		t.Errorf("an offered tool nothing forces: %v", args)
	}
}

// @scenario "A fields script answers each kind of System One question"
func TestSystemOneAnswersAFieldsScript(t *testing.T) {
	srv := newTestServer(t)
	body := `{"model":"jev-latest","state":"text /fields {\"yes\":true,\"label\":\"billing\",\"score\":2}","questions":{
		"q1":{"type":"noul","instructions":"Is it rude?"},
		"q2":{"type":"score","instructions":"How rude?","criteria":["0","1","2","3"]},
		"q3":{"type":"choice","instructions":"Which topic?","criteria":{"billing":"","other":""}}}}`
	code, out := postSystemOne(t, srv.URL, body)
	if code != http.StatusOK {
		t.Fatalf("status %d: %v", code, out)
	}
	answers, _ := out["answers"].(map[string]any)
	yes, _ := answers["q1"].(map[string]any)
	score, _ := answers["q2"].(map[string]any)
	choice, _ := answers["q3"].(map[string]any)
	if yes["noul"] != 0.98 || score["score"] != 2.0 || choice["choice"] != "billing" {
		t.Errorf("answers %v", answers)
	}
}
