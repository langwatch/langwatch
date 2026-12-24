package app

import (
	"context"
	"slices"
	"sort"
	"strings"

	"github.com/bytedance/sonic"

	"github.com/langwatch/langwatch/pkg/herr"
	"github.com/langwatch/langwatch/services/aigateway/app/pipeline"
	"github.com/langwatch/langwatch/services/aigateway/domain"
)

// langWatchModelPrefix is the spelling every LangWatch model carries.
const langWatchModelPrefix = "langwatch/"

// hostedModelList is the model list of a LangWatch key: its LangWatch models
// and their aliases, each with its price. A provider model is not listed,
// because such a key cannot call one.
func hostedModelList(rows []domain.HostedModel) []domain.Model {
	models := make([]domain.Model, 0, len(rows))
	seen := make(map[string]bool, len(rows))
	for i := range rows {
		row := &rows[i]
		pricing := row.Pricing
		for _, name := range append([]string{row.ID}, row.Aliases...) {
			if name == "" || seen[name] {
				continue
			}
			seen[name] = true
			models = append(models, domain.Model{ID: name, Name: name, Pricing: &pricing})
		}
	}
	sort.Slice(models, func(i, j int) bool { return models[i].ID < models[j].ID })
	return models
}

// IsLangWatchModelsCall reports whether a call on a route LangWatch shares with
// a provider belongs to LangWatch's own models: every call of a LangWatch key,
// and any call naming a langwatch/* model.
func IsLangWatchModelsCall(bundle *domain.Bundle, model string) bool {
	return bundle.LangWatchModelsOnly || strings.HasPrefix(model, langWatchModelPrefix)
}

// ForwardsLangWatchModel reports whether an install sends a call naming model,
// by its full name or by the key's alias for it, to LangWatch with its licence
// instead of asking its own models door (ADR-271 decision 7).
func ForwardsLangWatchModel(bundle *domain.Bundle, model string) bool {
	return forwardsLangWatchResolved(bundle, bundle.Config.ReadName(model))
}

// forwardsLangWatchResolved is that decision on the resolved model: the key
// holds the langwatch provider slot Connect's managed models adds, and the
// model is one LangWatch serves itself.
func forwardsLangWatchResolved(bundle *domain.Bundle, resolved domain.ResolvedModel) bool {
	if bundle.LangWatchModelsOnly || bundle.LicenseCredential() {
		return false
	}
	if resolved.ProviderID != domain.ProviderLangWatch || !domain.IsLangWatchOwnModel(resolved.ModelID) {
		return false
	}
	return slices.ContainsFunc(bundle.Credentials, func(c domain.Credential) bool {
		return c.ProviderID == domain.ProviderLangWatch
	})
}

// refuseForwardedLangWatchRetry runs right after the model is resolved, so an
// alias and the full name get the same refusal on every route that dispatches.
func refuseForwardedLangWatchRetry(ctx context.Context, call *pipeline.Call) error {
	resolved := call.Request.Resolved
	if resolved == nil || !forwardsLangWatchResolved(call.Bundle, *resolved) {
		return nil
	}
	return RefuseLangWatchModelsIdempotencyKey(ctx, IdempotencyKeyFrom(ctx))
}

// refuseLangWatchModelsKey stops a LangWatch key on a dispatch route. Its
// LangWatch models are answered only by their own routes, and it reaches no
// provider model at all.
func refuseLangWatchModelsKey(ctx context.Context, bundle *domain.Bundle, model string) error {
	if !bundle.LangWatchModelsOnly {
		return nil
	}
	if strings.HasPrefix(model, langWatchModelPrefix) {
		return errOperationUnsupported(ctx, model)
	}
	return herr.New(ctx, domain.ErrModelNotAllowed, herr.M{
		"message": "a LangWatch key calls LangWatch models only: " + model + " is not one",
		"fault":   "customer",
	})
}

func errOperationUnsupported(ctx context.Context, model string) error {
	return herr.New(ctx, domain.ErrOperationUnsupported, herr.M{
		"message": model + " is not answered on this route. Call /v1/chat/completions, /v1/responses, " +
			"/v1/systemone, /v1/decisions or /v1/pii/*",
		"fault": "customer",
	})
}

// refuseHostedModelsCall answers what the gateway itself knows about a
// LangWatch models call before it reaches the door: a LangWatch key makes any,
// a virtual key only System One and Decisions on a model its config serves
// (ADR-270); it carries no Idempotency-Key (replay has no stored answer yet, so
// a retry would run and charge again), and the question routes do not stream.
func refuseHostedModelsCall(ctx context.Context, bundle *domain.Bundle, call HostedCall) error {
	if err := refuseUnentitledManagedModels(ctx, bundle); err != nil {
		return err
	}
	routeName, asksQuestions := questionRouteNames[call.Operation]
	licenceCompletion := bundle.LicenseCredential() && licenceCompletionOperations[call.Operation]
	if !bundle.LangWatchModelsOnly && !asksQuestions && !licenceCompletion {
		return herr.New(ctx, domain.ErrModelNotAllowed, herr.M{
			"message": "a virtual key calls LangWatch models on System One and Decisions only; " +
				"this route takes a LangWatch API key",
			"fault": "customer",
		})
	}
	if err := RefuseLangWatchModelsIdempotencyKey(ctx, call.IdempotencyKey); err != nil {
		return err
	}
	if !asksQuestions {
		return nil
	}
	var head struct {
		Model  string `json:"model"`
		Stream bool   `json:"stream"`
	}
	if err := sonic.Unmarshal(call.Body, &head); err != nil {
		return herr.New(ctx, domain.ErrBadRequest, herr.M{
			"message": "the request body is not valid JSON",
			"fault":   "customer",
		})
	}
	if head.Stream {
		return herr.New(ctx, domain.ErrOperationUnsupported, herr.M{
			"message": routeName + " does not stream. Send the call without stream",
			"fault":   "customer",
		})
	}
	if _, ok := bundle.Config.HostedModel(head.Model); !ok {
		message := "model " + head.Model + " is not a LangWatch model this key can call"
		if !bundle.LangWatchModelsOnly {
			message += ": switch LangWatch models on for the key, and give it a trace project it reaches"
		}
		return herr.New(ctx, domain.ErrModelNotAllowed, herr.M{"message": message, "fault": "customer"})
	}
	return nil
}

// RefuseLangWatchModelsIdempotencyKey stops a LangWatch models call that
// carries an Idempotency-Key, here or forwarded from an install: replay has no
// stored answer yet, so a retry would run and be charged again.
func RefuseLangWatchModelsIdempotencyKey(ctx context.Context, key string) error {
	if key == "" {
		return nil
	}
	return herr.New(ctx, domain.ErrOperationUnsupported, herr.M{
		"message": "Idempotency-Key is not supported on LangWatch models yet: every call runs and is " +
			"charged on its own; send the call without it",
		"fault": "customer",
	})
}

// LangWatchModelsRoute is the route a LangWatch key asked for, and the model
// its body named on a dispatch route that reads one.
type LangWatchModelsRoute struct {
	Method string
	Path   string
	Model  string
}

// langWatchModelsChatRoutes answer a LangWatch key only when its body names a LangWatch model.
var langWatchModelsChatRoutes = map[string]bool{
	"POST /v1/chat/completions": true,
	"POST /v1/responses":        true,
}

// langWatchModelsRoutes are the only routes a LangWatch key reaches whatever model it names.
var langWatchModelsRoutes = map[string]bool{
	"GET /v1/models":      true,
	"POST /v1/systemone":  true,
	"POST /v1/decisions":  true,
	"POST /v1/pii/detect": true,
	"POST /v1/pii/redact": true,
}

// LangWatchModelsRouteNamesModel reports whether a refusal on this route
// names the model, so the caller reads the body's model first.
func LangWatchModelsRouteNamesModel(method, path string) bool {
	if method != "POST" {
		return false
	}
	switch path {
	case "/v1/chat/completions", "/v1/responses", "/v1/messages", "/v1/decisions":
		return true
	}
	return false
}

// RefuseLangWatchModelsRoute admits a LangWatch key to its own routes only;
// every other route, agents and usage included, is refused. On a chat or
// decisions call the refusal names whether the model is a LangWatch one.
func RefuseLangWatchModelsRoute(ctx context.Context, bundle *domain.Bundle, route LangWatchModelsRoute) error {
	key := route.Method + " " + route.Path
	if !bundle.LangWatchModelsOnly || langWatchModelsRoutes[key] {
		return nil
	}
	if langWatchModelsChatRoutes[key] && strings.HasPrefix(route.Model, langWatchModelPrefix) {
		return nil
	}
	if LangWatchModelsRouteNamesModel(route.Method, route.Path) {
		return refuseLangWatchModelsKey(ctx, bundle, route.Model)
	}
	return herr.New(ctx, domain.ErrModelNotAllowed, herr.M{
		"message": "a LangWatch key reaches only /v1/models, /v1/chat/completions, /v1/responses, /v1/systemone, " +
			"/v1/decisions, /v1/pii/detect and /v1/pii/redact",
		"fault": "customer",
	})
}

// licenceCompletionOperations are the completion routes a licence reaches
// LangWatch models on beside System One and Decisions; PII stays in the
// install's own cluster (ADR-271 decision 2).
var licenceCompletionOperations = map[domain.HostedServiceOperation]bool{
	domain.HostedModelsChat:      true,
	domain.HostedModelsResponses: true,
}

// IsLicenceHostedModelCall reports whether a chat or Responses call made with
// a licence names one of the LangWatch models its config serves, which only an
// entitled licence's config lists. Any other langwatch/ name keeps forwarding
// to the platform's shared providers (ADR-271).
func IsLicenceHostedModelCall(bundle *domain.Bundle, model string) bool {
	if !bundle.LicenseCredential() {
		return false
	}
	_, ok := bundle.Config.HostedModel(model)
	return ok
}

// questionRouteNames names the LangWatch models routes that ask questions
// about a text, as their refusals call them.
var questionRouteNames = map[domain.HostedServiceOperation]string{
	domain.HostedModelsSystemOne: "System One",
	domain.HostedModelsDecisions: "Decisions on a LangWatch model",
	domain.HostedModelsChat:      "Chat completions on a LangWatch model",
	domain.HostedModelsResponses: "Responses on a LangWatch model",
}

// RefuseHostedDecisionsEndUser stops a Decisions call on a LangWatch model
// that names an end user: the hosted lane records none yet, so accepting the
// header would drop its attribution silently.
func RefuseHostedDecisionsEndUser(ctx context.Context, endUserID string) error {
	if endUserID == "" {
		return nil
	}
	return herr.New(ctx, domain.ErrUnsupportedParameter, herr.M{
		"message": "LangWatch models do not attribute calls to an end user yet. Send the call without X-LangWatch-End-User-Id or X-Litellm-End-User-Id",
		"fault":   "customer",
	})
}
