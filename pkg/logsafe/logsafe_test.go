package logsafe

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"go.uber.org/zap/zapcore"

	"github.com/langwatch/langwatch/pkg/herr"
)

const marker = "MARKER-the-private-sentence-of-the-prompt"

func requestWithMarker() []byte {
	return []byte(`{"model":"gpt-5-mini","temperature":3,"messages":[{"role":"user","content":"` + marker + `"}]}`)
}

type refusedError struct{ refusal Refusal }

func (e refusedError) Error() string       { return "refused: " + e.refusal.Message }
func (e refusedError) LogRefusal() Refusal { return e.refusal }

func fieldsOf(r Refusal, c *Content) map[string]any {
	encoder := zapcore.NewMapObjectEncoder()
	for _, field := range r.LogFields(c) {
		field.AddTo(encoder)
	}
	return encoder.Fields
}

// @scenario "A Go service keeps a provider's sentence only when it is about the account and quotes nothing"
func TestProviderKeepsASentenceAboutTheAccount(t *testing.T) {
	cases := []struct {
		name   string
		status int
		text   string
		want   string
	}{
		{"a rate limit", 429, "Rate limit reached for gpt-5-mini", "Rate limit reached for gpt-5-mini"},
		{"no credit", 402, "credit balance too low", "credit balance too low"},
		{"a rate limit that quotes the prompt", 429, "Too long: " + marker, Withheld},
		{"a refused request", 400, "Unsupported value", Withheld},
		{"a refused key", 401, "Incorrect API key provided: sk-abc", Withheld},
		{"a server error", 500, "boom", Withheld},
		{"no sentence", 500, "", ""},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			assert.Equal(t, tc.want, Of(requestWithMarker()).Provider(tc.status, tc.text))
		})
	}

	t.Run("when the request is not at hand", func(t *testing.T) {
		assert.Equal(t, Withheld, From(context.Background()).Provider(429, "Rate limit reached"))
	})
	t.Run("when only a part of the request is at hand", func(t *testing.T) {
		ctx := NewContext(context.Background())
		Hold(ctx, requestWithMarker())
		HoldUnread(ctx)
		assert.Equal(t, Withheld, From(ctx).Provider(429, "Rate limit reached"))
	})
	t.Run("when the sentence is long", func(t *testing.T) {
		kept := Of(requestWithMarker()).Provider(429, strings.Repeat("é", 1000))
		assert.LessOrEqual(t, len(kept), maxProviderText)
		assert.True(t, strings.HasSuffix(kept, "..."))
	})
}

func TestTextIsWithheldWhenItRepeatsAnyValueOfTheRequest(t *testing.T) {
	type nested struct{ Values []any }
	sources := map[string]any{
		"a JSON body":       requestWithMarker(),
		"a body not JSON":   []byte("plain " + marker),
		"a form":            map[string][]string{"prompt": {marker}},
		"a decoded value":   &nested{Values: []any{map[string]any{"q": marker}}},
		"bytes in a struct": struct{ Raw []byte }{requestWithMarker()},
	}
	for name, source := range sources {
		t.Run(name, func(t *testing.T) {
			assert.Equal(t, Withheld, Of(source).Text("could not read "+marker))
			assert.Equal(t, "could not read the port", Of(source).Text("could not read the port"))
		})
	}
}

// @scenario "A Go service names what a provider refused without its words"
func TestLogFieldsStateTheFactsOfARefusal(t *testing.T) {
	content := Of(requestWithMarker())
	fields := fieldsOf(Refusal{
		Status: 400, Provider: "openai", Model: content.Model(),
		Body: []byte(`{"error":{"message":"Unsupported temperature for: ` + marker +
			`","type":"invalid_request_error","code":"unsupported_value"}}`),
	}, content)

	assert.Equal(t, "openai", fields["provider"])
	assert.Equal(t, "gpt-5-mini", fields["model"])
	assert.Equal(t, "invalid_request_error", fields["provider_error_type"])
	assert.Equal(t, "unsupported_value", fields["provider_error_code"])
	assert.Equal(t, []any{"temperature"}, fields["provider_named_params"])
	assert.NotContains(t, fmt.Sprint(fields), "MARKER")
}

func TestLogFieldsDropASentencePutInPlaceOfACode(t *testing.T) {
	fields := fieldsOf(Refusal{Status: 400, Type: "bad " + marker, Code: marker + " again"}, Of())
	assert.Empty(t, fields)
}

func TestLogFieldsNameTheAccountCauseOfARefusal(t *testing.T) {
	fields := fieldsOf(Refusal{
		Status: 400, Body: []byte(`{"error":{"type":"invalid_request_error","message":"Your credit balance is too low"}}`),
	}, Of(requestWithMarker()))
	assert.Equal(t, "account_exhausted", fields["provider_error_cause"])
}

func TestCauseStatesAnErrorWithoutTheRequest(t *testing.T) {
	content := func() *Content { return Of(requestWithMarker()) }

	t.Run("when a refusal is wrapped", func(t *testing.T) {
		err := fmt.Errorf("dispatch: %w", refusedError{Refusal{Status: 400, Provider: "openai", Code: "bad_value", Message: marker}})
		assert.Equal(t, "answered 400 openai bad_value: "+Withheld, content().Cause(err))
	})
	t.Run("when a handled error wraps a refusal", func(t *testing.T) {
		err := herr.New(context.Background(), "gateway_unavailable", herr.M{"reason": "dispatch"},
			refusedError{Refusal{Status: 503, Message: marker}})
		assert.Equal(t, "gateway_unavailable: dispatch: answered 503: "+Withheld, content().Cause(err))
	})
	t.Run("when an error repeats the request", func(t *testing.T) {
		assert.Equal(t, Withheld+" (*fmt.wrapError > *errors.errorString)",
			content().Cause(fmt.Errorf("parse: %w", errors.New(marker))))
	})
	t.Run("when an error quotes an answer", func(t *testing.T) {
		quoted := Quoting(errors.New("body: "+marker), "body: 41 bytes")
		assert.Contains(t, quoted.Error(), marker, "the caller still reads the whole error")
		assert.Equal(t, "body: 41 bytes", content().Cause(quoted))
	})
	t.Run("when it repeats nothing", func(t *testing.T) {
		assert.Equal(t, "connection refused", content().Cause(errors.New("connection refused")))
	})
}

func TestHandledLeavesTheErrorItselfUnchanged(t *testing.T) {
	RegisterOwnWording("own_wording")
	e := herr.New(context.Background(), "provider_error",
		herr.M{"message": "said " + marker, "provider": "openai"}, context.Canceled, errors.New(marker))
	logged := Of(requestWithMarker()).Handled(e)

	assert.NotContains(t, logged.Error(), "MARKER")
	assert.Equal(t, "openai", logged.Meta["provider"])
	require.ErrorIs(t, logged, context.Canceled, "a cancelled request still reads as cancelled")
	assert.Equal(t, "said "+marker, e.Meta["message"])
	assert.Contains(t, e.Reasons[1].Error(), marker)
	assert.Contains(t, RaisedAt(e), "logsafe_test.go:")

	own := herr.New(context.Background(), "own_wording", herr.M{"message": marker})
	assert.Equal(t, marker, Of(requestWithMarker()).Handled(own).Meta["message"])
}

func TestReleaseDropsTheRequest(t *testing.T) {
	ctx := NewContext(context.Background())
	Hold(ctx, requestWithMarker())
	Release(ctx)
	assert.Empty(t, From(ctx).sources)
	assert.Equal(t, Withheld, From(ctx).Text("anything at all"))
}
