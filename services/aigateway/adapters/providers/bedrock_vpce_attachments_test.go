package providers

import (
	"context"
	"strings"
	"testing"
	"time"

	"github.com/aws/aws-sdk-go-v2/aws"
	brtypes "github.com/aws/aws-sdk-go-v2/service/bedrockruntime/types"
	"github.com/bytedance/sonic"
	bfschemas "github.com/maximhq/bifrost/core/schemas"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/langwatch/langwatch/pkg/herr"
	"github.com/langwatch/langwatch/services/aigateway/domain"
)

// Spec: specs/ai-gateway/managed-bedrock-vpce-endpoint.feature

const helloPDF = `"data:application/pdf;base64,aGVsbG8="`

func documentBytes(t *testing.T, doc brtypes.DocumentBlock) string {
	t.Helper()
	source, ok := doc.Source.(*brtypes.DocumentSourceMemberBytes)
	require.True(t, ok, "%T", doc.Source)
	return string(source.Value)
}

func TestMapBedrockMessagesFiles(t *testing.T) {
	/** @scenario "A file in a user message reaches the model" */
	t.Run("each way to send a file becomes a document", func(t *testing.T) {
		cases := []struct {
			file   string
			format brtypes.DocumentFormat
			name   string
		}{
			{`{"filename":"Q3_report v2.pdf","file_data":` + helloPDF + `}`, brtypes.DocumentFormatPdf, "Q3 report v2"},
			{`{"file_data":` + helloPDF + `}`, brtypes.DocumentFormatPdf, "document"},
			{`{"filename":"notes.md","file_data":"aGVsbG8="}`, brtypes.DocumentFormatMd, "notes"},
			{`{"filename":"` + strings.Repeat("a", 240) + `.md","file_data":"aGVsbG8="}`, brtypes.DocumentFormatMd, strings.Repeat("a", 200)},
			{`{"filename":"notes","file_type":"text/plain","file_data":"hello"}`, brtypes.DocumentFormatTxt, "notes"},
		}
		for _, tc := range cases {
			messages, err := mapUserContent(t, `[{"type":"text","text":"Sum it up."},{"type":"file","file":`+tc.file+`}]`)
			require.NoError(t, err, tc.file)
			doc, ok := messages[0].Content[1].(*brtypes.ContentBlockMemberDocument)
			require.True(t, ok, "%s: got %T", tc.file, messages[0].Content[1])
			assert.Equal(t, tc.format, doc.Value.Format)
			assert.Equal(t, tc.name, aws.ToString(doc.Value.Name))
			assert.Equal(t, "hello", documentBytes(t, doc.Value))
		}
	})

	/** @scenario "An attachment Converse cannot take is a bad request that says why" */
	t.Run("a part that cannot be sent is refused", func(t *testing.T) {
		for raw, why := range map[string]string{
			`[{"role":"user","content":[{"type":"input_audio","input_audio":{"data":"aGVsbG8=","format":"wav"}}]}]`:        "input_audio",
			`[{"role":"user","content":[{"type":"file","file":{"file_id":"file-1"}}]}]`:                                    "file_id",
			`[{"role":"user","content":[{"type":"file","file":{"filename":"a.zip","file_data":"aGVsbG8="}}]}]`:             ".zip",
			`[{"role":"user","content":[{"type":"file","file":{"file_url":"http://127.0.0.1/a.pdf"}}]}]`:                   "file could not be read",
			`[{"role":"system","content":[{"type":"file","file":{"file_data":` + helloPDF + `}}]}]`:                        "system",
			`[{"role":"assistant","content":[{"type":"image_url","image_url":{"url":"data:image/png;base64,aGVsbG8="}}]}]`: "assistant",
		} {
			_, err := tryMapMessages(t, raw)
			require.True(t, herr.IsCode(err, domain.ErrBadRequest), "%s: %v", raw, err)
			assert.Contains(t, refusalText(err), why)
		}
	})
}

const (
	redImage  = `{"type":"image_url","image_url":{"url":"data:image/png;base64,cmVk"}}`
	blueImage = `{"type":"image_url","image_url":{"url":"data:image/png;base64,Ymx1ZQ=="}}`
	claudeID  = "eu.anthropic.claude-haiku-4-5-20251001-v1:0"
	gptID     = "global.openai.gpt-6-luna"
)

// describeBlocks renders user content one line per block, attachments by the
// bytes they carry, so a test reads the turn the way the model does.
func describeBlocks(t *testing.T, blocks []brtypes.ContentBlock) []string {
	t.Helper()
	imageText := func(image brtypes.ImageBlock) string {
		source, ok := image.Source.(*brtypes.ImageSourceMemberBytes)
		require.True(t, ok)
		return "image " + string(source.Value)
	}
	var out []string
	for _, block := range blocks {
		switch b := block.(type) {
		case *brtypes.ContentBlockMemberText:
			out = append(out, b.Value)
		case *brtypes.ContentBlockMemberImage:
			out = append(out, imageText(b.Value))
		case *brtypes.ContentBlockMemberDocument:
			out = append(out, "document "+documentBytes(t, b.Value))
		case *brtypes.ContentBlockMemberToolResult:
			for _, inner := range b.Value.Content {
				line := aws.ToString(b.Value.ToolUseId) + "> "
				switch c := inner.(type) {
				case *brtypes.ToolResultContentBlockMemberText:
					line += c.Value
				case *brtypes.ToolResultContentBlockMemberImage:
					line += imageText(c.Value)
				case *brtypes.ToolResultContentBlockMemberDocument:
					line += "document " + documentBytes(t, c.Value)
				default:
					line += "?"
				}
				out = append(out, line)
			}
		default:
			out = append(out, "?")
		}
	}
	return out
}

func mapToolResults(t *testing.T, model, raw string) [][]string {
	t.Helper()
	var in []bfschemas.ChatMessage
	require.NoError(t, sonic.Unmarshal([]byte(raw), &in))
	_, messages, err := mapBedrockMessages(context.Background(), in, converseModelFor(model, model))
	require.NoError(t, err)
	var out [][]string
	for _, m := range messages {
		out = append(out, describeBlocks(t, m.Content))
	}
	return out
}

func TestMapBedrockMessagesToolResultAttachments(t *testing.T) {
	/** @scenario "An image or a file in a tool result reaches the model" */
	t.Run("a model that takes them reads them in the tool result", func(t *testing.T) {
		got := mapToolResults(t, claudeID, `[{"role":"tool","tool_call_id":"c1","content":[
			{"type":"text","text":"The screen:"},`+redImage+`,{"type":"file","file":{"file_data":`+helloPDF+`}}]}]`)
		assert.Equal(t, [][]string{{"c1> The screen:", "c1> image red", "c1> document hello"}}, got)
	})

	/** @scenario "An image in a tool result is lifted for a model that takes images only from the user" */
	t.Run("each image follows the results under the name of its call", func(t *testing.T) {
		got := mapToolResults(t, gptID, `[
			{"role":"tool","tool_call_id":"c1","content":[{"type":"text","text":"Left."},`+redImage+`]},
			{"role":"tool","tool_call_id":"c2","content":[`+blueImage+`,`+redImage+`]},
			{"role":"user","content":"Compare them."},
			{"role":"assistant","content":"Done."},
			{"role":"tool","tool_call_id":"c3","content":[`+blueImage+`]}]`)
		assert.Equal(t, [][]string{
			{
				"c1> Left.",
				"c1> [Image 1 from the result of tool call c1 is attached after the tool results.]",
				"c2> [Image 1 from the result of tool call c2 is attached after the tool results.]",
				"c2> [Image 2 from the result of tool call c2 is attached after the tool results.]",
				"Image 1 from the result of tool call c1:", "image red",
				"Image 1 from the result of tool call c2:", "image blue",
				"Image 2 from the result of tool call c2:", "image red",
				"Compare them.",
			},
			{"Done."},
			{
				"c3> [Image 1 from the result of tool call c3 is attached after the tool results.]",
				"Image 1 from the result of tool call c3:", "image blue",
			},
		}, got)
	})

	t.Run("a file follows the results for a model that takes images there", func(t *testing.T) {
		got := mapToolResults(t, "eu.amazon.nova-lite-v1:0", `[{"role":"tool","tool_call_id":"c1","content":[`+redImage+`,{"type":"file","file":{"file_data":`+helloPDF+`}}]}]`)
		assert.Equal(t, [][]string{{
			"c1> image red",
			"c1> [File 1 from the result of tool call c1 is attached after the tool results.]",
			"File 1 from the result of tool call c1:", "document hello",
		}}, got)
	})

	/** @scenario "A tool result attachment the model cannot take is named in its place" */
	t.Run("the result says what was left out and the call goes on", func(t *testing.T) {
		const audio = `{"type":"input_audio","input_audio":{"data":"aA==","format":"wav"}}`
		for _, tc := range []struct{ model, part, kind string }{
			{gptID, `{"type":"file","file":{"file_data":` + helloPDF + `}}`, "a file"},
			{gptID, `{"type":"image_url","image_url":{"url":"http://127.0.0.1/a.png"}}`, "an image"},
			{claudeID, audio, "an attachment"},
			{"openai.gpt-oss-20b-1:0", redImage, "an image"},
		} {
			got := mapToolResults(t, tc.model, `[{"role":"tool","tool_call_id":"c1","content":[{"type":"text","text":"ok"},`+tc.part+`]}]`)
			assert.Equal(t, [][]string{{"c1> ok",
				"c1> [The tool also returned " + tc.kind + " that this model cannot read, so it is missing here. Calling the tool again will not help.]"}}, got)
		}
	})
}

func anthropicConverseMessages(t *testing.T, model, content string) ([]string, error) {
	t.Helper()
	bfCtx := bfschemas.NewBifrostContext(context.Background(), time.Time{})
	req := &domain.Request{Type: domain.RequestTypeMessages, Body: []byte(`{"model":"m","max_tokens":9,"messages":[
		{"role":"user","content":"Go."},
		{"role":"assistant","content":[{"type":"tool_use","id":"t1","name":"look","input":{}}]},
		{"role":"user","content":[` + content + `]}]}`)}
	bfReq, err := buildMessagesResponsesRequest(bfCtx, req, bfschemas.Bedrock, model)
	require.NoError(t, err)
	input, err := converseInputFromResponsesRequest(bfCtx, bfReq, model, domain.Credential{ProviderID: domain.ProviderBedrock})
	if err != nil {
		return nil, err
	}
	return describeBlocks(t, input.Messages[len(input.Messages)-1].Content), nil
}

func TestAnthropicAttachmentsOnConverse(t *testing.T) {
	const imageResult = `{"type":"tool_result","tool_use_id":"t1","content":[{"type":"image","source":{"type":"base64","media_type":"image/png","data":"cmVk"}}]}`
	const textDocument = `{"type":"document","title":"notes","source":{"type":"text","media_type":"text/plain","data":"hello"}}`

	/** @scenario "Attachments of an Anthropic request reach the model" */
	t.Run("a tool result image and a text document are both sent", func(t *testing.T) {
		got, err := anthropicConverseMessages(t, claudeID, imageResult+","+textDocument)
		require.NoError(t, err)
		assert.Equal(t, []string{"t1> image red", "document hello"}, got)

		got, err = anthropicConverseMessages(t, gptID, imageResult)
		require.NoError(t, err)
		assert.Equal(t, []string{
			"t1> [Image 1 from the result of tool call t1 is attached after the tool results.]",
			"Image 1 from the result of tool call t1:", "image red",
		}, got)
	})

	t.Run("a document URL is read, so a private one is refused by name", func(t *testing.T) {
		_, err := anthropicConverseMessages(t, claudeID, imageResult+`,{"type":"document","source":{"type":"url","url":"http://127.0.0.1/a.pdf"}}`)
		require.True(t, herr.IsCode(err, domain.ErrBadRequest), "%v", err)
		assert.Contains(t, refusalText(err), "file could not be read")
		assert.NotContains(t, refusalText(err), "file_id")
	})
}

/** @scenario "A document in a tool result is named where the conversion would lose it" */
func TestToolResultDocumentsAreNamed(t *testing.T) {
	const note = "The tool also returned a file that this model cannot read, so it is missing here. Calling the tool again will not help."

	t.Run("in an Anthropic request that is translated", func(t *testing.T) {
		got, err := anthropicConverseMessages(t, claudeID, `{"type":"tool_result","tool_use_id":"t1","content":[
			{"type":"text","text":"ok"},
			{"type":"document","source":{"type":"base64","media_type":"application/pdf","data":"aGVsbG8="}}]}`)
		require.NoError(t, err)
		assert.Equal(t, []string{"t1> ok", "t1> [" + note + "]"}, got)
	})

	t.Run("in a chat request to a Bedrock model bifrost serves", func(t *testing.T) {
		body := `{"messages":[{"role":"tool","tool_call_id":"c","content":[{"type":"file","file":{"file_data":"aGVsbG8="}},` + redImage + `]}]}`
		bfReq, _, err := buildChatRequest(context.Background(), &domain.Request{Type: domain.RequestTypeChat, Body: []byte(body)},
			bfschemas.Bedrock, claudeID)
		require.NoError(t, err)
		noteUnsentToolParts(context.Background(), bfReq)
		blocks := bfReq.Input[0].Content.ContentBlocks
		assert.Contains(t, aws.ToString(blocks[0].Text), note)
		assert.Equal(t, bfschemas.ChatContentBlockTypeImage, blocks[1].Type)
	})
}
