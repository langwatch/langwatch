package httpapi

import (
	"io"
	"net/http"

	"github.com/tidwall/gjson"

	"github.com/langwatch/langwatch/pkg/herr"
	"github.com/langwatch/langwatch/services/aigateway/app"
)

// LangWatchModelsReachMiddleware keeps a LangWatch key on its own routes.
// It runs right after AuthMiddleware on every authenticated surface (/v1,
// /a2a, /v1beta), so a route added later is refused for such a key too.
func LangWatchModelsReachMiddleware() func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			bundle := BundleFromContext(r.Context())
			if bundle == nil || !bundle.LangWatchModelsOnly {
				next.ServeHTTP(w, r)
				return
			}
			route := app.LangWatchModelsRoute{Method: r.Method, Path: r.URL.Path}
			if app.LangWatchModelsRouteNamesModel(r.Method, r.URL.Path) {
				// The call is refused whatever it names, so the body is not
				// restored: only its model is read, to name the refusal.
				body, _ := io.ReadAll(io.LimitReader(r.Body, maxHostedServiceBodyBytes))
				route.Model = gjson.GetBytes(body, "model").String()
			}
			if err := app.RefuseLangWatchModelsRoute(r.Context(), bundle, route); err != nil {
				herr.WriteHTTP(w, err)
				return
			}
			next.ServeHTTP(w, r)
		})
	}
}
