package controlplane

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"

	"go.opentelemetry.io/otel/attribute"
	"go.opentelemetry.io/otel/trace"
	"go.uber.org/zap"

	"github.com/langwatch/langwatch/pkg/logsafe"
	"github.com/langwatch/langwatch/services/aigateway/domain"
)

// EvaluatePre runs pre-request guardrails.
func (c *Client) EvaluatePre(ctx context.Context, bundle *domain.Bundle, req *domain.Request) (domain.GuardrailVerdict, error) {
	return c.evaluateGuardrail(ctx, bundle, guardrailCall{
		direction: "request", content: req.Body, timeout: c.guardrailTimeouts.Pre,
	})
}

// EvaluatePost runs post-response guardrails. The whole of a streamed answer is
// also judged by the key's stream_chunk guardrails that are too slow for a chunk.
func (c *Client) EvaluatePost(ctx context.Context, bundle *domain.Bundle, req *domain.Request, resp *domain.Response) (domain.GuardrailVerdict, error) { //nolint:revive // the app port sets this signature
	call := guardrailCall{
		direction: "response", content: resp.Body, timeout: c.guardrailTimeouts.Post,
	}
	if resp.Streamed {
		call.guardrailIDs = bundle.Config.Guardrails.StreamedIDs()
	}
	if bundle.Config.Guardrails.ResponseReadsRequest && req != nil {
		call.request = req.Body
	}
	return c.evaluateGuardrail(ctx, bundle, call)
}

// EvaluateChunk runs stream-chunk guardrails.
//
// This direction always fails open, deliberately: a slow or unreachable policy
// service must never stall a stream a user is already reading. The error is
// swallowed so the caller proceeds, but the verdict now says so, because an
// allow the gateway could not justify and an allow a guardrail actually
// granted are not the same thing to whoever is watching enforcement.
func (c *Client) EvaluateChunk(ctx context.Context, bundle *domain.Bundle, _ *domain.Request, chunk []byte) (domain.GuardrailVerdict, error) {
	verdict, err := c.evaluateGuardrail(ctx, bundle, guardrailCall{
		direction: "stream_chunk", content: chunk, timeout: c.guardrailTimeouts.StreamChunk,
	})
	if err == nil && verdict.FailedOpen {
		recordStreamChunkFailOpen(ctx, errors.New(verdict.FailOpenReason))
	}
	if err != nil {
		c.logger.Debug("guardrail_chunk_fail_open", zap.Error(err))
		recordStreamChunkFailOpen(ctx, err)
		return domain.GuardrailVerdict{
			Action:         domain.GuardrailAllow,
			FailedOpen:     true,
			FailOpenReason: err.Error(),
		}, nil
	}
	return verdict, nil
}

// recordStreamChunkFailOpen stamps the bypass on the active span, per contract
// 7b. The reason is unbounded text, so it belongs here and not on a metric
// label.
func recordStreamChunkFailOpen(ctx context.Context, cause error) {
	span := trace.SpanFromContext(ctx)
	if !span.SpanContext().IsValid() {
		return
	}
	span.SetAttributes(
		attribute.String("langwatch.guardrail.stream_chunk_fail_open", cause.Error()),
	)
}

type guardrailCheckRequest struct {
	VirtualKeyID string                `json:"vk_id"`
	ProjectID    string                `json:"project_id"`
	Direction    string                `json:"direction"`
	Content      guardrailCheckContent `json:"content"`
	GuardrailIDs []string              `json:"guardrail_ids"`
}

// guardrailCheckContent carries the payload under the key the direction
// implies, per contract 4.6.
//
// Tools and MCPs travel with the request direction. The control plane scores
// them, so a data plane that dropped them would let a policy written to catch
// a dangerous tool definition pass on the prose alone.
type guardrailCheckContent struct {
	Messages json.RawMessage `json:"messages,omitempty"`
	Tools    json.RawMessage `json:"tools,omitempty"`
	MCPs     json.RawMessage `json:"mcps,omitempty"`
	Output   string          `json:"output,omitempty"`
	Chunk    string          `json:"chunk,omitempty"`
}

// guardrailCheckResponse must stay byte-compatible with the control plane's
// response schema in gateway-internal.ts. The verdict field is "decision": an
// earlier version of this struct read "action", which is absent from the
// response, so every verdict fell through to the allow default and guardrails
// never blocked anything. contract_test.go pins both names.
type guardrailCheckResponse struct {
	Decision          string   `json:"decision"`
	Reason            string   `json:"reason,omitempty"`
	PoliciesTriggered []string `json:"policies_triggered,omitempty"`
	// NoVerdict marks a block no guardrail decided: one that fails closed could not judge.
	NoVerdict bool `json:"no_verdict,omitempty"`
	// Retryable marks a block with no verdict that may get one the next time.
	Retryable bool `json:"retryable,omitempty"`
	// FailedOpen names the guardrails that let an allowed call through without a verdict.
	FailedOpen []guardrailFailedOpen `json:"failed_open,omitempty"`
}

type guardrailFailedOpen struct {
	ID     string `json:"id"`
	Reason string `json:"reason"`
}

// contentFor packs the raw payload into the contract's content object.
//
// Every direction is named explicitly. A catch-all default would pack an
// unrecognized direction under "chunk", so a typo or a direction the control
// plane rejects would be evaluated as a stream chunk instead of failing.
func contentFor(direction string, payload []byte) (guardrailCheckContent, error) {
	switch direction {
	case "request":
		var body struct {
			Messages json.RawMessage `json:"messages"`
			Tools    json.RawMessage `json:"tools"`
			MCPs     json.RawMessage `json:"mcps"`
		}
		if err := json.Unmarshal(payload, &body); err == nil && len(body.Messages) > 0 {
			return guardrailCheckContent{
				Messages: body.Messages,
				Tools:    body.Tools,
				MCPs:     body.MCPs,
			}, nil
		}
		// The body is not the shape we know. Send it whole rather than
		// nothing, so the guardrail still sees the request it is meant to
		// judge.
		return guardrailCheckContent{Messages: json.RawMessage(payload)}, nil
	case "response":
		return guardrailCheckContent{Output: answerText(payload)}, nil
	case "stream_chunk":
		return guardrailCheckContent{Chunk: string(payload)}, nil
	}
	return guardrailCheckContent{}, fmt.Errorf("unknown guardrail direction %q", direction)
}

// guardrailCall is one direction's check: what it judges and how long it may take.
type guardrailCall struct {
	direction string
	content   []byte
	// request is the body the model answered, only for a response check that reads it.
	request []byte
	// guardrailIDs are the guardrails to run, when not the direction's own.
	guardrailIDs []string
	timeout      time.Duration
}

// contentOf packs the judged payload, with the request beside a reply that is
// read together with it.
func contentOf(call guardrailCall) (guardrailCheckContent, error) {
	packed, err := contentFor(call.direction, call.content)
	if err != nil || len(call.request) == 0 {
		return packed, err
	}
	request, err := contentFor("request", call.request)
	if err != nil {
		return packed, err
	}
	packed.Messages, packed.Tools, packed.MCPs = request.Messages, request.Tools, request.MCPs
	return packed, nil
}

func (c *Client) evaluateGuardrail(ctx context.Context, bundle *domain.Bundle, call guardrailCall) (domain.GuardrailVerdict, error) {
	ctx, cancel := context.WithTimeout(ctx, call.timeout)
	defer cancel()

	packed, err := contentOf(call)
	if err != nil {
		return domain.GuardrailVerdict{Action: domain.GuardrailAllow}, err
	}

	ids := call.guardrailIDs
	if ids == nil {
		ids = bundle.Config.Guardrails.IDs(call.direction)
	}
	body, err := json.Marshal(guardrailCheckRequest{
		VirtualKeyID: bundle.VirtualKeyID,
		ProjectID:    bundle.ProjectID,
		Direction:    call.direction,
		Content:      packed,
		GuardrailIDs: ids,
	})
	if err != nil {
		return domain.GuardrailVerdict{Action: domain.GuardrailAllow}, err
	}

	// Only ctx bounds the check: the pooled client's 10 s is shorter than a PII check may take.
	resp, err := c.signedPostVia(ctx, c.pollClient, signedRequest{path: "/api/internal/gateway/guardrail/check", body: body})
	if err != nil {
		return domain.GuardrailVerdict{Action: domain.GuardrailAllow}, fmt.Errorf("guardrail check: %w", err)
	}
	defer func() { _ = resp.Body.Close() }()
	respBody, _ := io.ReadAll(resp.Body)

	if resp.StatusCode != http.StatusOK {
		return domain.GuardrailVerdict{Action: domain.GuardrailAllow}, guardrailRefusedError(resp.StatusCode)
	}

	var result guardrailCheckResponse
	if err := json.Unmarshal(respBody, &result); err != nil {
		return domain.GuardrailVerdict{Action: domain.GuardrailAllow}, err
	}

	return verdictFor(result)
}

// guardrailRefusedError is the status the control plane refused a check with.
type guardrailRefusedError int

func (e guardrailRefusedError) Error() string {
	return fmt.Sprintf("guardrail check returned %d", int(e))
}

// LogRefusal states the answer for a log line.
func (e guardrailRefusedError) LogRefusal() logsafe.Refusal {
	return logsafe.Refusal{Status: int(e)}
}

// verdictFor maps the control plane's decision onto the data plane's verdict.
// The accepted values are the other half of the contract, so the contract test
// drives this function with every decision the control plane can emit.
func verdictFor(result guardrailCheckResponse) (domain.GuardrailVerdict, error) {
	switch result.Decision {
	case "block":
		if result.NoVerdict {
			return domain.GuardrailVerdict{Action: domain.GuardrailAllow}, &domain.GuardrailUnjudgedError{Reason: result.Reason, IsRetryable: result.Retryable}
		}
		return domain.GuardrailVerdict{Action: domain.GuardrailBlock, Message: result.Reason}, nil
	case "modify":
		return domain.GuardrailVerdict{Action: domain.GuardrailModify, Message: result.Reason}, nil
	case "allow":
		reason := failOpenReason(result)
		return domain.GuardrailVerdict{
			Action:         domain.GuardrailAllow,
			FailedOpen:     reason != "",
			FailOpenReason: reason,
		}, nil
	}
	// An unrecognized verdict means the two sides disagree about the wire
	// shape. Surface it as an error so the caller's failure mode decides,
	// rather than silently allowing the request.
	return domain.GuardrailVerdict{Action: domain.GuardrailAllow},
		fmt.Errorf("guardrail check returned unknown decision %q", result.Decision)
}

// failOpenReason names each guardrail that failed open with why, for the span. It is empty on an
// allow every guardrail granted. A control plane that names none gives the reason alone.
func failOpenReason(result guardrailCheckResponse) string {
	if len(result.FailedOpen) == 0 {
		return result.Reason
	}
	reasons := make([]string, 0, len(result.FailedOpen))
	for _, f := range result.FailedOpen {
		reasons = append(reasons, f.ID+": "+f.Reason)
	}
	return strings.Join(reasons, "; ")
}
