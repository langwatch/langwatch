// Package logsafe states a failure for a log line in fixed fields: codes, types,
// names, statuses and lengths. The text of an error can hold what a provider, a
// customer's code or a customer's data said, so no text is ever logged.
// Spec: specs/observability/ai-error-content.feature.
package logsafe

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"path"
	"reflect"
	"regexp"
	"slices"
	"strings"
	"syscall"

	"github.com/tidwall/gjson"
	"go.uber.org/zap"

	"github.com/langwatch/langwatch/pkg/herr"
	"github.com/langwatch/langwatch/pkg/providererr"
)

var (
	codeShaped = regexp.MustCompile(`^[\w.-]{1,64}$`)
	nameShaped = regexp.MustCompile(`^[\w.:/@-]{1,120}$`)
	word       = regexp.MustCompile(`\w+`)
)

// Code returns a code or a type as it is, and nothing for a sentence put in
// its place.
func Code(text string) string {
	if codeShaped.MatchString(text) {
		return text
	}
	return ""
}

// Name is Code for a provider or a model, which can hold a path.
func Name(text string) string {
	if nameShaped.MatchString(text) {
		return text
	}
	return ""
}

// knownParams are the request parameters a refusal is logged as naming. The
// list is fixed, because a provider can name anything the caller sent.
var knownParams = []string{
	"audio", "frequency_penalty", "input", "instructions", "logit_bias", "logprobs", "max_completion_tokens",
	"max_output_tokens", "max_tokens", "messages", "metadata", "modalities", "model", "parallel_tool_calls",
	"presence_penalty", "previous_response_id", "prompt_cache_key", "prompt_cache_retention", "reasoning",
	"reasoning_effort", "response_format", "safety_identifier", "seed", "service_tier", "stop", "store",
	"stream", "stream_options", "temperature", "thinking", "tool_choice", "tools", "top_k", "top_logprobs",
	"top_p", "truncation", "verbosity", "web_search_options",
}

// Refusal is an answer other than 2xx, from a provider or a service behind it.
type Refusal struct {
	Status   int
	Provider string
	Model    string
	// Type and Code are the answer's own discriminants; an empty one is read
	// from Body.
	Type string
	Code string
	// Message is the sentence the answer gave, and Body the whole answer. Only
	// their length and the known parameters they name are logged.
	Message string
	Body    []byte
}

// Refuser is an error that carries a refusal.
type Refuser interface {
	error
	LogRefusal() Refusal
}

// LogFields returns the facts of a refusal, and none of its words.
func (r Refusal) LogFields() []zap.Field {
	r = r.read()
	fields := make([]zap.Field, 0, 7)
	for _, fact := range []struct{ name, value string }{
		{"provider", Name(r.Provider)}, {"model", Name(r.Model)},
		{"provider_error_type", r.Type}, {"provider_error_code", r.Code},
		{"provider_error_cause", r.accountCause()},
	} {
		if fact.value != "" {
			fields = append(fields, zap.String(fact.name, fact.value))
		}
	}
	if names := r.namedParams(); len(names) > 0 {
		fields = append(fields, zap.Strings("provider_named_params", names))
	}
	if length := max(len(r.Message), len(r.Body)); length > 0 {
		fields = append(fields, zap.Int("provider_text_length", length))
	}
	return fields
}

func (r Refusal) read() Refusal {
	first := func(own string, paths ...string) string {
		own = Code(own)
		for _, at := range paths {
			if value := gjson.GetBytes(r.Body, at); own == "" && !value.IsObject() && !value.IsArray() {
				own = Code(value.String())
			}
		}
		return own
	}
	r.Type = first(r.Type, "error.type", "error.status", "type", "__type")
	r.Code = first(r.Code, "error.code", "code")
	return r
}

// accountCause names the two causes a refusal's words are most often read for.
func (r Refusal) accountCause() string {
	switch {
	case providererr.AccountExhausted(r.Status, r.Body):
		return "account_exhausted"
	case providererr.KeyRejected(r.Status, r.Body):
		return "key_rejected"
	default:
		return ""
	}
}

func (r Refusal) namedParams() []string {
	said := r.Message
	for _, at := range []string{"error.param", "detail", "error.message"} {
		said += " " + gjson.GetBytes(r.Body, at).String()
	}
	var named []string
	for _, candidate := range word.FindAllString(said, -1) {
		if slices.Contains(knownParams, candidate) && !slices.Contains(named, candidate) {
			named = append(named, candidate)
		}
	}
	return named
}

func (r Refusal) facts() string {
	r = r.read()
	facts := []string{fmt.Sprintf("answered %d", r.Status)}
	for _, fact := range []string{Name(r.Provider), r.Type, r.Code, r.accountCause()} {
		if fact != "" {
			facts = append(facts, fact)
		}
	}
	return strings.Join(facts, " ")
}

// Cause states an error without its text: a refusal's facts, a handled error's
// code and where it was raised, or the Go types of the error and its length.
func Cause(err error) string {
	if err == nil {
		return ""
	}
	var handled herr.E
	if errors.As(err, &handled) {
		return handledCause(handled)
	}
	var refuser Refuser
	if errors.As(err, &refuser) {
		return refuser.LogRefusal().facts()
	}
	text := typesOf(err)
	if failure := systemFailure(err); failure != "" {
		text += ": " + failure
	}
	return fmt.Sprintf("%s, %d characters", text, len(err.Error()))
}

func handledCause(e herr.E) string {
	text := string(e.Code)
	if at := RaisedAt(e); at != "" {
		text += " at " + at
	}
	if len(e.Reasons) > 0 && e.Reasons[0] != nil {
		text += ": " + Cause(e.Reasons[0])
	}
	return text
}

// systemFailure names a failure of the network or the process, in the words of
// the operating system or the standard library.
func systemFailure(err error) string {
	for _, known := range []error{
		context.Canceled, context.DeadlineExceeded, io.ErrUnexpectedEOF, io.EOF, net.ErrClosed,
	} {
		if errors.Is(err, known) {
			return known.Error()
		}
	}
	var errno syscall.Errno
	if errors.As(err, &errno) {
		return errno.Error()
	}
	var lookup *net.DNSError
	if errors.As(err, &lookup) {
		return "name lookup failed"
	}
	return ""
}

func typesOf(err error) string {
	var types []string
	for ; err != nil && len(types) < 5; err = errors.Unwrap(err) {
		types = append(types, reflect.TypeOf(err).String())
	}
	return strings.Join(types, " > ")
}

// RaisedAt returns the file and line that raised a handled error, which tells
// which of our messages the caller read.
func RaisedAt(e herr.E) string {
	if len(e.Stack) == 0 {
		return ""
	}
	return fmt.Sprintf("%s:%d", path.Base(e.Stack[0].File), e.Stack[0].Line)
}

var ownReasons = map[string]bool{}

// RegisterReasons keeps these values of a handled error's "reason", which are
// codes this product wrote. Call at init time.
func RegisterReasons(reasons ...string) {
	for _, reason := range reasons {
		ownReasons[reason] = true
	}
}

// Handled returns the copy of a handled error a log or a span may record: its
// code, its numbers, the names below and where it was raised. The error itself
// still answers the caller.
func Handled(e herr.E) herr.E {
	meta, dropped := herr.M{}, 0
	for name, value := range e.Meta {
		kind := reflect.ValueOf(value).Kind()
		isText, text := kind == reflect.String, fmt.Sprint(value)
		switch {
		case isText && keptText(name, text):
			meta[name] = text
		case isText && (name == "message" || name == "reason"):
			dropped += len(text)
		case kind >= reflect.Bool && kind <= reflect.Float64:
			meta[name] = value
		}
	}
	if dropped > 0 {
		meta["message_length"] = dropped
	}
	if at := RaisedAt(e); at != "" {
		meta["raised_at"] = at
	}
	e.Meta, e.Reasons = meta, loggedReasons(e.Reasons)
	return e
}

func loggedReasons(reasons []error) []error {
	logged := make([]error, 0, len(reasons))
	for _, reason := range reasons {
		if reason != nil {
			logged = append(logged, loggedError{text: Cause(reason), cause: reason})
		}
	}
	return logged
}

func keptText(name, text string) bool {
	switch name {
	case "provider", "model":
		return Name(text) != ""
	case "fault", "problem":
		return Code(text) != ""
	case "reason":
		return ownReasons[text]
	default:
		return false
	}
}

// loggedError is a reason as a log line states it. It still matches the error
// it stands for, and does not lead to it.
type loggedError struct {
	text  string
	cause error
}

func (e loggedError) Error() string        { return e.text }
func (e loggedError) Is(target error) bool { return errors.Is(e.cause, target) }
