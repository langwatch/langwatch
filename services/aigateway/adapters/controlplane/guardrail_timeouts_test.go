package controlplane

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/langwatch/langwatch/services/aigateway/domain"
)

type guardrailCheck func(cp *Client) (domain.GuardrailVerdict, error)

func checkRequest(cp *Client) (domain.GuardrailVerdict, error) {
	return cp.EvaluatePre(context.Background(), &domain.Bundle{}, &domain.Request{Body: []byte(`{"messages":[]}`)})
}

func checkResponse(cp *Client) (domain.GuardrailVerdict, error) {
	return cp.EvaluatePost(context.Background(), &domain.Bundle{}, &domain.Request{}, &domain.Response{Body: []byte(`{}`)})
}

func checkChunk(cp *Client) (domain.GuardrailVerdict, error) {
	return cp.EvaluateChunk(context.Background(), &domain.Bundle{}, &domain.Request{}, []byte("partial"))
}

// @scenario "the data plane waits 16 seconds for a request or a response, so the control plane's limit decides"
func TestGuardrailCheck_OutlivesThePooledClientsTimeout(t *testing.T) {
	const pooledTimeout = 50 * time.Millisecond
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		time.Sleep(4 * pooledTimeout)
		_, _ = io.WriteString(w, `{"decision":"block","reason":"PII detected"}`)
	}))
	defer srv.Close()
	pooled := srv.Client()
	pooled.Timeout = pooledTimeout
	cp := NewClient(ClientOptions{BaseURL: srv.URL, Sign: func(_ *http.Request, _ []byte) {}, HTTPClient: pooled})

	for name, check := range map[string]guardrailCheck{"request": checkRequest, "response": checkResponse} {
		t.Run(name, func(t *testing.T) {
			verdict, err := check(cp)

			require.NoError(t, err)
			assert.Equal(t, domain.GuardrailBlock, verdict.Action)
		})
	}
}

// deadlineRecorder answers allow and records how long the call was given.
type deadlineRecorder struct{ given time.Duration }

func (d *deadlineRecorder) RoundTrip(req *http.Request) (*http.Response, error) {
	if at, ok := req.Context().Deadline(); ok {
		d.given = time.Until(at)
	}
	return &http.Response{
		StatusCode: http.StatusOK,
		Header:     http.Header{},
		Body:       io.NopCloser(strings.NewReader(`{"decision":"allow"}`)),
		Request:    req,
	}, nil
}

// @scenario "the data plane waits 16 seconds for a request or a response, so the control plane's limit decides"
func TestGuardrailCheck_DefaultWaitOfEachDirection(t *testing.T) {
	for _, tt := range []struct {
		name  string
		check guardrailCheck
		want  time.Duration
		slack time.Duration
	}{
		{name: "request", check: checkRequest, want: 16 * time.Second, slack: time.Second},
		{name: "response", check: checkResponse, want: 16 * time.Second, slack: time.Second},
		{name: "stream chunk", check: checkChunk, want: 50 * time.Millisecond, slack: 50 * time.Millisecond},
	} {
		t.Run(tt.name, func(t *testing.T) {
			calls := &deadlineRecorder{}
			// The pooled client has the 10 s limit it has in production.
			cp := NewClient(ClientOptions{
				BaseURL:    "http://control-plane.test",
				Sign:       func(_ *http.Request, _ []byte) {},
				HTTPClient: &http.Client{Timeout: 10 * time.Second, Transport: calls},
			})

			_, err := tt.check(cp)

			require.NoError(t, err)
			assert.LessOrEqual(t, calls.given, tt.want)
			assert.Greater(t, calls.given, tt.want-tt.slack)
		})
	}
}
