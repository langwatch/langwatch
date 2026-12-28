package providers

import (
	"bufio"
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/pem"
	"fmt"
	"io"
	"math/big"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"github.com/tidwall/gjson"
	"go.uber.org/zap"

	"github.com/langwatch/langwatch/pkg/herr"
	"github.com/langwatch/langwatch/services/aigateway/domain"
)

// Bifrost reads Gemma 4 on Bedrock and Cerebras as streams that end at
// finish_reason, so a usage piece sent after it was never read (#11194).
// Both hosts are fixed in Bifrost; a child test process trusts a test CA
// and reaches a fake host through the outbound debug proxy.
const afterFinishChildEnv = "LW_TEST_STREAM_USAGE_AFTER_FINISH_CHILD"

// afterFinishHosts are the hosts the fake answers for: bedrock-mantle in two
// regions, and Cerebras.
var afterFinishHosts = []string{mantleHost("us-east-1"), mantleHost("us-west-2"), hostOf(cerebrasChatURL)}

func mantleHost(region string) string { return "bedrock-mantle." + region + ".api.aws" }

func hostOf(raw string) string {
	u, err := url.Parse(raw)
	if err != nil {
		panic(err)
	}
	return u.Host
}

type afterFinishCase struct {
	name         string
	route        domain.RequestType
	cred         domain.Credential
	model        string
	path         string
	includeUsage bool
	stop         bool
	frames       []string
	wantIn       int
	wantOut      int
}

const (
	finishFrame      = `{"id":"c1","object":"chat.completion.chunk","created":1,"model":"m","choices":[{"index":0,"delta":{"role":"assistant","content":"hi"},"finish_reason":"stop"}]}`
	finishUsageFrame = `{"id":"c1","object":"chat.completion.chunk","created":1,"model":"m","choices":[{"index":0,"delta":{"role":"assistant","content":"hi"},"finish_reason":"stop"}],"usage":{"prompt_tokens":20,"completion_tokens":5,"total_tokens":25}}`
	usageOnlyFrame   = `{"id":"c1","object":"chat.completion.chunk","created":1,"model":"m","choices":[],"usage":{"prompt_tokens":20,"completion_tokens":5,"total_tokens":25}}`
)

func afterFinishCases() []afterFinishCase {
	bedrock := domain.Credential{
		ID: "mp-bedrock", ProviderID: domain.ProviderBedrock,
		Extra: map[string]string{"access_key": "AKIDTEST", "secret_key": "not-a-secret", "region": "us-east-1"},
	}
	cerebras := domain.Credential{ID: "mp-cerebras", ProviderID: domain.ProviderCerebras, APIKey: "csk-test"}
	gemma, gemmaPath := "google.gemma-4-31b-it", "/openai/v1/chat/completions"
	llama, cerebrasPath := "llama-4-scout-17b-16e-instruct", "/v1/chat/completions"
	return []afterFinishCase{
		{name: "Gemma 4 on Bedrock, usage after finish_reason", cred: bedrock, model: gemma, path: gemmaPath, includeUsage: true, frames: []string{finishFrame, usageOnlyFrame}, wantIn: 20, wantOut: 5},
		{name: "Gemma 4 on Bedrock, usage with finish_reason", cred: bedrock, model: gemma, path: gemmaPath, includeUsage: true, frames: []string{finishUsageFrame}, wantIn: 20, wantOut: 5},
		{name: "Gemma 4 on Bedrock, caller did not ask for usage", cred: bedrock, model: gemma, path: gemmaPath, frames: []string{finishFrame, usageOnlyFrame}, wantIn: 20, wantOut: 5},
		{name: "Gemma 4 on Bedrock, no usage at all", cred: bedrock, model: gemma, path: gemmaPath, includeUsage: true, frames: []string{finishFrame}},
		{name: "Cerebras, usage after finish_reason", cred: cerebras, model: llama, path: cerebrasPath, includeUsage: true, frames: []string{finishFrame, usageOnlyFrame}, wantIn: 20, wantOut: 5},
		{name: "Cerebras, usage with finish_reason", cred: cerebras, model: llama, path: cerebrasPath, includeUsage: true, frames: []string{finishUsageFrame}, wantIn: 20, wantOut: 5},
		{name: "Cerebras on /v1/responses, usage after finish_reason", route: domain.RequestTypeResponses, cred: cerebras, model: llama, path: cerebrasPath, frames: []string{finishFrame, usageOnlyFrame}, wantIn: 20, wantOut: 5},
		{name: "Cerebras on /v1/messages, usage after finish_reason", route: domain.RequestTypeMessages, cred: cerebras, model: llama, path: cerebrasPath, frames: []string{finishFrame, usageOnlyFrame}, wantIn: 20, wantOut: 5},
		{name: "Cerebras on /v1/responses, usage with finish_reason", route: domain.RequestTypeResponses, cred: cerebras, model: llama, path: cerebrasPath, frames: []string{finishUsageFrame}, wantIn: 20, wantOut: 5},
		{name: "Cerebras on /v1/messages, usage with finish_reason", route: domain.RequestTypeMessages, cred: cerebras, model: llama, path: cerebrasPath, frames: []string{finishUsageFrame}, wantIn: 20, wantOut: 5},
	}
}

// @scenario "A streamed chat on a provider that sends no [DONE] counts the usage that follows finish_reason"
func TestStreamedChatCountsUsageAfterFinishReason(t *testing.T) {
	if os.Getenv(afterFinishChildEnv) == "" {
		runAfterFinishChild(t)
		return
	}
	upstream := newFakeNoDoneUpstream(t)
	t.Setenv("LW_GATEWAY_OUTBOUND_PROXY", upstream.proxyURL)
	router, err := NewBifrostRouter(context.Background(), BifrostOptions{Logger: zap.NewNop(), InitialPoolSize: 10})
	require.NoError(t, err)
	t.Cleanup(router.Close)
	router.finishReasonUsageGrace = 300 * time.Millisecond

	for _, tc := range afterFinishCases() {
		t.Run(tc.name, func(t *testing.T) {
			upstream.answer(tc.frames)
			route, body := afterFinishBody(tc)
			req := &domain.Request{
				Type: route, Model: tc.model, Body: []byte(body),
				Resolved: &domain.ResolvedModel{ModelID: tc.model, ProviderID: tc.cred.ProviderID},
			}
			ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
			defer cancel()
			it, err := router.DispatchStream(ctx, req, tc.cred)
			require.NoError(t, err)
			defer func() { _ = it.Close() }()
			var content, raw strings.Builder
			var lastUsage string
			for it.Next(ctx) {
				chunk := it.Chunk()
				raw.Write(chunk)
				if route == domain.RequestTypeChat {
					assert.True(t, gjson.GetBytes(chunk, "choices.0").Exists(), "every chat piece has a choice: %s", chunk)
				}
				content.WriteString(gjson.GetBytes(chunk, "choices.0.delta.content").String())
				if u := gjson.GetBytes(chunk, "usage"); u.Exists() && u.Type != gjson.Null {
					lastUsage = u.Raw
				}
			}
			require.NoError(t, it.Err())

			assert.Equal(t, tc.path, upstream.lastPath(), "the call reached the provider's chat route")
			wantAuth := "Bearer " + tc.cred.APIKey
			if tc.cred.ProviderID == domain.ProviderBedrock {
				wantAuth = "AWS4-HMAC-SHA256 Credential=AKIDTEST/"
			}
			assert.True(t, strings.HasPrefix(upstream.lastAuth(), wantAuth), "authenticated as the provider expects: %q", upstream.lastAuth())
			switch route {
			case domain.RequestTypeResponses:
				assert.Contains(t, raw.String(), `"delta":"hi"`, "the answer reaches the caller")
				assert.Contains(t, raw.String(), "response.completed", "the stream ends as Responses streams end")
			case domain.RequestTypeMessages:
				assert.Contains(t, raw.String(), `"text":"hi"`, "the answer reaches the caller")
				assert.Contains(t, raw.String(), "message_stop", "the stream ends as Messages streams end")
			default:
				assert.Equal(t, "hi", content.String(), "the answer reaches the caller")
			}
			usage := it.Usage()
			assert.Equal(t, tc.wantIn, usage.PromptTokens, "input tokens recorded for spend")
			assert.Equal(t, tc.wantOut, usage.CompletionTokens, "output tokens recorded for spend")
			switch {
			case tc.wantIn == 0:
				assert.Empty(t, gjson.Get(lastUsage, "prompt_tokens").Raw, "no invented usage: %s", lastUsage)
			case route == domain.RequestTypeChat:
				assert.Equal(t, int64(tc.wantIn), gjson.Get(lastUsage, "prompt_tokens").Int(), "the caller's last usage piece: %s", lastUsage)
				assert.Equal(t, int64(tc.wantOut), gjson.Get(lastUsage, "completion_tokens").Int(), "the caller's last usage piece: %s", lastUsage)
			default:
				assert.Contains(t, raw.String(), fmt.Sprintf(`"input_tokens":%d`, tc.wantIn), "the caller's usage")
				assert.Contains(t, raw.String(), fmt.Sprintf(`"output_tokens":%d`, tc.wantOut), "the caller's usage")
			}
		})
	}

	t.Run("a region prefix on the Bedrock model id picks the region", func(t *testing.T) {
		upstream.answer([]string{finishFrame, usageOnlyFrame})
		usage, raw := streamUsage(t, router, afterFinishCase{cred: afterFinishCases()[0].cred, model: "us-west-2/google.gemma-4-31b-it", includeUsage: true})
		host, _ := upstream.seen()
		assert.Equal(t, mantleHost("us-west-2"), host)
		assert.Equal(t, 20, usage.PromptTokens)
		assert.Equal(t, 5, usage.CompletionTokens)
		assert.Contains(t, raw, `"usage":{"prompt_tokens":20,"completion_tokens":5`, "the caller's usage piece")
	})
	t.Run("Cerebras on /v1/messages keeps stop sequences out of the request, as Bifrost sends it", func(t *testing.T) {
		upstream.answer([]string{finishUsageFrame})
		tc := afterFinishCases()[4]
		tc.route = domain.RequestTypeMessages
		tc.stop = true
		usage, raw := streamUsage(t, router, tc)
		_, body := upstream.seen()
		assert.False(t, gjson.Get(body, "stop").Exists(), "upstream body: %s", body)
		assert.Equal(t, 20, usage.PromptTokens)
		assert.Equal(t, 5, usage.CompletionTokens)
		assert.Contains(t, raw, `"output_tokens":5`, "the caller's usage")
	})
	for _, ending := range []string{"break", "hang"} {
		t.Run("a stream that ends with a "+ending+" after its finished answer still counts", func(t *testing.T) {
			upstream.answer([]string{finishUsageFrame})
			upstream.endWith(ending)
			tc := afterFinishCases()[0]
			tc.includeUsage = true
			usage, raw := streamUsage(t, router, tc)
			assert.Equal(t, 20, usage.PromptTokens)
			assert.Equal(t, 5, usage.CompletionTokens)
			assert.Contains(t, raw, `"content":"hi"`)
		})
	}
	for _, route := range []domain.RequestType{domain.RequestTypeResponses, domain.RequestTypeMessages} {
		t.Run("Gemma 4 on Bedrock "+string(route)+" keeps bedrock-mantle's Responses route", func(t *testing.T) {
			upstream.answer(nil)
			tc := afterFinishCases()[0]
			tc.route = route
			usage, _ := streamUsage(t, router, tc)
			assert.Equal(t, "/openai/v1/responses", upstream.lastPath())
			assert.Equal(t, 20, usage.PromptTokens)
			assert.Equal(t, 5, usage.CompletionTokens)
		})
	}
	t.Run("a streamed chat without messages is refused before any request", func(t *testing.T) {
		upstream.answer([]string{finishUsageFrame})
		tc := afterFinishCases()[0]
		req := &domain.Request{Type: domain.RequestTypeChat, Model: tc.model, Body: []byte(`{"model":"` + tc.model + `","stream":true}`), Resolved: &domain.ResolvedModel{ModelID: tc.model, ProviderID: tc.cred.ProviderID}}
		_, err := router.DispatchStream(context.Background(), req, tc.cred)
		require.Error(t, err)
		assert.Empty(t, upstream.lastPath(), "no request left the gateway")
	})
	t.Run("a Bedrock identity that cannot be read is a credential problem, sent nowhere", func(t *testing.T) {
		for _, name := range []string{"AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY", "AWS_SESSION_TOKEN", "AWS_PROFILE", "AWS_ROLE_ARN", "AWS_WEB_IDENTITY_TOKEN_FILE", "AWS_CONTAINER_CREDENTIALS_FULL_URI", "AWS_CONTAINER_CREDENTIALS_RELATIVE_URI"} {
			t.Setenv(name, "")
		}
		missing := filepath.Join(os.Getenv(afterFinishChildEnv), "no-such-aws-file")
		t.Setenv("AWS_CONFIG_FILE", missing)
		t.Setenv("AWS_SHARED_CREDENTIALS_FILE", missing)
		t.Setenv("AWS_EC2_METADATA_DISABLED", "true")
		ambient, err := NewBifrostRouter(context.Background(), BifrostOptions{Logger: zap.NewNop(), InitialPoolSize: 10, AllowAmbientBedrockCredentials: true})
		require.NoError(t, err)
		t.Cleanup(ambient.Close)
		upstream.answer([]string{finishUsageFrame})
		tc := afterFinishCases()[0]
		cred := domain.Credential{ID: "mp-bedrock", ProviderID: domain.ProviderBedrock, Extra: map[string]string{"region": "us-east-1"}}
		route, body := afterFinishBody(tc)
		req := &domain.Request{Type: route, Model: tc.model, Body: []byte(body), Resolved: &domain.ResolvedModel{ModelID: tc.model, ProviderID: cred.ProviderID}}
		_, err = ambient.DispatchStream(context.Background(), req, cred)
		require.Error(t, err)
		assert.True(t, herr.IsCode(err, domain.ErrProviderCredentialInvalid), "%v", err)
		assert.Empty(t, upstream.lastPath(), "no request left the gateway")
	})
	badRegion := domain.Credential{
		ID: "mp-bedrock", ProviderID: domain.ProviderBedrock,
		Extra: map[string]string{"access_key": "AKIDTEST", "secret_key": "not-a-secret", "region": "us-east-1.evil.example/x"},
	}
	noKeyPair := domain.Credential{ID: "mp-bedrock", ProviderID: domain.ProviderBedrock, Extra: map[string]string{"region": "us-east-1"}}
	for name, refusal := range map[string]struct {
		cred  domain.Credential
		check func(t *testing.T, err error)
	}{
		"a Bedrock region that is not an AWS region is refused before any request": {badRegion, func(t *testing.T, err error) {
			t.Helper()
			assert.True(t, herr.IsCode(err, domain.ErrBadRequest), "%v", err)
		}},
		"a Bedrock credential without its own key pair is refused before any request": {noKeyPair, func(t *testing.T, err error) {
			t.Helper()
			requireConfigProblem(t, err, domain.ConfigProblemAPIKeyMissing)
		}},
	} {
		cred := refusal.cred
		t.Run(name, func(t *testing.T) {
			upstream.answer([]string{finishUsageFrame})
			tc := afterFinishCases()[0]
			route, body := afterFinishBody(tc)
			req := &domain.Request{Type: route, Model: tc.model, Body: []byte(body), Resolved: &domain.ResolvedModel{ModelID: tc.model, ProviderID: cred.ProviderID}}
			_, err := router.DispatchStream(context.Background(), req, cred)
			require.Error(t, err)
			refusal.check(t, err)
			assert.Empty(t, upstream.lastPath(), "no request left the gateway")
		})
	}
	for _, tc := range []afterFinishCase{afterFinishCases()[0], afterFinishCases()[4]} {
		t.Run(tc.name+": an error answer reaches the caller with the provider's status", func(t *testing.T) {
			upstream.fail(http.StatusServiceUnavailable)
			route, body := afterFinishBody(tc)
			req := &domain.Request{Type: route, Model: tc.model, Body: []byte(body), Resolved: &domain.ResolvedModel{ModelID: tc.model, ProviderID: tc.cred.ProviderID}}
			_, err := router.DispatchStream(context.Background(), req, tc.cred)
			var upstreamErr *domain.UpstreamError
			require.ErrorAs(t, err, &upstreamErr)
			assert.Equal(t, http.StatusServiceUnavailable, upstreamErr.StatusCode)
			assert.Equal(t, "upstream is down", upstreamErr.Message)
			assert.Equal(t, string(tc.cred.ProviderID), upstreamErr.Provider)
		})
	}
}

// streamUsage streams one case to its end and returns the recorded usage and
// the raw stream the caller received.
func streamUsage(t *testing.T, router *BifrostRouter, tc afterFinishCase) (domain.Usage, string) {
	t.Helper()
	route, body := afterFinishBody(tc)
	req := &domain.Request{Type: route, Model: tc.model, Body: []byte(body), Resolved: &domain.ResolvedModel{ModelID: tc.model, ProviderID: tc.cred.ProviderID}}
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	it, err := router.DispatchStream(ctx, req, tc.cred)
	require.NoError(t, err)
	defer func() { _ = it.Close() }()
	var raw strings.Builder
	for it.Next(ctx) {
		raw.Write(it.Chunk())
	}
	require.NoError(t, it.Err())
	return it.Usage(), raw.String()
}

// afterFinishBody is the caller's body for the case's route.
func afterFinishBody(tc afterFinishCase) (domain.RequestType, string) {
	if tc.route == domain.RequestTypeResponses {
		return tc.route, `{"model":"` + tc.model + `","stream":true,"input":"Say hi"}`
	}
	if tc.route == domain.RequestTypeMessages && tc.stop {
		return tc.route, `{"model":"` + tc.model + `","stream":true,"max_tokens":64,"stop_sequences":["END"],"messages":[{"role":"user","content":"Say hi"}]}`
	}
	if tc.route == domain.RequestTypeMessages {
		return tc.route, `{"model":"` + tc.model + `","stream":true,"max_tokens":64,"messages":[{"role":"user","content":"Say hi"}]}`
	}
	if tc.includeUsage {
		return domain.RequestTypeChat, `{"model":"` + tc.model + `","stream":true,"stream_options":{"include_usage":true},"messages":[{"role":"user","content":"Say hi"}]}`
	}
	return domain.RequestTypeChat, `{"model":"` + tc.model + `","stream":true,"messages":[{"role":"user","content":"Say hi"}]}`
}

// runAfterFinishChild runs this test again in a process that trusts the CA
// newFakeNoDoneUpstream writes: Go reads SSL_CERT_FILE once per process.
func runAfterFinishChild(t *testing.T) {
	t.Helper()
	cmd := exec.Command(os.Args[0], "-test.run=^TestStreamedChatCountsUsageAfterFinishReason$", "-test.v") //nolint:gosec // G204: the test binary running itself
	cmd.Env = append(os.Environ(), afterFinishChildEnv+"="+t.TempDir())
	out, err := cmd.CombinedOutput()
	t.Logf("child test output:\n%s", out)
	require.NoError(t, err, "the child test failed")
}

// fakeNoDoneUpstream answers a chat stream the way Bifrost expects of a
// provider that sends no [DONE]: the frames, then the end of the body.
type fakeNoDoneUpstream struct {
	proxyURL string
	mu       sync.Mutex
	frames   []string
	status   int
	ending   string
	path     string
	auth     string
	host     string
	body     string
}

func (u *fakeNoDoneUpstream) answer(frames []string) {
	u.mu.Lock()
	defer u.mu.Unlock()
	u.frames, u.status, u.ending, u.path, u.auth, u.host, u.body = frames, http.StatusOK, "", "", "", "", ""
}

// endWith makes the next stream break ("break") or stay open ("hang") after
// its frames instead of ending.
func (u *fakeNoDoneUpstream) endWith(ending string) {
	u.mu.Lock()
	defer u.mu.Unlock()
	u.ending = ending
}

// fail makes the next call answer with an error status and body.
func (u *fakeNoDoneUpstream) fail(status int) {
	u.answer(nil)
	u.mu.Lock()
	defer u.mu.Unlock()
	u.status = status
}

func (u *fakeNoDoneUpstream) seen() (host, body string) {
	u.mu.Lock()
	defer u.mu.Unlock()
	return u.host, u.body
}

func (u *fakeNoDoneUpstream) lastPath() string {
	u.mu.Lock()
	defer u.mu.Unlock()
	return u.path
}

func (u *fakeNoDoneUpstream) lastAuth() string {
	u.mu.Lock()
	defer u.mu.Unlock()
	return u.auth
}

func (u *fakeNoDoneUpstream) serve(w http.ResponseWriter, r *http.Request) {
	body, _ := io.ReadAll(r.Body)
	u.mu.Lock()
	u.path, u.auth, u.host, u.body = r.URL.Path, r.Header.Get("Authorization"), r.Host, string(body)
	frames, status, ending := u.frames, u.status, u.ending
	u.mu.Unlock()
	if strings.HasSuffix(r.URL.Path, "/responses") {
		frames = responsesFrames
	}
	if status != http.StatusOK {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(status)
		_, _ = w.Write([]byte(`{"error":{"message":"upstream is down","type":"server_error"}}`))
		return
	}
	w.Header().Set("Content-Type", "text/event-stream")
	for _, frame := range frames {
		_, _ = fmt.Fprintf(w, "data: %s\n\n", frame)
		w.(http.Flusher).Flush()
	}
	switch ending {
	case "break":
		panic(http.ErrAbortHandler)
	case "hang":
		<-r.Context().Done()
	}
}

// responsesFrames is a Responses stream as bedrock-mantle's native route sends it.
var responsesFrames = []string{
	`{"type":"response.created","sequence_number":0,"response":{"id":"resp_1","object":"response","created_at":1,"status":"in_progress","model":"m","output":[]}}`,
	`{"type":"response.output_text.delta","sequence_number":1,"item_id":"msg_1","output_index":0,"content_index":0,"delta":"hi"}`,
	`{"type":"response.completed","sequence_number":2,"response":{"id":"resp_1","object":"response","created_at":1,"status":"completed","stop_reason":"stop","model":"m","output":[{"type":"message","id":"msg_1","role":"assistant","status":"completed","content":[{"type":"output_text","text":"hi","annotations":[]}]}],"usage":{"input_tokens":20,"output_tokens":5,"total_tokens":25}}}`,
}

// newFakeNoDoneUpstream starts the fake provider behind a CONNECT proxy and
// makes this process trust its certificate.
func newFakeNoDoneUpstream(t *testing.T) *fakeNoDoneUpstream {
	t.Helper()
	caPEM, leaf := afterFinishCertificates(t)
	caFile := filepath.Join(os.Getenv(afterFinishChildEnv), "ca.pem")
	require.NoError(t, os.WriteFile(caFile, caPEM, 0o600)) //nolint:gosec // G703: the parent test's own temp dir
	t.Setenv("SSL_CERT_FILE", caFile)

	u := &fakeNoDoneUpstream{}
	srv := httptest.NewUnstartedServer(http.HandlerFunc(u.serve))
	srv.TLS = &tls.Config{Certificates: []tls.Certificate{leaf}}
	srv.StartTLS()
	t.Cleanup(srv.Close)
	proxy := httptest.NewServer(connectTo(srv.Listener.Addr().String()))
	t.Cleanup(proxy.Close)
	u.proxyURL = proxy.URL
	return u
}

// connectTo tunnels every CONNECT, whatever host it names, to target.
func connectTo(target string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodConnect {
			http.Error(w, "CONNECT only", http.StatusMethodNotAllowed)
			return
		}
		upstream, err := net.Dial("tcp", target)
		if err != nil {
			http.Error(w, err.Error(), http.StatusBadGateway)
			return
		}
		client, buf, err := w.(http.Hijacker).Hijack()
		if err != nil {
			_ = upstream.Close()
			return
		}
		_, _ = client.Write([]byte("HTTP/1.1 200 Connection Established\r\n\r\n"))
		go func() { _, _ = io.Copy(upstream, bufio.NewReader(buf)); _ = upstream.Close() }()
		go func() { _, _ = io.Copy(client, upstream); _ = client.Close() }()
	}
}

func afterFinishCertificates(t *testing.T) ([]byte, tls.Certificate) {
	t.Helper()
	caKey, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	require.NoError(t, err)
	caTmpl := &x509.Certificate{
		SerialNumber: big.NewInt(1), Subject: pkix.Name{CommonName: "stream usage test CA"},
		NotBefore: time.Now().Add(-time.Hour), NotAfter: time.Now().Add(time.Hour),
		IsCA: true, KeyUsage: x509.KeyUsageCertSign, BasicConstraintsValid: true,
	}
	caDER, err := x509.CreateCertificate(rand.Reader, caTmpl, caTmpl, &caKey.PublicKey, caKey)
	require.NoError(t, err)
	caCert, err := x509.ParseCertificate(caDER)
	require.NoError(t, err)
	leafKey, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	require.NoError(t, err)
	leafTmpl := &x509.Certificate{
		SerialNumber: big.NewInt(2), Subject: pkix.Name{CommonName: afterFinishHosts[0]}, DNSNames: afterFinishHosts,
		NotBefore: time.Now().Add(-time.Hour), NotAfter: time.Now().Add(time.Hour),
		KeyUsage: x509.KeyUsageDigitalSignature, ExtKeyUsage: []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
	}
	leafDER, err := x509.CreateCertificate(rand.Reader, leafTmpl, caCert, &leafKey.PublicKey, caKey)
	require.NoError(t, err)
	caPEM := pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: caDER})
	return caPEM, tls.Certificate{Certificate: [][]byte{leafDER}, PrivateKey: leafKey}
}
