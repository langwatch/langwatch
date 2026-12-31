package providers

import (
	"context"
	"net/http"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"github.com/tidwall/gjson"

	"github.com/langwatch/langwatch/pkg/herr"
	"github.com/langwatch/langwatch/services/aigateway/domain"
)

// Spec: specs/ai-gateway/azure-own-addresses.feature

// @scenario "A deployment name that would change the address is refused before any call"
func TestAzureOwnAddress_RefusesNamesThatChangeTheAddress(t *testing.T) {
	names := []string{
		"..", ".", "../../../admin", "luna/../../secret", "./luna", "..%2f..%2fadmin", "%2e%2e/luna", "luna%2Fadmin",
		`..\admin`, `luna\admin`, "luna?api-version=1", "luna#admin", "luna\nadmin", " .. /luna",
	}
	kinds := map[domain.RequestType]string{
		domain.RequestTypeChat:       ownAddressChatBody,
		domain.RequestTypeEmbeddings: `{"model":"gpt-6-luna","input":"hello"}`,
		domain.RequestTypeResponses:  `{"model":"gpt-6-luna","input":"hello"}`,
		domain.RequestTypeMessages:   `{"model":"gpt-6-luna","max_tokens":5,"messages":[{"role":"user","content":"hello"}]}`,
	}
	address := newOwnAddress(t, "/")
	router := azureRouter(t)
	for _, gateway := range []string{"", "true"} {
		for _, suffix := range []string{"", "/team/openai", "/openai/v1"} {
			for _, name := range names {
				for kind, body := range kinds {
					cred := ownAddressCred(address.srv.URL+suffix, map[string]string{"use_azure_gateway": gateway})
					cred.DeploymentMap = nil
					req := azureLunaRequest(kind, body)
					req.Model = name
					req.Resolved = &domain.ResolvedModel{ModelID: name, ProviderID: domain.ProviderAzure}

					_, err := router.Dispatch(context.Background(), req, cred)
					require.Error(t, err, "%s %q", kind, name)
					assert.True(t, herr.IsCode(err, domain.ErrBadRequest), "%s %q: %v", kind, name, err)
					if kind != domain.RequestTypeEmbeddings {
						_, err = router.DispatchStream(context.Background(), req, cred)
						assert.True(t, herr.IsCode(err, domain.ErrBadRequest), "%s %q: %v", kind, name, err)
					}
				}
			}
		}
	}
	assert.Empty(t, address.taken(), "nothing was called")
}

// @scenario "A model name with a slash is only sent in the body"
func TestAzureOwnAddress_NameWithASlashStaysOutOfThePath(t *testing.T) {
	for _, gateway := range []string{"", "true"} {
		address := newOwnAddress(t, "/")
		cred := ownAddressCred(address.srv.URL+"/team/openai", map[string]string{"use_azure_gateway": gateway})
		cred.DeploymentMap = map[string]string{"gpt-6-luna": "acme/luna"}

		assert.Equal(t, http.StatusOK, dispatchOwnChat(t, azureRouter(t), cred).StatusCode)

		calls := address.taken()
		require.Len(t, calls, 1)
		assert.Equal(t, "/team/openai/openai/v1/chat/completions", calls[0].uri)
		assert.Equal(t, "acme/luna", gjson.GetBytes(calls[0].body, "model").String())
	}
}

// @scenario "A deployment name that would change the address is refused before any call"
func TestAzureTranscription_RefusesNamesThatChangeTheAddress(t *testing.T) {
	for _, name := range []string{"../admin", "acme/luna", "luna%2fadmin", ".."} {
		cred := ownAddressCred("https://acme.openai.azure.com", nil)
		err := azureNameGap(context.Background(), domain.WithDeploymentSelfMap(cred, name), azureNamedCall{name, domain.RequestTypeTranscription})
		assert.True(t, herr.IsCode(err, domain.ErrBadRequest), name)
	}
	assert.NoError(t, azureNameGap(context.Background(), ownAddressCred("https://acme.openai.azure.com", nil), azureNamedCall{"gpt-4o.transcribe_eu-1", domain.RequestTypeTranscription}))
}
