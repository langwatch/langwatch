package domain

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestIsValidConversationID(t *testing.T) {
	cases := []struct {
		in   string
		want bool
	}{
		{"abc", true},
		{"conv-1", true},
		{"conv_1", true},
		{"A1B2c3", true},
		{strings.Repeat("a", 128), true},

		{"", false},
		{strings.Repeat("a", 129), false},
		{"../etc", false},
		{"a/b", false},
		{"a b", false},
		{"a.b", false},
		{"a;b", false},
		{"a\nb", false},
	}
	for _, c := range cases {
		if got := IsValidConversationID(c.in); got != c.want {
			t.Errorf("IsValidConversationID(%q) = %v, want %v", c.in, got, c.want)
		}
	}
}

func TestSignatureOf_DetectsModelAndCapabilityChanges(t *testing.T) {
	sigBase := SignatureOf("project-1", "user-1", "openai/gpt-5-mini", nil, nil, nil, "")

	// Same inputs → same signature.
	if SignatureOf("project-1", "user-1", "openai/gpt-5-mini", nil, nil, nil, "") != sigBase {
		t.Errorf("identical inputs should produce identical signatures")
	}
	// Model swap → different signature (worker must be recycled so the new model
	// is honored).
	if SignatureOf("project-1", "user-1", "anthropic/claude-opus", nil, nil, nil, "") == sigBase {
		t.Errorf("model change must alter the signature")
	}
	// A capability becoming active → different signature (else a worker keeps a
	// stale capability's secret across a turn that no longer grants it). Capability
	// presence (not the secret, not a display label like GitHub login) is what folds
	// in — that mapping lives in each capability's SignatureKey, tested there.
	if SignatureOf("project-1", "user-1", "openai/gpt-5-mini", nil, []string{"github"}, nil, "") == sigBase {
		t.Errorf("adding an active capability must alter the signature")
	}
	// The capability fingerprint is canonical — key order is irrelevant.
	if SignatureOf("project-1", "user-1", "m", nil, []string{"a", "b"}, nil, "") != SignatureOf("project-1", "user-1", "m", nil, []string{"b", "a"}, nil, "") {
		t.Errorf("capability key order must not affect the signature")
	}
}

// Flag-gating a skill off (or on) must recycle the worker so the model is never
// offered a skill the caller may no longer use; the fingerprint is
// order-independent so a mere reorder does not needlessly kill the worker.
func TestSignatureOf_DisabledSkillIdsRecycleWorker(t *testing.T) {
	base := SignatureOf("project-1", "user-1", "m", nil, nil, nil, "")

	// Gating a skill off changes the signature so the worker re-warms without it.
	if SignatureOf("project-1", "user-1", "m", nil, nil, []string{"playground-widgets"}, "") == base {
		t.Errorf("disabling a skill must alter the signature")
	}

	// Different disabled sets → different signatures.
	if SignatureOf("project-1", "user-1", "m", nil, nil, []string{"a"}, "") == SignatureOf("project-1", "user-1", "m", nil, nil, []string{"b"}, "") {
		t.Errorf("different disabled skill sets must produce different signatures")
	}

	// The fingerprint is canonical — key order is irrelevant.
	if SignatureOf("project-1", "user-1", "m", nil, nil, []string{"a", "b"}, "") != SignatureOf("project-1", "user-1", "m", nil, nil, []string{"b", "a"}, "") {
		t.Errorf("disabled skill id order must not affect the signature")
	}
}

// @scenario "A worker booted on a replaced Langy key is not reused"
func TestSignature_VirtualKeyChangeRecyclesWorker(t *testing.T) {
	base := SignatureOf("project-1", "user-1", "m", nil, nil, nil, "")
	old := base.WithLLMVirtualKeyHash(LLMVirtualKeyHash("vk-revoked"))

	if base.WithLLMVirtualKeyHash(LLMVirtualKeyHash("vk-revoked")) != old {
		t.Errorf("the same virtual key must produce the same signature")
	}
	if base.WithLLMVirtualKeyHash(LLMVirtualKeyHash("vk-fresh")) == old {
		t.Errorf("a replaced virtual key must alter the signature")
	}
	if strings.Contains(old.LLMVirtualKeyHash, "vk-revoked") {
		t.Errorf("the signature must carry a hash, never the key")
	}
}

// The control plane computes the same digest for the probe
// (langy-turn-shared.service.ts); this pins the vector both sides assert.
func TestLLMVirtualKeyHash_IsSHA256Hex(t *testing.T) {
	const want = "8c8a08e2f3ac24b0cc61fd46af7f938184f0f3de3b83a60cbcdfefcd052951b3"
	if got := LLMVirtualKeyHash("vk-stored"); got != want {
		t.Errorf("LLMVirtualKeyHash(%q) = %q, want %q", "vk-stored", got, want)
	}
	if got := LLMVirtualKeyHash(""); got != "" {
		t.Errorf("an absent key must hash to empty, got %q", got)
	}
}

func TestSignatureOf_BindsWorkerToProjectAndActor(t *testing.T) {
	base := SignatureOf("project-1", "user-a", "model", nil, nil, nil, "")
	if SignatureOf("project-2", "user-a", "model", nil, nil, nil, "") == base {
		t.Fatal("a worker must never be reusable by another project")
	}
	if SignatureOf("project-1", "user-b", "model", nil, nil, nil, "") == base {
		t.Fatal("a worker must never be reusable by another actor")
	}
}

// A per-project egress allow-list change (ADR-076) must recycle the worker so a
// live worker never runs a stale egress policy; a semantically-equal list must
// NOT, or a benign re-save would needlessly kill the conversation's worker.
func TestSignatureOf_EgressAllowlistChangeRecyclesWorker(t *testing.T) {
	a := SignatureOf("project-1", "user-1", "", []string{"a.example.com"}, nil, nil, "")
	b := SignatureOf("project-1", "user-1", "", []string{"b.example.com"}, nil, nil, "")
	if a == b {
		t.Fatalf("changing the allow-list must change the signature (a=%+v b=%+v)", a, b)
	}

	// Reordering / case / trailing dot are the SAME policy — must NOT recycle.
	x := SignatureOf("project-1", "user-1", "", []string{"a.example.com", "B.example.com"}, nil, nil, "")
	y := SignatureOf("project-1", "user-1", "", []string{"b.example.com.", "a.example.com"}, nil, nil, "")
	if x != y {
		t.Fatalf("semantically-equal lists must share a signature (x=%+v y=%+v)", x, y)
	}

	// Setting a list where there was none is a change.
	none := SignatureOf("project-1", "user-1", "", nil, nil, nil, "")
	some := SignatureOf("project-1", "user-1", "", []string{"a.example.com"}, nil, nil, "")
	if none == some {
		t.Fatalf("adding an allow-list must change the signature")
	}
}

// A drifted/hostile envelope must not fold junk (a URL, an authority with a
// port/path/userinfo, or a "../../" traversal) into the egress fingerprint — it
// is dropped, so the signature is computed as if the junk were absent.
func TestSignatureOf_EgressAllowlistDropsMalformedEntries(t *testing.T) {
	none := SignatureOf("project-1", "user-1", "", nil, nil, nil, "")

	// A list of only junk fingerprints identically to no list at all.
	junkOnly := SignatureOf("project-1", "user-1", "", []string{
		"../../etc/passwd",
		"https://evil.example.com/steal",
		"evil.example.com/steal",
		"evil.example.com:443",
		"user@evil.example.com",
		"has space.example",
		"under_score.example",
		"..",
	}, nil, nil, "")
	if junkOnly != none {
		t.Fatalf("malformed-only allow-list must fingerprint as unset (got %+v want %+v)", junkOnly, none)
	}

	// A junk entry beside a valid one contributes nothing — same fingerprint as
	// the valid one alone.
	withJunk := SignatureOf("project-1", "user-1", "", []string{"../../etc", "registry.npmjs.org"}, nil, nil, "")
	clean := SignatureOf("project-1", "user-1", "", []string{"registry.npmjs.org"}, nil, nil, "")
	if withJunk != clean {
		t.Fatalf("a dropped junk entry must not change the fingerprint (got %+v want %+v)", withJunk, clean)
	}

	// A legitimate wildcard pattern survives validation.
	wild := SignatureOf("project-1", "user-1", "", []string{"*.internal.acme.com"}, nil, nil, "")
	if wild == none {
		t.Fatalf("a valid wildcard pattern must be kept in the fingerprint")
	}
}

// The ADR-061 mirror tier rides the signature (the EgressAllowlist precedent): a
// tier change must recycle the worker so the relay re-registers with the new
// tier, while the empty envelope and an explicit "skip" — which mean the same
// thing, no mirror — must share a signature so a version skew never needlessly
// recycles a live worker.
func TestSignatureOf_MirrorTierChangeRecyclesWorker(t *testing.T) {
	content := SignatureOf("project-1", "user-1", "m", nil, nil, nil, "content")
	structural := SignatureOf("project-1", "user-1", "m", nil, nil, nil, "structural")
	skip := SignatureOf("project-1", "user-1", "m", nil, nil, nil, "skip")

	if content == structural || content == skip || structural == skip {
		t.Fatalf("each mirror tier must produce a distinct signature (content=%+v structural=%+v skip=%+v)",
			content, structural, skip)
	}

	// Empty (no tier sent) and explicit "skip" both mean "no mirror" — same
	// signature, so an old control plane that sends nothing does not recycle a
	// worker a new one would have marked skip.
	empty := SignatureOf("project-1", "user-1", "m", nil, nil, nil, "")
	if empty != skip {
		t.Fatalf("an empty tier must fingerprint as skip (empty=%+v skip=%+v)", empty, skip)
	}

	// An unrecognized tier is fail-safe: it normalises to skip, never to a
	// content-bearing tier.
	garbage := SignatureOf("project-1", "user-1", "m", nil, nil, nil, "wide-open")
	if garbage != skip {
		t.Fatalf("an unrecognized tier must fingerprint as skip (garbage=%+v skip=%+v)", garbage, skip)
	}
}

// The dispatch body's credentials decode the key role the control plane sends,
// so the worker signature sees it for every role.
func TestCredentials_DecodeTheKeyRoleOfTheDispatchBody(t *testing.T) {
	for _, role := range []string{"person", "read_only", "team"} {
		var creds Credentials
		if err := json.Unmarshal([]byte(`{"langwatchKeyRole":"`+role+`"}`), &creds); err != nil {
			t.Fatalf("decode %s: %v", role, err)
		}
		if creds.LangwatchKeyRole != role {
			t.Fatalf("LangwatchKeyRole = %q, want %q", creds.LangwatchKeyRole, role)
		}
	}
}
