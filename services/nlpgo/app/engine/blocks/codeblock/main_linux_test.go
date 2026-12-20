//go:build linux

package codeblock_test

import (
	"os"
	"testing"

	"github.com/stretchr/testify/assert"

	"github.com/langwatch/langwatch/pkg/cloudcredentials"
	"github.com/langwatch/langwatch/services/nlpgo/app/engine/blocks/codeblock"
)

// TestMain points the credential checks at the tests' stand-ins
// in this binary and every child it re-executes, so a machine whose shell
// exports AWS_* runs the suite the same as CI.
func TestMain(m *testing.M) {
	codeblock.LookOnlyForAmbientCredential(roleSecretEnv)
	codeblock.LookOnlyForCredentialFiles([]string{roleTokenFileEnv}, nil)
	os.Exit(m.Run())
}

// @scenario "the web adapter launcher strips every credential the exposure check looks for"
func TestTheOtherProcessCheckLooksForTheListTheLauncherStrips(t *testing.T) {
	assert.Equal(t, cloudcredentials.Names(), codeblock.BuiltAmbientCredentialVariables(),
		"the exposure check must look for exactly the variables the launcher strips")
}
