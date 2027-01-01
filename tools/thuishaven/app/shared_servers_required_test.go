package app

import (
	"context"
	"errors"
	"strings"
	"testing"

	"go.uber.org/zap"

	"github.com/langwatch/langwatch/tools/thuishaven/domain"
)

// failingServer is a shared server that fails to come up, or that comes up and
// fails to create the stack's database. It counts how often it was asked.
type failingServer struct {
	fakeDBServer
	ensureErr, databaseErr error
	asked                  int
}

func (f *failingServer) Ensure(context.Context) (int, error) {
	f.asked++
	return 5432, f.ensureErr
}
func (f *failingServer) EnsureDatabase(context.Context, string) error { return f.databaseErr }

type failingRedis struct {
	fakeRedis
	ensureErr error
	asked     int
}

func (f *failingRedis) Ensure(context.Context) (int, error) {
	f.asked++
	return 6379, f.ensureErr
}

// serversHarness provisions one stack against the servers a test gives it.
type serversHarness struct {
	pg, ch *failingServer
	rds    *failingRedis
	cfg    Config
	store  *fakeStore
	proxy  *overlapProxy
}

func newServersHarness(t *testing.T) *serversHarness {
	t.Helper()
	return &serversHarness{
		pg: &failingServer{}, ch: &failingServer{}, rds: &failingRedis{},
		cfg: Config{
			Home: t.TempDir(), Naming: domain.DefaultNaming(""),
			ShouldManagePostgres: true, ShouldManageClickHouse: true, ShouldManageRedis: true,
		},
		store: &fakeStore{slugCache: map[string]string{"/wt/x": "x"}},
		proxy: &overlapProxy{arrived: make(chan struct{}, 1)},
	}
}

func (h *serversHarness) provision(t *testing.T) (domain.Stack, error) {
	t.Helper()
	o := &Orchestrator{
		cfg: h.cfg, store: h.store, sys: &playPortSystem{}, proxy: h.proxy,
		pg: h.pg, ch: h.ch, rds: h.rds, log: zap.NewNop(),
	}
	p := UpParams{WorktreeDir: "/wt/x", IsLinkedWorktree: true, Branch: "x"}
	st, _, err := o.provision(t.Context(), p, PlanOptions{Selection: domain.DefaultSelection()}, true)
	return st, err
}

// @scenario "haven refuses to start a stack when a shared server cannot be used"
func TestProvisionRefusesWhenASharedServerCannotBeUsed(t *testing.T) {
	cause := errors.New("the server is recovering")
	for name, tc := range map[string]struct {
		breakIt func(*serversHarness)
		names   []string
	}{
		"when Postgres cannot be used": {
			func(h *serversHarness) { h.pg.ensureErr = cause }, []string{"Postgres", "DATABASE_URL in .env", "LANGWATCH_HAVEN_PG=0"},
		},
		"when the Postgres database cannot be created": {
			func(h *serversHarness) { h.pg.databaseErr = cause }, []string{"Postgres", domain.DatabaseForSlug("x")},
		},
		"when ClickHouse cannot be used": {
			func(h *serversHarness) { h.ch.ensureErr = cause }, []string{"ClickHouse", "CLICKHOUSE_URL in .env", "LANGWATCH_HAVEN_CH=0"},
		},
		"when the ClickHouse database cannot be created": {
			func(h *serversHarness) { h.ch.databaseErr = cause }, []string{"ClickHouse", domain.DatabaseForSlug("x")},
		},
		"when Redis cannot be used": {
			func(h *serversHarness) { h.rds.ensureErr = cause }, []string{"Redis", "REDIS_URL in .env", "LANGWATCH_HAVEN_REDIS=0"},
		},
	} {
		t.Run(name, func(t *testing.T) {
			h := newServersHarness(t)
			tc.breakIt(h)
			_, err := h.provision(t)
			if !errors.Is(err, cause) {
				t.Fatalf("provision error = %v, want a refusal that carries the cause", err)
			}
			for _, want := range append(tc.names, "haven self doctor") {
				if !strings.Contains(err.Error(), want) {
					t.Errorf("the refusal %q does not name %q", err, want)
				}
			}
			if len(h.store.stacks) != 0 {
				t.Errorf("a refused up registered %d stack(s), want none", len(h.store.stacks))
			}
			if n := h.proxy.calls.Load(); n != 0 {
				t.Errorf("a refused up added %d route(s), want none", n)
			}
		})
	}
}

// @scenario "A machine without ClickHouse or Redis still runs a stack on the URL in .env"
func TestProvisionOnAMachineWithoutTheServer(t *testing.T) {
	missing := &domain.NotInstalledError{Cause: errors.New("nothing to run it with")}

	t.Run("when ClickHouse and Redis are not installed, .env supplies their URLs", func(t *testing.T) {
		h := newServersHarness(t)
		h.ch.ensureErr, h.rds.ensureErr = missing, missing
		st, err := h.provision(t)
		if err != nil {
			t.Fatalf("provision without ClickHouse and Redis installed: %v", err)
		}
		env := st.OverlayEnv()
		if hasEnvKey(env, "CLICKHOUSE_URL") || hasEnvKey(env, "REDIS_URL") {
			t.Error("the overlay names a server this machine does not have")
		}
		if !hasEnvKey(env, "DATABASE_URL") {
			t.Error("the overlay does not name the stack's own Postgres database")
		}
	})

	t.Run("when Postgres is not installed, the up is refused", func(t *testing.T) {
		h := newServersHarness(t)
		h.pg.ensureErr = missing
		if _, err := h.provision(t); !errors.Is(err, missing) {
			t.Fatalf("provision error = %v, want a refusal", err)
		}
	})
}

// @scenario "A shared server turned off in haven leaves its URL to .env"
func TestProvisionLeavesServersAloneWhenTurnedOff(t *testing.T) {
	h := newServersHarness(t)
	h.cfg.ShouldManagePostgres, h.cfg.ShouldManageClickHouse, h.cfg.ShouldManageRedis = false, false, false
	down := errors.New("down")
	h.pg.ensureErr, h.ch.ensureErr, h.rds.ensureErr = down, down, down

	st, err := h.provision(t)
	if err != nil {
		t.Fatalf("provision with every server turned off: %v", err)
	}
	if h.pg.asked+h.ch.asked+h.rds.asked != 0 {
		t.Error("haven asked a server that is turned off")
	}
	for _, key := range []string{"DATABASE_URL", "CLICKHOUSE_URL", "REDIS_URL"} {
		if hasEnvKey(st.OverlayEnv(), key) {
			t.Errorf("the overlay sets %s, want it left to .env", key)
		}
	}
}
