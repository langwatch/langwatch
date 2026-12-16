package controlplane

import (
	"net/http"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestNewSigner_RequiresSecret(t *testing.T) {
	_, err := NewSigner("", "node-1")
	require.ErrorIs(t, err, ErrEmptySecret)
}

func TestNewSigner_AcceptsNonEmptySecret(t *testing.T) {
	s, err := NewSigner("my-secret", "node-42")
	require.NoError(t, err)
	assert.NotNil(t, s)
}

func TestSign_SetsHeaders(t *testing.T) {
	s, err := NewSigner("my-secret", "node-42")
	require.NoError(t, err)

	req, err := http.NewRequest(http.MethodPost, "http://localhost/api", nil)
	require.NoError(t, err)

	body := []byte(`{"model":"gpt-4"}`)
	s.Sign(req, body)

	assert.NotEmpty(t, req.Header.Get("X-LangWatch-Gateway-Timestamp"), "timestamp header should be set")
	assert.NotEmpty(t, req.Header.Get("X-LangWatch-Gateway-Signature"), "signature header should be set")
	assert.Equal(t, "node-42", req.Header.Get("X-LangWatch-Gateway-Node"), "node ID header should be set")
}

func TestSign_DeterministicMAC(t *testing.T) {
	s, err := NewSigner("deterministic-secret", "node-1")
	require.NoError(t, err)

	body := []byte(`{"model":"gpt-4","messages":[]}`)

	// Sign twice with the same body
	req1, err := http.NewRequest(http.MethodPost, "http://localhost/api", nil)
	require.NoError(t, err)
	s.Sign(req1, body)

	req2, err := http.NewRequest(http.MethodPost, "http://localhost/api", nil)
	require.NoError(t, err)
	s.Sign(req2, body)

	ts1 := req1.Header.Get("X-LangWatch-Gateway-Timestamp")
	ts2 := req2.Header.Get("X-LangWatch-Gateway-Timestamp")
	sig1 := req1.Header.Get("X-LangWatch-Gateway-Signature")
	sig2 := req2.Header.Get("X-LangWatch-Gateway-Signature")

	// If timestamps match (same second), signatures must be identical
	if ts1 == ts2 {
		assert.Equal(t, sig1, sig2, "same timestamp + same body should produce same signature")
	}
	// Regardless, both signatures should be non-empty hex strings
	assert.NotEmpty(t, sig1)
	assert.NotEmpty(t, sig2)
}

// The same vector is checked by packages/process/src/__tests__/gateway-internal-signature.unit.test.ts.
func TestSignatureV2_MatchesTheSharedVector(t *testing.T) {
	got := signatureV2([]byte("vector-secret-0123456789abcdef0123456789"), signedCallV2{
		method: "POST", path: "/api/internal/gateway/codex/refresh", rawQuery: "organization_id=org-1&since=0",
		ts: "1765000000", nonce: "00112233445566778899aabbccddeeff", body: []byte(`{"provider_row_id":"mp_1"}`),
	})
	assert.Equal(t, "09796b17d33ff503690ee984f479afdf986fe266c957e44edd9c5248b21a9173", got)
}

// @scenario "the gateway signs each call with a v2 signature over the query and a fresh nonce"
func TestSign_AddsAV2SignatureOverTheQueryAndAFreshNonce(t *testing.T) {
	s, err := NewSigner("vector-secret-0123456789abcdef0123456789", "node-1")
	require.NoError(t, err)
	sign := func() *http.Request {
		req, err := http.NewRequest(http.MethodGet, "http://localhost/api/internal/gateway/changes?organization_id=org-1&since=0", nil)
		require.NoError(t, err)
		s.Sign(req, nil)
		return req
	}

	first, second := sign(), sign()

	assert.NotEmpty(t, first.Header.Get("X-LangWatch-Gateway-Signature"), "v1 stays for older control planes")
	nonce := first.Header.Get("X-LangWatch-Gateway-Nonce")
	assert.Regexp(t, `^[0-9a-f]{32}$`, nonce)
	assert.NotEqual(t, nonce, second.Header.Get("X-LangWatch-Gateway-Nonce"))
	assert.Equal(t,
		signatureV2([]byte("vector-secret-0123456789abcdef0123456789"), signedCallV2{
			method: http.MethodGet, path: "/api/internal/gateway/changes", rawQuery: "organization_id=org-1&since=0",
			ts: first.Header.Get("X-LangWatch-Gateway-Timestamp"), nonce: nonce,
		}),
		first.Header.Get("X-LangWatch-Gateway-Signature-V2"))
}
