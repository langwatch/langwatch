package engine

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/langwatch/langwatch/services/nlpgo/app"
	"github.com/langwatch/langwatch/services/nlpgo/app/engine/blocks/httpblock"
	"github.com/langwatch/langwatch/services/nlpgo/app/engine/dsl"
)

// loopbackFetcher allows the httptest server (127.0.0.1) past the SSRF guard,
// which otherwise refuses loopback addresses.
func loopbackFetcher() *attachmentFetcher {
	return newAttachmentFetcher(httpblock.SSRFOptions{AllowedHosts: []string{"127.0.0.1"}})
}

// Minimal magic-byte prefixes so http.DetectContentType classifies the bodies
// without us shipping real media files.
var (
	pngBytes  = []byte("\x89PNG\r\n\x1a\n............")
	jpegBytes = []byte("\xff\xd8\xff\xe0............")
	pdfBytes  = []byte("%PDF-1.4\n............")
	mp3Bytes  = []byte("ID3............")
)

// attachmentServer serves a handful of fixed routes for the fetch tests.
func attachmentServer(t *testing.T) *httptest.Server {
	t.Helper()
	mux := http.NewServeMux()
	serve := func(ct string, body []byte) http.HandlerFunc {
		return func(w http.ResponseWriter, _ *http.Request) {
			if ct != "" {
				w.Header().Set("Content-Type", ct)
			}
			_, _ = w.Write(body)
		}
	}
	mux.HandleFunc("/cat.png", serve("image/png", pngBytes))
	mux.HandleFunc("/other.png", serve("image/png", pngBytes))
	// No file extension; the JPEG type comes from the response header only.
	mux.HandleFunc("/download", serve("image/jpeg", jpegBytes))
	// No file extension AND no Content-Type; the type is sniffed from bytes.
	mux.HandleFunc("/sniff", serve("", pngBytes))
	mux.HandleFunc("/page", serve("text/html; charset=utf-8", []byte("<html>hi</html>")))
	mux.HandleFunc("/clip.mp3", serve("audio/mpeg", mp3Bytes))
	mux.HandleFunc("/doc.pdf", serve("application/pdf", pdfBytes))
	mux.HandleFunc("/missing", func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusNotFound)
	})
	return httptest.NewServer(mux)
}

func userMessage(text string) []app.ChatMessage {
	return []app.ChatMessage{{Role: "user", Content: text}}
}

// imagePartMessage models an explicit image attachment (an image_url part
// carrying an http URL), the case that hard-fails on a bad fetch.
func imagePartMessage(url string) []app.ChatMessage {
	return []app.ChatMessage{{Role: "user", Content: []any{
		map[string]any{"type": "image_url", "image_url": map[string]any{"url": url}},
	}}}
}

// firstPartOfType returns the first content part of the given type from a
// rewritten message, failing the test if the content is not a parts list.
func firstPartOfType(t *testing.T, m app.ChatMessage, typ string) map[string]any {
	t.Helper()
	parts, ok := m.Content.([]any)
	require.True(t, ok, "content must be a parts list, got %T", m.Content)
	for _, p := range parts {
		block, ok := p.(map[string]any)
		if ok && block["type"] == typ {
			return block
		}
	}
	t.Fatalf("no %q part found in %#v", typ, parts)
	return nil
}

// @scenario "An image referenced by an http URL is fetched and delivered as an image part"
func TestRewriteFetchesHTTPImageIntoImagePart(t *testing.T) {
	srv := attachmentServer(t)
	defer srv.Close()
	f := loopbackFetcher()

	out, ne := f.rewrite(context.Background(), userMessage("What is in "+srv.URL+"/cat.png ?"))
	require.Nil(t, ne)
	require.Len(t, out, 1)

	img := firstPartOfType(t, out[0], "image_url")
	url, _ := img["image_url"].(map[string]any)["url"].(string)
	assert.True(t, strings.HasPrefix(url, "data:image/png;base64,"), "image must be inlined as a data URL, got %q", url)
	assert.NotContains(t, url, srv.URL, "the original link must not survive as the image URL")
}

// @scenario "The attachment type is detected from the response, not the file extension"
func TestRewriteDetectsTypeFromResponseNotExtension(t *testing.T) {
	srv := attachmentServer(t)
	defer srv.Close()
	f := loopbackFetcher()

	// Header-declared JPEG on an extension-less URL.
	out, ne := f.rewrite(context.Background(), userMessage(srv.URL+"/download"))
	require.Nil(t, ne)
	img := firstPartOfType(t, out[0], "image_url")
	url, _ := img["image_url"].(map[string]any)["url"].(string)
	assert.True(t, strings.HasPrefix(url, "data:image/jpeg;base64,"), "type must come from the response header, got %q", url)

	// No header at all: type sniffed from the bytes.
	out, ne = f.rewrite(context.Background(), userMessage(srv.URL+"/sniff"))
	require.Nil(t, ne)
	img = firstPartOfType(t, out[0], "image_url")
	url, _ = img["image_url"].(map[string]any)["url"].(string)
	assert.True(t, strings.HasPrefix(url, "data:image/png;base64,"), "type must be sniffed from the bytes, got %q", url)
}

// @scenario "An image already given as a base64 data URL is delivered without fetching"
func TestRewriteLeavesDataURLImagesWithoutFetching(t *testing.T) {
	// A data URL is not an http(s) URL, so it is never matched for fetching and
	// passes through untouched regardless of the SSRF policy.
	f := newAttachmentFetcher(httpblock.SSRFOptions{})
	dataURL := "data:image/png;base64,iVBORw0KGgo="

	// As a string (no http URL, so nothing to fetch).
	out, ne := f.rewrite(context.Background(), userMessage("Look at "+dataURL))
	require.Nil(t, ne)
	assert.Equal(t, "Look at "+dataURL, out[0].Content, "data-URL string must stay a string")

	// As an already-split image_url part.
	parts := []any{map[string]any{"type": "image_url", "image_url": map[string]any{"url": dataURL}}}
	out, ne = f.rewrite(context.Background(), []app.ChatMessage{{Role: "user", Content: parts}})
	require.Nil(t, ne)
	img := firstPartOfType(t, out[0], "image_url")
	assert.Equal(t, dataURL, img["image_url"].(map[string]any)["url"], "data-URL part must survive untouched")
}

// @scenario "Several attachment URLs in one message each become their own part"
func TestRewriteHandlesMultipleAttachmentURLs(t *testing.T) {
	srv := attachmentServer(t)
	defer srv.Close()
	f := loopbackFetcher()

	out, ne := f.rewrite(context.Background(), userMessage("First "+srv.URL+"/cat.png then "+srv.URL+"/other.png done"))
	require.Nil(t, ne)
	parts, ok := out[0].Content.([]any)
	require.True(t, ok)
	images := 0
	for _, p := range parts {
		if block, ok := p.(map[string]any); ok && block["type"] == "image_url" {
			images++
		}
	}
	assert.Equal(t, 2, images, "each URL must become its own image part")
}

// @scenario "An image mentioned in the system prompt still reaches the model"
func TestRewriteRehomesSystemAttachmentToUser(t *testing.T) {
	srv := attachmentServer(t)
	defer srv.Close()
	f := loopbackFetcher()

	out, ne := f.rewrite(context.Background(), []app.ChatMessage{
		{Role: "system", Content: "You are a vision grader. Image: " + srv.URL + "/cat.png"},
	})
	require.Nil(t, ne)
	require.Len(t, out, 2, "the system message must split into system text + a user message")
	assert.Equal(t, "system", out[0].Role)
	systemText, ok := out[0].Content.(string)
	require.True(t, ok, "the re-homed system message keeps plain text content")
	assert.Equal(t, "You are a vision grader. Image:", strings.TrimSpace(systemText),
		"the system message keeps only the text before the image, not the image link")
	assert.Equal(t, "user", out[1].Role)
	firstPartOfType(t, out[1], "image_url")
}

// @scenario "An unreachable attachment URL fails the run with a clear message naming the URL"
func TestRewriteFailsClearlyOnUnreachableURL(t *testing.T) {
	srv := attachmentServer(t)
	deadURL := srv.URL + "/cat.png"
	srv.Close() // nothing is listening now
	f := loopbackFetcher()

	out, ne := f.rewrite(context.Background(), imagePartMessage(deadURL))
	require.Nil(t, out)
	require.NotNil(t, ne)
	assert.Equal(t, "attachment_fetch_error", ne.Type)
	assert.Contains(t, ne.Message, deadURL, "the error must name the URL")
}

// @scenario "An attachment URL that responds with an error status fails the run clearly"
func TestRewriteFailsClearlyOnErrorStatus(t *testing.T) {
	srv := attachmentServer(t)
	defer srv.Close()
	f := loopbackFetcher()

	out, ne := f.rewrite(context.Background(), imagePartMessage(srv.URL+"/missing"))
	require.Nil(t, out)
	require.NotNil(t, ne)
	assert.Equal(t, "attachment_fetch_error", ne.Type)
	assert.Equal(t, http.StatusNotFound, ne.Status)
	assert.Contains(t, ne.Message, srv.URL+"/missing")
	assert.Contains(t, ne.Message, "404")
}

// @scenario "An attachment larger than the allowed size is rejected with a clear message"
func TestRewriteRejectsOversizedAttachment(t *testing.T) {
	big := strings.Repeat("x", 4096)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "image/png")
		_, _ = w.Write([]byte(big))
	}))
	defer srv.Close()
	f := loopbackFetcher().withMaxBytes(1024) // smaller than the body

	out, ne := f.rewrite(context.Background(), imagePartMessage(srv.URL+"/big.png"))
	require.Nil(t, out)
	require.NotNil(t, ne)
	assert.Equal(t, "attachment_fetch_error", ne.Type)
	assert.Contains(t, ne.Message, "larger than")
}

// @scenario "A link to a normal web page is left as text, not turned into an attachment"
func TestRewriteLeavesHTMLLinkAsText(t *testing.T) {
	srv := attachmentServer(t)
	defer srv.Close()
	f := loopbackFetcher()
	original := "See " + srv.URL + "/page for details"

	out, ne := f.rewrite(context.Background(), userMessage(original))
	require.Nil(t, ne)
	assert.Equal(t, original, out[0].Content, "a web page link must stay as text, not become an attachment")
}

// @scenario "A broken link in prose does not fail the run"
func TestRewriteLeavesBrokenBareLinkAsText(t *testing.T) {
	srv := attachmentServer(t)
	deadURL := srv.URL + "/cat.png"
	srv.Close() // nothing is listening now
	f := loopbackFetcher()
	original := "See " + deadURL + " for the chart"

	out, ne := f.rewrite(context.Background(), userMessage(original))
	require.Nil(t, ne, "a broken bare link in prose must not fail the run")
	assert.Equal(t, original, out[0].Content, "the broken link stays as text")
}

// @scenario "An attachment URL that redirects to a private address is refused"
func TestRewriteRefusesRedirectToPrivateAddress(t *testing.T) {
	// SafeDialer re-checks the SSRF policy at dial time, so a redirect from an
	// allowed host to a metadata/private address must still be blocked.
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, "http://169.254.169.254/latest/meta-data", http.StatusFound)
	}))
	defer srv.Close()
	f := loopbackFetcher()

	out, ne := f.rewrite(context.Background(), imagePartMessage(srv.URL+"/redir.png"))
	require.Nil(t, out)
	require.NotNil(t, ne, "a redirect to a metadata address must be refused")
	assert.Equal(t, "attachment_fetch_error", ne.Type)
}

// @scenario "An audio attachment referenced by URL reaches the model as audio"
func TestRewriteFetchesAudioIntoAudioPart(t *testing.T) {
	srv := attachmentServer(t)
	defer srv.Close()
	f := loopbackFetcher()

	out, ne := f.rewrite(context.Background(), userMessage(srv.URL+"/clip.mp3"))
	require.Nil(t, ne)
	audio := firstPartOfType(t, out[0], "input_audio")
	data, _ := audio["input_audio"].(map[string]any)
	assert.Equal(t, "mp3", data["format"], "audio/mpeg must map to the mp3 format token providers expect")
	assert.NotEmpty(t, data["data"], "audio bytes must be base64-encoded")
}

// @scenario "A PDF attachment referenced by URL reaches the model as a document"
func TestRewriteFetchesPDFIntoFilePart(t *testing.T) {
	srv := attachmentServer(t)
	defer srv.Close()
	f := loopbackFetcher()

	out, ne := f.rewrite(context.Background(), userMessage(srv.URL+"/doc.pdf"))
	require.Nil(t, ne)
	file := firstPartOfType(t, out[0], "file")
	data, _ := file["file"].(map[string]any)
	fileData, _ := data["file_data"].(string)
	assert.True(t, strings.HasPrefix(fileData, "data:application/pdf;base64,"), "pdf must inline as a data URL, got %q", fileData)
}

// attachmentTypedNode builds a signature node declaring the given inputs, used
// to exercise the attachment-input resolution that runs before message
// templating.
func attachmentTypedNode(fields ...dsl.Field) *dsl.Node {
	return &dsl.Node{ID: "sig", Type: dsl.ComponentSignature, Data: dsl.Component{Inputs: fields}}
}

// @scenario "An image-typed field whose URL is an image is fetched and inlined"
func TestInlineAttachmentInputsResolvesRemoteImageToDataURL(t *testing.T) {
	srv := attachmentServer(t)
	defer srv.Close()
	f := loopbackFetcher()
	node := attachmentTypedNode(dsl.Field{Identifier: "picture", Type: dsl.FieldTypeImage})
	inputs := map[string]any{"picture": srv.URL + "/cat.png"}

	out, ne := f.inlineAttachmentInputs(context.Background(), node, inputs)
	require.Nil(t, ne)
	got, _ := out["picture"].(string)
	assert.True(t, strings.HasPrefix(got, "data:image/png;base64,"),
		"the image-typed URL must inline as a data URL, got %q", got)
	assert.Equal(t, srv.URL+"/cat.png", inputs["picture"],
		"the original inputs map must keep the readable URL, not a base64 blob")
}

// @scenario "An image-typed field whose URL cannot be fetched fails the run with a clear error"
func TestInlineAttachmentInputsFailsClearlyOnUnreachableImageURL(t *testing.T) {
	srv := attachmentServer(t)
	deadURL := srv.URL + "/cat.png"
	srv.Close() // nothing is listening now
	f := loopbackFetcher()
	node := attachmentTypedNode(dsl.Field{Identifier: "picture", Type: dsl.FieldTypeImage})

	out, ne := f.inlineAttachmentInputs(context.Background(), node, map[string]any{"picture": deadURL})
	require.Nil(t, out)
	require.NotNil(t, ne, "an explicit image field with an unfetchable URL must fail the run")
	assert.Equal(t, "attachment_fetch_error", ne.Type)
	assert.Contains(t, ne.Message, deadURL, "the error must name the URL")
}

// @scenario "An image-typed field whose URL is not an image fails the run with a clear error"
// @scenario "An image-typed input holding a remote non-image still fails the run"
func TestInlineAttachmentInputsFailsClearlyWhenNotAnImage(t *testing.T) {
	srv := attachmentServer(t)
	defer srv.Close()
	f := loopbackFetcher()
	node := attachmentTypedNode(dsl.Field{Identifier: "picture", Type: dsl.FieldTypeImage})

	out, ne := f.inlineAttachmentInputs(context.Background(), node, map[string]any{"picture": srv.URL + "/page"})
	require.Nil(t, out)
	require.NotNil(t, ne, "an image field pointing at a web page must fail the run")
	assert.Equal(t, "attachment_fetch_error", ne.Type)
	assert.Contains(t, ne.Message, "image", "the error must explain it could not be loaded as an image")
}

func TestInlineAttachmentInputsLeavesDataURLAndTextInputsUntouched(t *testing.T) {
	f := loopbackFetcher()
	// picture is image-typed but already an inline data URL (no fetch needed);
	// link is str-typed and must not be eagerly fetched even though it is a URL.
	node := attachmentTypedNode(
		dsl.Field{Identifier: "picture", Type: dsl.FieldTypeImage},
		dsl.Field{Identifier: "link", Type: dsl.FieldTypeStr},
	)
	inputs := map[string]any{
		"picture": "data:image/png;base64,AAAA",
		"link":    "http://127.0.0.1:1/skip.png",
	}
	out, ne := f.inlineAttachmentInputs(context.Background(), node, inputs)
	require.Nil(t, ne)
	assert.Equal(t, "data:image/png;base64,AAAA", out["picture"], "an inline data URL must pass through untouched")
	assert.Equal(t, "http://127.0.0.1:1/skip.png", out["link"], "a str-typed URL must not be eagerly fetched")
}

func TestRewriteFailsClearlyOnExplicitImageURLThatIsNotAnImage(t *testing.T) {
	srv := attachmentServer(t)
	defer srv.Close()
	f := loopbackFetcher()

	// An image_url part is explicit attachment intent; a reachable web page must
	// fail rather than fall through and send the raw URL to the provider.
	out, ne := f.rewrite(context.Background(), imagePartMessage(srv.URL+"/page"))
	require.Nil(t, out)
	require.NotNil(t, ne, "an explicit image_url pointing at a web page must fail the run")
	assert.Equal(t, "attachment_fetch_error", ne.Type)
	assert.Contains(t, ne.Message, "image", "the error must explain it could not be loaded as an image")
}

func TestAttachmentErrorRedactsURLQueryParams(t *testing.T) {
	// Presigned S3 URLs carry the signature and credentials in the query string.
	signed := "https://bucket.s3.amazonaws.com/private/img.png?X-Amz-Credential=AKIAEXAMPLE&X-Amz-Signature=deadbeefsecret&X-Amz-Security-Token=tok123"
	ne := attachmentError(signed, "could not be reached", 0)
	assert.NotContains(t, ne.Message, "deadbeefsecret", "the signature must not appear in the user-facing error")
	assert.NotContains(t, ne.Message, "X-Amz-Signature", "query params must be stripped")
	assert.NotContains(t, ne.Message, "tok123", "the security token must not leak")
	assert.Contains(t, ne.Message, "bucket.s3.amazonaws.com/private/img.png", "the attachment stays identifiable by host + path")
}

func TestAttachmentErrorStripsUserinfoCredentials(t *testing.T) {
	// Some URLs carry credentials in the userinfo component (user:password@host).
	withCreds := "https://svcuser:s3cr3ttoken@cdn.example.com/private/file.png"
	ne := attachmentError(withCreds, "could not be reached", 0)
	assert.NotContains(t, ne.Message, "s3cr3ttoken", "embedded userinfo password must not leak")
	assert.NotContains(t, ne.Message, "svcuser", "embedded userinfo user must not leak")
	assert.Contains(t, ne.Message, "cdn.example.com/private/file.png", "the attachment stays identifiable by host + path")
}

// base64OfDecodedSize returns a base64 string that approxBase64Bytes reads as
// roughly `decoded` bytes, so the tests below are written in the same units as
// the budget constants rather than in encoded length.
func base64OfDecodedSize(decoded int) string {
	return strings.Repeat("A", decoded*4/3+4)
}

// @scenario "An attachment small enough to carry reaches the trace as real content"
// @scenario "Audio and documents follow the same budget as images"
func TestMessagesForTracingCarriesAttachmentsThatFit(t *testing.T) {
	smallB64 := base64OfDecodedSize(64 << 10)
	messages := []app.ChatMessage{{Role: "user", Content: []any{
		map[string]any{"type": "text", "text": "describe these"},
		map[string]any{"type": "image_url", "image_url": map[string]any{"url": "data:image/png;base64," + smallB64}},
		map[string]any{"type": "input_audio", "input_audio": map[string]any{"data": smallB64, "format": "mp3"}},
		map[string]any{"type": "file", "file": map[string]any{"filename": "doc.pdf", "file_data": "data:application/pdf;base64," + smallB64}},
	}}}

	traced := messagesForTracing(messages)
	tracedJSON, err := json.Marshal(traced)
	require.NoError(t, err)
	assert.Contains(t, string(tracedJSON), smallB64, "an attachment that fits reaches the trace as real content")
	assert.NotContains(t, string(tracedJSON), "bytes]", "nothing is summarized when everything fits")
	assert.Contains(t, string(tracedJSON), "describe these", "text content is preserved")
	assert.Equal(t, 3, strings.Count(string(tracedJSON), smallB64), "image, audio and document are all carried")
}

// @scenario "An attachment too large to carry keeps a summary naming its type and size"
func TestMessagesForTracingSummarizesAttachmentsThatDoNotFit(t *testing.T) {
	hugeB64 := base64OfDecodedSize(maxTracedAttachmentBytes + (1 << 20))
	messages := []app.ChatMessage{{Role: "user", Content: []any{
		map[string]any{"type": "text", "text": "describe this"},
		map[string]any{"type": "image_url", "image_url": map[string]any{"url": "data:image/png;base64," + hugeB64}},
	}}}

	traced := messagesForTracing(messages)
	tracedJSON, err := json.Marshal(traced)
	require.NoError(t, err)
	assert.NotContains(t, string(tracedJSON), hugeB64, "an oversized payload must not reach the trace")
	assert.Contains(t, string(tracedJSON), "image/png", "the summary names the media type")
	assert.Contains(t, string(tracedJSON), "bytes]", "the summary names the byte count")
	assert.Contains(t, string(tracedJSON), "describe this", "text content is preserved")

	// The original messages still carry the full bytes — the model gets the real
	// attachment either way, only the traced copy is bounded.
	origJSON, err := json.Marshal(messages)
	require.NoError(t, err)
	assert.Contains(t, string(origJSON), hugeB64, "the original messages must keep the full bytes for the model")
}

// @scenario "The budget counts every attachment in the message, not each one alone"
func TestMessagesForTracingSpendsOneBudgetAcrossParts(t *testing.T) {
	// Each part is under the per-attachment ceiling, so only the shared budget
	// can stop the second one.
	half := maxTracedAttachmentBudgetBytes/2 + (64 << 10)
	require.Less(t, half, maxTracedAttachmentBytes, "each part must fit on its own")
	first := base64OfDecodedSize(half)
	second := base64OfDecodedSize(half) + "B"

	messages := []app.ChatMessage{
		{Role: "user", Content: []any{
			map[string]any{"type": "image_url", "image_url": map[string]any{"url": "data:image/png;base64," + first}},
		}},
		{Role: "user", Content: []any{
			map[string]any{"type": "image_url", "image_url": map[string]any{"url": "data:image/jpeg;base64," + second}},
		}},
	}

	traced := messagesForTracing(messages)
	tracedJSON, err := json.Marshal(traced)
	require.NoError(t, err)
	assert.Contains(t, string(tracedJSON), first, "the first attachment is carried while the budget holds")
	assert.NotContains(t, string(tracedJSON), second, "the budget is spent, so the rest keep their summaries")
	assert.Contains(t, string(tracedJSON), "image/jpeg", "the summary still names what was left out")
}

func TestNormalizeMediaType(t *testing.T) {
	assert.Equal(t, "image/png", normalizeMediaType("image/png"))
	assert.Equal(t, "image/jpeg", normalizeMediaType("IMAGE/JPEG; charset=binary"))
	assert.Equal(t, "text/html", normalizeMediaType("text/html;charset=utf-8"))
	assert.Empty(t, normalizeMediaType(""))
}

func TestTrimTrailingPunct(t *testing.T) {
	url, trailing := trimTrailingPunct("https://x/cat.png.")
	assert.Equal(t, "https://x/cat.png", url)
	assert.Equal(t, ".", trailing)

	url, trailing = trimTrailingPunct("https://x/cat.png")
	assert.Equal(t, "https://x/cat.png", url)
	assert.Empty(t, trailing)
}

// @scenario "A file-typed input holding a remote URL is fetched and delivered by its content type"
func TestInlineAttachmentInputsResolvesRemoteFileToDataURL(t *testing.T) {
	srv := attachmentServer(t)
	defer srv.Close()
	f := loopbackFetcher()
	node := attachmentTypedNode(dsl.Field{Identifier: "report", Type: dsl.FieldTypeFile})
	inputs := map[string]any{"report": srv.URL + "/doc.pdf"}

	out, ne := f.inlineAttachmentInputs(context.Background(), node, inputs)
	require.Nil(t, ne)
	got, _ := out["report"].(string)
	assert.True(t, strings.HasPrefix(got, "data:application/pdf;name=doc.pdf;base64,"),
		"the file-typed URL must inline with its name, got %q", got)
	assert.Equal(t, srv.URL+"/doc.pdf", inputs["report"],
		"the original inputs map must keep the readable URL, not a base64 blob")

	// The splitter that runs next must turn it into a document the model reads.
	msgs := splitMessagesWithAttachments(userMessage("Read " + got))
	file := firstPartOfType(t, msgs[0], "file")
	data, _ := file["file"].(map[string]any)
	assert.Equal(t, "doc.pdf", data["filename"], "the file name comes from the URL path")
}

// @scenario "A file-typed input accepts any content type"
func TestInlineAttachmentInputsAcceptsAnyContentTypeForFileFields(t *testing.T) {
	srv := attachmentServer(t)
	defer srv.Close()
	f := loopbackFetcher()
	node := attachmentTypedNode(dsl.Field{Identifier: "report", Type: dsl.FieldTypeFile})

	out, ne := f.inlineAttachmentInputs(context.Background(), node, map[string]any{"report": srv.URL + "/page"})
	require.Nil(t, ne, "the author declared the field a file, so any content type is the file they meant")
	got, _ := out["report"].(string)
	assert.True(t, strings.HasPrefix(got, "data:text/html;name=page;base64,"), "got %q", got)

	msgs := splitMessagesWithAttachments(userMessage(got))
	file := firstPartOfType(t, msgs[0], "file")
	data, _ := file["file"].(map[string]any)
	assert.Equal(t, "page", data["filename"])
}

// @scenario "A large inlined text file keeps a summary in the trace"
func TestMessagesForTracingSummarizesOversizedTextAttachment(t *testing.T) {
	big := strings.Repeat("a", maxTracedAttachmentBytes+1)
	messages := []app.ChatMessage{{Role: "user", Content: []any{
		map[string]any{"type": "text", "text": "read this"},
		map[string]any{"type": "text", "text": big},
	}}}

	traced := messagesForTracing(messages)
	parts, ok := traced[0].Content.([]any)
	require.True(t, ok)
	_, prompt := partType(t, parts[0])
	assert.Equal(t, "read this", prompt["text"], "ordinary prompt text is never summarized")
	_, summary := partType(t, parts[1])
	assert.Equal(t, fmt.Sprintf("[text, %d bytes]", len(big)), summary["text"])

	original, _ := messages[0].Content.([]any)
	_, kept := partType(t, original[1])
	assert.Equal(t, big, kept["text"], "the model still receives the whole text")
}

// @scenario "Many small inlined text files are bounded too"
func TestMessagesForTracingBoundsManySmallTextAttachments(t *testing.T) {
	// Each part rides free on its own, so only an aggregate ceiling can stop
	// the run of them.
	part := strings.Repeat("a", smallTracedTextBytes)
	count := (maxTracedFreeTextBytes+maxTracedAttachmentBudgetBytes)/len(part) + 8
	parts := make([]any, 0, count)
	for range count {
		parts = append(parts, map[string]any{"type": "text", "text": part})
	}

	traced := messagesForTracing([]app.ChatMessage{{Role: "user", Content: parts}})
	tracedParts, ok := traced[0].Content.([]any)
	require.True(t, ok)

	summarized := 0
	for _, p := range tracedParts {
		_, block := partType(t, p)
		if text, _ := block["text"].(string); text != part {
			assert.Equal(t, fmt.Sprintf("[text, %d bytes]", len(part)), text)
			summarized++
		}
	}
	assert.Positive(t, summarized, "the text past both allowances keeps a summary")
}

func TestDataURLWithNameSurvivesPunctuationInTheFileName(t *testing.T) {
	// A semicolon, a comma or a space would end the parameter early and hide
	// the whole data URL from the splitter.
	att := &fetchedAttachment{mediaType: "application/pdf", data: []byte("%PDF-1.4")}
	built := dataURLWithName(att, "q3, final; v2.pdf")

	msgs := splitMessagesWithAttachments(userMessage("Read " + built))
	file := firstPartOfType(t, msgs[0], "file")
	data, _ := file["file"].(map[string]any)
	assert.Equal(t, "q3, final; v2.pdf", data["filename"])
}

// sizedImageServer serves a PNG-typed body of exactly n bytes. With chunked set
// it withholds Content-Length, so the cap is enforced on the bytes read rather
// than on the declared length.
func sizedImageServer(t *testing.T, n int, chunked bool) *httptest.Server {
	t.Helper()
	body := make([]byte, n)
	copy(body, pngBytes)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "image/png")
		if chunked {
			w.(http.Flusher).Flush()
		}
		_, _ = w.Write(body)
	}))
	t.Cleanup(srv.Close)
	return srv
}

const testMiB = 1024 * 1024

// @scenario "An attachment over the default size is fetched when the request raises the limit"
func TestFetchHonorsARequestLimitAboveTheDefault(t *testing.T) {
	size := int(app.DefaultMaxAttachmentBytes) + 1
	for name, chunked := range map[string]bool{"declared length": false, "chunked": true} {
		t.Run(name, func(t *testing.T) {
			srv := sizedImageServer(t, size, chunked)
			shared := loopbackFetcher()

			_, ne := shared.fetch(context.Background(), srv.URL+"/big.png")
			require.NotNil(t, ne, "one byte past the default must be refused when no limit is named")
			assert.Contains(t, ne.Message, "larger than the 20 MB attachment limit")

			att, ne := shared.withMaxBytes(21*testMiB).fetch(context.Background(), srv.URL+"/big.png")
			require.Nil(t, ne)
			assert.Len(t, att.data, size)
			assert.Equal(t, app.DefaultMaxAttachmentBytes, shared.maxBytes,
				"the engine-wide fetcher keeps the default for the runs beside this one")
		})
	}
}

// @scenario "A request that lowers the limit refuses an attachment the default would accept"
func TestFetchHonorsARequestLimitBelowTheDefault(t *testing.T) {
	for name, chunked := range map[string]bool{"declared length": false, "chunked": true} {
		t.Run(name, func(t *testing.T) {
			srv := sizedImageServer(t, 4096, chunked)
			shared := loopbackFetcher()

			_, ne := shared.withMaxBytes(1024).fetch(context.Background(), srv.URL+"/a.png")
			require.NotNil(t, ne)
			assert.Equal(t, "attachment_fetch_error", ne.Type)

			at, ne := shared.withMaxBytes(4096).fetch(context.Background(), srv.URL+"/a.png")
			require.Nil(t, ne, "a body exactly at the limit is accepted")
			assert.Len(t, at.data, 4096)
		})
	}
}

func TestFormatAttachmentLimit(t *testing.T) {
	assert.Equal(t, "20 MB", formatAttachmentLimit(20*testMiB))
	assert.Equal(t, "1024 MB", formatAttachmentLimit(1024*testMiB))
	assert.Equal(t, "1.50 MB", formatAttachmentLimit(testMiB+testMiB/2))
}

func TestEncodeDataURLMatchesTheStandardEncoding(t *testing.T) {
	for _, data := range [][]byte{nil, []byte("a"), []byte("ab"), []byte("abc"), pngBytes} {
		att := &fetchedAttachment{mediaType: "image/png", data: data}
		assert.Equal(t, "data:image/png;base64,"+base64.StdEncoding.EncodeToString(data), dataURL(att))
	}
}

// imageInputWorkflow is a signature node with one image-typed input.
func imageInputWorkflow(t *testing.T) *dsl.Workflow {
	t.Helper()
	llmConfigJSON, err := json.Marshal(map[string]any{"model": "openai/gpt-5-mini"})
	require.NoError(t, err)
	return &dsl.Workflow{
		WorkflowID: "wf_attachment_limit",
		Nodes: []dsl.Node{
			{ID: "entry", Type: dsl.ComponentEntry, Data: dsl.Component{
				Outputs: []dsl.Field{{Identifier: "picture", Type: dsl.FieldTypeImage}},
			}},
			{ID: "answer", Type: dsl.ComponentSignature, Data: dsl.Component{
				Parameters: []dsl.Field{{Identifier: "llm", Type: dsl.FieldTypeLLM, Value: llmConfigJSON}},
				Inputs:     []dsl.Field{{Identifier: "picture", Type: dsl.FieldTypeImage}},
				Outputs:    []dsl.Field{{Identifier: "answer", Type: dsl.FieldTypeStr}},
			}},
			{ID: "end", Type: dsl.ComponentEnd, Data: dsl.Component{
				Inputs: []dsl.Field{{Identifier: "answer", Type: dsl.FieldTypeStr}},
			}},
		},
		Edges: []dsl.Edge{
			{Source: "entry", SourceHandle: "outputs.picture", Target: "answer", TargetHandle: "inputs.picture"},
			{Source: "answer", SourceHandle: "outputs.answer", Target: "end", TargetHandle: "inputs.answer"},
		},
	}
}

// @scenario "The too-large error names the limit the run was under"
// @scenario "A request that names no limit runs under the default limit"
func TestEngineExecute_AppliesTheRequestAttachmentLimitPerRun(t *testing.T) {
	srv := sizedImageServer(t, testMiB+1, false)
	eng := New(Options{
		LLM:  &fakeLLMClient{resp: &app.LLMResponse{Content: "a cat"}},
		SSRF: httpblock.SSRFOptions{AllowedHosts: []string{"127.0.0.1"}},
	})
	run := func(maxAttachmentBytes int64) *ExecuteResult {
		res, err := eng.Execute(context.Background(), ExecuteRequest{
			Workflow:           imageInputWorkflow(t),
			Inputs:             map[string]any{"picture": srv.URL + "/big.png"},
			MaxAttachmentBytes: maxAttachmentBytes,
		})
		require.NoError(t, err)
		return res
	}

	limited := run(testMiB)
	require.Equal(t, "error", limited.Status)
	require.NotNil(t, limited.Error)
	assert.Equal(t, "attachment_fetch_error", limited.Error.Type)
	assert.Contains(t, limited.Error.Message, "is larger than the 1 MB attachment limit")

	// The same engine, with no limit named, serves the default again.
	unlimited := run(0)
	assert.Equal(t, "success", unlimited.Status, "engine error: %+v", unlimited.Error)
	assert.Equal(t, "success", run(-5).Status)
}

func TestForwardedMaxAttachmentBytes(t *testing.T) {
	assert.Equal(t, int64(0), forwardedMaxAttachmentBytes(ExecuteRequest{}))
	assert.Equal(t, int64(0), forwardedMaxAttachmentBytes(ExecuteRequest{MaxAttachmentBytes: -1}))
	assert.Equal(t, int64(5*testMiB), forwardedMaxAttachmentBytes(ExecuteRequest{MaxAttachmentBytes: 5 * testMiB}))
	assert.Equal(t, app.MaxAttachmentBytesCeiling, forwardedMaxAttachmentBytes(ExecuteRequest{MaxAttachmentBytes: 1 << 40}))
}

// @scenario "A remote attachment refusal reads the same whatever the reason"
func TestRewriteRefusesAnUnresolvableAndAPrivateAttachmentAlike(t *testing.T) {
	f := newAttachmentFetcher(httpblock.SSRFOptions{
		Resolver: func(host string) ([]net.IP, error) {
			if host == "internal.example.com" {
				return []net.IP{net.ParseIP("10.0.5.3")}, nil
			}
			return nil, &net.DNSError{Err: "no such host", Name: host, IsNotFound: true}
		},
	})

	messages := make([]string, 0, 2)
	for _, host := range []string{"internal.example.com", "nowhere.example.com"} {
		_, ne := f.fetch(context.Background(), "http://"+host+"/cat.png")
		require.NotNil(t, ne, host)
		assert.Equal(t, "attachment_fetch_error", ne.Type)
		messages = append(messages, strings.ReplaceAll(ne.Message, host, "<host>"))
	}
	assert.Equal(t, messages[0], messages[1], "the two refusals must read the same")
	assert.NotContains(t, messages[0], "resolve")
}
