package app

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"

	"go.uber.org/zap"

	"github.com/langwatch/langwatch/pkg/herr"
	"github.com/langwatch/langwatch/services/aigateway/app/pipeline"
	"github.com/langwatch/langwatch/services/aigateway/domain"
)

// HostedServices carries a hosted-service call to the control plane, where the
// one implementation of each service lives.
type HostedServices interface {
	CallHostedService(ctx context.Context, req domain.HostedServiceRequest) (domain.HostedServiceResponse, error)
}

// WithHostedServices wires the control plane channel hosted services run over.
// Without it the hosted routes refuse.
func WithHostedServices(h HostedServices) Option {
	return func(app *App) { app.hosted = h }
}

// HostedCall is what a caller asks of a hosted service: the operation and the
// body it sent, as it sent it, and the Idempotency-Key header it carried.
type HostedCall struct {
	Operation      domain.HostedServiceOperation
	Body           []byte
	IdempotencyKey string
}

// CallHostedService serves one hosted-service call for an authenticated caller.
//
// A call that spends is checked against the caller's budgets first, with the
// same check and the same 402 a model call gets, so a used-up commit stops a
// hosted service exactly where it stops everything else. Reading usage and
// changing the cap never spend, and they are what a caller at its cap needs, so
// they skip the check.
func (a *App) CallHostedService(ctx context.Context, bundle *domain.Bundle, call HostedCall) (domain.HostedServiceResponse, error) {
	if a.hosted == nil {
		return domain.HostedServiceResponse{}, herr.New(ctx, domain.ErrNotFound, herr.M{
			"message": "hosted services are not available on this gateway",
		})
	}
	if call.Operation.LangWatchModels() {
		if err := refuseHostedModelsCall(ctx, bundle, call); err != nil {
			return domain.HostedServiceResponse{}, err
		}
		if err := a.refuseOverModelsOrgLimit(ctx, bundle); err != nil {
			return domain.HostedServiceResponse{}, err
		}
	}
	if call.Operation == domain.HostedInstantEvalsClassify || call.Operation.LangWatchModels() {
		if err := a.refuseOverBudget(ctx, bundle); err != nil {
			return domain.HostedServiceResponse{}, err
		}
	}
	answer, err := a.hosted.CallHostedService(ctx, domain.HostedServiceRequest{
		Operation:      call.Operation,
		VirtualKeyID:   bundle.VirtualKeyID,
		APIKeyID:       bundle.APIKeyID,
		OrganizationID: bundle.OrganizationID,
		ProjectID:      hostedProjectID(bundle, call.Operation),
		Body:           call.Body,
	})
	if err != nil {
		return answer, err
	}
	if refusal := creditsRefusal(ctx, call.Operation, answer); refusal != nil {
		return domain.HostedServiceResponse{}, refusal
	}
	return answer, nil
}

// hostedProjectID is the project a hosted call is charged to. A virtual key's
// LangWatch models call takes the trace project from the same config that
// served it the models, never the sign-in token's, which may predate a move
// (ADR-270 decision 6).
func hostedProjectID(bundle *domain.Bundle, op domain.HostedServiceOperation) string {
	if op.LangWatchModels() && !bundle.LangWatchModelsOnly {
		return bundle.Config.TraceProjectID
	}
	return bundle.ProjectID
}

// creditsTips names the way out of each credits refusal, by code.
var creditsTips = map[herr.Code][]string{
	domain.ErrCreditsRequired: {
		"Buy prepaid credits on Plan & billing",
		"A usage-billed (Growth) organization is billed monthly instead",
	},
	domain.ErrCreditsExhausted: {
		"Buy more prepaid credits on Plan & billing",
		"A usage-billed (Growth) organization goes on to its monthly bill at $0",
	},
}

// creditsRefusal turns the models door's refusal for want of prepaid credits
// into the gateway's own credits_required or credits_exhausted, so the caller
// reads the same envelope a budget refusal has, with the way to buy (ADR-252).
// The door's message is kept; every other answer is relayed as it came.
func creditsRefusal(ctx context.Context, op domain.HostedServiceOperation, answer domain.HostedServiceResponse) error {
	if !op.LangWatchModels() || answer.StatusCode != http.StatusPaymentRequired {
		return nil
	}
	var envelope struct {
		Error struct {
			Code    string `json:"code"`
			Message string `json:"message"`
		} `json:"error"`
	}
	// A body that does not decode names no code, so it is relayed as it came.
	_ = json.Unmarshal(answer.Body, &envelope)
	var code herr.Code
	switch envelope.Error.Code {
	case domain.ErrCreditsRequired.String():
		code = domain.ErrCreditsRequired
	case domain.ErrCreditsExhausted.String():
		code = domain.ErrCreditsExhausted
	default:
		return nil
	}
	tips := creditsTips[code]
	return herr.New(ctx, code, herr.M{
		"message":  envelope.Error.Message,
		"tips":     tips,
		"docs_url": "https://langwatch.ai/docs/pricing",
		"fault":    "customer",
	})
}

// refuseOverBudget answers the 402 of a blocking budget that has run out. A
// precheck that could not run does not refuse, the rule the dispatch pipeline
// follows: the control plane still meters the call, and an outage of the
// budget read must not take every hosted service down with it.
func (a *App) refuseOverBudget(ctx context.Context, bundle *domain.Bundle) error {
	if a.budget == nil {
		return nil
	}
	decision, err := a.budget.Precheck(ctx, bundle)
	if err != nil {
		a.logger.Warn("hosted_service_budget_precheck_error", zap.Error(err))
		return nil
	}
	if decision.Verdict != domain.BudgetBlock {
		return nil
	}
	var blocked domain.BudgetScope
	if decision.BlockedBy != nil {
		blocked = *decision.BlockedBy
	}
	return pipeline.BudgetBreachError(ctx, blocked)
}

// WithModelsOrgLimit caps each organization's LangWatch models calls at rpm
// requests per minute on this replica; 0 turns the cap off.
// Spec: specs/ai-gateway/models-safety-rate-limit.feature.
func WithModelsOrgLimit(limiter RateLimiter, rpm int) Option {
	return func(app *App) {
		app.modelsOrgLimiter = limiter
		app.modelsOrgLimits = domain.RateLimits{RPM: rpm}
	}
}

// refuseOverModelsOrgLimit answers 429 rate_limited once the caller's
// organization is over the LangWatch models safety limit.
func (a *App) refuseOverModelsOrgLimit(ctx context.Context, bundle *domain.Bundle) error {
	if a.modelsOrgLimiter == nil {
		return nil
	}
	if a.modelsOrgLimiter.Allow(ctx, bundle.OrganizationID, a.modelsOrgLimits) != nil {
		return herr.New(ctx, domain.ErrRateLimited, herr.M{
			"message": fmt.Sprintf("your organization is over its LangWatch models limit of %d requests per minute; "+
				"retry after a short wait", a.modelsOrgLimits.RPM),
			"fault": "customer",
		}).WithRetryable(true)
	}
	return nil
}
