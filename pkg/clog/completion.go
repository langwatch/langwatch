package clog

import (
	"context"
	"sync"

	"go.uber.org/zap"
)

// FieldProvider and FieldCredentialID name the model provider a request went
// to and the stored credential it was sent with.
const (
	FieldProvider     = "provider"
	FieldCredentialID = "credential_id"
)

type completionKey struct{}

type completion struct {
	mu     sync.Mutex
	fields []zap.Field
}

// WithCompletion lets handlers further in add fields to the request's
// completion line, which is logged with a context made before them.
func WithCompletion(ctx context.Context) context.Context {
	return context.WithValue(ctx, completionKey{}, &completion{})
}

// AddCompletion adds a field to the completion line. A later value replaces an
// earlier one, and an empty one is left out. A no-op without WithCompletion.
func AddCompletion(ctx context.Context, name, value string) {
	c, ok := ctx.Value(completionKey{}).(*completion)
	if !ok || value == "" {
		return
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	for i := range c.fields {
		if c.fields[i].Key == name {
			c.fields[i] = zap.String(name, value)
			return
		}
	}
	c.fields = append(c.fields, zap.String(name, value))
}

// CompletionFields returns what AddCompletion collected.
func CompletionFields(ctx context.Context) []zap.Field {
	c, ok := ctx.Value(completionKey{}).(*completion)
	if !ok {
		return nil
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	return append([]zap.Field(nil), c.fields...)
}

// CompletionValue returns one collected value, or an empty string.
func CompletionValue(ctx context.Context, name string) string {
	for _, field := range CompletionFields(ctx) {
		if field.Key == name {
			return field.String
		}
	}
	return ""
}
