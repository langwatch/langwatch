package providers

import (
	"context"
	"encoding/base64"
	"path"
	"strings"
	"testing"
	"time"

	"github.com/aws/aws-sdk-go-v2/aws"
	brtypes "github.com/aws/aws-sdk-go-v2/service/bedrockruntime/types"
	"github.com/bytedance/sonic"
	bfschemas "github.com/maximhq/bifrost/core/schemas"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"go.uber.org/zap"
	"go.uber.org/zap/zaptest/observer"

	"github.com/langwatch/langwatch/pkg/clog"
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
			{`{"filename":"notes","file_type":"text/plain","file_data":"aGVsbG8="}`, brtypes.DocumentFormatTxt, "notes"},
			{`{"file_data":"data:text/plain;charset=utf-8;base64,aGVsbG8="}`, brtypes.DocumentFormatTxt, "document"},
			{`{"file_data":"data:text/csv;name=\"a.csv\";base64,aGVsbG8="}`, brtypes.DocumentFormatCsv, "document"},
			{`{"filename":"a.csv","file_data":"data:application/octet-stream;base64,aGVsbG8="}`, brtypes.DocumentFormatCsv, "a"},
			{`{"file_type":"application/vnd.openxmlformats-officedocument.wordprocessingml.template","file_data":"aGVsbG8="}`, brtypes.DocumentFormatDocx, "document"},
			{`{"filename":"main.go","file_data":"data:text/x-go,hello"}`, brtypes.DocumentFormatTxt, "main go"},
			{`{"filename":"data.json","file_data":"data:application/json;base64,aGVsbG8="}`, brtypes.DocumentFormatTxt, "data json"},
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

	/** @scenario "Text that could be base64 is read the way it was meant" */
	t.Run("bare file data is base64 or the text itself", func(t *testing.T) {
		source := "package main\n\nfunc main() {}\n"
		hashes := strings.Repeat("3847972387f56aa9c03d4a64a8d8dcec28a19015\n", 5)
		names := strings.Repeat("Anna\nBob\nCharlotte\nDavid\n", 8)
		pdf := "%PDF-1.4\n" + strings.Repeat("\xe2\xe3\x00", 20)
		encoded := base64.StdEncoding.EncodeToString
		for _, tc := range []struct{ fileType, name, given, want string }{
			{"text/plain", "", hashes, hashes},
			{"", "hashes.txt", hashes, hashes},
			{"text/plain", "", names, names},
			{"text/plain", "", "OK", "OK"},
			{"text/plain", "", "test", "test"},
			{"text/plain", "", "success", "success"},
			{"text/plain", "", "file", "file"},
			{"text/plain", "", "1547", "1547"},
			{"", "app.log", "file", "file"},
			{"", "", "1547", "1547"},
			{"text/plain", "", encoded([]byte("test")), "test"},
			{"text/plain", "", encoded([]byte("test")) + "\n", "test"},
			{"text/plain", "", "file\n", "file\n"},
			{"", "app.log", "success", "success"},
			{"application/json", "data.json", `{"a":1}`, `{"a":1}`},
			{"", "main.go", source, source},
			{"text/plain", "", source, source},
			{"text/plain", "", encoded([]byte(source)), source},
			{"", "main.go", encoded([]byte(source)), source},
			{"application/pdf", "", encoded([]byte(pdf)), pdf},
			{"", "", encoded([]byte(pdf)), pdf},
			{"", "Q3.pdf", strings.TrimRight(encoded([]byte(pdf)), "="), pdf},
		} {
			data, err := bareFileData(tc.given, tc.fileType, path.Ext(tc.name))
			require.NoError(t, err, tc.given)
			assert.Equal(t, tc.want, string(data))
		}
		_, err := bareFileData("not base64", "application/pdf")
		require.Error(t, err)
	})

	/** @scenario "An attachment Converse cannot take is a bad request that says why" */
	t.Run("a part that cannot be sent is refused", func(t *testing.T) {
		for raw, why := range map[string]string{
			`[{"role":"user","content":[{"type":"input_audio","input_audio":{"data":"aGVsbG8=","format":"wav"}}]}]`:                                                                                         "input_audio",
			`[{"role":"user","content":[{"type":"file","file":{"file_id":"file-1"}}]}]`:                                                                                                                     "file_id",
			`[{"role":"user","content":[{"type":"file","file":{"filename":"a.zip","file_data":"` + base64.StdEncoding.EncodeToString([]byte("PK\x03\x04"+strings.Repeat("\x9f\x81\x00Zq7", 20))) + `"}}]}]`: ".zip",
			`[{"role":"user","content":[{"type":"file","file":{"file_url":"http://127.0.0.1/a.pdf"}}]}]`:                                                                                                    "file could not be read",
			`[{"role":"user","content":[{"type":"file","file":{"file_data":"data:application/pdf;base64"}}]}]`:                                                                                              "no comma",
			`[{"role":"user","content":[{"type":"file","file":{"file_data":"data:application/pdf;base64,"}}]}]`:                                                                                             "empty",
		} {
			_, err := tryMapMessages(t, raw)
			require.True(t, herr.IsCode(err, domain.ErrBadRequest), "%s: %v", raw, err)
			assert.Contains(t, refusalText(err), why)
		}
	})

	/** @scenario "Two files with the same name are both sent" */
	t.Run("names are numbered in message order and stay within the limit", func(t *testing.T) {
		file := `{"type":"file","file":{"file_data":` + helloPDF + `}}`
		long := `{"type":"file","file":{"filename":"` + strings.Repeat("a", 240) + `.pdf","file_data":` + helloPDF + `}}`
		messages, err := tryMapMessages(t, `[{"role":"user","content":[`+file+`,`+file+`,`+long+`,`+long+`]},
			{"role":"assistant","content":"Ok."},{"role":"user","content":[`+file+`]}]`)
		require.NoError(t, err)
		var names []string
		for _, m := range messages {
			for _, block := range m.Content {
				if doc, ok := block.(*brtypes.ContentBlockMemberDocument); ok {
					names = append(names, aws.ToString(doc.Value.Name))
				}
			}
		}
		assert.Equal(t, []string{"document", "document-2", strings.Repeat("a", 200), strings.Repeat("a", 198) + "-2", "document-3"}, names)
	})

	/** @scenario "A file sent without text goes with a line of text" */
	t.Run("a turn with a file and no text gets a line", func(t *testing.T) {
		messages, err := mapUserContent(t, `[{"type":"file","file":{"file_data":`+helloPDF+`}}]`)
		require.NoError(t, err)
		assert.Equal(t, []string{"[Attached file]", "document hello"}, describeBlocks(t, messages[0].Content))
	})

	/** @scenario "An attachment outside a user message is named in its place" */
	t.Run("an assistant or system attachment does not fail the call", func(t *testing.T) {
		var in []bfschemas.ChatMessage
		require.NoError(t, sonic.Unmarshal([]byte(`[
			{"role":"system","content":[{"type":"text","text":"Help."},{"type":"file","file":{"file_data":`+helloPDF+`}}]},
			{"role":"user","content":"Draw."},
			{"role":"assistant","content":[{"type":"text","text":"Here."},`+redImage+`]},
			{"role":"user","content":"Thanks."}]`), &in))
		system, messages, err := mapBedrockMessages(context.Background(), in, converseModelFor(claudeID, claudeID))
		require.NoError(t, err)
		require.Len(t, system, 2)
		assert.Equal(t, &brtypes.SystemContentBlockMemberText{
			Value: "[This message also had a file that was not passed on, because Bedrock takes attachments only from the user.]",
		}, system[1])
		assert.Equal(t, []string{"Here.", "[This message also had an image that was not passed on, because Bedrock takes attachments only from the user.]"},
			describeBlocks(t, messages[1].Content))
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
		const never = " that could not be passed on to this model, so it is missing here. Calling the tool again will not help.]"
		const unreadable = " that could not be loaded, so it is missing here. Another link or file format may work.]"
		const link = " as a link, which was not opened: https://example.com/"
		namedFile := `{"type":"file","file":{"filename":"Q3.pdf","file_data":` + helloPDF + `}}`
		for _, tc := range []struct{ model, part, line string }{
			{gptID, namedFile, `a file named "Q3.pdf"` + never},
			{claudeID, `{"type":"image_url","image_url":{"url":"data:image/png;base64"}}`, "an image" + unreadable},
			{gptID, `{"type":"image_url","image_url":{"url":"https://example.com/a.png"}}`, "an image" + link + "a.png. A tool can return the data itself instead.]"},
			{claudeID, `{"type":"file","file":{"file_url":"https://example.com/a.pdf"}}`, "a file" + link + "a.pdf. A tool can return the data itself instead.]"},
			{claudeID, `{"type":"file","file":{"file_id":"file-1"}}`, "a file" + unreadable},
			{claudeID, audio, "an attachment" + never},
			{"openai.gpt-oss-20b-1:0", redImage, "an image" + never},
			{"eu.amazon.nova-micro-v1:0", redImage, "an image" + never},
			{"eu.amazon.nova-micro-v1:0", namedFile, `a file named "Q3.pdf"` + never},
		} {
			got := mapToolResults(t, tc.model, `[{"role":"tool","tool_call_id":"c1","content":[{"type":"text","text":"ok"},`+tc.part+`]}]`)
			assert.Equal(t, [][]string{{"c1> ok", "c1> [The tool also returned " + tc.line}}, got)
		}
	})

	t.Run("the gateway logs what was left out and why", func(t *testing.T) {
		core, logs := observer.New(zap.WarnLevel)
		ctx := clog.Set(context.Background(), zap.New(core))
		var in []bfschemas.ChatMessage
		require.NoError(t, sonic.Unmarshal([]byte(`[{"role":"tool","tool_call_id":"c1","content":[{"type":"image_url","image_url":{"url":"data:image/png;base64"}}]}]`), &in))
		_, _, err := mapBedrockMessages(ctx, in, converseModelFor(claudeID, claudeID))
		require.NoError(t, err)
		require.Len(t, logs.FilterMessage("attachment_left_out").All(), 1)
		assert.Equal(t, map[string]any{"part_type": "image_url", "reason": "unreadable"}, logs.All()[0].ContextMap())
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
		assert.Equal(t, []string{"t1> image red", "[Attached file]", "document hello"}, got)

		got, err = anthropicConverseMessages(t, claudeID, `{"type":"tool_result","tool_use_id":"t1","content":[
			{"type":"text","text":"ok"},
			{"type":"document","title":"a","source":{"type":"base64","media_type":"application/pdf","data":"aGVsbG8="}}]}`)
		require.NoError(t, err)
		assert.Equal(t, []string{"t1> ok", "t1> document hello"}, got)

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
