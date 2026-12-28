// Package chartsigningkey checks that the langwatch chart hands the private endpoints signing key
// (ADR-203) to the app and the workers only. Any other container holding it, the NLP service, a
// migrate job or a hook, could forge an organization's bindings; the NLP service gets the verify key.
//
// Spec: specs/security/org-private-model-endpoints.feature
package chartsigningkey

import (
	"fmt"
	"slices"
	"strings"

	"github.com/langwatch/langwatch/tools/charts3region"
)

// The env names the chart emits for the key pair.
const (
	SigningKey = "LANGWATCH_PRIVATE_ENDPOINTS_SIGNING_KEY"
	VerifyKey  = "LANGWATCH_PRIVATE_ENDPOINTS_VERIFY_KEY"
)

// Release is the release name HelmRender renders under, which names the signing containers.
const Release = "lw"

// The templates whose containers sign, and the NLP service that only verifies.
const (
	App     = charts3region.App
	Workers = charts3region.Workers
	NLP     = "templates/langwatch_nlp/deployment.yaml"
)

// Check asserts the signing key on the app and the workers, on no other container, and the verify
// key on the NLP service.
func Check(manifest string) error {
	containers, err := charts3region.Containers(manifest)
	if err != nil {
		return err
	}
	problems := signerProblems(containers)
	if !slices.ContainsFunc(containers, func(c charts3region.Container) bool {
		return c.Source == NLP && holds(c, VerifyKey)
	}) {
		problems = append(problems, NLP+" carries no "+VerifyKey)
	}
	if len(problems) > 0 {
		return fmt.Errorf("private endpoints keys: %s", strings.Join(problems, "; "))
	}
	return nil
}

// signerProblems names every container outside the app and the workers holding the signing key,
// and the app or workers container when none holds it; the workers may run in the app's pod.
func signerProblems(containers []charts3region.Container) []string {
	var problems []string
	signers := map[string]bool{}
	for _, container := range containers {
		if !holds(container, SigningKey) {
			continue
		}
		if !signs(container) {
			problems = append(problems, fmt.Sprintf("%s %s holds %s", container.Source, container.Name, SigningKey))
			continue
		}
		signers[container.Name] = true
	}
	for _, required := range []string{Release + "-app", Release + "-workers"} {
		if !signers[required] {
			problems = append(problems, required+" carries no "+SigningKey)
		}
	}
	return problems
}

// signs reports whether the container is the app's or the workers' own, by template and name; the
// workers container also runs as a sidecar in the app's pod when the workers Deployment is off.
func signs(container charts3region.Container) bool {
	inTemplate := container.Source == App || container.Source == Workers
	named := container.Name == Release+"-app" || container.Name == Release+"-workers"
	return inTemplate && named
}

func holds(container charts3region.Container, name string) bool {
	return len(container.Values(name)) > 0
}
