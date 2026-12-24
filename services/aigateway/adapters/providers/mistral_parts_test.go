package providers

import (
	"context"
	"encoding/base64"
	"fmt"
	"net/http"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"github.com/tidwall/gjson"
	"go.uber.org/zap"

	"github.com/langwatch/langwatch/pkg/herr"
	"github.com/langwatch/langwatch/services/aigateway/domain"
)

// Spec: specs/model-providers/mistral-provider.feature

const (
	pdfDataURL    = "data:application/pdf;base64,JVBERi0xLjQK"
	mistralPDF    = `{"type":"document_url","document_url":"` + pdfDataURL + `","document_name":"document.pdf"}`
	mistralUpload = "0b1c2d3e-4f50-4a6b-8c7d-9e0f1a2b3c4d"
)

// mistralSend is one call to a stub in Mistral's place.
type mistralSend struct {
	kind    domain.RequestType
	model   string
	fields  string
	baseURL bool
	stream  bool
}

// sentToMistral returns the body the stub got, "" when nothing was sent.
func sentToMistral(t *testing.T, s mistralSend) (string, error) {
	t.Helper()
	upstream := newRecordedUpstream(t, http.StatusOK, chatWhole(chatText1, "stop"))
	router, err := NewBifrostRouter(context.Background(), BifrostOptions{
		Logger: zap.NewNop(), InitialPoolSize: 10, AllowedEndpointHosts: []string{"127.0.0.1"}, MistralBackendURL: upstream.server.URL,
	})
	require.NoError(t, err)
	t.Cleanup(router.Close)
	cred := domain.Credential{ID: "mistral", ProviderID: domain.ProviderMistral, APIKey: "k"}
	if s.baseURL {
		cred = mistralCredAt(upstream.server.URL)
	}
	req := &domain.Request{
		Type: s.kind, Model: s.model, Resolved: &domain.ResolvedModel{ProviderID: domain.ProviderMistral, ModelID: s.model},
		Body: fmt.Appendf(nil, `{"model":%q,"stream":%t,%s}`, s.model, s.stream, s.fields),
	}
	if s.stream {
		_, err = router.DispatchStream(context.Background(), req, cred)
	} else {
		_, err = router.Dispatch(context.Background(), req, cred)
	}
	_, body, _, hits := upstream.snapshot()
	if hits > 0 {
		return body, nil
	}
	return "", err
}

// eachMistralRoute runs a check whole and streamed, on Mistral's own endpoint
// and behind a base URL.
func eachMistralRoute(t *testing.T, check func(t *testing.T, stream, baseURL bool)) {
	t.Helper()
	for _, stream := range []bool{false, true} {
		for _, baseURL := range []bool{false, true} {
			t.Run(fmt.Sprintf("stream=%t base_url=%t", stream, baseURL), func(t *testing.T) { check(t, stream, baseURL) })
		}
	}
}

// @scenario "A file reaches Mistral as a document"
func TestMistral_FilesAreSentAsDocuments(t *testing.T) {
	const question = `{"type":"text","text":"What is the code word?"}`
	// The part as the evaluation judge's AI SDK and nlpgo write it.
	const chat = `"messages":[{"role":"user","content":[` + question + `,{"type":"file","file":{"filename":"document.pdf","file_data":"` + pdfDataURL + `"}}]}]`
	const responses = `"input":[{"role":"user","content":[{"type":"input_text","text":"What is the code word?"},{"type":"input_file","filename":"document.pdf","file_data":"` + pdfDataURL + `"}]}]`
	const messages = `"messages":[{"role":"user","content":[` + question + `,` + mistralPDF + `]}]`

	for _, model := range []string{"mistral-5-nano", "deepseek-v4.1-flash"} {
		for kind, fields := range map[domain.RequestType]string{domain.RequestTypeChat: chat, domain.RequestTypeResponses: responses} {
			t.Run(model+" "+string(kind), func(t *testing.T) {
				eachMistralRoute(t, func(t *testing.T, stream, baseURL bool) {
					t.Helper()
					sent, err := sentToMistral(t, mistralSend{kind: kind, model: model, fields: fields, baseURL: baseURL, stream: stream})
					require.NoError(t, err)
					want := `{"model":"` + model + `",` + messages + `}`
					switch {
					case baseURL && kind == domain.RequestTypeChat && stream:
						want = `{"model":"` + model + `","stream":true,` + messages + `,"stream_options":{"include_usage":true}}`
					case baseURL && kind == domain.RequestTypeChat:
						want = `{"model":"` + model + `","stream":false,` + messages + `}`
					case stream:
						want = `{"model":"` + model + `","stream_options":{"include_usage":true},"stream":true,` + messages + `}`
					}
					assert.Equal(t, want, sent)
				})
			})
		}
	}
}

// @scenario "Every part Mistral can read reaches it in its own shape"
func TestMistral_PartsAreSentInItsOwnShape(t *testing.T) {
	bareDocx := base64.StdEncoding.EncodeToString([]byte("PK\x03\x04 a document of some length, not text\x00"))
	cases := []struct{ name, part, want string }{
		{"file by URL", `{"type":"file","file":{"file_url":"https://x.test/a.pdf","filename":"a.pdf"}}`, `{"type":"document_url","document_url":"https://x.test/a.pdf","document_name":"a.pdf"}`},
		{"file by URL without a name", `{"type":"file","file":{"file_url":"https://x.test/get?id=1"}}`, `{"type":"document_url","document_url":"https://x.test/get?id=1"}`},
		{"image by file URL", `{"type":"file","file":{"file_url":"https://x.test/a.png"}}`, `{"type":"image_url","image_url":{"url":"https://x.test/a.png"}}`},
		{"bare base64 of a PDF", `{"type":"file","file":{"file_data":"JVBERi0xLjQKJXdvcmQKMSAwIG9iag=="}}`, `{"type":"document_url","document_url":"data:application/pdf;base64,JVBERi0xLjQKJXdvcmQKMSAwIG9iag=="}`},
		{"bare base64 named by its file", `{"type":"file","file":{"filename":"a.docx","file_data":"` + bareDocx + `"}}`, `{"type":"document_url","document_url":"data:application/vnd.openxmlformats-officedocument.wordprocessingml.document;base64,` + bareDocx + `","document_name":"a.docx"}`},
		{"data URL without a useful type", `{"type":"file","file":{"filename":"a.csv","file_data":"data:application/octet-stream;base64,YSxiCjEsMgo="}}`, `{"type":"document_url","document_url":"data:text/csv;base64,YSxiCjEsMgo=","document_name":"a.csv"}`},
		{"data URL in plain text", `{"type":"file","file":{"file_data":"data:text/plain,hello%20there"}}`, `{"type":"document_url","document_url":"data:text/plain;base64,aGVsbG8gdGhlcmU="}`},
		{"image sent as a file", `{"type":"file","file":{"filename":"a.png","file_data":"data:image/png;base64,iVBORw0KGgo="}}`, `{"type":"image_url","image_url":{"url":"data:image/png;base64,iVBORw0KGgo="}}`},
		{"file uploaded to Mistral", `{"type":"file","file":{"file_id":"` + mistralUpload + `"}}`, `{"type":"file","file_id":"` + mistralUpload + `"}`},
		{"Mistral's own file part", `{"type":"file","file_id":"` + mistralUpload + `"}`, `{"type":"file","file_id":"` + mistralUpload + `"}`},
		{"Mistral's own document part", `{"type":"document_url","document_url":"https://x.test/a.pdf"}`, `{"type":"document_url","document_url":"https://x.test/a.pdf"}`},
		{"audio", `{"type":"input_audio","input_audio":{"data":"AAAA","format":"wav"}}`, `{"type":"input_audio","input_audio":"AAAA"}`},
		{"image detail Mistral lacks", `{"type":"image_url","image_url":{"url":"https://x.test/a.png","detail":"original"}}`, `{"type":"image_url","image_url":{"url":"https://x.test/a.png","detail":"high"}}`},
		{"a filename with a slash, by URL", `{"type":"file","file":{"file_url":"https://x.test/get?id=1","filename":"docs/a.pdf"}}`, `{"type":"document_url","document_url":"https://x.test/get?id=1","document_name":"docs/a.pdf"}`},
		{"a filename with a slash, with bare base64", `{"type":"file","file":{"file_data":"JVBERi0xLjQK","filename":"reports/a.pdf"}}`, `{"type":"document_url","document_url":"` + pdfDataURL + `","document_name":"reports/a.pdf"}`},
		{"a filename with a slash, of unknown type", `{"type":"file","file":{"file_data":"data:application/octet-stream;base64,JVBERi0xLjQK","filename":"Invoices 2024/2025"}}`, `{"type":"document_url","document_url":"` + pdfDataURL + `","document_name":"Invoices 2024/2025"}`},
		{"a data link as the file URL", `{"type":"file","file":{"file_url":"data:application/octet-stream;base64,JVBERi0xLjQK","filename":"document.pdf"}}`, mistralPDF},
		{"a PDF under S3's default type", `{"type":"file","file":{"file_data":"data:binary/octet-stream;base64,JVBERi0xLjQK"}}`, `{"type":"document_url","document_url":"` + pdfDataURL + `"}`},
		{"a word that is base64 by chance", `{"type":"file","file":{"file_data":"1547","filename":"a.txt"}}`, `{"type":"document_url","document_url":"data:text/plain;base64,MTU0Nw==","document_name":"a.txt"}`},
		{"short base64 of a text", `{"type":"file","file":{"file_data":"YWJj","filename":"a.txt"}}`, `{"type":"document_url","document_url":"data:text/plain;base64,YWJj","document_name":"a.txt"}`},
		{"a text that is not base64", `{"type":"file","file":{"file_data":"hello world","filename":"a.txt"}}`, `{"type":"document_url","document_url":"data:text/plain;base64,aGVsbG8gd29ybGQ=","document_name":"a.txt"}`},
		{"Anthropic's document part", `{"type":"document","title":"document.pdf","source":{"type":"base64","media_type":"application/pdf","data":"JVBERi0xLjQK"}}`, mistralPDF},
		{"Anthropic's document part by URL", `{"type":"document","source":{"type":"url","url":"https://x.test/a.pdf"}}`, `{"type":"document_url","document_url":"https://x.test/a.pdf"}`},
		{"Anthropic's document part with text", `{"type":"document","title":"a.txt","source":{"type":"text","media_type":"text/plain","data":"abcd"}}`, `{"type":"document_url","document_url":"data:text/plain;base64,YWJjZA==","document_name":"a.txt"}`},
		{"Anthropic's document part with short base64", `{"type":"document","title":"a.txt","source":{"type":"base64","media_type":"text/plain","data":"5L2g"}}`, `{"type":"document_url","document_url":"data:text/plain;base64,5L2g","document_name":"a.txt"}`},
		{"Anthropic's document part with base64 of a short number", `{"type":"document","title":"a.txt","source":{"type":"base64","media_type":"text/plain","data":"1547"}}`, `{"type":"document_url","document_url":"data:text/plain;base64,1547","document_name":"a.txt"}`},
		{"Anthropic's document part with a text that is base64 by chance", `{"type":"document","title":"a.txt","source":{"type":"text","media_type":"text/plain","data":"1547"}}`, `{"type":"document_url","document_url":"data:text/plain;base64,MTU0Nw==","document_name":"a.txt"}`},
		{"Anthropic's document part with unpadded base64", `{"type":"document","source":{"type":"base64","media_type":"text/plain","data":"aGVsbG8"}}`, `{"type":"document_url","document_url":"data:text/plain;base64,aGVsbG8="}`},
		{"cache marker", `{"type":"text","text":"hi","cache_control":{"type":"ephemeral"}}`, `{"type":"text","text":"hi"}`},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			eachMistralRoute(t, func(t *testing.T, stream, baseURL bool) {
				t.Helper()
				sent, err := sentToMistral(t, mistralSend{
					kind: domain.RequestTypeChat, model: "mistral-5-nano", stream: stream, baseURL: baseURL,
					fields: `"messages":[{"role":"user","content":[` + c.part + `]}]`,
				})
				require.NoError(t, err)
				assert.JSONEq(t, c.want, gjson.Get(sent, "messages.0.content.0").Raw)
			})
		})
	}
}

// @scenario "An attachment Mistral cannot read is refused with the reason"
func TestMistral_UnreadableAttachmentsAreRefused(t *testing.T) {
	cases := []struct {
		name, fields, want string
		kind               domain.RequestType
	}{
		{"an OpenAI file id", `"messages":[{"role":"user","content":[{"type":"file","file":{"file_id":"file-1"}}]}]`, `a file_id does not name a file uploaded to Mistral, send the file as file_data or file_url`, domain.RequestTypeChat},
		{"an OpenAI file id in Responses", `"input":[{"role":"user","content":[{"type":"input_file","file_id":"file-1"}]}]`, `a file_id does not name a file uploaded to Mistral, send the file as file_data or file_url`, domain.RequestTypeResponses},
		{"an empty file", `"messages":[{"role":"user","content":[{"type":"file","file":{"filename":"a.pdf"}}]}]`, `a file has no file_data, file_url or file_id`, domain.RequestTypeChat},
		{"a video", `"messages":[{"role":"user","content":[{"type":"file","file":{"filename":"a.mp4","file_data":"data:video/mp4;base64,AAAA"}}]}]`, `a file of type video/mp4 cannot be read by Mistral, send a document or an image`, domain.RequestTypeChat},
		{"a video by URL", `"messages":[{"role":"user","content":[{"type":"file","file":{"file_url":"https://x.test/a.mp4"}}]}]`, "a file of type video/mp4 cannot be read by Mistral, send a document or an image", domain.RequestTypeChat},
		{"a file name in a part that cannot be read", `"messages":[{"role":"user","content":[{"type":"file","file":{"filename":"Contract Jones.pdf","file_data":5}}]}]`, "", domain.RequestTypeChat},
		{"audio as a file", `"messages":[{"role":"user","content":[{"type":"file","file":{"filename":"a.wav","file_data":"data:audio/wav;base64,AAAA"}}]}]`, "a file holds audio, send it to Mistral as an input_audio part", domain.RequestTypeChat},
		{"a data URL that holds only a line break", `"messages":[{"role":"user","content":[{"type":"file","file":{"filename":"a.pdf","file_data":"data:application/pdf;base64,\n"}}]}]`, "a file could not be read: it is empty", domain.RequestTypeChat},
		{"a data URL with nothing in it", `"messages":[{"role":"user","content":[{"type":"file","file":{"filename":"a.pdf","file_data":"data:application/pdf;base64,"}}]}]`, "a file could not be read: it is empty", domain.RequestTypeChat},
		{"an image without a URL", `"messages":[{"role":"user","content":[{"type":"image_url","image_url":{"url":""}}]}]`, "the image has no url", domain.RequestTypeChat},
		{"a document_url part without a URL", `"messages":[{"role":"user","content":[{"type":"document_url","document_url":""}]}]`, "the document_url part has no document_url", domain.RequestTypeChat},
		{"audio without data", `"messages":[{"role":"user","content":[{"type":"input_audio","input_audio":{"format":"wav","data":""}}]}]`, "the audio part has no data", domain.RequestTypeChat},
		{"a file in a system message", `"messages":[{"role":"system","content":[{"type":"file","file":{"file_data":"` + pdfDataURL + `"}}]}]`, "Mistral takes only text in a system message, send images and files in a user message", domain.RequestTypeChat},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			eachMistralRoute(t, func(t *testing.T, stream, baseURL bool) {
				t.Helper()
				sent, err := sentToMistral(t, mistralSend{kind: c.kind, model: "mistral-5-nano", fields: c.fields, stream: stream, baseURL: baseURL})
				require.Empty(t, sent)
				require.ErrorIs(t, err, domain.ErrBadRequest)
				var refusal herr.E
				require.ErrorAs(t, err, &refusal)
				if c.want == "" {
					assert.NotContains(t, refusal.Error()+refusalText(refusal), "Jones")
					return
				}
				assert.Equal(t, c.want, refusal.Meta["message"])
			})
		})
	}
}

// @scenario "Earlier turns keep only what Mistral reads"
func TestMistral_HistoryKeepsOnlyWhatMistralReads(t *testing.T) {
	const call = `{"id":"abc123def","type":"function","function":{"name":"f","arguments":"{}"}}`
	cases := []struct {
		name, fields, want string
		kind               domain.RequestType
	}{
		{"chat", `"messages":[{"role":"developer","content":"be brief"},{"role":"user","name":"sam","content":"hi"},{"role":"assistant","content":"yo","reasoning_content":"hm","refusal":null,"annotations":[],"tool_calls":[` + call + `]},{"role":"tool","tool_call_id":"abc123def","content":"x"},{"role":"assistant","content":[{"type":"refusal","refusal":"no"}]},{"role":"assistant","content":null,"refusal":"nope"}]`,
			`[{"role":"system","content":"be brief"},{"role":"user","content":"hi"},{"role":"assistant","content":"yo","tool_calls":[` + call + `]},{"role":"tool","tool_call_id":"abc123def","content":"x"},{"role":"assistant","content":[{"type":"text","text":"no"}]},{"role":"assistant","content":"nope"}]`, domain.RequestTypeChat},
		{"responses", `"input":[{"role":"user","content":"hi"},{"type":"message","role":"assistant","content":[{"type":"output_text","text":"yo","annotations":[]},{"type":"refusal","refusal":"no"}]},{"type":"function_call","call_id":"abc123def","name":"f","arguments":"{}"},{"type":"function_call_output","call_id":"abc123def","output":[{"type":"input_file","filename":"document.pdf","file_data":"` + pdfDataURL + `"}]}]`,
			`[{"role":"user","content":"hi"},{"role":"assistant","content":[{"type":"text","text":"yo"},{"type":"text","text":"no"}]},{"role":"assistant","tool_calls":[` + call + `]},{"role":"tool","tool_call_id":"abc123def","content":[` + mistralPDF + `]}]`, domain.RequestTypeResponses},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			eachMistralRoute(t, func(t *testing.T, stream, baseURL bool) {
				t.Helper()
				sent, err := sentToMistral(t, mistralSend{kind: c.kind, model: "mistral-5-nano", fields: c.fields, stream: stream, baseURL: baseURL})
				require.NoError(t, err)
				// Bifrost numbers the tool calls it converts, which Mistral takes.
				settled := strings.ReplaceAll(gjson.Get(sent, "messages").Raw, `"index":0,`, "")
				assert.JSONEq(t, c.want, settled)
			})
		})
	}
}

// @scenario "A request that already fits reaches Mistral unchanged"
func TestMistral_FittingRequestIsSentAsItCame(t *testing.T) {
	const fields = `"messages": [ {"content":"hi", "role":"user"}, {"role":"user","content":[ {"text":"look","type":"text"}, {"type":"image_url","image_url":{"url":"https://x.test/a.png"}} ]} ], "temperature": 0.10`
	sent, err := sentToMistral(t, mistralSend{kind: domain.RequestTypeChat, model: "mistral-5-nano", fields: fields, baseURL: true})
	require.NoError(t, err)
	want := `{"model":"mistral-5-nano","stream":false,` + fields + `}`
	if sent != want {
		t.Errorf("sent %s, want %s", sent, want)
	}
}
