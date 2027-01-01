package providers

import (
	"bytes"
	"context"
	"net/http"

	"github.com/tidwall/gjson"
	"github.com/tidwall/sjson"

	"github.com/langwatch/langwatch/pkg/herr"
	"github.com/langwatch/langwatch/services/aigateway/domain"
)

const realtimeSessionModelField = "session.model"

// withRealtimeWireNames writes the vendor's own names for the session's model
// and transcription model into a session declaration. Only Azure has names of
// its own, so an OpenAI body is returned as it came.
func withRealtimeWireNames(cred domain.Credential, body []byte) ([]byte, error) {
	if cred.ProviderID != domain.ProviderAzure {
		return body, nil
	}
	body = domain.WithRealtimeWireTranscriber(cred, body)
	model := gjson.GetBytes(body, realtimeSessionModelField).String()
	wire := domain.RealtimeWireModel(cred, model)
	if wire == model {
		return body, nil
	}
	return sjson.SetBytes(body, realtimeSessionModelField, wire)
}

// brokerAzureRealtimeCall sets up a WebRTC call on Azure, whose call route
// takes no API key and no session. The session is declared on an ephemeral
// secret first, and the caller's offer is then posted with that secret.
func (r *BifrostRouter) brokerAzureRealtimeCall(
	ctx context.Context,
	req *domain.Request,
	cred domain.Credential,
) (*domain.Response, error) {
	secret, err := r.postClientSecret(ctx, req.Body, cred)
	if err != nil || secret.StatusCode >= 400 {
		return secret, err
	}
	value := gjson.GetBytes(secret.Body, "value").String()
	if value == "" {
		return nil, herr.New(ctx, domain.ErrProviderError, herr.M{
			"reason": "the provider answered the session setup with no secret, so the call was not created",
			"fault":  "provider",
		})
	}
	endpoint := OpenAIVoiceEndpoint(cred, openAIRealtimeCallsPath)
	httpReq, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(req.RealtimeSession.SDP))
	if err != nil {
		return nil, herr.New(ctx, domain.ErrProviderError, herr.M{"reason": err.Error()})
	}
	httpReq.Header.Set("Content-Type", "application/sdp")
	httpReq.Header.Set("Authorization", "Bearer "+value)
	domain.SetAzureExtraHeaders(httpReq.Header, cred)
	return r.createRealtimeCall(ctx, httpReq)
}
