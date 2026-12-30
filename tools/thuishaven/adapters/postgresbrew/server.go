// Package postgresbrew implements app.Postgres: ONE shared Postgres server
// managed via `brew services` (macOS), with a database per worktree slug —
// the same per-slug-database-on-one-shared-server pattern as ClickHouse.
//
// Unlike ClickHouse and the observability stack, haven does not own this
// server's full lifecycle: a brew-managed Postgres is a machine-wide resource
// other, unrelated local work may already depend on (verified in practice —
// a contributor's machine can easily have a postgresql@14 already running for
// something else entirely). So Ensure reuses whatever postgresql@NN service is
// already running rather than forcing a specific version, and Stop is
// deliberately a no-op: haven never stops a service it did not start and that
// other processes may be using.
package postgresbrew

import (
	"context"
	"errors"
	"fmt"
	"os/exec"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/langwatch/langwatch/tools/thuishaven/domain"
)

// Server is the brew-services-backed implementation of app.Postgres.
type Server struct {
	formula string // brew formula to start when none is already running
	port    int
	// admin is the role psql connects as; "" leaves it to libpq (PGUSER, else
	// the OS user). query switches it on the first refusal for a missing role.
	adminMu sync.Mutex
	admin   string
	psql    string // the psql binary; tests swap it
	// readyWait is how long Ensure waits for a server that is not ready yet.
	readyWait time.Duration
}

// defaultReadyWait covers a normal start or restart; a longer crash recovery is
// reported to the developer instead of waited out.
const defaultReadyWait = 30 * time.Second

// New builds a Server. formula defaults to domain.DefaultPostgresFormula when
// empty; port defaults to domain.DefaultPostgresPort.
func New(formula string, port int) *Server {
	if formula == "" {
		formula = domain.DefaultPostgresFormula
	}
	if port == 0 {
		port = domain.DefaultPostgresPort
	}
	return &Server{formula: formula, port: port, psql: "psql", readyWait: defaultReadyWait}
}

// Ensure starts the configured formula via `brew services start` unless a
// server already holds the port (any version and any install; reused as-is),
// waits until it accepts connections, then ensures the shared PostgresRole.
// Returns the loopback port every worktree's DATABASE_URL connects to.
func (s *Server) Ensure(ctx context.Context) (int, error) {
	// A server already answering is reused without asking brew: `brew services
	// list` costs seconds on a loaded machine, pg_isready a few milliseconds.
	// One that refuses connections is there already, so only silence starts one.
	if s.probe(ctx) == serverSilent && hasBrew() {
		if isRunning, _ := runningPostgresFormula(ctx); !isRunning {
			if err := s.start(ctx); err != nil {
				return 0, err
			}
		}
	}

	if err := s.waitReady(ctx); err != nil {
		return 0, err
	}
	if err := s.ensureRole(ctx); err != nil {
		return 0, err
	}
	return s.port, nil
}

func (s *Server) start(ctx context.Context) error {
	if err := exec.CommandContext(ctx, "brew", "list", "--formula", s.formula).Run(); err != nil {
		// A cancelled context kills the probe too, so a failed `brew list`
		// only means "not installed" when the context is still alive —
		// otherwise the honest answer is that we never got to look.
		if ctxErr := ctx.Err(); ctxErr != nil {
			return fmt.Errorf("could not check whether %s is installed: %w", s.formula, ctxErr)
		}
		return fmt.Errorf("%s is not installed — `brew install %s` (or set HAVEN_PG_FORMULA to a version you already have)", s.formula, s.formula)
	}
	if err := exec.CommandContext(ctx, "brew", "services", "start", s.formula).Run(); err != nil {
		return fmt.Errorf("brew services start %s: %w", s.formula, err)
	}
	return nil
}

// runningPostgresFormula reports whether ANY postgresql@NN brew service is
// already started, and which one — so a second worktree (or a contributor who
// already runs Postgres for other work) is reused rather than fought over the
// same port.
var postgresFormulaLine = regexp.MustCompile(`^(postgresql(@\d+)?)\s+started\b`)

func runningPostgresFormula(ctx context.Context) (bool, string) {
	out, err := exec.CommandContext(ctx, "brew", "services", "list").Output()
	if err != nil {
		return false, ""
	}
	for _, line := range strings.Split(string(out), "\n") {
		if m := postgresFormulaLine.FindStringSubmatch(line); m != nil {
			return true, m[1]
		}
	}
	return false, ""
}

func (s *Server) waitReady(ctx context.Context) error {
	deadline := time.Now().Add(s.readyWait)
	for {
		state := s.probe(ctx)
		if state == serverReady {
			return nil
		}
		if err := ctx.Err(); err != nil {
			return err
		}
		if !time.Now().Before(deadline) {
			return s.notReadyError(state)
		}
		time.Sleep(300 * time.Millisecond)
	}
}

// notReadyError says why the wait ran out, in terms of what to look at next.
func (s *Server) notReadyError(state serverState) error {
	if state == serverRefusing {
		return fmt.Errorf("the Postgres on :%d is still starting up or recovering, and refused connections for %s (its log says how far it is)", s.port, s.readyWait)
	}
	if !hasBrew() {
		return fmt.Errorf("no Postgres answered on :%d within %s, and haven can only start one through brew, which is not installed", s.port, s.readyWait)
	}
	return fmt.Errorf("no Postgres (%s) answered on :%d within %s; check `brew services info %s`", s.formula, s.port, s.readyWait, s.formula)
}

func hasBrew() bool {
	_, err := exec.LookPath("brew")
	return err == nil
}

// serverState is what a server says to a connection attempt.
type serverState int

const (
	serverSilent   serverState = iota // nothing answers on the port
	serverRefusing                    // a server is there, starting up or recovering
	serverReady
)

// probe asks pg_isready, whose exit code 1 means the server is refusing
// connections, as it does during startup and crash recovery.
func (s *Server) probe(ctx context.Context) serverState {
	//nolint:gosec // fixed command; the only variable is haven's own port number
	err := exec.CommandContext(ctx, "pg_isready", "-h", "127.0.0.1", "-p", fmt.Sprint(s.port)).Run()
	var exit *exec.ExitError
	switch {
	case err == nil:
		return serverReady
	case errors.As(err, &exit) && exit.ExitCode() == 1:
		return serverRefusing
	default:
		return serverSilent
	}
}

func (s *Server) ready(ctx context.Context) bool { return s.probe(ctx) == serverReady }

// linuxSuperuser is the superuser a distribution's Postgres package creates.
const linuxSuperuser = "postgres"

// roleMissing reports whether psql failed because the role it connected as
// does not exist on the server.
func roleMissing(psqlError string) bool {
	return strings.Contains(psqlError, "role \"") && strings.Contains(psqlError, "does not exist")
}

// ensureRole creates the shared role every stack's DATABASE_URL connects as, if
// it does not already exist. Idempotent: `CREATE ROLE` has no IF NOT EXISTS, so
// existence is checked first via pg_roles. CREATEROLE lets lwql-provision
// manage LangWatchQL's reader role (lwql_ro); an older role is granted it here.
func (s *Server) ensureRole(ctx context.Context) error {
	exists, err := s.queryBool(ctx, "postgres",
		fmt.Sprintf("SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = %s)", quoteLiteral(domain.PostgresRole)))
	if err != nil {
		return err
	}
	if exists {
		return s.exec(ctx, "postgres", fmt.Sprintf("ALTER ROLE %s CREATEROLE", quoteIdent(domain.PostgresRole)))
	}
	sql := fmt.Sprintf("CREATE ROLE %s WITH LOGIN CREATEDB CREATEROLE PASSWORD %s",
		quoteIdent(domain.PostgresRole), quoteLiteral(domain.PostgresRolePassword))
	return s.exec(ctx, "postgres", sql)
}

// EnsureDatabase creates a stack's database (owned by PostgresRole) if it does
// not already exist. Postgres has no `CREATE DATABASE IF NOT EXISTS`, so
// existence is checked first.
func (s *Server) EnsureDatabase(ctx context.Context, database string) error {
	exists, err := s.queryBool(ctx, "postgres",
		fmt.Sprintf("SELECT EXISTS (SELECT 1 FROM pg_database WHERE datname = %s)", quoteLiteral(database)))
	if err != nil {
		return err
	}
	if exists {
		return nil
	}
	return s.exec(ctx, "postgres", fmt.Sprintf("CREATE DATABASE %s OWNER %s", quoteIdent(database), quoteIdent(domain.PostgresRole)))
}

// DropDatabase removes a stack's database. WITH (FORCE) terminates any
// lingering connections first: a database being dropped has no legitimate
// readers left (a stale dev server holding a pool open must not block the
// drop), and plain DROP DATABASE refuses while anything is connected.
func (s *Server) DropDatabase(ctx context.Context, database string) error {
	return s.exec(ctx, "postgres", "DROP DATABASE IF EXISTS "+quoteIdent(database)+" WITH (FORCE)")
}

// Databases lists the lw_* databases currently on the server.
func (s *Server) Databases(ctx context.Context) ([]string, error) {
	out, err := s.query(ctx, "postgres", "SELECT datname FROM pg_database WHERE datname LIKE 'lw\\_%' ORDER BY datname")
	if err != nil {
		return nil, err
	}
	var dbs []string
	for _, line := range strings.Split(strings.TrimSpace(out), "\n") {
		if line = strings.TrimSpace(line); line != "" {
			dbs = append(dbs, line)
		}
	}
	return dbs, nil
}

// StrayDatabases lists lw_*_test and lw_*_ci databases with no connections whose
// directory was created more than olderThan ago. Reading the directory's mtime
// needs superuser (true of the brew server); an error is returned, not guessed.
func (s *Server) StrayDatabases(ctx context.Context, olderThan time.Duration) ([]string, error) {
	out, err := s.query(ctx, "postgres", fmt.Sprintf(`SELECT d.datname FROM pg_database d
JOIN pg_stat_database sd ON sd.datid = d.oid
WHERE d.datname ~ '^lw_.*_(test|ci)$' AND sd.numbackends = 0
AND (pg_stat_file('base/' || d.oid || '/PG_VERSION')).modification < now() - interval '%d seconds'
ORDER BY d.datname`, int64(olderThan.Seconds())))
	if err != nil {
		return nil, err
	}
	var dbs []string
	for _, line := range strings.Split(strings.TrimSpace(out), "\n") {
		if line = strings.TrimSpace(line); line != "" {
			dbs = append(dbs, line)
		}
	}
	return dbs, nil
}

// devTuning is only recommended, never written: the server is the user's brew
// install, not haven's. Needs a restart (shared_buffers, pg_stat_statements).
const devTuning = "synchronous_commit=off shared_buffers=1GB effective_cache_size=16GB random_page_cost=1.1 max_wal_size=4GB shared_preload_libraries=pg_stat_statements"

// Port returns the configured port (0 only if never constructed via New).
func (s *Server) Port() int { return s.port }

// Running reports whether a server answers on the configured port right now.
func (s *Server) Running() bool {
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	return s.ready(ctx)
}

// Health pings the server and returns a one-line status. The formula named is
// whatever is actually running: the server's own major version when it answers,
// and only when it does not, `brew services list` (seconds on a loaded machine)
// for the hint. One psql call reads the version, the tuning and the databases.
func (s *Server) Health(ctx context.Context) (bool, string) {
	if !s.ready(ctx) {
		formula := s.formula
		if isRunning, active := runningPostgresFormula(ctx); isRunning {
			formula = active
		}
		return false, fmt.Sprintf("not answering on :%d (brew services info %s)", s.port, formula)
	}
	out, _ := s.query(ctx, "postgres", healthQuery) // unreadable: reported as up, zero databases
	h := parseHealth(s.formula, out)
	detail := fmt.Sprintf("up on :%d (%s), %d stack database(s)", s.port, h.formula, h.databases)
	if h.untuned {
		detail += "; untuned for dev, consider in postgresql.conf: " + devTuning
	}
	return true, detail
}

// healthQuery reads in one round trip what Health reports: the server's major
// version, whether synchronous_commit is still on, and the stack databases.
const healthQuery = `SELECT current_setting('server_version_num')::int / 10000,
current_setting('synchronous_commit') = 'on',
(SELECT count(*) FROM pg_database WHERE datname LIKE 'lw\_%')`

// serverHealth is healthQuery's one row.
type serverHealth struct {
	formula   string
	untuned   bool
	databases int
}

// parseHealth reads healthQuery's `major|untuned|count` row; a field it cannot
// read keeps the fallback formula, tuned, or zero databases.
func parseHealth(fallback, out string) serverHealth {
	h := serverHealth{formula: fallback}
	fields := strings.Split(strings.TrimSpace(out), "|")
	if len(fields) != 3 {
		return h
	}
	if major, err := strconv.Atoi(fields[0]); err == nil && major > 0 {
		h.formula = "postgresql@" + fields[0]
	}
	h.untuned = fields[1] == "t"
	h.databases, _ = strconv.Atoi(fields[2])
	return h
}

// Stop is deliberately a no-op. A brew-managed Postgres is a machine-wide
// resource haven did not necessarily start and other local work may depend on
// (verified in practice: a contributor's machine can have a postgresql@NN
// already running for something unrelated) — haven only ever creates and drops
// its own per-slug databases on it.
func (s *Server) Stop() {}

// --- SQL helpers -------------------------------------------------------------

// exec runs a statement via psql against maintenanceDB. Connects over the
// loopback TCP port (not the Unix socket) so it exercises the exact path the
// app's own DATABASE_URL will use.
func (s *Server) exec(ctx context.Context, maintenanceDB, sql string) error {
	_, err := s.query(ctx, maintenanceDB, sql)
	return err
}

// query runs one statement, as libpq's default role. A Linux package server
// has no role named after the OS user, only its superuser "postgres", so a
// refusal for a missing role switches this Server to that one and retries.
func (s *Server) query(ctx context.Context, maintenanceDB, sql string) (string, error) {
	s.adminMu.Lock()
	admin := s.admin
	s.adminMu.Unlock()
	out, err := s.queryAs(ctx, psqlCall{admin: admin, db: maintenanceDB, sql: sql})
	if err == nil || admin != "" || !roleMissing(err.Error()) {
		return out, err
	}
	out, err = s.queryAs(ctx, psqlCall{admin: linuxSuperuser, db: maintenanceDB, sql: sql})
	if err == nil {
		s.adminMu.Lock()
		s.admin = linuxSuperuser
		s.adminMu.Unlock()
	}
	return out, err
}

// psqlCall is one statement run against a maintenance database as a role.
type psqlCall struct{ admin, db, sql string }

func (s *Server) queryAs(ctx context.Context, call psqlCall) (string, error) {
	args := []string{"-h", "127.0.0.1", "-p", fmt.Sprint(s.port), "-d", call.db}
	if call.admin != "" {
		args = append(args, "-U", call.admin)
	}
	psql := s.psql
	if psql == "" {
		psql = "psql"
	}
	//nolint:gosec // haven's own port, role and statements; no outside input
	cmd := exec.CommandContext(ctx, psql, append(args, "-v", "ON_ERROR_STOP=1", "-qtA", "-c", call.sql)...)
	out, err := cmd.CombinedOutput()
	if err != nil {
		return "", fmt.Errorf("psql: %w: %s", err, strings.TrimSpace(string(out)))
	}
	return string(out), nil
}

func (s *Server) queryBool(ctx context.Context, maintenanceDB, sql string) (bool, error) {
	out, err := s.query(ctx, maintenanceDB, sql)
	if err != nil {
		return false, err
	}
	return strings.TrimSpace(out) == "t", nil
}

// quoteIdent double-quotes a Postgres identifier. haven only ever passes
// lw_<slug> or the fixed PostgresRole (validated upstream), but quoting keeps
// the DDL well-formed regardless.
func quoteIdent(name string) string {
	return `"` + strings.ReplaceAll(name, `"`, `""`) + `"`
}

// quoteLiteral single-quotes a Postgres string literal.
func quoteLiteral(s string) string {
	return "'" + strings.ReplaceAll(s, "'", "''") + "'"
}
