// Package cloudcredentials names where a cloud platform puts a workload's own
// identity: variables holding it, variables naming a file holding it, and the
// paths it mounts such files at. The code-block engine refuses to run code where
// one is readable, and the Lambda extension launcher starts the web adapter
// without the variables: one list, so the two never drift.
package cloudcredentials

import "slices"

// names is every variable a platform fills with the workload's credentials.
var names = []string{
	"AWS_ACCESS_KEY_ID",
	"AWS_SECRET_ACCESS_KEY",
	"AWS_SESSION_TOKEN",
	"AWS_CONTAINER_AUTHORIZATION_TOKEN",
	"AZURE_CLIENT_SECRET",
}

// Names returns the variables, as a copy the caller may change.
func Names() []string {
	return slices.Clone(names)
}

// IsAmbient reports whether name is one of the variables.
func IsAmbient(name string) bool {
	return slices.Contains(names, name)
}

// fileNames is every variable a platform fills with the path of a file that
// holds the workload's credentials or a token exchangeable for them.
var fileNames = []string{
	"AWS_WEB_IDENTITY_TOKEN_FILE",
	"AWS_CONTAINER_AUTHORIZATION_TOKEN_FILE",
	"AWS_SHARED_CREDENTIALS_FILE",
	"AZURE_FEDERATED_TOKEN_FILE",
	"AZURE_CLIENT_CERTIFICATE_PATH",
	"GOOGLE_APPLICATION_CREDENTIALS",
}

// usualFiles are the paths platforms mount a cloud workload identity token at.
// The Kubernetes service account token is not one: it grants no cloud role,
// and its API server is a private address the egress policy refuses.
var usualFiles = []string{
	"/var/run/secrets/eks.amazonaws.com/serviceaccount/token",
	"/var/run/secrets/pods.eks.amazonaws.com/serviceaccount/eks-pod-identity-token",
	"/var/run/secrets/azure/tokens/azure-identity-token",
}

// FileNames returns the file variables, as a copy the caller may change.
func FileNames() []string {
	return slices.Clone(fileNames)
}

// UsualFiles returns the usual paths, as a copy the caller may change.
func UsualFiles() []string {
	return slices.Clone(usualFiles)
}
