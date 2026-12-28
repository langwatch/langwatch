package app

import "context"

type idempotencyKeyCtx struct{}

// WithIdempotencyKey carries the call's Idempotency-Key to the dispatch
// pipeline, which decides on the resolved model whether the call may carry one.
func WithIdempotencyKey(ctx context.Context, key string) context.Context {
	if key == "" {
		return ctx
	}
	return context.WithValue(ctx, idempotencyKeyCtx{}, key)
}

// IdempotencyKeyFrom returns the key WithIdempotencyKey carried, or "".
func IdempotencyKeyFrom(ctx context.Context) string {
	key, _ := ctx.Value(idempotencyKeyCtx{}).(string)
	return key
}
