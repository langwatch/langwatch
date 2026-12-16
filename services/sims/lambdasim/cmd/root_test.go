package cmd

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"golang.org/x/sync/errgroup"

	"github.com/langwatch/langwatch/pkg/contexts"
	"github.com/langwatch/langwatch/services/sims/lambdasim"
)

// @scenario "A function's invoke runs on an engine that demands no shared secret"
func TestFunctionInvokeRunsOnAnEngineThatDemandsNoSharedSecret(t *testing.T) {
	t.Setenv("LANGWATCH_NLP_INTERNAL_SECRET", "the-stack-secret")
	ctx, cancel := context.WithCancel(contexts.SetServiceInfo(t.Context(), contexts.ServiceInfo{Service: "lambdasim-test"}))
	group, groupCtx := errgroup.WithContext(ctx)
	t.Cleanup(func() {
		cancel()
		_ = group.Wait()
	})

	target, err := startFunctionEngine(groupCtx, group)
	if err != nil {
		t.Fatal(err)
	}
	waitHealthy(t, target)
	sim := httptest.NewServer(lambdasim.NewServer(lambdasim.Config{Target: target}).Handler())
	t.Cleanup(sim.Close)

	event := `{"rawPath":"/go/version","requestContext":{"http":{"method":"GET"}},"headers":{"X-LangWatch-Origin":"workflow"}}`
	res, err := http.Post(sim.URL+"/2015-03-31/functions/langwatch_nlp-p1/invocations", "application/json", strings.NewReader(event))
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	var payload bytes.Buffer
	_, _ = payload.ReadFrom(res.Body)
	head, _, found := bytes.Cut(payload.Bytes(), make([]byte, 8))
	if !found {
		t.Fatalf("no adapter prelude in %q", payload.String())
	}
	var prelude struct {
		StatusCode int `json:"statusCode"`
	}
	if err := json.Unmarshal(head, &prelude); err != nil {
		t.Fatalf("prelude %q: %v", head, err)
	}
	if prelude.StatusCode != http.StatusOK {
		t.Fatalf("an invoke with no secret header got %d from the function engine, want 200: %s", prelude.StatusCode, payload.String())
	}
}

func waitHealthy(t *testing.T, base string) {
	t.Helper()
	deadline := time.Now().Add(60 * time.Second)
	for time.Now().Before(deadline) {
		res, err := http.Get(base + "/healthz")
		if err == nil {
			res.Body.Close()
			if res.StatusCode == http.StatusOK {
				return
			}
		}
		time.Sleep(200 * time.Millisecond)
	}
	t.Fatalf("the function engine at %s never answered /healthz", base)
}
