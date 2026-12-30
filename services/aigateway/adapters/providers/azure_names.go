package providers

import (
	"cmp"
	"context"
	"strings"

	"github.com/langwatch/langwatch/pkg/herr"
	"github.com/langwatch/langwatch/services/aigateway/domain"
)

// azureNamedCall is the model a call asks for, and what it does with it.
type azureNamedCall struct {
	model string
	kind  domain.RequestType
}

// azureNameGap refuses a deployment name that would change the URL it is put
// in (see unsafePathName). Azure allows no % in one, and a slash is only refused
// where no other route is left.
func azureNameGap(ctx context.Context, cred domain.Credential, call azureNamedCall) error {
	if cred.ProviderID != domain.ProviderAzure {
		return nil
	}
	name := cmp.Or(cred.DeploymentMap[call.model], call.model)
	if !unsafePathName(name) && !strings.Contains(name, "%") && (call.kind != domain.RequestTypeTranscription || !strings.Contains(name, "/")) {
		return nil
	}
	return herr.New(ctx, domain.ErrBadRequest, herr.M{
		"reason": "the Azure deployment name of this model holds characters a deployment name cannot have",
		"fault":  "customer",
	})
}
