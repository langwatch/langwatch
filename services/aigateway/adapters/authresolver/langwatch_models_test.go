package authresolver

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/stretchr/testify/require"

	"github.com/langwatch/langwatch/pkg/herr"
	"github.com/langwatch/langwatch/services/aigateway/domain"
)

// A LangWatch key's signed token lives 60 seconds (the JWT exp only), so the
// cache must renew it in time without asking on every hit.
func langWatchKeyBundle(exp time.Time) *domain.Bundle {
	b := orgBundle("lwm_proj_a", exp)
	b.LangWatchModelsOnly = true
	return b
}

func (r *hookResolver) callCount() int {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.calls
}

// @scenario "A key that stays in use keeps working past the first minute"
func TestLangWatchKey_StaysServedPastTheFirstMinuteWithoutAskingOnEveryHit(t *testing.T) {
	res := &hookResolver{bundle: langWatchKeyBundle(time.Now().Add(60 * time.Second))}
	svc, _ := newService(t, Options{Resolver: res, ConfigFetcher: res})
	key := domain.PresentedKey{Token: "sk-lw-in-use"}

	for i := range 3 {
		if _, err := svc.Resolve(context.Background(), key); err != nil {
			t.Fatalf("call %d inside the first minute: %v", i+1, err)
		}
	}
	time.Sleep(50 * time.Millisecond)
	if got := res.callCount(); got != 1 {
		t.Fatalf("calls early in a 60 s token's life are served from cache, got %d resolves", got)
	}

	// The minute passes: the cached token is past its exp.
	e, ok := svc.l1.Peek(hashKey(key))
	if !ok {
		t.Fatal("the key is cached after its first call")
	}
	e.mu.Lock()
	e.softExpiresAt = time.Now().Add(-time.Second)
	e.mu.Unlock()
	res.mu.Lock()
	res.bundle = langWatchKeyBundle(time.Now().Add(60 * time.Second))
	res.mu.Unlock()

	if _, err := svc.Resolve(context.Background(), key); err != nil {
		t.Fatalf("a call after the first minute is answered, got %v", err)
	}
	if got := res.callCount(); got != 2 {
		t.Fatalf("the call after the minute re-resolves the key once, got %d resolves", got)
	}
}

// @scenario "Taking models:call away stops the key within a minute"
func TestLangWatchKey_PermissionWithdrawnIsRefusedOnTheNextResolve(t *testing.T) {
	res := &hookResolver{}
	svc, _ := newService(t, Options{Resolver: res, ConfigFetcher: res})
	key := domain.PresentedKey{Token: "sk-lw-withdrawn"}
	seedL1(svc, hashKey(key), langWatchKeyBundle(time.Now().Add(-time.Second)), "")
	res.err = herr.New(context.Background(), domain.ErrPermissionDenied, nil)

	for i := range 2 {
		_, err := svc.Resolve(context.Background(), key)
		if !errors.Is(err, domain.ErrPermissionDenied) {
			t.Fatalf("call %d: a key past its 60 s token whose models:call was withdrawn is refused, got %v", i+1, err)
		}
	}
}

// Lane B heals a revoked or disabled managed model key by re-activating it and
// emitting VK_ENABLED; the LangWatch key that resolves to it serves again.
//
// supports: "A revoked managed model key heals while the LangWatch key is valid"
func TestLangWatchKey_ManagedKeyHealsAfterItsRevocationEvent(t *testing.T) {
	for _, kind := range []string{ChangeKindVirtualKeyRevoked, ChangeKindVirtualKeyDisabled} {
		t.Run(kind, func(t *testing.T) {
			res := &hookResolver{bundle: langWatchKeyBundle(time.Now().Add(60 * time.Second))}
			svc, _ := newService(t, Options{Resolver: res, ConfigFetcher: res})
			key := domain.PresentedKey{Token: "sk-lw-heals"}
			if _, err := svc.Resolve(context.Background(), key); err != nil {
				t.Fatalf("the LangWatch key serves before the revocation: %v", err)
			}

			svc.applyChange("org_1", CacheChange{Kind: kind, VirtualKeyID: "lwm_proj_a"})
			if _, err := svc.Resolve(context.Background(), key); err == nil {
				t.Fatal("the managed key's revocation event refuses the LangWatch key")
			}

			svc.applyChange("org_1", CacheChange{Kind: ChangeKindVirtualKeyEnabled, VirtualKeyID: "lwm_proj_a"})
			res.mu.Lock()
			res.bundle, res.err = langWatchKeyBundle(time.Now().Add(60*time.Second)), nil
			res.mu.Unlock()

			for i := range 2 {
				if _, err := svc.Resolve(context.Background(), key); err != nil {
					t.Fatalf("call %d after the heal: the key is live again, got %v", i+1, err)
				}
			}
		})
	}
}

// The same heal read off the change feed: the revocation on one page, the
// enable on a later one.
//
// supports: "A revoked managed model key heals while the LangWatch key is valid"
func TestLangWatchKey_ManagedKeyHealsThroughTheChangeFeed(t *testing.T) {
	res := &hookResolver{bundle: langWatchKeyBundle(time.Now().Add(60 * time.Second))}
	poller := &pagedPoller{}
	svc, _ := newService(t, Options{Resolver: res, ConfigFetcher: res, ChangePoller: poller})
	key := domain.PresentedKey{Token: "sk-lw-feed-heals"}
	mustServe(t, svc, key, "the LangWatch key serves before the revocation")
	cursor := feedCursor(t, svc, "org_1")

	poller.queue(lastPage(CacheChange{Kind: ChangeKindVirtualKeyRevoked, VirtualKeyID: "lwm_proj_a"}))
	pollOnce(t, svc, cursor)
	if _, err := svc.Resolve(context.Background(), key); !errors.Is(err, domain.ErrKeyRevoked) {
		t.Fatalf("the managed key's revocation refuses the LangWatch key, got %v", err)
	}

	poller.queue(lastPage(CacheChange{Kind: ChangeKindVirtualKeyEnabled, VirtualKeyID: "lwm_proj_a"}))
	pollOnce(t, svc, cursor)
	mustServe(t, svc, key, "after the heal the key is live again")
	mustServe(t, svc, key, "and stays live")
}

// @scenario "A LangWatch key past its minute is refused while the control plane cannot answer"
func TestLangWatchKey_PastItsTokenWithTheControlPlaneDown_IsNotServedStale(t *testing.T) {
	res := &hookResolver{}
	svc, _ := newService(t, Options{Resolver: res, ConfigFetcher: res})
	key := domain.PresentedKey{Token: "sk-lw-cp-down"}
	seedL1(svc, hashKey(key), langWatchKeyBundle(time.Now().Add(-time.Second)), "")
	res.err = herr.New(context.Background(), domain.ErrAuthUpstream, nil)

	_, err := svc.Resolve(context.Background(), key)

	require.Error(t, err, "a LangWatch key past its token is never served from the old one")
	if _, ok := svc.l1.Peek(hashKey(key)); ok {
		t.Fatal("the expired LangWatch key leaves the cache")
	}
}
