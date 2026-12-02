package httpapi

import (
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
			bundle := BundleFromContext(r.Context())
			if bundle == nil || !bundle.LangWatchModelsOnly {
				next.ServeHTTP(w, r)
				return
			}
			route := app.LangWatchModelsRoute{Method: r.Method, Path: r.URL.Path}
			if app.LangWatchModelsRouteNamesModel(r.Method, r.URL.Path) {
				model, ok := refusedCallModel(logger, w, r)
				if !ok {
					return
				}
				route.Model = model
			}
			if err := app.RefuseLangWatchModelsRoute(r.Context(), bundle, route); err != nil {
				writeError(logger, w, r.Context(), err)
				return
			}
			next.ServeHTTP(w, r)
		})
	}
}

// refusedCallModel reads the model a refused call names, decoded as the routes
// decode it; a body that cannot be read is answered as the routes answer it.
// The call is refused whatever it names, so the body is not restored.
func refusedCallModel(logger *zap.Logger, w http.ResponseWriter, r *http.Request) (string, bool) {
	body, ok := readFullBody(logger, w, r, maxHostedServiceBodyBytes)
	if !ok {
		return "", false
	}
	return gjson.GetBytes(body, "model").String(), true
}
