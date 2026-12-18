package providers

import (
	"context"
	"fmt"
	"slices"
	"strings"

	"github.com/langwatch/langwatch/pkg/herr"
	"github.com/langwatch/langwatch/services/aigateway/domain"
)

// Bedrock residency for the platform's own credentials (the "platform-" rows
// the control plane synthesizes from LangWatch's keys). A customer's credential
// is never bound by it: where a customer's own Bedrock account runs is theirs.
//
// Spec: specs/ai-gateway/bedrock-platform-residency.feature

// platformCredentialIDPrefix marks a credential the control plane synthesized
// from the platform's own keys (PLATFORM_PROVIDER_ID_PREFIX in
// modules/model-provider/contract; adapters/controlplane holds the same one).
const platformCredentialIDPrefix = "platform-"

// bedrockGeoPrefixes are the cross-region inference profile prefixes Bedrock
// model ids carry ("eu.anthropic.claude-..."). A plain foundation model id has
// none and runs in the credential's own region.
var bedrockGeoPrefixes = []string{"us-gov", "us", "eu", "apac", "jp", "au", "ca", "global"}

// bedrockResidencyGap refuses a platform Bedrock credential that names no
// region, and, when allowed regions are configured, one in another region or
// a model whose inference profile or ARN reaches outside them.
func bedrockResidencyGap(ctx context.Context, target credentialTarget) error {
	cred := target.cred
	if cred.ProviderID != domain.ProviderBedrock || !strings.HasPrefix(cred.ID, platformCredentialIDPrefix) {
		return nil
	}
	reason := bedrockResidencyProblem(bedrockResidencyInput{
		region:  credExtra(cred, "region", "aws_region_name"),
		models:  bedrockModelIDs(cred, target.model),
		allowed: target.allowedBedrockRegions,
	})
	if reason == "" {
		return nil
	}
	meta := herr.M{"message": reason, "provider": string(cred.ProviderID), "fault": "platform"}
	if target.model != "" {
		meta["model"] = bfClampMetaValue(target.model)
	}
	return herr.New(ctx, domain.ErrProviderConfigInvalid, meta)
}

type bedrockResidencyInput struct {
	region  string
	models  []string
	allowed []string
}

// bedrockResidencyProblem names why a platform Bedrock call may not be sent,
// or returns "" when it may.
func bedrockResidencyProblem(in bedrockResidencyInput) string {
	region := strings.TrimSpace(in.region)
	if region == "" {
		return "The platform Bedrock credential names no AWS region, so the request was not sent rather than default to us-east-1."
	}
	allowed := normalizedRegions(in.allowed)
	if len(allowed) == 0 {
		return ""
	}
	if !slices.Contains(allowed, region) {
		return fmt.Sprintf("The platform Bedrock credential is in %s, outside the allowed regions %s.", region, strings.Join(allowed, ","))
	}
	geos := allowedGeos(allowed)
	for _, model := range in.models {
		if reason := bedrockModelOutsideRegions(model, allowed, geos); reason != "" {
			return reason
		}
	}
	return ""
}

// bedrockModelOutsideRegions names why one model id routes outside the
// allowed regions, or returns "" when it stays inside them.
func bedrockModelOutsideRegions(model string, allowed, geos []string) string {
	if arnRegion, ok := bedrockARNRegion(model); ok {
		if slices.Contains(allowed, arnRegion) {
			return ""
		}
		return fmt.Sprintf("The model %q runs in %s, outside the allowed regions %s.", model, arnRegion, strings.Join(allowed, ","))
	}
	if geo := bedrockGeoPrefix(model); geo != "" && !slices.Contains(geos, geo) {
		return fmt.Sprintf("The model %q is a %s cross-region profile, which routes outside the allowed regions %s.", model, geo, strings.Join(allowed, ","))
	}
	return ""
}

// bedrockModelIDs is the requested model and the deployment it maps to, which
// is the id actually sent.
func bedrockModelIDs(cred domain.Credential, model string) []string {
	ids := []string{}
	if model != "" {
		ids = append(ids, model)
	}
	if mapped := cred.DeploymentMap[model]; mapped != "" && mapped != model {
		ids = append(ids, mapped)
	}
	return ids
}

func normalizedRegions(regions []string) []string {
	out := []string{}
	for _, r := range regions {
		if r = strings.TrimSpace(r); r != "" {
			out = append(out, r)
		}
	}
	return out
}

// allowedGeos maps each allowed region to the inference profile prefix that
// stays inside its geography: eu-central-1 allows "eu.".
func allowedGeos(regions []string) []string {
	geos := []string{}
	for _, r := range regions {
		switch {
		case strings.HasPrefix(r, "us-gov-"):
			geos = append(geos, "us-gov")
		case strings.HasPrefix(r, "eu-"):
			geos = append(geos, "eu")
		case strings.HasPrefix(r, "us-"):
			geos = append(geos, "us")
		case strings.HasPrefix(r, "ca-"):
			geos = append(geos, "ca")
		}
	}
	return geos
}

// bedrockGeoPrefix returns the cross-region prefix of a model id, or "".
func bedrockGeoPrefix(model string) string {
	model = strings.TrimPrefix(model, "bedrock/")
	head, _, found := strings.Cut(model, ".")
	if !found {
		return ""
	}
	if slices.Contains(bedrockGeoPrefixes, head) {
		return head
	}
	return ""
}

// bedrockARNRegion reads the region of a Bedrock ARN model id.
func bedrockARNRegion(model string) (string, bool) {
	if !strings.HasPrefix(model, "arn:") {
		return "", false
	}
	parts := strings.Split(model, ":")
	if len(parts) < 4 || parts[2] != "bedrock" {
		return "", false
	}
	return parts[3], true
}
