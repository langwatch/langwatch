package llmsim

import (
	"encoding/json"
	"net/http"
	"reflect"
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

// @scenario "A fields script may list one answer per prompt"
func TestFieldsScriptListsAlternatives(t *testing.T) {
	for script, want := range map[string]string{`["Candidate_1","b"]`: "b", `["a","b"]`: "a"} {
		if args := verdictArgs(t, `judge /fields {"result":true,"label":`+script+`}`); args["label"] != want {
			t.Errorf("%s: label %v, want %s", script, args["label"], want)
		}
	}
}

// @scenario "A fields script is no part of the text an embedding is asked for"
func TestEmbeddingLeavesOutTheScript(t *testing.T) {
	if got := unscripted(`Parcels arrive. /fields {"result":true}`); got != "Parcels arrive." {
		t.Errorf("%q", got)
	}
	if got := unscripted("Parcels arrive. "); got != "Parcels arrive. " {
		t.Errorf("a text without a script changed: %q", got)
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

// schemaAnswer is the "field" a json_schema request with this property schema gets for a scripted value.
func schemaAnswer(t *testing.T, property, scripted string) any {
	t.Helper()
	quoted, _ := json.Marshal("judge /fields {\"field\": " + scripted + "}")
	out := chat(t, newTestServer(t), `{"model":"markov-small","response_format":{"type":"json_schema","json_schema":{"name":"verdict","schema":{"type":"object","required":["field"],"properties":{"field":`+property+`}}}},"messages":[{"role":"user","content":`+string(quoted)+`}]}`, nil)
	var answer map[string]any
	if err := json.Unmarshal([]byte(text(out)), &answer); err != nil {
		t.Fatalf("not JSON: %q", text(out))
	}
	return answer["field"]
}

// @scenario "A fields script fills the properties it names and leaves the rest to the model"
func TestFieldsScriptKeepsToAJSONSchema(t *testing.T) {
	const verdict = `{"type":"object","required":["passed"],"properties":{"passed":{"type":"boolean"}}}`
	for name, test := range map[string]struct {
		property, scripted string
		taken              bool
	}{
		"a number in its bounds":        {`{"type":"number","minimum":0,"maximum":1}`, "0.25", true},
		"a number above its maximum":    {`{"type":"number","minimum":0,"maximum":1}`, "2", false},
		"a number at an exclusive edge": {`{"type":"number","exclusiveMinimum":0,"maximum":9}`, "0", false},
		"a null the type list allows":   {`{"type":["boolean","null"]}`, "null", true},
		"a null no type allows":         {`{"type":"boolean"}`, "null", false},
		"an object of an enum":          {`{"enum":[{"passed":true},{"passed":false}]}`, `{"passed":false}`, true},
		"an object that is the const":   {`{"const":{"passed":true}}`, `{"passed":true}`, true},
		"another object than the const": {`{"const":{"passed":true}}`, `{"passed":false}`, false},
		"a list that is too short":      {`{"type":"array","minItems":1,"items":{"type":"string"}}`, "[]", false},
		"a list that is long enough":    {`{"type":"array","minItems":1,"items":{"type":"string"}}`, `["one"]`, true},
		"an object with its properties": {verdict, `{"passed":true}`, true},
		"an object without a required":  {verdict, "{}", false},
		"an object with a wrong child":  {verdict, `{"passed":"yes"}`, false},
	} {
		var scripted any
		_ = json.Unmarshal([]byte(test.scripted), &scripted)
		if got := schemaAnswer(t, test.property, test.scripted); reflect.DeepEqual(got, scripted) != test.taken {
			t.Errorf("%s: answered %v, want the scripted value taken: %v", name, got, test.taken)
		}
	}
}

// @scenario "A fields script fills the properties it names and leaves the rest to the model"
func TestFieldsScriptKeepsQuotedCharacters(t *testing.T) {
	const reasoning = "line one\nC:\\dir says \"no\""
	script, _ := json.Marshal(map[string]string{"reasoning": reasoning})
	content := "hello /fields " + string(script)
	for layer := range 3 {
		if got := verdictArgs(t, content)["reasoning"]; got != reasoning {
			t.Errorf("quoted %d times: %q", layer, got)
		}
		quoted, _ := json.Marshal(map[string]string{"input": content})
		content = string(quoted)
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
		"q3":{"type":"choice","instructions":"Which topic?","criteria":{"billing":"","other":""}},
		"q4":{"type":"choice","instructions":"Is it allowed?","criteria":{"allow":"","refuse":""}}}}`
	code, out := postSystemOne(t, srv.URL, body)
	if code != http.StatusOK {
		t.Fatalf("status %d: %v", code, out)
	}
	answers, _ := out["answers"].(map[string]any)
	yes, _ := answers["q1"].(map[string]any)
	score, _ := answers["q2"].(map[string]any)
	choice, _ := answers["q3"].(map[string]any)
	unknown, _ := answers["q4"].(map[string]any)
	if probabilities, _ := unknown["probabilities"].(map[string]any); unknown["choice"] != "allow" || probabilities["refuse"] != 0.1 {
		t.Errorf("a choice without the scripted category: %v", unknown)
	}
	if yes["noul"] != 0.98 || score["score"] != 2.0 || choice["choice"] != "billing" {
		t.Errorf("answers %v", answers)
	}
}
