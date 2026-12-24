//go:build live_bedrock_openai

// Live check that both Bedrock routes, bifrost's and the SDK's, answer from
// what a request attaches. Runs like bedrock_openai_live_test.go.
package providers

import (
	"context"
	"encoding/base64"
	"image/color"
	"maps"
	"net/http"
	"strings"
	"testing"

	"github.com/tidwall/gjson"

	"github.com/langwatch/langwatch/services/aigateway/domain"
)

func TestBedrockOpenAILive_AttachmentRoutes(t *testing.T) {
	cred, _ := liveBedrockOpenAICred(t)
	delete(cred.Extra, "bedrock_runtime_endpoint")
	private := cred
	private.ID, private.Extra = "live-private", maps.Clone(cred.Extra)
	private.Extra["bedrock_runtime_endpoint"] = "https://bedrock-runtime." + cred.Extra["region"] + ".amazonaws.com"
	router := newTestRouter(t)

	const ask = "Which fruits do the attached files name? Answer with the fruits only."
	encoded := func(text string) string { return base64.StdEncoding.EncodeToString([]byte(text)) }
	file := func(mediaType, data string) string {
		return `{"type":"file","file":{"file_data":"data:` + mediaType + `;base64,` + data + `"}}`
	}
	first, second := textPDF("The fruit is mango."), textPDF("The fruit is papaya.")
	pdf, broken := file("application/pdf", first), file("application/pdf", encoded("%PDF-1.4 broken"))
	document := func(data string) string {
		return `{"type":"document","title":"note.pdf","source":{"type":"base64","media_type":"application/pdf","data":"` + data + `"}}`
	}
	cached := func(part string) string {
		return strings.TrimSuffix(part, "}") + `,"cache_control":{"type":"ephemeral"}}`
	}
	user := func(parts string) string { return `{"role":"user","content":[` + parts + `]}` }
	text := func(line string) string { return `{"type":"text","text":"` + line + `"}` }
	chat := func(messages string) string { return `{"max_tokens":400,"messages":[` + messages + `]}` }
	anthropic := func(messages string) string { return `{"model":"m","max_tokens":400,"messages":[` + messages + `]}` }
	withTool := func(body, tool string) string { return strings.TrimSuffix(body, "}") + `,"tools":[` + tool + `]}` }
	chatTool := func(part string) string {
		return withTool(chat(`{"role":"user","content":"Call look once. `+ask+`"},{"role":"assistant","content":null,"tool_calls":[{"id":"call_1","type":"function","function":{"name":"look","arguments":"{}"}}]},{"role":"tool","tool_call_id":"call_1","content":[`+part+`]}`),
			`{"type":"function","function":{"name":"look","description":"Looks","parameters":{"type":"object","properties":{}}}}`)
	}
	anthropicTool := func(part string) string {
		return withTool(anthropic(`{"role":"user","content":"Call look once. `+ask+`"},{"role":"assistant","content":[{"type":"tool_use","id":"t1","name":"look","input":{}}]},`+user(`{"type":"tool_result","tool_use_id":"t1","content":[`+part+`]}`)),
			`{"name":"look","description":"Looks","input_schema":{"type":"object","properties":{}}}`)
	}
	red := `{"type":"image_url","image_url":{"url":"data:image/png;base64,` + colorPNG(t, color.RGBA{R: 255, A: 255}) + `"}}`

	const claude, nova, micro = "eu.anthropic.claude-haiku-4-5-20251001-v1:0", "eu.amazon.nova-lite-v1:0", "eu.amazon.nova-micro-v1:0"
	both := []string{claude, nova}
	for _, tc := range []struct {
		name   string
		kind   domain.RequestType
		body   string
		models []string
		want   []string
	}{
		{"two unnamed files", domain.RequestTypeChat, chat(user(text(ask) + "," + pdf + "," + file("application/pdf", second))), both, []string{"mango", "papaya"}},
		{"the same file again", domain.RequestTypeChat, chat(user(text(ask)+","+pdf) + `,{"role":"assistant","content":"Mango"},` + user(text("Once more.")+","+pdf)), both, []string{"mango"}},
		{"a file without text", domain.RequestTypeChat, chat(user(text("I send a file next. "+ask)) + `,{"role":"assistant","content":"Send it."},` + user(pdf)), both, []string{"mango"}},
		{"a csv", domain.RequestTypeChat, chat(user(text(ask) + "," + file("text/csv;charset=utf-8", encoded("fruit,count\nmango,3")))), both, []string{"mango"}},
		{"a file in a tool result", domain.RequestTypeChat, chatTool(pdf), both, []string{"mango"}},
		{"a broken file in a tool result", domain.RequestTypeChat, chatTool(broken), both, nil},
		{"an image in a tool result", domain.RequestTypeChat, chatTool(red), []string{micro}, nil},
		{"documents without text", domain.RequestTypeMessages, anthropic(user(text("I send files next. "+ask)) + `,{"role":"assistant","content":"Send them."},` + user(document(first)+","+document(second))), both, []string{"mango", "papaya"}},
		{"a document link", domain.RequestTypeMessages, anthropic(user(text("Which three words does the document show?") + `,{"type":"document","source":{"type":"url","url":"https://www.w3.org/WAI/ER/tests/xhtml/testfiles/resources/pdf/dummy.pdf"}}`)), both, []string{"dummy"}},
		{"a document in a tool result", domain.RequestTypeMessages, anthropicTool(document(first)), both, []string{"mango"}},
		{"a broken document in a tool result", domain.RequestTypeMessages, anthropicTool(document(encoded("%PDF-1.4 broken"))), both, nil},
		{"a history that starts compacted", domain.RequestTypeMessages, anthropic(`{"role":"assistant","content":[{"type":"compaction","content":"Summary: the user picked the fruit mango for the cake."}]},{"role":"user","content":"Which fruit did I pick for the cake?"}`), both, []string{"mango"}},
		{"cached attachments", domain.RequestTypeMessages, anthropic(user(cached(document(first)) + "," + cached(`{"type":"image","source":{"type":"base64","media_type":"image/png","data":"`+colorPNG(t, color.RGBA{R: 255, A: 255})+`"}}`) + "," + text(ask))), both, []string{"mango"}},
		{"a cached document in a tool result", domain.RequestTypeMessages, anthropicTool(cached(document(first))), both, []string{"mango"}},
		{"a linked image in a tool result", domain.RequestTypeChat, chatTool(`{"type":"image_url","image_url":{"url":"https://www.w3.org/Icons/w3c_home.png"}}`), both, nil},
		{"a cached tool result with a document", domain.RequestTypeMessages, strings.Replace(anthropicTool(document(first)), `"tool_use_id":"t1"`, `"tool_use_id":"t1","cache_control":{"type":"ephemeral"}`, 1), both, []string{"mango"}},
		{"a cached file in a chat tool result", domain.RequestTypeChat, chatTool(cached(red) + "," + cached(pdf)), both, []string{"mango"}},
		{"a compacted history", domain.RequestTypeMessages, anthropic(`{"role":"user","content":"Go."},{"role":"assistant","content":[{"type":"compaction","content":"Summary: the user picked the fruit mango for the cake."}]},{"role":"user","content":"Which fruit did I pick for the cake?"}`), both, []string{"mango"}},
	} {
		for _, model := range tc.models {
			for _, route := range []domain.Credential{cred, private} {
				t.Run(tc.name+"/"+model+"/"+route.ID, func(t *testing.T) {
					req := &domain.Request{Type: tc.kind, Model: model, Body: []byte(tc.body), Resolved: &domain.ResolvedModel{ProviderID: domain.ProviderBedrock, ModelID: model}}
					resp, err := router.Dispatch(context.Background(), req, route)
					if err != nil {
						t.Fatal(err)
					}
					answer := strings.ToLower(gjson.GetBytes(resp.Body, "choices.0.message.content").String() + gjson.GetBytes(resp.Body, `content.#(type=="text").text`).String())
					t.Logf("P status=%d %.120q", resp.StatusCode, answer)
					if resp.StatusCode != http.StatusOK {
						t.Fatalf("body=%s", resp.Body)
					}
					for _, want := range tc.want {
						if !strings.Contains(answer, want) {
							t.Errorf("want %q, body=%.400s", want, resp.Body)
						}
					}
				})
			}
		}
	}

	for _, route := range []domain.Credential{cred, private} {
		t.Run("a broken file in a stream/"+route.ID, func(t *testing.T) {
			req := &domain.Request{Type: domain.RequestTypeChat, Model: claude, Body: []byte(chatTool(broken)), Resolved: &domain.ResolvedModel{ProviderID: domain.ProviderBedrock, ModelID: claude}}
			stream, err := router.DispatchStream(context.Background(), req, route)
			if err != nil {
				t.Fatal(err)
			}
			var answer strings.Builder
			for stream.Next(context.Background()) {
				answer.WriteString(gjson.GetBytes(stream.Chunk(), "choices.0.delta.content").String())
			}
			t.Logf("P %.120q", answer.String())
			if stream.Err() != nil || answer.Len() == 0 {
				t.Errorf("answer %q, error %v", answer.String(), stream.Err())
			}
		})
	}
}
