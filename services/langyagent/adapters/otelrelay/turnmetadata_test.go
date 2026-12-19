package otelrelay

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/langwatch/langwatch/pkg/customertracebridge"
)

// proxiedMetadata sends one worker call through the relay for a turn and
// returns the metadata header the gateway saw.
func proxiedMetadata(t *testing.T, turnID, workerMetadata string) string {
	t.Helper()
	var got string
	gateway := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		got = req.Header.Get(customertracebridge.HeaderRequestMetadata)
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(`{"ok":true}`))
	}))
	defer gateway.Close()

	relay := startRelay(t)
	token, err := relay.Register(WorkerInfo{
		ConversationID: "conv-cost",
		GatewayBaseURL: gateway.URL + "/v1",
		LLMVirtualKey:  "vk-real",
	})
	if err != nil {
		t.Fatalf("Register: %v", err)
	}
	relay.SetTurnContext(token, turnContext(), turnID)

	req, _ := http.NewRequest(http.MethodPost,
		relay.LLMBaseURLFor(token)+"/chat/completions", strings.NewReader(`{}`))
	if workerMetadata != "" {
		req.Header.Set(customertracebridge.HeaderRequestMetadata, workerMetadata)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("proxied call: %v", err)
	}
	resp.Body.Close()
	return got
}

// @scenario "The relay names the turn on every model call"
func TestLLMProxy_NamesTheTurnInTheGatewayMetadata(t *testing.T) {
	got := proxiedMetadata(t, "turn-1", "")
	want := `{"langy_conversation_id":"conv-cost","langy_turn_id":"turn-1"}`
	if got != want {
		t.Fatalf("metadata = %q, want %q", got, want)
	}
}

// @scenario "Metadata the worker sent is kept, but never its turn"
func TestLLMProxy_MergesTheWorkersMetadataUnderTheRelaysTurn(t *testing.T) {
	cases := []struct {
		name   string
		worker string
		want   string
	}{
		{
			name:   "the worker's own keys are kept",
			worker: `{"call_site":"plan"}`,
			want:   `{"call_site":"plan","langy_conversation_id":"conv-cost","langy_turn_id":"turn-1"}`,
		},
		{
			name:   "a worker-named turn is replaced",
			worker: `{"langy_turn_id":"forged","langy_conversation_id":"other"}`,
			want:   `{"langy_conversation_id":"conv-cost","langy_turn_id":"turn-1"}`,
		},
		{
			name:   "metadata the gateway would drop is replaced",
			worker: `["not","an","object"]`,
			want:   `{"langy_conversation_id":"conv-cost","langy_turn_id":"turn-1"}`,
		},
		{
			name:   "metadata over the gateway's cap leaves only the turn",
			worker: `{"big":"` + strings.Repeat("a", 4096) + `"}`,
			want:   `{"langy_conversation_id":"conv-cost","langy_turn_id":"turn-1"}`,
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := proxiedMetadata(t, "turn-1", tc.worker); got != tc.want {
				t.Fatalf("metadata = %q, want %q", got, tc.want)
			}
		})
	}
}

// @scenario "Metadata the worker sent is kept, but never its turn"
func TestLLMProxy_NamesNoTurnBeforeOneStarts(t *testing.T) {
	if got := proxiedMetadata(t, "", `{"langy_turn_id":"forged"}`); got != "" {
		t.Fatalf("metadata = %q, want none before a turn starts", got)
	}
	if got := proxiedMetadata(t, "", `{"call_site":"plan"}`); got != `{"call_site":"plan"}` {
		t.Fatalf("metadata = %q, want the worker's own keys untouched", got)
	}
}
