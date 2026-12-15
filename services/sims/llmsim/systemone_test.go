package llmsim

import (
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"testing"
)

const screeningCall = `{"model":"sign-up-screening","state":"door: google\nemail: dana@quillmail.dev","questions":{"sign_up_identity":{"type":"choice","instructions":"Is this sign-up fake?","criteria":{"allow":"a real person","refuse":"fake"}}}}`

func postSystemOne(t *testing.T, url, body string) (int, map[string]any) {
	t.Helper()
	req, _ := http.NewRequestWithContext(t.Context(), http.MethodPost, url+"/v1/systemone", strings.NewReader(body))
	req.Header.Set("content-type", "application/json")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = resp.Body.Close() }()
	raw, _ := io.ReadAll(resp.Body)
	var out map[string]any
	_ = json.Unmarshal(raw, &out)
	return resp.StatusCode, out
}

func putSettings(t *testing.T, url, body string) int {
	t.Helper()
	req, _ := http.NewRequestWithContext(t.Context(), http.MethodPut, url+"/_sim/api/settings", strings.NewReader(body))
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	_ = resp.Body.Close()
	return resp.StatusCode
}

// @scenario "llmsim answers a System One classify call with the refuse probability the settings name"
func TestSystemOneAnswersEachChoiceWithTheSetRefuseProbability(t *testing.T) {
	srv := newTestServer(t)
	if code := putSettings(t, srv.URL, `{"systemOneRefuse":1.5}`); code != http.StatusBadRequest {
		t.Fatalf("a refuse probability above 1 was accepted: %d", code)
	}
	if code := putSettings(t, srv.URL, `{"systemOneRefuse":0.93}`); code != http.StatusOK {
		t.Fatalf("PUT systemOneRefuse: %d", code)
	}
	code, out := postSystemOne(t, srv.URL, screeningCall)
	if code != http.StatusOK {
		t.Fatalf("status %d: %v", code, out)
	}
	answer, _ := out["answers"].(map[string]any)["sign_up_identity"].(map[string]any)
	probs, _ := answer["probabilities"].(map[string]any)
	if answer["choice"] != "refuse" || probs["refuse"] != 0.93 || probs["allow"].(float64) < 0.069 || probs["allow"].(float64) > 0.071 {
		t.Fatalf("answer %v", answer)
	}
	if usage, _ := out["usage"].(map[string]any); usage["input_tokens"] == nil || usage["output_tokens"] == nil {
		t.Fatalf("usage %v", out["usage"])
	}
}

// @scenario "llmsim answers a System One classify call with the refuse probability the settings name"
func TestSystemOneAllowsByDefault(t *testing.T) {
	srv := newTestServer(t)
	_, out := postSystemOne(t, srv.URL, screeningCall)
	answer, _ := out["answers"].(map[string]any)["sign_up_identity"].(map[string]any)
	if answer["choice"] != "allow" {
		t.Fatalf("answer %v", answer)
	}
}

// @scenario "llmsim answers a System One classify call with the refuse probability the settings name"
func TestSystemOneRecordsItsAnswerForTheCallDetail(t *testing.T) {
	srv := newTestServer(t)
	postSystemOne(t, srv.URL, screeningCall)
	req, _ := http.NewRequestWithContext(t.Context(), http.MethodGet, srv.URL+"/_sim/api/calls/1", nil)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = resp.Body.Close() }()
	var detail struct {
		Response *reply `json:"response"`
	}
	_ = json.NewDecoder(resp.Body).Decode(&detail)
	if detail.Response == nil || detail.Response.Mode != "systemone" ||
		!strings.Contains(detail.Response.Text, `"choice":"allow"`) ||
		!strings.Contains(detail.Response.Text, `"sign_up_identity"`) {
		t.Fatalf("call detail reply %+v", detail.Response)
	}
}
