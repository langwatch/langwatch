package domain

import (
	"crypto/ed25519"
	"encoding/base64"
	"errors"
	"net/netip"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func testSigningKey(t *testing.T) (ed25519.PublicKey, ed25519.PrivateKey) {
	t.Helper()
	pub, priv, err := ed25519.GenerateKey(nil)
	require.NoError(t, err)
	return pub, priv
}

func acmeEnvelope(expiresAt time.Time) PrivateEndpointsEnvelope {
	return PrivateEndpointsEnvelope{
		OrganizationID: "org_acme",
		ProjectID:      "acme-prod",
		Bindings: []PrivateEndpoint{{
			Hostname:  "llm.internal.acme.test",
			Addresses: []netip.Addr{netip.MustParseAddr("10.20.1.21"), netip.MustParseAddr("10.20.2.34")},
			Port:      443,
		}},
		ExpiresAt: expiresAt,
	}
}

func TestVerifyPrivateEndpointsHeader(t *testing.T) {
	now := time.Unix(1_800_000_000, 0)
	pub, priv := testSigningKey(t)

	t.Run("a valid envelope verifies", func(t *testing.T) {
		want := acmeEnvelope(now.Add(15 * time.Minute))
		got, err := VerifyPrivateEndpointsHeader(SignPrivateEndpointsHeader(want, priv), []ed25519.PublicKey{pub}, now)
		require.NoError(t, err)
		assert.Equal(t, want, got)
	})

	t.Run("a forged signature is refused", func(t *testing.T) {
		_, other := testSigningKey(t)
		_, err := VerifyPrivateEndpointsHeader(SignPrivateEndpointsHeader(acmeEnvelope(now.Add(time.Minute)), other), []ed25519.PublicKey{pub}, now)
		assert.ErrorIs(t, err, ErrPrivateEndpointsSignature)
	})

	t.Run("an envelope changed after signing is refused", func(t *testing.T) {
		value := SignPrivateEndpointsHeader(acmeEnvelope(now.Add(time.Minute)), priv)
		payload, sig, _ := strings.Cut(value, ".")
		raw, err := base64.RawURLEncoding.DecodeString(payload)
		require.NoError(t, err)
		tampered := base64.RawURLEncoding.EncodeToString([]byte(strings.Replace(string(raw), "10.20.1.21", "10.20.9.99", 1)))
		_, err = VerifyPrivateEndpointsHeader(tampered+"."+sig, []ed25519.PublicKey{pub}, now)
		assert.ErrorIs(t, err, ErrPrivateEndpointsSignature)
	})

	t.Run("an expired envelope is refused", func(t *testing.T) {
		_, err := VerifyPrivateEndpointsHeader(SignPrivateEndpointsHeader(acmeEnvelope(now), priv), []ed25519.PublicKey{pub}, now)
		assert.ErrorIs(t, err, ErrPrivateEndpointsExpired)
	})

	for name, value := range map[string]string{
		"an unsigned binding list": base64.RawURLEncoding.EncodeToString([]byte(acmeBindings)),
		"an empty signature":       "e30.",
		"a padded signature":       "e30.AAAA=",
	} {
		t.Run("refuses "+name, func(t *testing.T) {
			_, err := VerifyPrivateEndpointsHeader(value, []ed25519.PublicKey{pub}, now)
			require.Error(t, err)
			assert.True(t, errors.Is(err, ErrPrivateEndpointsMalformed) || errors.Is(err, ErrPrivateEndpointsSignature))
		})
	}

	t.Run("an error never names an address", func(t *testing.T) {
		_, other := testSigningKey(t)
		for _, value := range []string{
			SignPrivateEndpointsHeader(acmeEnvelope(now.Add(time.Minute)), other),
			SignPrivateEndpointsHeader(acmeEnvelope(now), priv),
		} {
			_, err := VerifyPrivateEndpointsHeader(value, []ed25519.PublicKey{pub}, now)
			require.Error(t, err)
			assert.NotContains(t, err.Error(), "10.20.")
		}
	})
}

func TestParsePrivateEndpointsVerifyKeys(t *testing.T) {
	pub, _ := testSigningKey(t)
	pub2, _ := testSigningKey(t)

	for name, raw := range map[string]string{
		"standard base64": base64.StdEncoding.EncodeToString(pub),
		"base64url":       base64.RawURLEncoding.EncodeToString(pub),
	} {
		t.Run("reads one key in "+name, func(t *testing.T) {
			keys, err := ParsePrivateEndpointsVerifyKeys(" " + raw + " ")
			require.NoError(t, err)
			assert.Equal(t, []ed25519.PublicKey{pub}, keys)
		})
	}

	t.Run("reads a comma-separated list of keys", func(t *testing.T) {
		raw := base64.StdEncoding.EncodeToString(pub) + " , " + base64.RawURLEncoding.EncodeToString(pub2)
		keys, err := ParsePrivateEndpointsVerifyKeys(raw)
		require.NoError(t, err)
		assert.Equal(t, []ed25519.PublicKey{pub, pub2}, keys)
	})

	t.Run("blank means no key", func(t *testing.T) {
		keys, err := ParsePrivateEndpointsVerifyKeys("  ")
		require.NoError(t, err)
		assert.Nil(t, keys)
	})

	t.Run("refuses a value that is not a 32-byte key", func(t *testing.T) {
		_, err := ParsePrivateEndpointsVerifyKeys(base64.StdEncoding.EncodeToString([]byte("short")))
		assert.Error(t, err)
	})

	// One bad entry fails the whole list: an engine started with fewer keys
	// than its operator meant would refuse envelopes later, at request time.
	good := base64.StdEncoding.EncodeToString(pub)
	for name, raw := range map[string]string{
		"a list with a malformed entry": good + ",not-a-key",
		"a list with a short key":       good + "," + base64.StdEncoding.EncodeToString([]byte("short")),
		"a list with an empty entry":    good + ",," + base64.StdEncoding.EncodeToString(pub2),
		"a list with a trailing comma":  good + ",",
		"a list of nothing but commas":  " , ",
	} {
		t.Run("refuses "+name, func(t *testing.T) {
			keys, err := ParsePrivateEndpointsVerifyKeys(raw)
			require.Error(t, err)
			assert.Nil(t, keys)
			assert.NotContains(t, err.Error(), good, "an error does not echo the configured value")
		})
	}
}

// Rotation: add the new verify key next to the old, switch the app's
// signing key, then drop the old verify key.
// @scenario "nlpgo accepts an envelope any listed verify key signs, so the key can rotate"
func TestVerifyPrivateEndpointsHeader_KeyRotation(t *testing.T) {
	now := time.Unix(1_800_000_000, 0)
	key1, priv1 := testSigningKey(t)
	key2, priv2 := testSigningKey(t)
	want := acmeEnvelope(now.Add(15 * time.Minute))

	t.Run("an envelope signed by the new key verifies while both keys are trusted", func(t *testing.T) {
		got, err := VerifyPrivateEndpointsHeader(SignPrivateEndpointsHeader(want, priv2), []ed25519.PublicKey{key1, key2}, now)
		require.NoError(t, err)
		assert.Equal(t, want, got)
	})

	t.Run("an envelope signed by the old key verifies while both keys are trusted", func(t *testing.T) {
		got, err := VerifyPrivateEndpointsHeader(SignPrivateEndpointsHeader(want, priv1), []ed25519.PublicKey{key1, key2}, now)
		require.NoError(t, err)
		assert.Equal(t, want, got)
	})

	t.Run("an envelope signed by a key not listed is refused", func(t *testing.T) {
		_, err := VerifyPrivateEndpointsHeader(SignPrivateEndpointsHeader(want, priv2), []ed25519.PublicKey{key1}, now)
		assert.ErrorIs(t, err, ErrPrivateEndpointsSignature)
	})

	t.Run("no key at all refuses every envelope", func(t *testing.T) {
		_, err := VerifyPrivateEndpointsHeader(SignPrivateEndpointsHeader(want, priv1), nil, now)
		assert.ErrorIs(t, err, ErrPrivateEndpointsSignature)
	})
}

// No LangWatch signer issues an envelope for longer than an hour (scenario
// runs); five minutes more absorbs clock skew between the app and nlpgo.
// @scenario "nlpgo refuses an envelope that expires more than one hour and five minutes ahead"
func TestVerifyPrivateEndpointsHeader_ExpiryUpperBound(t *testing.T) {
	now := time.Unix(1_800_000_000, 0)
	pub, priv := testSigningKey(t)
	keys := []ed25519.PublicKey{pub}

	t.Run("an envelope expiring an hour and five minutes ahead verifies", func(t *testing.T) {
		_, err := VerifyPrivateEndpointsHeader(SignPrivateEndpointsHeader(acmeEnvelope(now.Add(time.Hour+5*time.Minute)), priv), keys, now)
		require.NoError(t, err)
	})

	t.Run("an envelope expiring any later is refused", func(t *testing.T) {
		_, err := VerifyPrivateEndpointsHeader(SignPrivateEndpointsHeader(acmeEnvelope(now.Add(time.Hour+5*time.Minute+time.Second)), priv), keys, now)
		require.ErrorIs(t, err, ErrPrivateEndpointsLifetime)
		assert.NotContains(t, err.Error(), "10.20.")
	})

	t.Run("an envelope expiring years ahead is refused", func(t *testing.T) {
		_, err := VerifyPrivateEndpointsHeader(SignPrivateEndpointsHeader(acmeEnvelope(now.AddDate(10, 0, 0)), priv), keys, now)
		assert.ErrorIs(t, err, ErrPrivateEndpointsLifetime)
	})
}

// The vector the TS signer is held to as well
// (modules/model-provider/contract/src/__tests__/private-model-endpoint.wire.unit.test.ts):
// seed 0x01..0x20, acme-prod, expiring at 1800000900. The key is derived from that
// seed at run time, so the source carries no key material.
const (
	sharedVectorHeader = "eyJ2IjoxLCJvcmdhbml6YXRpb25JZCI6Im9yZ19hY21lIiwicHJvamVjdElkIjoiYWNtZS1wcm9kIiwiYmluZGluZ3MiOlt7Imhvc3RuYW1lIjoibGxtLmludGVybmFsLmFjbWUudGVzdCIsImFkZHJlc3NlcyI6WyIxMC4yMC4xLjIxIiwiMTAuMjAuMi4zNCJdLCJwb3J0Ijo0NDN9XSwiZXhwaXJlc0F0IjoxODAwMDAwOTAwfQ.oyQyB4gk0jXh3oyefY_wDJ4rK1h1zu6ZKDwOTXbtNi3KFSIRCAJpo5WqzvoY79_eppAlLxm4e1dD7iaGwKB4CQ"
)

func TestVerifyPrivateEndpointsHeader_SharedVector(t *testing.T) {
	seed := make([]byte, ed25519.SeedSize)
	for i := range seed {
		seed[i] = byte(i + 1)
	}
	pub, ok := ed25519.NewKeyFromSeed(seed).Public().(ed25519.PublicKey)
	require.True(t, ok)
	keys, err := ParsePrivateEndpointsVerifyKeys(base64.StdEncoding.EncodeToString(pub))
	require.NoError(t, err)
	env, err := VerifyPrivateEndpointsHeader(sharedVectorHeader, keys, time.Unix(1_800_000_000, 0))
	require.NoError(t, err)
	assert.Equal(t, acmeEnvelope(time.Unix(1_800_000_900, 0)), env)
}
