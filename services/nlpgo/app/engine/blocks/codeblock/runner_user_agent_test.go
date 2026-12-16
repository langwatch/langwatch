package codeblock_test

import (
	"context"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/langwatch/langwatch/services/nlpgo/app/engine/blocks/codeblock"
)

// Cloudflare in front of app.langwatch.ai refuses urllib's default
// "Python-urllib/3.x" with 403 error 1010; these servers record what a block sends.
const codeBlockUserAgent = "langwatch-code-block/1.0"

type agentRecorder struct {
	mu     sync.Mutex
	byPath map[string]string
}

func (r *agentRecorder) handler() http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		r.mu.Lock()
		r.byPath[req.URL.Path] = req.Header.Get("User-Agent")
		r.mu.Unlock()
		_, _ = w.Write([]byte("ok"))
	})
}

func (r *agentRecorder) agents() map[string]string {
	r.mu.Lock()
	defer r.mu.Unlock()
	out := make(map[string]string, len(r.byPath))
	for path, agent := range r.byPath {
		out[path] = agent
	}
	return out
}

func newAgentRecorder() *agentRecorder {
	return &agentRecorder{byPath: map[string]string{}}
}

// @scenario "a block's urllib calls name the code block as their User-Agent"
func TestCodeBlock_UrllibCallsNameTheCodeBlock(t *testing.T) {
	requirePython(t)
	plain := newAgentRecorder()
	plainServer := httptest.NewServer(plain.handler())
	t.Cleanup(plainServer.Close)
	tls := newAgentRecorder()
	tlsServer := httptest.NewTLSServer(tls.handler())
	t.Cleanup(tlsServer.Close)

	res, err := newExecReaching(t, "127.0.0.1").Execute(context.Background(), codeblock.Request{
		Code: `
import ssl
import urllib.request

def execute(plain, tls):
    urllib.request.urlopen(plain + "/url", timeout=10).read()
    request = urllib.request.Request(plain + "/request", headers={"Authorization": "Bearer key"})
    urllib.request.urlopen(request, timeout=10).read()
    urllib.request.urlretrieve(plain + "/retrieve")
    urllib.request.build_opener().open(plain + "/opener", timeout=10).read()
    context = ssl.create_default_context()
    context.check_hostname = False
    context.verify_mode = ssl.CERT_NONE
    urllib.request.urlopen(tls + "/context", timeout=10, context=context).read()
    return {"ok": True}
`,
		Inputs:          map[string]any{"plain": plainServer.URL, "tls": tlsServer.URL},
		DeclaredOutputs: []string{"ok"},
	})
	require.NoError(t, err)
	require.Nil(t, res.Error, "%+v", res.Error)

	assert.Equal(t, map[string]string{
		"/url":      codeBlockUserAgent,
		"/request":  codeBlockUserAgent,
		"/retrieve": codeBlockUserAgent,
		"/opener":   codeBlockUserAgent,
	}, plain.agents())
	assert.Equal(t, map[string]string{"/context": codeBlockUserAgent}, tls.agents())
}

// @scenario "a block that sets its own User-Agent keeps it"
func TestCodeBlock_UrllibKeepsTheBlocksOwnUserAgent(t *testing.T) {
	requirePython(t)
	recorder := newAgentRecorder()
	server := httptest.NewServer(recorder.handler())
	t.Cleanup(server.Close)

	res, err := newExecReaching(t, "127.0.0.1").Execute(context.Background(), codeblock.Request{
		Code: `
import urllib.request

def execute(base):
    request = urllib.request.Request(base + "/own", headers={"user-agent": "mine/2.0"})
    urllib.request.urlopen(request, timeout=10).read()
    return {"ok": True}
`,
		Inputs:          map[string]any{"base": server.URL},
		DeclaredOutputs: []string{"ok"},
	})
	require.NoError(t, err)
	require.Nil(t, res.Error, "%+v", res.Error)
	assert.Equal(t, map[string]string{"/own": "mine/2.0"}, recorder.agents())
}

// @scenario "a proxy a block sets before its first urllib call is still used"
func TestCodeBlock_UrllibUsesAProxyTheBlockSets(t *testing.T) {
	requirePython(t)
	var proxied sync.Map
	proxy := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		proxied.Store(req.URL.String(), req.Header.Get("User-Agent"))
		_, _ = w.Write([]byte("via-proxy"))
	}))
	t.Cleanup(proxy.Close)

	res, err := newExecReaching(t, "127.0.0.1").Execute(context.Background(), codeblock.Request{
		Code: `
import os
import urllib.request

def execute(proxy):
    os.environ["http_proxy"] = proxy
    body = urllib.request.urlopen("http://upstream.invalid/thing", timeout=10).read().decode()
    return {"body": body}
`,
		Inputs:          map[string]any{"proxy": proxy.URL},
		DeclaredOutputs: []string{"body"},
	})
	require.NoError(t, err)
	require.Nil(t, res.Error, "%+v", res.Error)
	assert.Equal(t, "via-proxy", res.Outputs["body"])
	agent, ok := proxied.Load("http://upstream.invalid/thing")
	require.True(t, ok, "the request did not go through the proxy the block set")
	assert.Equal(t, codeBlockUserAgent, agent)
}
