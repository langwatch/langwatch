package domain

import "slices"

// LangWatchOwnModels are the models LangWatch serves itself, by name without
// the "langwatch/" prefix: Instant (and its alias), Evals and Judge. An install
// forwards them by their full name, so LangWatch answers them instead of
// reading the name as a provider's model (ADR-271 decision 7). PII Redaction
// is not here: it runs in the install's cluster. Pinned to the catalogue
// (modules/model-provider/contract/src/catalog/decision-models.ts) by a test.
var LangWatchOwnModels = []string{"instant-preview", "instant-evals", "evals-preview", "judge-preview"}

// IsLangWatchOwnModel reports whether a model name, without the "langwatch/"
// prefix, is one LangWatch serves itself.
func IsLangWatchOwnModel(bare string) bool {
	return slices.Contains(LangWatchOwnModels, bare)
}
