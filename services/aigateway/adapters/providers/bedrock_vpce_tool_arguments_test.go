package providers

import (
	"encoding/json"
	"testing"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/service/bedrockruntime"
	brdocument "github.com/aws/aws-sdk-go-v2/service/bedrockruntime/document"
	brtypes "github.com/aws/aws-sdk-go-v2/service/bedrockruntime/types"
	"github.com/aws/smithy-go/document"
)

// @scenario "Numbers in a tool call's arguments stay numbers"
func TestConverseToolCallArgumentsKeepNumbers(t *testing.T) {
	doc := brdocument.NewLazyDocument(map[string]any{
		"count": document.Number("93"), "share": 0.25, "nested": map[string]any{"depth": 2}, "label": "refuse",
	})
	out := &bedrockruntime.ConverseOutput{
		StopReason: brtypes.StopReasonToolUse,
		Output: &brtypes.ConverseOutputMemberMessage{Value: brtypes.Message{
			Role: brtypes.ConversationRoleAssistant,
			Content: []brtypes.ContentBlock{&brtypes.ContentBlockMemberToolUse{Value: brtypes.ToolUseBlock{
				ToolUseId: aws.String("call_1"), Name: aws.String("answer"), Input: doc,
			}}},
		}},
	}
	calls := converseOutputToBifrost(out, "m").Choices[0].Message.ToolCalls
	if len(calls) != 1 || calls[0].Function.Name == nil || *calls[0].Function.Name != "answer" {
		t.Fatalf("tool calls %v", calls)
	}
	var got map[string]any
	if err := json.Unmarshal([]byte(calls[0].Function.Arguments), &got); err != nil {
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
