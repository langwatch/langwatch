package logsafe

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/url"
	"syscall"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"go.uber.org/zap/zapcore"

	"github.com/langwatch/langwatch/pkg/herr"
)

// marker is short on purpose: no length of private text is safe to log.
const marker = "zq7marka"

type refusedError struct{ refusal Refusal }

func (e refusedError) Error() string       { return "refused: " + e.refusal.Message }
func (e refusedError) LogRefusal() Refusal { return e.refusal }

func fieldsOf(r Refusal) map[string]any {
	encoder := zapcore.NewMapObjectEncoder()
	for _, field := range r.LogFields() {
		field.AddTo(encoder)
	}
	return encoder.Fields
}

// @scenario "A Go service names what a provider refused without its words"
func TestLogFieldsStateTheFactsOfARefusal(t *testing.T) {
	body := []byte(`{"error":{"message":"Unsupported temperature for ` + marker + `","type":"invalid_request_error",` +
		`"code":"unsupported_value","param":"` + marker + `"}}`)
	fields := fieldsOf(Refusal{Status: 400, Provider: "openai", Model: "gpt-5-mini", Body: body})

	assert.Equal(t, map[string]any{
		"provider": "openai", "model": "gpt-5-mini",
		"provider_error_type": "invalid_request_error", "provider_error_code": "unsupported_value",
		"provider_named_params": []any{"temperature"}, "provider_text_length": int64(len(body)),
	}, fields)
}

// @scenario "A Go service names what a provider refused without its words"
func TestLogFieldsHoldNoSentenceForAnyStatus(t *testing.T) {
	for _, status := range []int{400, 401, 402, 403, 404, 429, 500} {
		fields := fieldsOf(Refusal{
			Status: status, Message: "Rate limit: " + marker, Type: "bad " + marker, Code: marker + " again",
		})
		assert.NotContains(t, fmt.Sprint(fields), marker, "status %d", status)
		assert.NotContains(t, fields, "provider_error_type", "a sentence in place of a code is dropped")
	}
}

func TestLogFieldsNameTheAccountCauseOfARefusal(t *testing.T) {
	fields := fieldsOf(Refusal{
		Status: 400, Body: []byte(`{"error":{"type":"invalid_request_error","message":"Your credit balance is too low"}}`),
	})
	assert.Equal(t, "account_exhausted", fields["provider_error_cause"])
}

// @scenario "A Go service states an error by its types and its length"
func TestCauseStatesAnErrorWithoutItsText(t *testing.T) {
	var target struct{ N int }
	decode := json.Unmarshal([]byte(`{"N":"`+marker+`"}`), &target)
	require.Error(t, decode)
	handled := herr.New(context.Background(), "gateway_unavailable", herr.M{"reason": marker},
		refusedError{Refusal{Status: 503, Message: marker}})

	cases := map[string]struct {
		err  error
		want string
	}{
		"nothing":       {nil, ""},
		"a plain error": {errors.New(marker), "*errors.errorString, 8 characters"},
		"a wrapped one": {fmt.Errorf("parse: %w", errors.New(marker)), "*fmt.wrapError > *errors.errorString, 15 characters"},
		"a refusal": {
			fmt.Errorf("call: %w", refusedError{Refusal{Status: 400, Provider: "openai", Code: "bad_value", Message: marker}}),
			"answered 400 openai bad_value",
		},
		"a refused connection": {
			&url.Error{Op: "Post", URL: "https://acme.test/" + marker, Err: &net.OpError{Op: "dial", Err: syscall.ECONNREFUSED}},
			"*url.Error > *net.OpError > syscall.Errno: connection refused, 59 characters",
		},
		"a cut answer":  {fmt.Errorf("%s: %w", marker, io.ErrUnexpectedEOF), "*fmt.wrapError > *errors.errorString: unexpected EOF, 24 characters"},
		"a name lookup": {&net.DNSError{Name: marker, Err: "no such host"}, "*net.DNSError: name lookup failed, 29 characters"},
	}
	for name, tc := range cases {
		t.Run(name, func(t *testing.T) {
			assert.Equal(t, tc.want, Cause(tc.err))
		})
	}

	t.Run("a value that does not fit its field", func(t *testing.T) {
		assert.NotContains(t, Cause(decode), marker)
	})
	t.Run("a handled error", func(t *testing.T) {
		assert.Regexp(t, `^gateway_unavailable at logsafe_test\.go:\d+: answered 503$`, Cause(handled))
	})
}

func TestHandledKeepsTheFactsAndLeavesTheErrorUnchanged(t *testing.T) {
	RegisterReasons("own_reason")
	e := herr.New(context.Background(), "provider_error", herr.M{
		"message": "said " + marker, "provider": "openai", "status": 503, "hint": marker, "tips": []string{marker},
	}, context.Canceled, errors.New(marker))
	logged := Handled(e)

	assert.NotContains(t, logged.Error(), marker)
	assert.Equal(t, "openai", logged.Meta["provider"])
	assert.Equal(t, 503, logged.Meta["status"])
	assert.Equal(t, len("said "+marker), logged.Meta["message_length"])
	assert.Contains(t, logged.Meta["raised_at"], "logsafe_test.go:")
	require.ErrorIs(t, logged, context.Canceled, "a cancelled request still reads as cancelled")

	assert.Equal(t, "said "+marker, e.Meta["message"])
	assert.Contains(t, e.Reasons[1].Error(), marker)

	reason := func(text string) any {
		return Handled(herr.New(context.Background(), "x", herr.M{"reason": text})).Meta["reason"]
	}
	assert.Equal(t, "own_reason", reason("own_reason"))
	assert.Nil(t, reason(marker), "a word that is not one of our codes is dropped")
}
