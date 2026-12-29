package evaluatorblock_test

import (
	"context"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"syscall"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/langwatch/langwatch/services/nlpgo/app/engine/blocks/evaluatorblock"
)

type roundTrip func(*http.Request) (*http.Response, error)

func (f roundTrip) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func evaluate(baseURL string, transport http.RoundTripper) (*evaluatorblock.Result, error) {
	executor := evaluatorblock.New(evaluatorblock.Options{
		Client:      &http.Client{Transport: transport},
		ResendWaits: []time.Duration{time.Millisecond, time.Millisecond, time.Millisecond},
	})
	return executor.Execute(context.Background(), evaluatorblock.Request{
		BaseURL: baseURL, APIKey: "key", EvaluatorSlug: "langevals/exact_match",
		Data: map[string]any{"output": "a"},
	})
}

// @scenario "An evaluator call the app never took is sent again until the app is back"
func TestExecute_SendsAgainWhileTheAppIsAway(t *testing.T) {
	var calls atomic.Int32
	var body []byte
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if calls.Add(1) == 1 {
			w.Header().Set("X-Langwatch-Not-Handled", "starting")
			w.WriteHeader(http.StatusServiceUnavailable)
			return
		}
		body, _ = io.ReadAll(r.Body)
		_, _ = w.Write([]byte(`{"status":"processed","passed":true}`))
	}))
	defer srv.Close()
	unreached := []error{&net.DNSError{Err: "no such host", Name: "langwatch"}, syscall.ECONNREFUSED}

	result, err := evaluate(srv.URL, roundTrip(func(r *http.Request) (*http.Response, error) {
		if len(unreached) > 0 {
			err := unreached[0]
			unreached = unreached[1:]
			return nil, err
		}
		return http.DefaultTransport.RoundTrip(r)
	}))

	require.NoError(t, err)
	assert.Equal(t, "processed", result.Status)
	assert.Equal(t, int32(2), calls.Load())
	assert.JSONEq(t, `{"data":{"output":"a"}}`, string(body), "the last attempt carries the whole body")
}

// @scenario "An evaluator call the app may have run is not sent again"
func TestExecute_DoesNotSendAgainWhatMayHaveRun(t *testing.T) {
	for name, answer := range map[string]roundTrip{
		"a lost connection": func(*http.Request) (*http.Response, error) { return nil, io.EOF },
		"a 503 from a handler": func(*http.Request) (*http.Response, error) {
			return &http.Response{StatusCode: http.StatusServiceUnavailable, Header: http.Header{}, Body: http.NoBody}, nil
		},
	} {
		t.Run(name, func(t *testing.T) {
			calls := 0
			_, err := evaluate("http://app.test", roundTrip(func(r *http.Request) (*http.Response, error) {
				calls++
				return answer(r)
			}))
			require.Error(t, err)
			assert.Equal(t, 1, calls)
			if name == "a lost connection" {
				require.ErrorIs(t, err, io.EOF)
				assert.Regexp(t, "^The connection was lost .* Run it again", err.Error())
			}
		})
	}
}

// @scenario "An evaluator call fails once the app stayed away too long"
func TestExecute_StopsSendingWhenTheAppStaysAway(t *testing.T) {
	calls := 0
	_, err := evaluate("http://app.test", roundTrip(func(*http.Request) (*http.Response, error) {
		calls++
		return nil, syscall.ECONNREFUSED
	}))
	require.ErrorIs(t, err, syscall.ECONNREFUSED)
	assert.Equal(t, 4, calls)
}
