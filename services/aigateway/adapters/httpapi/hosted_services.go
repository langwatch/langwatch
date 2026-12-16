package httpapi

import (
	"encoding/json"
	"net/http"

	"github.com/langwatch/langwatch/pkg/herr"
	"github.com/langwatch/langwatch/services/aigateway/app"
	"github.com/langwatch/langwatch/services/aigateway/domain"
)

// maxHostedServiceBodyBytes bounds one hosted-service request. A judged text is
// capped by the classifier at about 32k tokens, so 2 MiB leaves room for the
// longest text with its questions and refuses anything that is not one.
const maxHostedServiceBodyBytes = 2 << 20

// hostedServiceHandler terminates one hosted-service route:
//
//	POST /v1/instant-evals/classify
//	GET  /v1/usage
//	PUT  /v1/budget
//
// The gateway authenticates the caller, applies the budget stop where the call
// spends, and carries the call to the control plane, which holds the one
// implementation of each service. Deliberately outside the dispatch pipeline:
// no model provider is called from here, so there is no chain to route, no
// guardrail to run and no provider credential to pick.
func hostedServiceHandler(deps RouterDeps, op domain.HostedServiceOperation) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		bundle, ok := requireBundle(w, r, deps.Logger)
		if !ok {
			return
		}
		body, ok := hostedServiceBody(deps, w, r)
		if !ok {
			return
		}
		answer, err := deps.App.CallHostedService(r.Context(), bundle, app.HostedCall{Operation: op, Body: body})
		if err != nil {
			writeError(deps.Logger, w, r.Context(), err)
			return
		}
		writeHostedAnswer(w, answer)
	}
}

// hostedServiceBody reads the request body of a call that carries one. A GET
// carries none, and reading it would only wait on a client that sends nothing.
func hostedServiceBody(deps RouterDeps, w http.ResponseWriter, r *http.Request) ([]byte, bool) {
	if r.Method == http.MethodGet {
		return nil, true
	}
	return readFullBody(deps.Logger, w, r, maxHostedServiceBodyBytes)
}

// writeHostedAnswer relays the control plane's answer as it is. A refusal gets
// the same marker a refusal authored here carries, so a client tells a named
// refusal from a proxy's error page the same way for both.
func writeHostedAnswer(w http.ResponseWriter, answer domain.HostedServiceResponse) {
	w.Header().Set("Content-Type", "application/json")
	if answer.Route != "" {
		w.Header().Set("X-Langwatch-Route", answer.Route)
	}
	if code := relayedErrorCode(answer); code != "" {
		w.Header().Set(herr.HandledErrorHeader, code)
	}
	w.WriteHeader(answer.StatusCode)
	_, _ = w.Write(answer.Body)
}

// relayedErrorCode reads the code of a refusal the control plane answered
// with, or "" when the answer is not one.
func relayedErrorCode(answer domain.HostedServiceResponse) string {
	if answer.StatusCode < http.StatusBadRequest {
		return ""
	}
	var envelope struct {
		Error struct {
			Code string `json:"code"`
		} `json:"error"`
	}
	if err := json.Unmarshal(answer.Body, &envelope); err != nil {
		return ""
	}
	return envelope.Error.Code
}

// hostedModelsHandler terminates one LangWatch models route:
//
//	POST /v1/systemone
//	POST /v1/pii/detect
//	POST /v1/pii/redact
//
// The hosted lane again: the door on the control plane judges, redacts and
// charges, so the gateway writes no dispatch spend row.
func hostedModelsHandler(deps RouterDeps, op domain.HostedServiceOperation) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		bundle, ok := requireBundle(w, r, deps.Logger)
		if !ok {
			return
		}
		body, ok := readFullBody(deps.Logger, w, r, maxHostedServiceBodyBytes)
		if !ok {
			return
		}
		answerHostedModelsCall(deps, op, readCall{w: w, r: r, bundle: bundle, body: body})
	}
}

// readCall is a call whose key is resolved and whose body is read.
type readCall struct {
	w      http.ResponseWriter
	r      *http.Request
	bundle *domain.Bundle
	body   []byte
}

// answerHostedModelsCall hands a read LangWatch models body to the hosted
// lane and writes the door's answer.
func answerHostedModelsCall(deps RouterDeps, op domain.HostedServiceOperation, c readCall) {
	ctx := c.r.Context()
	answer, err := deps.App.CallHostedService(ctx, c.bundle, app.HostedCall{
		Operation: op, Body: c.body, IdempotencyKey: idempotencyKey(c.r),
	})
	if err != nil {
		writeError(deps.Logger, c.w, ctx, err)
		return
	}
	writeHostedAnswer(c.w, answer)
}

// idempotencyKey is the first nonempty Idempotency-Key the call carried: a
// repeated header with an empty first value must not hide a real key.
func idempotencyKey(r *http.Request) string {
	for _, v := range r.Header.Values("Idempotency-Key") {
		if v != "" {
			return v
		}
	}
	return ""
}
