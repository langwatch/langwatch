package providers

import (
	"cmp"
	"context"
	"errors"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"testing"

	"github.com/stretchr/testify/require"
	"github.com/tidwall/gjson"
	"go.uber.org/zap"

	"github.com/langwatch/langwatch/services/aigateway/domain"
)

// Spec: specs/ai-gateway/azure-own-addresses.feature

const (
	azureNotFoundAnswer  = `{"error":{"code":"404","message":"Resource not found"}}`
	azureEmbeddingAnswer = `{"object":"list","data":[{"object":"embedding","index":0,"embedding":[0.1,0.2]}],` +
		`"model":"text-embedding-3-small","usage":{"prompt_tokens":3,"total_tokens":3}}`
	azureChatStream = "data: {\"id\":\"c1\",\"object\":\"chat.completion.chunk\",\"created\":1,\"model\":\"gpt-6-luna\"," +
		"\"choices\":[{\"index\":0,\"delta\":{\"role\":\"assistant\",\"content\":\"yes\"},\"finish_reason\":null}]}\n\n" +
		"data: {\"id\":\"c1\",\"object\":\"chat.completion.chunk\",\"created\":1,\"model\":\"gpt-6-luna\"," +
		"\"choices\":[{\"index\":0,\"delta\":{},\"finish_reason\":\"stop\"}]," +
		"\"usage\":{\"prompt_tokens\":12,\"completion_tokens\":1,\"total_tokens\":13}}\n\ndata: [DONE]\n\n"
)

type ownAddressCall struct {
	uri    string
	path   string
	header http.Header
	body   []byte
}

// ownAddress stands in for an Azure address: it serves the paths containing
// one of its routes and answers Azure's 404 to every other.
type ownAddress struct {
	srv    *httptest.Server
	mu     sync.Mutex
	routes []string
	calls  []ownAddressCall
	// unserved is the status of every other path, 404 when zero.
	unserved int
	// key is the one the served routes take, any when empty.
	key string
}

func newOwnAddress(t *testing.T, routes ...string) *ownAddress {
	t.Helper()
	a := &ownAddress{routes: routes}
	a.srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		a.mu.Lock()
		a.calls = append(a.calls, ownAddressCall{uri: r.RequestURI, path: r.URL.Path, header: r.Header.Clone(), body: body})
		served, unserved, badKey := false, cmp.Or(a.unserved, http.StatusNotFound), a.key != "" && r.Header.Get("api-key") != a.key
		for _, route := range a.routes {
			served = served || strings.Contains(r.URL.Path, route)
		}
		a.mu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		switch {
		case !served:
			w.Header().Set("Location", "/signin")
			w.WriteHeader(unserved)
			_, _ = w.Write([]byte(strings.ReplaceAll(azureNotFoundAnswer, "404", strconv.Itoa(unserved))))
		case badKey:
			w.WriteHeader(http.StatusUnauthorized)
			_, _ = w.Write([]byte(`{"error":{"code":"401","message":"Access denied due to invalid subscription key"}}`))
		case strings.HasSuffix(r.URL.Path, "/embeddings"):
			_, _ = w.Write([]byte(azureEmbeddingAnswer))
		case gjson.GetBytes(body, "stream").Bool():
			w.Header().Set("Content-Type", "text/event-stream")
			_, _ = w.Write([]byte(azureChatStream))
		case strings.HasSuffix(r.URL.Path, "/responses"):
			_, _ = w.Write([]byte(azureLunaResponsesAnswer))
		default:
			_, _ = w.Write([]byte(azureLunaChatAnswer))
		}
	}))
	t.Cleanup(a.srv.Close)
	return a
}

func (a *ownAddress) serve(routes ...string) {
	a.mu.Lock()
	defer a.mu.Unlock()
	a.routes = routes
}

// taken returns the calls received since the last time and forgets them.
func (a *ownAddress) taken() []ownAddressCall {
	a.mu.Lock()
	defer a.mu.Unlock()
	calls := a.calls
	a.calls = nil
	return calls
}

func (a *ownAddress) paths() []string {
	paths := []string{}
	for _, call := range a.taken() {
		paths = append(paths, call.path)
	}
	return paths
}

func ownAddressCred(endpoint string, extra map[string]string) domain.Credential {
	cred := domain.Credential{
		ID:            "nlpgo-inline-azure",
		ProviderID:    domain.ProviderAzure,
		APIKey:        "az-own-key",
		Extra:         map[string]string{"api_base": endpoint, "api_version": "2024-06-01"},
		DeploymentMap: map[string]string{"gpt-6-luna": "luna judge"},
	}
	for name, value := range extra {
		cred.Extra[name] = value
	}
	return cred
}

const ownAddressChatBody = `{"model":"gpt-6-luna","messages":[{"role":"user","content":"Is the sky blue?"}]}`

func dispatchOwnChat(t *testing.T, router *BifrostRouter, cred domain.Credential) *domain.Response {
	t.Helper()
	resp, err := router.Dispatch(context.Background(), azureLunaRequest(domain.RequestTypeChat, ownAddressChatBody), cred)
	require.NoError(t, err)
	return resp
}

// drainStream returns every chunk of a stream as one string.
func drainOwnStream(t *testing.T, stream domain.StreamIterator, err error) string {
	t.Helper()
	require.NoError(t, err)
	defer func() { _ = stream.Close() }()
	var out strings.Builder
	for stream.Next(context.Background()) {
		out.Write(stream.Chunk())
	}
	if streamErr := stream.Err(); streamErr != nil && !errors.Is(streamErr, io.EOF) {
		require.NoError(t, streamErr)
	}
	return out.String()
}

// resourceRouter sends an Azure resource host to a local address, so the calls
// to a real resource name can be read.
func resourceRouter(t *testing.T, address *ownAddress) (router *BifrostRouter, endpoint string) {
	t.Helper()
	u, err := url.Parse(address.srv.URL)
	require.NoError(t, err)
	const host = "acme.openai.azure.com"
	router, err = NewBifrostRouter(context.Background(), BifrostOptions{
		Logger: zap.NewNop(), AllowedEndpointHosts: []string{host},
		lookup: func(context.Context, string) ([]netip.Addr, error) {
			return []netip.Addr{netip.MustParseAddr(u.Hostname())}, nil
		},
	})
	require.NoError(t, err)
	t.Cleanup(router.Close)
	return router, "http://" + net.JoinHostPort(host, u.Port())
}
