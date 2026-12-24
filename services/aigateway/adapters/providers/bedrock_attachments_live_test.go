//go:build live_bedrock_openai

// Live check that what a request attaches reaches the model on the Converse
// lane. Runs like bedrock_openai_live_test.go.
package providers

import (
	"bytes"
	"context"
	"encoding/base64"
	"fmt"
	"image"
	"image/color"
	"image/draw"
	"image/png"
	"strings"
	"testing"

	"github.com/tidwall/gjson"

	"github.com/langwatch/langwatch/services/aigateway/domain"
)

func colorPNG(t *testing.T, fill color.RGBA) string {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, 64, 64))
	draw.Draw(img, img.Bounds(), image.NewUniform(fill), image.Point{}, draw.Src)
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		t.Fatal(err)
	}
	return base64.StdEncoding.EncodeToString(buf.Bytes())
}

// textPDF is a one-page PDF that shows the given line.
func textPDF(line string) string {
	stream := "BT /F1 24 Tf 72 700 Td (" + line + ") Tj ET"
	objects := []string{
		"<< /Type /Catalog /Pages 2 0 R >>",
		"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
		"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
		fmt.Sprintf("<< /Length %d >>\nstream\n%s\nendstream", len(stream), stream),
		"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
	}
	var pdf strings.Builder
	pdf.WriteString("%PDF-1.4\n")
	var xref strings.Builder
	for i, object := range objects {
		fmt.Fprintf(&xref, "%010d 00000 n \n", pdf.Len())
		fmt.Fprintf(&pdf, "%d 0 obj\n%s\nendobj\n", i+1, object)
	}
	start := pdf.Len()
	fmt.Fprintf(&pdf, "xref\n0 %d\n0000000000 65535 f \n%strailer\n<< /Size %d /Root 1 0 R >>\nstartxref\n%d\n%%%%EOF",
		len(objects)+1, xref.String(), len(objects)+1, start)
	return base64.StdEncoding.EncodeToString([]byte(pdf.String()))
}

// TestBedrockOpenAILive_Attachments asks about something only the attachment
// shows. The model answers it, says it was left out of a tool result, or
// Bedrock refuses a user's document by name.
func TestBedrockOpenAILive_Attachments(t *testing.T) {
	cred, model := liveBedrockOpenAICred(t)
	router := newTestRouter(t)
	const askColor = "Which color fills the image? One word, or NONE when you see no image."
	const askCode = "Which code does the document state? Digits only, or NONE when you see no document."
	red := colorPNG(t, color.RGBA{R: 255, A: 255})
	imagePart := func(data string) string {
		return `{"type":"image_url","image_url":{"url":"data:image/png;base64,` + data + `"}}`
	}
	pdfPart := `{"type":"file","file":{"filename":"note.pdf","file_data":"data:application/pdf;base64,` + textPDF("The code is 7431.") + `"}}`
	inUser := func(part, ask string) string {
		return `{"max_tokens":2000,"messages":[{"role":"user","content":[{"type":"text","text":"` + ask + `"},` + part + `]}]}`
	}
	const tools = `"tools":[{"type":"function","function":{"name":"look","description":"Looks","parameters":{"type":"object","properties":{"room":{"type":"string"}}}}}]`
	// Each room is one parallel tool call, answered in the order given.
	inTools := func(ask string, rooms []string, parts map[string]string) string {
		var calls, results []string
		for i, room := range rooms {
			id := fmt.Sprintf("call_%d", i)
			calls = append(calls, `{"id":"`+id+`","type":"function","function":{"name":"look","arguments":"{\"room\":\"`+room+`\"}"}}`)
			results = append(results, `{"role":"tool","tool_call_id":"`+id+`","content":[{"type":"text","text":"Seen."},`+parts[room]+`]}`)
		}
		return `{"max_tokens":2000,"messages":[{"role":"user","content":"` + ask + `"},{"role":"assistant","content":null,"tool_calls":[` +
			strings.Join(calls, ",") + `]},` + strings.Join(results, ",") + `],` + tools + `}`
	}
	rooms := map[string]string{
		"kitchen": imagePart(colorPNG(t, color.RGBA{B: 255, A: 255})),
		"garage":  imagePart(red),
		"attic":   imagePart(colorPNG(t, color.RGBA{G: 170, A: 255})),
	}
	const askRooms = "Look at the garage, the attic and the kitchen, then give the color of each as garage=X attic=X kitchen=X, nothing else."
	anthropicTool := `{"model":"m","max_tokens":2000,"messages":[{"role":"user","content":"Call look. ` + askColor + `"},` +
		`{"role":"assistant","content":[{"type":"tool_use","id":"t1","name":"look","input":{}}]},` +
		`{"role":"user","content":[{"type":"tool_result","tool_use_id":"t1","content":[` +
		`{"type":"image","source":{"type":"base64","media_type":"image/png","data":"` + red + `"}}]}]}],` +
		`"tools":[{"name":"look","description":"Looks","input_schema":{"type":"object","properties":{}}}]}`
	for _, tc := range []struct {
		name, body, want, without string
		kind                      domain.RequestType
	}{
		{"image in a user message", inUser(imagePart(red), askColor), "red", "", domain.RequestTypeChat},
		{"pdf in a user message", inUser(pdfPart, askCode), "7431", "documents", domain.RequestTypeChat},
		{"image in a tool result", inTools("Look at the garage. "+askColor, []string{"garage"}, rooms), "red", "none", domain.RequestTypeChat},
		{"images in parallel tool results", inTools(askRooms, []string{"kitchen", "garage", "attic"}, rooms), "garage=red attic=green kitchen=blue", "none", domain.RequestTypeChat},
		{"pdf in a tool result", inTools("Look at the garage. "+askCode, []string{"garage"}, map[string]string{"garage": pdfPart}), "7431", "none", domain.RequestTypeChat},
		{"image in an Anthropic tool result", anthropicTool, "red", "none", domain.RequestTypeMessages},
	} {
		t.Run(tc.name, func(t *testing.T) {
			resp, err := router.Dispatch(context.Background(), &domain.Request{Type: tc.kind, Model: model, Body: []byte(tc.body)}, cred)
			if err != nil {
				t.Logf("refused: %v", err)
				if tc.without == "" || !strings.Contains(err.Error(), "status 400") || !strings.Contains(err.Error(), tc.without) {
					t.Fatal("want an answer or a 400 that names the attachment")
				}
				return
			}
			text := gjson.GetBytes(resp.Body, "choices.0.message.content").String() + gjson.GetBytes(resp.Body, "content.0.text").String()
			t.Logf("status=%d text=%q", resp.StatusCode, text)
			answer := strings.ReplaceAll(strings.ToLower(text), ",", "")
			if tc.without == "none" && strings.Contains(gjson.GetBytes(resp.Body, "choices.0.finish_reason").String(), "tool_calls") {
				t.Skip("the model called the tool again instead of answering")
			}
			if !strings.Contains(answer, tc.want) && (tc.without == "" || !strings.Contains(answer, tc.without)) {
				t.Fatalf("answer neither shows the attachment nor says it is missing; body=%s", resp.Body)
			}
		})
	}
}
