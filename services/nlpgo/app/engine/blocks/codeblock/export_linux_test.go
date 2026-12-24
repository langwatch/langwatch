//go:build linux

package codeblock

import (
	"slices"

	"github.com/langwatch/langwatch/pkg/cloudcredentials"
)

// builtAmbientCredentialVariables is the other-process check's list as the
// package built it, taken before TestMain narrows it to the tests' stand-in.
var builtAmbientCredentialVariables = slices.Clone(ambientCredentialVariables)

// BuiltAmbientCredentialVariables exposes that list to the tests.
func BuiltAmbientCredentialVariables() []string {
	return slices.Clone(builtAmbientCredentialVariables)
}

// CarriesAmbientCredential exposes the environment-block check, over the
// variables production looks for, to the tests.
func CarriesAmbientCredential(environ []byte) (string, bool) {
	return carriesAmbientCredential(environ, cloudcredentials.Names())
}

// LookOnlyForAmbientCredential replaces the variables the other-process check
// looks for. The tests look for their own stand-in only: a developer's shell
// that exports AWS_* is an ancestor of every test process and readable to it.
func LookOnlyForAmbientCredential(names ...string) {
	ambientCredentialVariables = names
}

// builtCredentialFileVariables and builtCredentialFilePaths are the file
// check's lists as the package built them, before TestMain narrows them.
var (
	builtCredentialFileVariables = slices.Clone(credentialFileVariables)
	builtCredentialFilePaths     = slices.Clone(credentialFilePaths)
)

// BuiltCredentialFiles exposes those lists to the tests.
func BuiltCredentialFiles() (names, paths []string) {
	return slices.Clone(builtCredentialFileVariables), slices.Clone(builtCredentialFilePaths)
}

// LookOnlyForCredentialFiles replaces the variables and paths the file check
// looks at, so a host's own workload identity does not disable the suite.
func LookOnlyForCredentialFiles(names, paths []string) {
	credentialFileVariables, credentialFilePaths = names, paths
}
