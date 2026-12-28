//go:build linux

package codeblock_test

import (
	"context"
	"os"
	"path/filepath"
	"strconv"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/langwatch/langwatch/pkg/cloudcredentials"
	"github.com/langwatch/langwatch/services/nlpgo/app/engine/blocks/codeblock"
)

// A workload identity in a file (EKS IRSA, Azure workload identity, a Google
// key) is not hidden with the engine's environment: user code runs as the same
// user and can open it, and the public token exchange needs nothing else.

const (
	// roleTokenFileEnv stands for AWS_WEB_IDENTITY_TOKEN_FILE and its kin, as
	// roleSecretEnv stands for AWS_ACCESS_KEY_ID.
	roleTokenFileEnv  = "NLPGO_TEST_ROLE_TOKEN_FILE"
	usualTokenPathEnv = "NLPGO_TEST_USUAL_TOKEN_PATH"
	tokenCanary       = "workload-identity-token-canary-5b9d"
)

// readsFileBlock is user code that returns what it can read at path.
func readsFileBlock(path string) string {
	return "def execute():\n    try:\n        return {'answer': open(" + strconv.Quote(path) + ").read()}\n" +
		"    except OSError as error:\n        return {'answer': 'refused: ' + str(error)}\n"
}

// writeToken writes the canary token with the given mode.
func writeToken(t *testing.T, mode os.FileMode) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), "token")
	require.NoError(t, os.WriteFile(path, []byte(tokenCanary), mode))
	return path
}

// @scenario "a cloud credential file the engine's environment names disables code blocks"
func TestCredentialFile_NamedByTheEngineEnvironmentDisablesCodeBlocks(t *testing.T) {
	runChild(t, "credential-file-named", roleTokenFileEnv+"="+writeToken(t, 0o600))
}

// @scenario "a cloud credential file at the platform's usual path disables code blocks"
func TestCredentialFile_AtTheUsualPathDisablesCodeBlocks(t *testing.T) {
	runChild(t, "credential-file-usual-path", usualTokenPathEnv+"="+writeToken(t, 0o600))
}

// @scenario "a cloud credential file the engine's user cannot read leaves code blocks running"
func TestCredentialFile_UnreadableLeavesCodeBlocksRunning(t *testing.T) {
	if os.Geteuid() == 0 {
		t.Skip("root reads a file of any mode, so it cannot stand in for the engine's user")
	}
	runChild(t, "credential-file-unreadable", roleTokenFileEnv+"="+writeToken(t, 0o000))
}

// @scenario "the credential file check looks for every variable and path the shared list names"
func TestTheCredentialFileCheckLooksForTheSharedList(t *testing.T) {
	names, paths := codeblock.BuiltCredentialFiles()
	assert.Equal(t, cloudcredentials.FileNames(), names)
	assert.Equal(t, cloudcredentials.UsualFiles(), paths)
	assert.Contains(t, names, "AWS_WEB_IDENTITY_TOKEN_FILE")
	assert.Contains(t, names, "AZURE_FEDERATED_TOKEN_FILE")
	assert.Contains(t, names, "GOOGLE_APPLICATION_CREDENTIALS")
	assert.Contains(t, paths, "/var/run/secrets/eks.amazonaws.com/serviceaccount/token")
}

// runCredentialFileCase runs user code that reads path and returns the result.
func runCredentialFileCase(t *testing.T, path string) *codeblock.Result {
	t.Helper()
	exe, err := codeblock.New(codeblock.Options{Python: casePython()})
	require.NoError(t, err)
	res, err := exe.Execute(context.Background(), codeblock.Request{
		Code:            readsFileBlock(path),
		DeclaredOutputs: []string{"answer"},
		Timeout:         30 * time.Second,
	})
	require.NoError(t, err)
	require.NotNil(t, res)
	return res
}

// requireRefusedWithoutToken asserts code blocks are refused naming want and
// that no part of the token reached the result.
func requireRefusedWithoutToken(t *testing.T, res *codeblock.Result, want string) {
	t.Helper()
	require.NotNil(t, res.Error, "user code read the workload identity: %v", res.Outputs["answer"])
	assert.Equal(t, codeblock.RunnerErrorType, res.Error.Type)
	assert.Equal(t, codeblock.DisabledMessage, res.Error.Message)
	assert.Equal(t, want, res.Error.Exposure)
	assert.NotContains(t, res.Error.Exposure, tokenCanary)
	assert.NotContains(t, res.Stderr, tokenCanary)
}

func init() {
	acceptsHide["credential-file-named"] = true
	lambdaCases["credential-file-named"] = func(t *testing.T) {
		t.Helper()
		path := os.Getenv(roleTokenFileEnv)
		res := runCredentialFileCase(t, path)
		requireRefusedWithoutToken(t, res, roleTokenFileEnv+" names "+path+
			", a cloud credential file user code can read; run code blocks on an NLP service without that workload identity")
	}
	acceptsHide["credential-file-usual-path"] = true
	lambdaCases["credential-file-usual-path"] = func(t *testing.T) {
		t.Helper()
		path := os.Getenv(usualTokenPathEnv)
		codeblock.LookOnlyForCredentialFiles([]string{roleTokenFileEnv}, []string{path})
		res := runCredentialFileCase(t, path)
		requireRefusedWithoutToken(t, res, path+
			" is where a platform mounts a workload identity, and user code can read it; run code blocks on an NLP service without that workload identity")
	}
	acceptsHide["credential-file-unreadable"] = true
	lambdaCases["credential-file-unreadable"] = func(t *testing.T) {
		t.Helper()
		res := runCredentialFileCase(t, os.Getenv(roleTokenFileEnv))
		require.Nil(t, res.Error, "an unreadable file exposes nothing: %+v", res.Error)
		assert.Contains(t, res.Outputs["answer"], "refused: ")
	}
}
