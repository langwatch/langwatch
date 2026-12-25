package providers

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"go.uber.org/zap"

	"github.com/langwatch/langwatch/services/aigateway/domain"
	"github.com/langwatch/langwatch/services/sims/llmsim"
)

const screeningMessagesCall = `{"model":"sign-up-screening","max_tokens":200,
"system":"Is this sign-up fake?","messages":[{"role":"user","content":"door: email\nemail: dana@quillmail.dev"}],
"tools":[{"name":"answer","description":"Record the decision on this sign-up.","input_schema":{"type":"object",
"properties":{"label":{"type":"string","enum":["allow","refuse"]},"refuse_probability":{"type":"number","minimum":0,"maximum":100}},
"required":["label","refuse_probability"]}}],"tool_choice":{"type":"tool","name":"answer"}}`

// @scenario "The sign-up screening's forced answer tool gets the refuse probability the settings name"
func TestDispatchSignUpScreeningOverBedrockAtLlmsim(t *testing.T) {
	sim := httptest.NewServer(llmsim.NewServer(llmsim.Config{Stack: "test"}).Handler())
	defer sim.Close()
	router, err := NewBifrostRouter(context.Background(), BifrostOptions{Logger: zap.NewNop(), InitialPoolSize: 10, AllowedEndpointHosts: []string{"127.0.0.1"}})
	if err != nil {
		t.Fatalf("NewBifrostRouter: %v", err)
	}
	defer router.Close()

	for _, tc := range []struct {
		settings, label string
		refuse          float64
	}{{`{}`, "allow", 10}, {`{"systemOneRefuse":0.93}`, "refuse", 93}} {
		put, _ := http.NewRequestWithContext(t.Context(), http.MethodPut, sim.URL+"/_sim/api/settings", strings.NewReader(tc.settings))
		set, err := http.DefaultClient.Do(put)
		if err != nil {
			t.Fatal(err)
		}
		_ = set.Body.Close()

		resp, err := router.Dispatch(context.Background(), &domain.Request{
			Type:     domain.RequestTypeMessages,
			Model:    "sign-up-screening",
			Resolved: &domain.ResolvedModel{ModelID: "sign-up-screening", ProviderID: domain.ProviderBedrock},
			Body:     []byte(screeningMessagesCall),
		}, bedrockSimCred(sim.URL))
		if err != nil {
			t.Fatalf("Dispatch: %v", err)
		}
		var message struct {
			Content []struct {
				Type  string `json:"type"`
				Name  string `json:"name"`
				Input struct {
					Label  string  `json:"label"`
					Refuse float64 `json:"refuse_probability"`
				} `json:"input"`
			} `json:"content"`
		}
		_ = json.Unmarshal(resp.Body, &message)
		if resp.StatusCode != http.StatusOK || len(message.Content) != 1 || message.Content[0].Type != "tool_use" ||
			message.Content[0].Name != "answer" || message.Content[0].Input.Label != tc.label || message.Content[0].Input.Refuse != tc.refuse {
			t.Fatalf("settings %s: status %d body %s", tc.settings, resp.StatusCode, resp.Body)
		}
	}
}
