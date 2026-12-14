package httpapi

import (
	"bytes"
	"io"
	"net/http"

	"github.com/tidwall/gjson"
	"go.uber.org/zap"

	"github.com/langwatch/langwatch/services/aigateway/app"
)

// LangWatchModelsReachMiddleware keeps a LangWatch key on its own routes.
// It runs right after AuthMiddleware on every authenticated surface (/v1,
// /a2a, /v1beta), so a route added later is refused for such a key too.
// Refusals go through writeError, so they are logged and counted like any other.
func LangWatchModelsReachMiddleware(logger *zap.Logger) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if answeredLangWatchModelsRefusal(logger, w, r) {
				return
			}
			next.ServeHTTP(w, r)
		})
	}
}

// answeredLangWatchModelsRefusal answers a LangWatch key's call off its own
// routes and reports whether it did; any other key passes. On a chat or decisions call the model is
// read first, decoded as the routes decode it, so the refusal can name it; a
// body that cannot be read is answered as the routes answer it. The read body
// is put back, decoded, for a route that answers the key (/v1/decisions).
func answeredLangWatchModelsRefusal(logger *zap.Logger, w http.ResponseWriter, r *http.Request) bool {
	bundle := BundleFromContext(r.Context())
	if bundle == nil || !bundle.LangWatchModelsOnly {
		return false
	}
	route := app.LangWatchModelsRoute{Method: r.Method, Path: r.URL.Path}
	if app.LangWatchModelsRouteNamesModel(r.Method, r.URL.Path) {
		body, ok := readFullBody(logger, w, r, maxHostedServiceBodyBytes)
		if !ok {
			return true
		}
		r.Body = io.NopCloser(bytes.NewReader(body))
		r.ContentLength = int64(len(body))
		route.Model = gjson.GetBytes(body, "model").String()
	}
	if err := app.RefuseLangWatchModelsRoute(r.Context(), bundle, route); err != nil {
		writeError(logger, w, r.Context(), err)
		return true
	}
	return false
}
