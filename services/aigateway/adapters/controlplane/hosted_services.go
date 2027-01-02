package controlplane

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"time"

	"github.com/langwatch/langwatch/pkg/herr"
	"github.com/langwatch/langwatch/services/aigateway/domain"
)

const (
	hostedServicesPath = "/api/internal/gateway/connect"
	// hostedModelsPath is the models door, a sibling of the connect door.
	hostedModelsPath = "/api/internal/gateway/models"
	// hostedRouteHeader names which path answered a LangWatch models call.
	hostedRouteHeader = "X-Langwatch-Route"
	// hostedServiceMaxResponseBytes bounds what one answer may carry back. A
	// judgement is a few hundred bytes per question.
	hostedServiceMaxResponseBytes = 4 << 20
	// hostedJudgementTimeout bounds a call that waits on a judgement: a LangWatch
	// models call or a Connect classification. It is above the models door's own
	// 75 s limit, so the door answers (and names any charge) first.
	hostedJudgementTimeout = 90 * time.Second
)

// hostedServiceEnvelope is what the control plane receives: who the gateway
// resolved the caller to, and the caller's own JSON untouched. The identity
// sits outside `payload`, so nothing the caller sends can overwrite it.
type hostedServiceEnvelope struct {
	VirtualKeyID   string          `json:"virtual_key_id"`
	APIKeyID       string          `json:"api_key_id,omitempty"`
	OrganizationID string          `json:"organization_id"`
	ProjectID      string          `json:"project_id"`
	Payload        json.RawMessage `json:"payload"`
}

// CallHostedService carries one hosted-service call to the control plane over
// the signed channel and relays the answer as it came, status included. The
// control plane's refusals already speak the error envelope the gateway uses,
// so re-encoding them here could only lose detail.
//
// Only a control plane that could not be reached, or that failed on its own
// side, becomes a gateway error: a 5xx from it is an outage of ours and must
// not be shown to the caller as the hosted service's answer.
func (c *Client) CallHostedService(ctx context.Context, call domain.HostedServiceRequest) (domain.HostedServiceResponse, error) {
	payload := json.RawMessage(call.Body)
	if len(payload) == 0 {
		payload = json.RawMessage("null")
	}
	if !json.Valid(payload) {
		return domain.HostedServiceResponse{}, herr.New(ctx, domain.ErrBadRequest, herr.M{
			"message": "the request body is not valid JSON",
			"fault":   "customer",
		})
	}
	body, err := json.Marshal(hostedServiceEnvelope{
		VirtualKeyID:   call.VirtualKeyID,
		APIKeyID:       call.APIKeyID,
		OrganizationID: call.OrganizationID,
		ProjectID:      call.ProjectID,
		Payload:        payload,
	})
	if err != nil {
		return domain.HostedServiceResponse{}, herr.New(ctx, domain.ErrInternal, nil, err)
	}

	door := hostedServicesPath
	if call.Operation.LangWatchModels() {
		door = hostedModelsPath
	}
	path, err := url.JoinPath(door, url.PathEscape(string(call.Operation)))
	if err != nil {
		return domain.HostedServiceResponse{}, herr.New(ctx, domain.ErrInternal, nil, err)
	}
	resp, err := c.postHosted(ctx, call.Operation, signedRequest{path: path, body: body})
	if err != nil {
		return domain.HostedServiceResponse{}, herr.New(ctx, domain.ErrHostedServiceUnavailable, unansweredMeta(call.Operation), err)
	}
	defer func() { _ = resp.Body.Close() }()
	answer, err := io.ReadAll(io.LimitReader(resp.Body, hostedServiceMaxResponseBytes))
	if err != nil {
		// A cut-off answer is no answer: never relay part of one as the call's result.
		return domain.HostedServiceResponse{}, herr.New(ctx, domain.ErrHostedServiceUnavailable, unansweredMeta(call.Operation), err)
	}

	if resp.StatusCode >= http.StatusInternalServerError && !isChargedModelsRefusal(call.Operation, answer) &&
		!isModelsDoorRefusal(call.Operation, resp.StatusCode, answer) {
		return domain.HostedServiceResponse{}, herr.New(ctx, domain.ErrHostedServiceUnavailable, nil,
			fmt.Errorf("control plane returned %d for hosted service %s", resp.StatusCode, call.Operation))
	}
	return domain.HostedServiceResponse{
		StatusCode: resp.StatusCode,
		Body:       answer,
		Route:      resp.Header.Get(hostedRouteHeader),
	}, nil
}

// postHosted posts a hosted call. A call that waits on a judgement skips the
// pooled client's 10 s limit, which a long text or a fallback can pass.
func (c *Client) postHosted(ctx context.Context, op domain.HostedServiceOperation, sent signedRequest) (*http.Response, error) {
	if !op.LangWatchModels() && op != domain.HostedInstantEvalsClassify {
		return c.signedPostVia(ctx, c.client, sent)
	}
	ctx, cancel := context.WithTimeout(ctx, hostedJudgementTimeout)
	resp, err := c.signedPostVia(ctx, c.pollClient, sent)
	if err != nil {
		cancel()
		return nil, err
	}
	resp.Body = cancelOnClose{ReadCloser: resp.Body, cancel: cancel}
	return resp, nil
}

// cancelOnClose releases a call's deadline once its answer is read.
type cancelOnClose struct {
	io.ReadCloser
	cancel context.CancelFunc
}

func (b cancelOnClose) Close() error {
	defer b.cancel()
	return b.ReadCloser.Close()
}

// unansweredMeta is the message of a models call with no answer: the door may
// have charged it or may once a model answers, and a retry is a second call.
func unansweredMeta(op domain.HostedServiceOperation) herr.M {
	if !op.LangWatchModels() {
		return nil
	}
	return herr.M{"message": "LangWatch models did not answer in time; the call may already have been charged, or may be in the next few minutes, and a retry is charged separately"}
}

// isChargedModelsRefusal reports a models door 5xx that names what the call
// was charged: a refusal the caller must read, usage included, not an outage.
func isChargedModelsRefusal(op domain.HostedServiceOperation, answer []byte) bool {
	if !op.LangWatchModels() {
		return false
	}
	var refusal struct {
		Usage *struct {
			CostUSD float64 `json:"cost_usd"`
		} `json:"usage"`
	}
	return json.Unmarshal(answer, &refusal) == nil && refusal.Usage != nil && refusal.Usage.CostUSD > 0
}

// isModelsDoorRefusal reports a models door 503 that names its own code and
// message: the caller reads LangWatch's reason instead of a bare outage.
func isModelsDoorRefusal(op domain.HostedServiceOperation, status int, answer []byte) bool {
	if !op.LangWatchModels() || status != http.StatusServiceUnavailable {
		return false
	}
	var refusal struct {
		Error *struct {
			Code    string `json:"code"`
			Message string `json:"message"`
		} `json:"error"`
	}
	return json.Unmarshal(answer, &refusal) == nil && refusal.Error != nil &&
		refusal.Error.Code != "" && refusal.Error.Message != ""
}
