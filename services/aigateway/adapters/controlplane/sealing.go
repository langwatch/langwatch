package controlplane

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/ecdh"
	"crypto/hkdf"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
)

// The lwgs1 envelope the control plane seals secret-bearing answers in
// (modules/gateway/process/src/rules/gateway-internal-sealing.rules.ts,
// ADR-224 decision 7): an ephemeral X25519 agreement with this gateway's
// key, HKDF-SHA256 and AES-256-GCM, bound to the key id and the record.
const (
	sealedVersion   = "lwgs1"
	sealedHKDFInfo  = "langwatch-gateway-config-v1"
	sealingKeysHdr  = "X-LangWatch-Gateway-Sealing-Keys"
	x25519KeyLength = 32
)

// SealingKeys are the X25519 private keys this gateway opens sealed answers
// with: the current one and, while it rotates, the previous one.
type SealingKeys struct {
	keys []sealingKey
}

type sealingKey struct {
	id      string
	private *ecdh.PrivateKey
}

// ParseSealingKeys reads LW_GATEWAY_CONFIG_SEALING_PRIVATE_KEY and its
// _PREVIOUS twin, each the base64 of a raw 32-byte X25519 private key.
// Both empty answers nil: a gateway with no key offers none and reads the
// plain answers an older control plane, or one with no public key, sends.
func ParseSealingKeys(current, previous string) (*SealingKeys, error) {
	current, previous = strings.TrimSpace(current), strings.TrimSpace(previous)
	if current == "" && previous == "" {
		return nil, nil
	}
	if current == "" {
		return nil, errors.New("LW_GATEWAY_CONFIG_SEALING_PRIVATE_KEY_PREVIOUS is set without LW_GATEWAY_CONFIG_SEALING_PRIVATE_KEY")
	}
	key, err := parseSealingKey("LW_GATEWAY_CONFIG_SEALING_PRIVATE_KEY", current)
	if err != nil {
		return nil, err
	}
	out := &SealingKeys{keys: []sealingKey{key}}
	if previous != "" {
		prev, err := parseSealingKey("LW_GATEWAY_CONFIG_SEALING_PRIVATE_KEY_PREVIOUS", previous)
		if err != nil {
			return nil, err
		}
		out.keys = append(out.keys, prev)
	}
	return out, nil
}

func parseSealingKey(env, value string) (sealingKey, error) {
	raw, err := base64.StdEncoding.DecodeString(value)
	if err != nil || len(raw) != x25519KeyLength {
		return sealingKey{}, fmt.Errorf("%s must be the base64 of a 32-byte X25519 private key", env)
	}
	priv, err := ecdh.X25519().NewPrivateKey(raw)
	if err != nil {
		return sealingKey{}, fmt.Errorf("%s: %w", env, err)
	}
	return sealingKey{id: sealingKeyID(priv.PublicKey()), private: priv}, nil
}

// sealingKeyID is the first 8 bytes of sha256(public key), hex: the control
// plane derives the same id from the public key it holds.
func sealingKeyID(pub *ecdh.PublicKey) string {
	sum := sha256.Sum256(pub.Bytes())
	return hex.EncodeToString(sum[:8])
}

// IDs lists the key ids this gateway offers, current first.
func (k *SealingKeys) IDs() []string {
	if k == nil {
		return nil
	}
	ids := make([]string, 0, len(k.keys))
	for _, key := range k.keys {
		ids = append(ids, key.id)
	}
	return ids
}

// sealedEnvelope is one lwgs1 envelope, split and decoded.
type sealedEnvelope struct {
	kid    string
	eph    *ecdh.PublicKey
	nonce  []byte
	sealed []byte
}

func parseEnvelope(envelope string) (sealedEnvelope, error) {
	parts := strings.Split(envelope, ".")
	if len(parts) != 5 || parts[0] != sealedVersion {
		return sealedEnvelope{}, errors.New("sealed answer is not an lwgs1 envelope")
	}
	enc := base64.RawURLEncoding
	ephRaw, errEph := enc.DecodeString(parts[2])
	nonce, errNonce := enc.DecodeString(parts[3])
	sealed, errSealed := enc.DecodeString(parts[4])
	if err := errors.Join(errEph, errNonce, errSealed); err != nil {
		return sealedEnvelope{}, fmt.Errorf("sealed answer encoding: %w", err)
	}
	eph, err := ecdh.X25519().NewPublicKey(ephRaw)
	if err != nil {
		return sealedEnvelope{}, fmt.Errorf("sealed answer ephemeral key: %w", err)
	}
	return sealedEnvelope{kid: parts[1], eph: eph, nonce: nonce, sealed: sealed}, nil
}

// find returns the private key with this id, or nil.
func (k *SealingKeys) find(kid string) *ecdh.PrivateKey {
	if k == nil {
		return nil
	}
	for _, candidate := range k.keys {
		if candidate.id == kid {
			return candidate.private
		}
	}
	return nil
}

// Open decrypts an lwgs1 envelope bound to boundTo (the virtual key id or
// the provider row id the answer is for).
func (k *SealingKeys) Open(envelope, boundTo string) ([]byte, error) {
	env, err := parseEnvelope(envelope)
	if err != nil {
		return nil, err
	}
	key := k.find(env.kid)
	if key == nil {
		return nil, fmt.Errorf("sealed answer names key %s, which this gateway does not hold", env.kid)
	}
	gcm, err := envelopeCipher(key, env.eph)
	if err != nil {
		return nil, err
	}
	if len(env.nonce) != gcm.NonceSize() {
		return nil, errors.New("sealed answer nonce has the wrong length")
	}
	plain, err := gcm.Open(nil, env.nonce, env.sealed, []byte(sealedVersion+"\n"+env.kid+"\n"+boundTo))
	if err != nil {
		return nil, errors.New("sealed answer does not open for this key and record")
	}
	return plain, nil
}

// envelopeCipher derives the AES-256-GCM key from the X25519 agreement.
func envelopeCipher(key *ecdh.PrivateKey, eph *ecdh.PublicKey) (cipher.AEAD, error) {
	shared, err := key.ECDH(eph)
	if err != nil {
		return nil, fmt.Errorf("sealed answer agreement: %w", err)
	}
	salt := append(append([]byte{}, eph.Bytes()...), key.PublicKey().Bytes()...)
	aesKey, err := hkdf.Key(sha256.New, shared, salt, sealedHKDFInfo, 32)
	if err != nil {
		return nil, err
	}
	block, err := aes.NewCipher(aesKey)
	if err != nil {
		return nil, err
	}
	return cipher.NewGCM(block)
}

// unsealAnswer returns the body to decode: a plain answer as it came, or the
// opened content of a {"sealed": "..."} answer. A sealed answer that cannot
// be opened is an error, never a plain one.
func (k *SealingKeys) unsealAnswer(body []byte, boundTo string) ([]byte, error) {
	var probe struct {
		Sealed *string `json:"sealed"`
	}
	if err := json.Unmarshal(body, &probe); err != nil || probe.Sealed == nil {
		return body, nil //nolint:nilerr // not a sealed answer: the caller's own decode reports a bad body
	}
	return k.Open(*probe.Sealed, boundTo)
}
