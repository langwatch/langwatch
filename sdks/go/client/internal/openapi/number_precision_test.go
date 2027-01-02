package openapi

import (
	"encoding/json"
	"io"
	"net/http"
	"strconv"
	"strings"
	"testing"
)

func TestCreditsResponsePreservesBalancePrecision(t *testing.T) {
	const balance = 12345678.91
	response, err := ParseGetApiCreditsResponse(&http.Response{
		StatusCode: http.StatusOK,
		Header:     http.Header{"Content-Type": {"application/json"}},
		Body:       io.NopCloser(strings.NewReader(`{"balanceUsd":12345678.91}`)),
	})
	if err != nil {
		t.Fatal(err)
	}
	if response.JSON200 == nil {
		t.Fatal("missing JSON response")
	}
	if got := float64(response.JSON200.BalanceUsd); got != balance {
		t.Errorf("balance = %.2f, want %.2f", got, balance)
	}
}

func TestSessionEventsRequestPreservesEpochMilliseconds(t *testing.T) {
	var params GetApiCodingAgentSessionsBySessionIdEventsParams
	if err := json.Unmarshal([]byte(`{"from":1798761600123,"to":1798761600456}`), &params); err != nil {
		t.Fatal(err)
	}
	request, err := NewGetApiCodingAgentSessionsBySessionIdEventsRequest("https://example.com", "session", &params)
	if err != nil {
		t.Fatal(err)
	}
	for key, want := range map[string]float64{"from": 1798761600123, "to": 1798761600456} {
		got, err := strconv.ParseFloat(request.URL.Query().Get(key), 64)
		if err != nil || got != want {
			t.Errorf("%s = %v, want %.0f (error: %v)", key, request.URL.Query().Get(key), want, err)
		}
	}
}
