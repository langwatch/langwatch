package domain

import (
	"context"
	"maps"
	"slices"
	"strings"

	"github.com/tidwall/gjson"
	"github.com/tidwall/sjson"

	"github.com/langwatch/langwatch/pkg/herr"
)

// OpenAI and Azure OpenAI speak the same Realtime protocol. What differs is
// how a request authenticates and how a model is named: Azure routes on the
// customer's deployment names. Everything that tells the two apart is here.

const realtimeTranscriptionModelField = "session.audio.input.transcription.model"

// RealtimeAuth is the header that authenticates a Realtime request with the
// provider key.
func RealtimeAuth(cred Credential) (name, value string) {
	if cred.ProviderID == ProviderAzure {
		return "api-key", cred.APIKey
	}
	return "Authorization", "Bearer " + cred.APIKey
}

// RealtimeWireModel is the name the vendor knows the session's model by: the
// deployment on Azure, the model itself on OpenAI.
func RealtimeWireModel(cred Credential, model string) string {
	if cred.ProviderID != ProviderAzure {
		return model
	}
	return WithDeploymentSelfMap(cred, model).DeploymentMap[model]
}

// realtimeWireTranscriber is the name the vendor knows a transcription model
// by. Extra["deployment"] names the session's own model, so it never applies.
func realtimeWireTranscriber(cred Credential, model string) string {
	if cred.ProviderID != ProviderAzure {
		return model
	}
	model = strings.TrimPrefix(model, string(ProviderAzure)+"/")
	if deployment := cred.DeploymentMap[model]; deployment != "" {
		return deployment
	}
	return model
}

// WithRealtimeWireTranscriber writes the vendor's name for the transcription
// model into a session declaration or a session.update event. A body that
// names none, or already uses that name, is returned as it came.
func WithRealtimeWireTranscriber(cred Credential, body []byte) []byte {
	model := gjson.GetBytes(body, realtimeTranscriptionModelField).String()
	wire := realtimeWireTranscriber(cred, model)
	if model == "" || wire == model {
		return body
	}
	out, err := sjson.SetBytes(body, realtimeTranscriptionModelField, wire)
	if err != nil {
		return body
	}
	return out
}

// RealtimeCatalogModel is the catalog id that prices a model the vendor or
// the caller named. An Azure deployment is read back to the model it serves.
func RealtimeCatalogModel(cred Credential, model string) string {
	if model == "" {
		return ""
	}
	var provider ProviderID
	switch cred.ProviderID {
	case ProviderAzure:
		provider = ProviderAzure
		model = strings.TrimPrefix(model, string(ProviderAzure)+"/")
		model = azureDeployedModel(cred, model)
	case ProviderGemini:
		provider = ProviderGemini
	default:
		provider = ProviderOpenAI
	}
	prefix := string(provider) + "/"
	if strings.HasPrefix(model, prefix) {
		return model
	}
	return prefix + model
}

// azureDeployedModel finds the model a deployment serves. A name that is a
// model itself, or that no mapping mentions, is returned as given. Models are
// read in order, so two of them on one deployment always answer the same.
func azureDeployedModel(cred Credential, name string) string {
	if _, isModel := cred.DeploymentMap[name]; isModel {
		return name
	}
	for _, model := range slices.Sorted(maps.Keys(cred.DeploymentMap)) {
		if cred.DeploymentMap[model] == name {
			return model
		}
	}
	return name
}

// CheckRealtimeCredential refuses an Azure credential the Realtime routes
// cannot dial with, before anything is booked against it.
func CheckRealtimeCredential(ctx context.Context, cred Credential) error {
	if cred.ProviderID != ProviderAzure {
		return nil
	}
	var missing string
	switch {
	case strings.TrimSpace(cred.Extra["endpoint"]) == "" && strings.TrimSpace(cred.Extra["api_base"]) == "":
		missing = "endpoint"
	case strings.TrimSpace(cred.APIKey) == "":
		missing = "API key"
	default:
		return nil
	}
	return herr.New(ctx, ErrProviderNotBound, herr.M{
		"message": "the Azure OpenAI provider on this key has no " + missing + ", which a realtime voice session needs",
		"fault":   "customer",
	})
}
