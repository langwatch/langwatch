package providers

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"go.uber.org/zap"

	"github.com/langwatch/langwatch/services/aigateway/domain"
)

// Spec: specs/self-hosting/connected-services/managed-models-provider.feature
// LangWatch's own models leave the install by their full name, so LangWatch
// serves them itself instead of reading them as a provider's model (ADR-271 d7).

// forwardedTo runs one call through the provider and reports the path and the
// model the far gateway received.
func forwardedTo(t *testing.T, call langWatchDispatch) (string, any) {
	t.Helper()
	var gotPath string
	var gotBody map[string]any
	far := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotPath = r.URL.Path
		_ = json.NewDecoder(r.Body).Decode(&gotBody)
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"usage":{"input_tokens":8,"output_tokens":0}}`))
	}))
	defer far.Close()
	router := langWatchTestRouter(zap.NewNop())
	router.langWatchClient = far.Client()
	call.cred = langWatchCredential(far.URL + "/v1")

	if _, err := router.dispatchLangWatch(context.Background(), call); err != nil {
		t.Fatalf("dispatch errored: %v", err)
	}
	return gotPath, gotBody["model"]
}

// @scenario "The install forwards LangWatch's own models by their full name"
func TestLangWatchForwardsItsOwnModelsByTheirFullName(t *testing.T) {
	for _, model := range []string{"judge-preview", "evals-preview", "instant-preview", "instant-evals"} {
		call := langWatchChatCall("")
		call.req.Model = "langwatch/" + model
		call.model = model

		path, forwarded := forwardedTo(t, call)

		if path != "/v1/chat/completions" || forwarded != "langwatch/"+model {
			t.Errorf("%s: forwarded %v to %q, want langwatch/%s on /v1/chat/completions", model, forwarded, path, model)
		}
	}
	if _, forwarded := forwardedTo(t, langWatchChatCall("")); forwarded != "gpt-5-mini" {
		t.Errorf("a provider's model was forwarded as %v, want the bare gpt-5-mini", forwarded)
	}
}

// @scenario "The install's System One call for a LangWatch model is forwarded to LangWatch"
func TestLangWatchForwardsSystemOneToItsSystemOneRoute(t *testing.T) {
	call := langWatchChatCall("")
	call.req = &domain.Request{
		Type:  domain.RequestTypeSystemOne,
		Model: "langwatch/instant-preview",
		Body:  []byte(`{"model":"langwatch/instant-preview","text":"Thanks!","questions":[]}`),
	}
	call.model = "instant-preview"

	path, forwarded := forwardedTo(t, call)

	if path != "/v1/systemone" || forwarded != "langwatch/instant-preview" {
		t.Errorf("forwarded %v to %q, want langwatch/instant-preview on /v1/systemone", forwarded, path)
	}
}

// @scenario "The install's System One call for a LangWatch model is forwarded to LangWatch"
func TestLangWatchReadsTheSystemOneAnswersTokenCounts(t *testing.T) {
	usage := langWatchUsage([]byte(`{"verdicts":[],"usage":{"input_tokens":8,"output_tokens":2,"cost_usd":4.37e-7}}`), 200)

	if usage.PromptTokens != 8 || usage.CompletionTokens != 2 || usage.TotalTokens != 10 {
		t.Errorf("usage = %+v, want 8 in, 2 out, 10 total from the input_tokens/output_tokens answer", usage)
	}
}

// @scenario "The install's Decisions call for a LangWatch model is forwarded to LangWatch"
func TestLangWatchForwardsDecisionsToItsDecisionsRoute(t *testing.T) {
	call := langWatchChatCall("")
	call.req = &domain.Request{
		Type:  domain.RequestTypeDecisions,
		Model: "langwatch/evals-preview",
		Body:  []byte(`{"model":"langwatch/evals-preview","input":"Thanks!"}`),
	}
	call.model = "evals-preview"

	path, forwarded := forwardedTo(t, call)

	if path != "/v1/decisions" || forwarded != "langwatch/evals-preview" {
		t.Errorf("forwarded %v to %q, want langwatch/evals-preview on /v1/decisions", forwarded, path)
	}
}
