// Package logsafe decides what a log line may keep of a failed request. A
// provider's refusal, and any error built from one, can quote the prompt it
// refused, so its facts are logged and its words only when they repeat nothing.
// Spec: specs/observability/ai-error-content.feature.
package logsafe

import (
	"context"
	"net/http"
	"slices"
	"strings"
	"sync"
)

// Withheld stands in a log line for a text that can quote the request.
const Withheld = "[withheld: it can quote the request]"

const (
	// maxProviderText bounds a provider's sentence on a log line.
	maxProviderText = 300
	// maxOwnText bounds every other text, and so the search over a long request.
	maxOwnText = 2000
	runLength  = 12
	runStep    = 6
)

// accountStatuses are the refusals that speak of the account or the model,
// never of the content.
var accountStatuses = []int{
	http.StatusPaymentRequired, http.StatusForbidden, http.StatusNotFound, http.StatusTooManyRequests,
}

type holderKey struct{}

// holder keeps what the current request says, for the line its failure writes.
type holder struct {
	mu         sync.Mutex
	sources    []any
	unreadable bool
}

// Middleware gives each request a place to hold what it says.
func Middleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		next.ServeHTTP(w, r.WithContext(NewContext(r.Context())))
	})
}

// NewContext returns a context that can hold what a request says.
func NewContext(ctx context.Context) context.Context {
	return context.WithValue(ctx, holderKey{}, &holder{})
}

func holderFrom(ctx context.Context) *holder {
	h, _ := ctx.Value(holderKey{}).(*holder)
	return h
}

// Hold records a request body, or a value decoded from one, by reference. The
// strings in it are read only when a failure is logged.
func Hold(ctx context.Context, sources ...any) {
	if h := holderFrom(ctx); h != nil {
		h.mu.Lock()
		defer h.mu.Unlock()
		h.sources = append(h.sources, sources...)
	}
}

// HoldUnread records that the request says something this process did not keep,
// so a text cannot be checked against it.
func HoldUnread(ctx context.Context) {
	if h := holderFrom(ctx); h != nil {
		h.mu.Lock()
		defer h.mu.Unlock()
		h.unreadable = true
	}
}

// Release drops what is held, once no failure line can follow.
func Release(ctx context.Context) {
	if h := holderFrom(ctx); h != nil {
		h.mu.Lock()
		defer h.mu.Unlock()
		h.sources, h.unreadable = nil, true
	}
}

// Content is what a request says. It is read once per failure and is not safe
// for concurrent use.
type Content struct {
	sources    []any
	unreadable bool
	texts      []string
	collected  bool
}

// From returns the content held for the current request.
func From(ctx context.Context) *Content {
	h := holderFrom(ctx)
	if h == nil {
		return &Content{}
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	return &Content{sources: slices.Clone(h.sources), unreadable: h.unreadable}
}

// Of returns the content of the given values.
func Of(sources ...any) *Content {
	return &Content{sources: sources}
}

// Provider returns a provider's sentence when its status speaks of the account
// or the model and it repeats nothing of the request. Without the request to
// compare with, the sentence is withheld.
func (c *Content) Provider(status int, text string) string {
	if text == "" {
		return ""
	}
	if !slices.Contains(accountStatuses, status) || len(c.sources) == 0 {
		return Withheld
	}
	return c.checked(cut(text, maxProviderText))
}

// Text returns a text this service wrote, unless it repeats the request.
func (c *Content) Text(text string) string {
	return c.checked(cut(text, maxOwnText))
}

func (c *Content) checked(text string) string {
	if c.quotedBy(text) {
		return Withheld
	}
	return text
}

// quotedBy reports whether a text repeats a run of the content: about 17
// characters, or a short text whole.
func (c *Content) quotedBy(text string) bool {
	if text == "" || IsWithheld(text) {
		return false
	}
	if c.unreadable {
		return true
	}
	contents := c.contents()
	if len(text) < runLength {
		return slices.Contains(contents, text)
	}
	for at := 0; at <= len(text)-runLength; at += runStep {
		run := text[at : at+runLength]
		if slices.ContainsFunc(contents, func(content string) bool { return strings.Contains(content, run) }) {
			return true
		}
	}
	return false
}

func (c *Content) contents() []string {
	if !c.collected {
		c.collected = true
		for _, source := range c.sources {
			c.texts = appendTexts(c.texts, source)
		}
	}
	return c.texts
}

// IsWithheld reports whether a text was withheld.
func IsWithheld(text string) bool { return strings.HasPrefix(text, Withheld) }

func cut(text string, limit int) string {
	text = strings.TrimSpace(text)
	if len(text) <= limit {
		return text
	}
	const ellipsis = "..."
	return strings.ToValidUTF8(text[:limit-len(ellipsis)], "") + ellipsis
}
