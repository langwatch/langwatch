// Spec: specs/ai-gateway/control-plane-sealing.feature (ADR-224 decision 7).
package controlplane

import (
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/ecdh"
	"crypto/hkdf"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/langwatch/langwatch/services/aigateway/domain"
)

// sealedFixture is written by the control plane's own sealer
// (modules/gateway/process/src/services/__tests__/support/write-sealed-fixture.ts),
// so opening it proves the two languages agree on the envelope.
type sealedFixture struct {
	PrivateKey string          `json:"private_key"`
	VKID       string          `json:"vk_id"`
	Envelope   string          `json:"envelope"`
	Plain      json.RawMessage `json:"plain"`
}

func readSealedFixture(t *testing.T) sealedFixture {
	t.Helper()
	raw, err := os.ReadFile("testdata/sealed_config_answer.json")
	require.NoError(t, err)
	var f sealedFixture
	require.NoError(t, json.Unmarshal(raw, &f))
	return f
}

type testKey struct {
	private string
	public  *ecdh.PublicKey
}

func newTestKey(t *testing.T) testKey {
	t.Helper()
	k, err := ecdh.X25519().GenerateKey(rand.Reader)
	require.NoError(t, err)
	return testKey{private: base64.StdEncoding.EncodeToString(k.Bytes()), public: k.PublicKey()}
}

func testKeyID(pub *ecdh.PublicKey) string {
	sum := sha256.Sum256(pub.Bytes())
	return hex.EncodeToString(sum[:8])
}

// sealForTest mirrors the control plane's sealer, for cases the fixture cannot vary.
func sealForTest(t *testing.T, pub *ecdh.PublicKey, boundTo string, plain []byte) string {
	t.Helper()
	eph, err := ecdh.X25519().GenerateKey(rand.Reader)
	require.NoError(t, err)
	shared, err := eph.ECDH(pub)
	require.NoError(t, err)
	salt := append(append([]byte{}, eph.PublicKey().Bytes()...), pub.Bytes()...)
	key, err := hkdf.Key(sha256.New, shared, salt, "langwatch-gateway-config-v1", 32)
	require.NoError(t, err)
	block, err := aes.NewCipher(key)
	require.NoError(t, err)
	gcm, err := cipher.NewGCM(block)
	require.NoError(t, err)
	nonce := make([]byte, gcm.NonceSize())
	_, err = rand.Read(nonce)
	require.NoError(t, err)
	kid := testKeyID(pub)
	sealed := gcm.Seal(nil, nonce, plain, []byte("lwgs1\n"+kid+"\n"+boundTo))
	enc := base64.RawURLEncoding
	return strings.Join([]string{"lwgs1", kid, enc.EncodeToString(eph.PublicKey().Bytes()), enc.EncodeToString(nonce), enc.EncodeToString(sealed)}, ".")
}

func sealedConfigServer(t *testing.T, body string, keys *SealingKeys, offered *string) *Client {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if offered != nil {
			*offered = r.Header.Get("X-LangWatch-Gateway-Sealing-Keys")
		}
		w.Header().Set("ETag", "4.abc")
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(body))
	}))
	t.Cleanup(srv.Close)
	return NewClient(ClientOptions{
		BaseURL:     srv.URL,
		Sign:        func(_ *http.Request, _ []byte) {},
		HTTPClient:  srv.Client(),
		SealingKeys: keys,
	})
}

func sealedBody(envelope string) string {
	b, _ := json.Marshal(map[string]string{"sealed": envelope})
	return string(b)
}

// @scenario "the gateway opens a config answer sealed by the control plane"
func TestFetchConfig_OpensAnAnswerSealedByTheControlPlane(t *testing.T) {
	f := readSealedFixture(t)
	keys, err := ParseSealingKeys(f.PrivateKey, "")
	require.NoError(t, err)

	sealed, err := sealedConfigServer(t, sealedBody(f.Envelope), keys, nil).FetchConfig(context.Background(), f.VKID, "")
	require.NoError(t, err)
	plain, err := sealedConfigServer(t, string(f.Plain), nil, nil).FetchConfig(context.Background(), f.VKID, "")
	require.NoError(t, err)

	require.NotEmpty(t, plain.Config.Credentials)
	assert.Equal(t, plain.Config, sealed.Config)
	assert.Equal(t, "4.abc", sealed.ETag)
}

// @scenario "the gateway opens an answer sealed to its previous key"
func TestFetchConfig_OpensAnAnswerSealedToThePreviousKey(t *testing.T) {
	current, previous := newTestKey(t), newTestKey(t)
	keys, err := ParseSealingKeys(current.private, previous.private)
	require.NoError(t, err)
	envelope := sealForTest(t, previous.public, "vk_1", []byte(`{"models_allowed":["openai/gpt-5-mini"]}`))

	res, err := sealedConfigServer(t, sealedBody(envelope), keys, nil).FetchConfig(context.Background(), "vk_1", "")

	require.NoError(t, err)
	assert.Equal(t, []string{"openai/gpt-5-mini"}, res.Config.AllowedModels)
}

// @scenario "the gateway refuses a sealed answer bound to another virtual key"
func TestFetchConfig_RefusesAnAnswerSealedForAnotherKey(t *testing.T) {
	k := newTestKey(t)
	keys, err := ParseSealingKeys(k.private, "")
	require.NoError(t, err)
	envelope := sealForTest(t, k.public, "vk_other", []byte(`{"models_allowed":["openai/gpt-5-mini"]}`))

	res, err := sealedConfigServer(t, sealedBody(envelope), keys, nil).FetchConfig(context.Background(), "vk_1", "")

	require.Error(t, err)
	assert.Empty(t, res.Config.AllowedModels)
}

// @scenario "the gateway refuses a sealed answer it holds no key for"
func TestFetchConfig_RefusesAnAnswerSealedToAKeyItDoesNotHold(t *testing.T) {
	held, unheld := newTestKey(t), newTestKey(t)
	envelope := sealForTest(t, unheld.public, "vk_1", []byte(`{"models_allowed":["openai/gpt-5-mini"]}`))
	keys, err := ParseSealingKeys(held.private, "")
	require.NoError(t, err)

	for name, k := range map[string]*SealingKeys{"another key": keys, "no key at all": nil} {
		t.Run(name, func(t *testing.T) {
			res, err := sealedConfigServer(t, sealedBody(envelope), k, nil).FetchConfig(context.Background(), "vk_1", "")
			require.Error(t, err)
			assert.Empty(t, res.Config.AllowedModels)
		})
	}
}

// @scenario "the gateway still reads a plain config answer from an older control plane"
func TestFetchConfig_ReadsAPlainAnswerWhileHoldingAKey(t *testing.T) {
	k := newTestKey(t)
	keys, err := ParseSealingKeys(k.private, "")
	require.NoError(t, err)

	res, err := sealedConfigServer(t, `{"models_allowed":["openai/gpt-5-mini"]}`, keys, nil).FetchConfig(context.Background(), "vk_1", "")

	require.NoError(t, err)
	assert.Equal(t, []string{"openai/gpt-5-mini"}, res.Config.AllowedModels)
}

// @scenario "the gateway offers the ids of the sealing keys it holds"
func TestClient_OffersTheSealingKeyIDsItHolds(t *testing.T) {
	current, previous := newTestKey(t), newTestKey(t)
	keys, err := ParseSealingKeys(current.private, previous.private)
	require.NoError(t, err)
	var offered string

	_, err = sealedConfigServer(t, `{}`, keys, &offered).FetchConfig(context.Background(), "vk_1", "")

	require.NoError(t, err)
	assert.Equal(t, testKeyID(current.public)+","+testKeyID(previous.public), offered)
	assert.Equal(t, []string{testKeyID(current.public), testKeyID(previous.public)}, keys.IDs())
}

// @scenario "the gateway opens a sealed Codex refresh answer"
func TestRefreshCodexToken_OpensASealedAnswer(t *testing.T) {
	k := newTestKey(t)
	keys, err := ParseSealingKeys(k.private, "")
	require.NoError(t, err)
	envelope := sealForTest(t, k.public, "mp_codex", []byte(`{"access_token":"codex-access-token","account_id":"acct-1"}`))
	cp := sealedConfigServer(t, sealedBody(envelope), keys, nil)

	token, account, err := cp.RefreshCodexToken(context.Background(), "mp_codex")

	require.NoError(t, err)
	assert.Equal(t, "codex-access-token", token)
	assert.Equal(t, "acct-1", account)
}

// @scenario "a strict control plane refuses a Codex refresh ask that offers no matching key"
func TestRefreshCodexToken_ASealingRefusalIsNotADeadSession(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusForbidden)
		_, _ = w.Write([]byte(`{"error":{"type":"forbidden","code":"sealing_required","message":"offer a sealing key"}}`))
	}))
	t.Cleanup(srv.Close)
	cp := NewClient(ClientOptions{BaseURL: srv.URL, Sign: func(_ *http.Request, _ []byte) {}, HTTPClient: srv.Client()})

	_, _, err := cp.RefreshCodexToken(context.Background(), "mp_codex")

	require.Error(t, err)
	assert.NotErrorIs(t, err, domain.ErrCodexSessionDead)
}

func TestParseSealingKeys_RefusesAMalformedKey(t *testing.T) {
	for _, bad := range []string{"not-base64!", base64.StdEncoding.EncodeToString([]byte("short"))} {
		_, err := ParseSealingKeys(bad, "")
		require.Error(t, err)
		_, err = ParseSealingKeys(newTestKey(t).private, bad)
		require.Error(t, err)
	}
	keys, err := ParseSealingKeys("", "")
	require.NoError(t, err)
	assert.Nil(t, keys)
}
