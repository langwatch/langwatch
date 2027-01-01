package httpmiddleware

import (
	"context"

	"go.uber.org/zap/zapcore"
)

// AccessLogValue returns the last string handed to AddAccessLogFields under
// name, or an empty string. The failure line reads it, so both lines of a
// request name the same thing.
func AccessLogValue(ctx context.Context, name string) string {
	held, ok := ctx.Value(accessLogKey{}).(*accessLogFields)
	if !ok {
		return ""
	}
	value := ""
	for _, field := range held.all() {
		if field.Key == name && field.Type == zapcore.StringType {
			value = field.String
		}
	}
	return value
}
