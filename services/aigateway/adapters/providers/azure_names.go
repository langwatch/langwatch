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
// in. Escaping does not protect one: the HTTP client decodes the path again and
// resolves its dot segments. A slash is only refused where no other route is left.
func azureNameGap(ctx context.Context, cred domain.Credential, call azureNamedCall) error {
	if cred.ProviderID != domain.ProviderAzure {
		return nil
	}
	name := cmp.Or(cred.DeploymentMap[call.model], call.model)
	if !azureUnsafeName(name) && (call.kind != domain.RequestTypeTranscription || !strings.Contains(name, "/")) {
		return nil
	}
	return herr.New(ctx, domain.ErrBadRequest, herr.M{
		"reason": "the Azure deployment name of this model holds characters a deployment name cannot have",
		"fault":  "customer",
	})
}

func azureUnsafeName(name string) bool {
	for _, r := range name {
		if r < ' ' || r == 0x7f || strings.ContainsRune(`\?#%`, r) {
			return true
		}
	}
	for _, segment := range strings.Split(name, "/") {
		if segment = strings.TrimSpace(segment); segment == "." || segment == ".." {
			return true
		}
	}
	return false
}
