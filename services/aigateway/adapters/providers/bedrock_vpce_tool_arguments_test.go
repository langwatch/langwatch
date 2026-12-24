package providers

import (
	"encoding/json"
	"testing"

	brdocument "github.com/aws/aws-sdk-go-v2/service/bedrockruntime/document"
	"github.com/aws/smithy-go/document"
)

// @scenario "Numbers in a tool call's arguments stay numbers"
func TestDocumentToJSONStringKeepsNumbers(t *testing.T) {
	doc := brdocument.NewLazyDocument(map[string]any{
		"count": document.Number("93"), "share": 0.25, "nested": map[string]any{"depth": 2}, "label": "refuse",
	})
	var got map[string]any
	if err := json.Unmarshal([]byte(documentToJSONString(doc)), &got); err != nil {
		t.Fatal(err)
	}
	nested, _ := got["nested"].(map[string]any)
	if got["count"] != 93.0 || got["share"] != 0.25 || nested["depth"] != 2.0 || got["label"] != "refuse" {
		t.Fatalf("arguments %v", got)
	}
	if empty := documentToJSONString(nil); empty != "{}" {
		t.Fatalf("no input should be an empty object, got %s", empty)
	}
}
