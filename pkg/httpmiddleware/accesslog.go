package httpmiddleware

import (
	"context"
	"sync"

	"go.uber.org/zap"
)

type accessLogKey struct{}

// accessLogFields holds what later middleware learns about a request. Telemetry
// logs with the context it started from, so a field put on a derived context
// never reaches `request_completed`. The lock is for a handler that adds a
// field from a goroutine of its own.
type accessLogFields struct {
	mu     sync.Mutex
	fields []zap.Field
}

// AddAccessLogFields adds fields to the request's `request_completed` line. It
// does nothing for a request that did not pass through Telemetry.
func AddAccessLogFields(ctx context.Context, fields ...zap.Field) {
	held, ok := ctx.Value(accessLogKey{}).(*accessLogFields)
	if !ok {
		return
	}
	held.mu.Lock()
	defer held.mu.Unlock()
	held.fields = append(held.fields, fields...)
}

func withAccessLogFields(ctx context.Context) (context.Context, *accessLogFields) {
	held := &accessLogFields{}
	return context.WithValue(ctx, accessLogKey{}, held), held
}

func (a *accessLogFields) all() []zap.Field {
	a.mu.Lock()
	defer a.mu.Unlock()
	return append([]zap.Field(nil), a.fields...)
}
