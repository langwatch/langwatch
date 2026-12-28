package app

import (
	"context"
	"errors"
	"strings"
	"testing"

	"go.uber.org/zap"

	"github.com/langwatch/langwatch/tools/thuishaven/domain"
)

// failingPostgres is a managed server that fails to come up, or that comes up
// and fails to create the stack's database.
type failingPostgres struct {
	fakeDBServer
	ensureErr, databaseErr error
	ensured                int
}

func (f *failingPostgres) Ensure(context.Context) (int, error) {
	f.ensured++
	return 5432, f.ensureErr
}
func (f *failingPostgres) EnsureDatabase(context.Context, string) error { return f.databaseErr }

// provisionWithPostgres provisions a stack whose databases haven manages.
func provisionWithPostgres(t *testing.T, pg Postgres, isManaged bool) (domain.Stack, *fakeStore, *overlapProxy, error) {
	t.Helper()
	store := &fakeStore{slugCache: map[string]string{"/wt/x": "x"}}
	proxy := &overlapProxy{arrived: make(chan struct{}, 1)}
	o := &Orchestrator{
		cfg:   Config{Naming: domain.DefaultNaming(""), ShouldManagePostgres: isManaged},
		store: store, sys: &playPortSystem{}, proxy: proxy, pg: pg, log: zap.NewNop(),
	}
	p := UpParams{WorktreeDir: "/wt/x", IsLinkedWorktree: true, Branch: "x"}
	st, _, err := o.provision(t.Context(), p, PlanOptions{Selection: domain.DefaultSelection()}, true)
	return st, store, proxy, err
}

// @scenario "haven refuses to start a stack without its own Postgres database"
func TestProvisionRefusesWithoutItsOwnPostgresDatabase(t *testing.T) {
	cause := errors.New("the server is recovering")
	for name, pg := range map[string]*failingPostgres{
		"when the server cannot be used":      {ensureErr: cause},
		"when its database cannot be created": {databaseErr: cause},
	} {
		t.Run(name, func(t *testing.T) {
			_, store, proxy, err := provisionWithPostgres(t, pg, true)
			if !errors.Is(err, cause) {
				t.Fatalf("provision error = %v, want a refusal that carries the cause", err)
			}
			for _, want := range []string{domain.DatabaseForSlug("x"), "DATABASE_URL in .env", "pg_isready", "LANGWATCH_HAVEN_PG=0"} {
				if !strings.Contains(err.Error(), want) {
					t.Errorf("the refusal %q does not name %q", err, want)
				}
			}
			if len(store.stacks) != 0 {
				t.Errorf("a refused up registered %d stack(s), want none", len(store.stacks))
			}
			if n := proxy.calls.Load(); n != 0 {
				t.Errorf("a refused up added %d route(s), want none", n)
			}
		})
	}
}

// @scenario "LANGWATCH_HAVEN_PG=0 still runs a stack on the DATABASE_URL in .env"
func TestProvisionLeavesPostgresAloneWhenTurnedOff(t *testing.T) {
	pg := &failingPostgres{ensureErr: errors.New("never asked")}
	st, _, _, err := provisionWithPostgres(t, pg, false)
	if err != nil {
		t.Fatalf("provision with Postgres turned off: %v", err)
	}
	if pg.ensured != 0 {
		t.Errorf("Ensure ran %d time(s) with Postgres turned off, want none", pg.ensured)
	}
	if hasEnvKey(st.OverlayEnv(), "DATABASE_URL") {
		t.Error("the overlay sets DATABASE_URL, want it left to .env")
	}
}
