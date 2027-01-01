package postgresbrew

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestParseHealthReadsTheOneRow(t *testing.T) {
	got := parseHealth("postgresql@17", "14|t|19\n")
	if got.formula != "postgresql@14" || !got.untuned || got.databases != 19 {
		t.Errorf("parseHealth = %+v, want postgresql@14, untuned, 19 databases", got)
	}
}

func TestParseHealthKeepsTheFallbackOnAnUnreadableRow(t *testing.T) {
	got := parseHealth("postgresql@17", "")
	if got.formula != "postgresql@17" || got.untuned || got.databases != 0 {
		t.Errorf("parseHealth = %+v, want the fallback formula, tuned, no databases", got)
	}
}

func TestRoleMissingReadsPsqlsMissingRoleError(t *testing.T) {
	missing := `psql: exit status 2: psql: error: connection to server at "127.0.0.1", port 5432 failed: FATAL:  role "root" does not exist`
	if !roleMissing(missing) {
		t.Error("roleMissing = false for a missing connecting role, want true")
	}
	if roleMissing(`psql: exit status 2: FATAL:  database "postgres" does not exist`) {
		t.Error("roleMissing = true for a missing database, want false")
	}
	if roleMissing(`psql: exit status 2: FATAL:  password authentication failed for user "root"`) {
		t.Error("roleMissing = true for a failed password, want false")
	}
}

// fakePsql writes a psql stand-in that refuses every role but "postgres" the
// way a Linux package server does, and logs each call's arguments.
func fakePsql(t *testing.T) (bin, calls string) {
	t.Helper()
	dir := t.TempDir()
	bin, calls = filepath.Join(dir, "psql"), filepath.Join(dir, "calls")
	script := "#!/bin/sh\necho \"$*\" >> " + calls + "\n" +
		"case \" $* \" in *\" -U postgres \"*) echo lw_one; exit 0;; esac\n" +
		"echo 'psql: error: FATAL:  role \"root\" does not exist' >&2; exit 2\n"
	//nolint:gosec // a test stand-in for psql must be executable
	if err := os.WriteFile(bin, []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	return bin, calls
}

// @scenario "haven adopts a Postgres that already answers without brew"
func TestQueryFallsBackToThePostgresSuperuserOnAMissingRole(t *testing.T) {
	bin, calls := fakePsql(t)
	s := &Server{port: 5432, psql: bin}

	dbs, err := s.Databases(context.Background())
	if err != nil {
		t.Fatalf("Databases: %v", err)
	}
	if len(dbs) != 1 || dbs[0] != "lw_one" {
		t.Fatalf("Databases = %v, want [lw_one] read as postgres", dbs)
	}
	if err := s.DropDatabase(context.Background(), "lw_one"); err != nil {
		t.Fatalf("DropDatabase: %v", err)
	}
	raw, _ := os.ReadFile(calls)
	lines := strings.Split(strings.TrimSpace(string(raw)), "\n")
	if len(lines) != 3 {
		t.Fatalf("psql ran %d times, want 3 (one refusal, then postgres twice): %q", len(lines), lines)
	}
	if !strings.Contains(lines[2], "-U postgres") {
		t.Errorf("the later call %q did not connect as postgres at once", lines[2])
	}
}

// @scenario "haven adopts a Postgres that already answers without brew"
func TestEnsureAdoptsAnAnsweringServerWithoutBrew(t *testing.T) {
	bin, calls := fakePsql(t)
	dir := filepath.Dir(bin)
	//nolint:gosec // a test stand-in for pg_isready must be executable
	if err := os.WriteFile(filepath.Join(dir, "pg_isready"), []byte("#!/bin/sh\nexit 0\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", dir+":/bin:/usr/bin")
	s := &Server{port: 5432, psql: bin}

	port, err := s.Ensure(context.Background())
	if err != nil {
		t.Fatalf("Ensure without brew on a server that answers: %v", err)
	}
	if port != 5432 {
		t.Errorf("Ensure = %d, want the configured port", port)
	}
	if raw, _ := os.ReadFile(calls); !strings.Contains(string(raw), "-U postgres") {
		t.Errorf("Ensure never connected as postgres: %q", raw)
	}
}

// fakePgIsReady puts a pg_isready running script, and a brew that logs its
// calls, on the PATH next to the psql stand-in. It returns brew's log.
func fakePgIsReady(t *testing.T, dir, script string) (brewCalls string) {
	t.Helper()
	brewCalls = filepath.Join(dir, "brew-calls")
	for name, body := range map[string]string{
		"pg_isready": script,
		"brew":       "echo \"$*\" >> " + brewCalls,
	} {
		//nolint:gosec // a test stand-in for a command must be executable
		if err := os.WriteFile(filepath.Join(dir, name), []byte("#!/bin/sh\n"+body+"\n"), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	t.Setenv("PATH", dir+":/bin:/usr/bin")
	return brewCalls
}

// @scenario "haven waits for a Postgres that is still recovering"
func TestEnsureWaitsForARecoveringServer(t *testing.T) {
	bin, _ := fakePsql(t)
	dir := filepath.Dir(bin)
	// Refuses twice, as during recovery, then accepts.
	tries := filepath.Join(dir, "tries")
	brewCalls := fakePgIsReady(t, dir, "echo x >> "+tries+"; [ $(wc -l < "+tries+") -gt 2 ] || exit 1")
	s := &Server{port: 5432, psql: bin, readyWait: 20 * time.Second}

	if _, err := s.Ensure(t.Context()); err != nil {
		t.Fatalf("Ensure on a server that finishes recovering: %v", err)
	}
	if raw, err := os.ReadFile(brewCalls); err == nil {
		t.Errorf("Ensure called brew for a server that is already there: %q", raw)
	}
}

// @scenario "haven waits for a Postgres that is still recovering"
func TestEnsureSaysTheServerIsStillRecovering(t *testing.T) {
	bin, calls := fakePsql(t)
	fakePgIsReady(t, filepath.Dir(bin), "exit 1")
	s := &Server{port: 5432, psql: bin, readyWait: time.Millisecond}

	_, err := s.Ensure(t.Context())
	if err == nil || !strings.Contains(err.Error(), "still starting up or recovering") {
		t.Fatalf("Ensure = %v, want an error that says the server is still recovering", err)
	}
	if raw, readErr := os.ReadFile(calls); readErr == nil {
		t.Errorf("Ensure queried a server that refuses connections: %q", raw)
	}
}

func TestEnsureNamesTheMissingServerWithoutBrew(t *testing.T) {
	bin, _ := fakePsql(t)
	dir := filepath.Dir(bin)
	fakePgIsReady(t, dir, "exit 2")
	if err := os.Remove(filepath.Join(dir, "brew")); err != nil {
		t.Fatal(err)
	}
	s := &Server{port: 5432, psql: bin, readyWait: time.Millisecond}

	_, err := s.Ensure(t.Context())
	if err == nil || !strings.Contains(err.Error(), "no Postgres answered on :5432") {
		t.Fatalf("Ensure = %v, want an error that names the missing server", err)
	}
}
