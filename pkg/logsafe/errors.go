package logsafe

import (
	"errors"
	"fmt"
	"maps"
	"path"
	"reflect"
	"regexp"
	"strings"

	"github.com/tidwall/gjson"
	"go.uber.org/zap"

	"github.com/langwatch/langwatch/pkg/herr"
	"github.com/langwatch/langwatch/pkg/providererr"
)

// Refusal is an answer other than 2xx, from a provider or a service behind it.
type Refusal struct {
	Status   int
	Provider string
	Model    string
	// Type and Code are the answer's own discriminants; an empty one is read
	// from Body.
	Type string
	Code string
	// Message is the sentence the answer gave, and Body the whole answer.
	Message string
	Body    []byte
	// Sent holds the parameter names of a request this process built.
	Sent []string
}

// Refuser is an error that carries a refusal.
type Refuser interface {
	error
	LogRefusal() Refusal
}

// LogFields returns the facts of a refusal, and none of its words.
func (r Refusal) LogFields(c *Content) []zap.Field {
	r = r.read()
	fields := make([]zap.Field, 0, 6)
	for _, fact := range []struct{ name, value string }{
		{"provider", r.Provider}, {"model", r.Model},
		{"provider_error_type", r.Type}, {"provider_error_code", r.Code},
		{"provider_error_cause", r.accountCause()},
	} {
		if value := Identifier(fact.value); value != "" {
			fields = append(fields, zap.String(fact.name, value))
		}
	}
	said := r.Message + " " + gjson.GetBytes(r.Body, "error.param").String() + " " +
		gjson.GetBytes(r.Body, "detail").String() + " " + gjson.GetBytes(r.Body, "error.message").String()
	if names := named(append(c.fields(), r.Sent...), said); len(names) > 0 {
		fields = append(fields, zap.Strings("provider_named_params", names))
	}
	return fields
}

func (r Refusal) read() Refusal {
	first := func(own string, paths ...string) string {
		for _, at := range paths {
			if value := gjson.GetBytes(r.Body, at); own == "" && !value.IsObject() && !value.IsArray() {
				own = Identifier(value.String())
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

func (r Refusal) logText(c *Content) string {
	r = r.read()
	facts := []string{fmt.Sprintf("answered %d", r.Status)}
	for _, fact := range []string{r.Provider, r.Type, r.Code, r.accountCause()} {
		if fact = Identifier(fact); fact != "" {
			facts = append(facts, fact)
		}
	}
	text := strings.Join(facts, " ")
	if message := c.Provider(r.Status, r.Message); message != "" {
		text += ": " + message
	}
	return text
}

type quotingError struct {
	error
	logText string
}

func (e quotingError) Unwrap() error { return e.error }

// Quoting marks an error whose text quotes an answer: callers read the error as
// it is, and a log line holds logText.
func Quoting(err error, logText string) error {
	return quotingError{error: err, logText: logText}
}

// ownWording holds the codes whose text this product writes from settings,
// names and counts, about a call that never reached a provider.
var ownWording = map[herr.Code]bool{}

// RegisterOwnWording keeps the texts of these codes on log lines unchecked.
// Call at init time.
func RegisterOwnWording(codes ...herr.Code) {
	for _, code := range codes {
		ownWording[code] = true
	}
}

// Cause returns what a log line may keep of an error: a refusal's facts, a
// handled error's code, and any other text unless it repeats the request, in
// which case the error's types say what failed.
func (c *Content) Cause(err error) string {
	if err == nil {
		return ""
	}
	var handled herr.E
	if errors.As(err, &handled) {
		return c.handledText(handled)
	}
	var worded quotingError
	if errors.As(err, &worded) {
		return worded.logText
	}
	var refuser Refuser
	if errors.As(err, &refuser) {
		return refuser.LogRefusal().logText(c)
	}
	text := c.Text(err.Error())
	if IsWithheld(text) {
		return text + " " + typesOf(err)
	}
	return text
}

func (c *Content) handledText(e herr.E) string {
	safe := c.Handled(e)
	text := string(safe.Code)
	for _, name := range wordedMeta {
		if value, ok := safe.Meta[name].(string); ok && value != "" {
			text += ": " + value
		}
	}
	for _, reason := range safe.Reasons {
		text += ": " + reason.Error()
	}
	return text
}

// wordedMeta are the metadata fields that hold a sentence, or a code.
var wordedMeta = []string{"message", "reason"}

var codeShaped = regexp.MustCompile(`^[a-z][a-z0-9_]*$`)

// Handled returns the copy of a handled error a log or a span may record. The
// error itself still answers the caller.
func (c *Content) Handled(e herr.E) herr.E {
	if ownWording[e.Code] {
		return e
	}
	e.Meta = maps.Clone(e.Meta)
	for _, name := range wordedMeta {
		if value, ok := e.Meta[name].(string); ok && !codeShaped.MatchString(value) {
			e.Meta[name] = c.Text(value)
		}
	}
	reasons := make([]error, 0, len(e.Reasons))
	for _, reason := range e.Reasons {
		if reason != nil {
			reasons = append(reasons, loggedError{text: c.Cause(reason), cause: reason})
		}
	}
	e.Reasons = reasons
	return e
}

// loggedError is a reason as a log line states it. It still matches the error
// it stands for, and does not lead to it.
type loggedError struct {
	text  string
	cause error
}

func (e loggedError) Error() string        { return e.text }
func (e loggedError) Is(target error) bool { return errors.Is(e.cause, target) }

// RaisedAt returns the file and line that raised a handled error, which tells
// which message was withheld.
func RaisedAt(e herr.E) string {
	if len(e.Stack) == 0 {
		return ""
	}
	return fmt.Sprintf("%s:%d", path.Base(e.Stack[0].File), e.Stack[0].Line)
}

func typesOf(err error) string {
	var types []string
	for ; err != nil && len(types) < 5; err = errors.Unwrap(err) {
		types = append(types, reflect.TypeOf(err).String())
	}
	return "(" + strings.Join(types, " > ") + ")"
}
