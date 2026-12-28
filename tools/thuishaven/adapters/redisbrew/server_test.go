package redisbrew

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/langwatch/langwatch/tools/thuishaven/domain"
)

// fakeCLI puts a redis client running script on an otherwise empty PATH, so
// there is no brew. It returns the log of the client's calls.
func fakeCLI(t *testing.T, script string) (calls string) {
	t.Helper()
	dir := t.TempDir()
	calls = filepath.Join(dir, "calls")
	body := "#!/bin/sh\necho \"$*\" >> " + calls + "\n" + script + "\n"
	//nolint:gosec // a test stand-in for a command must be executable
	if err := os.WriteFile(filepath.Join(dir, domain.RedisCLIs[0]), []byte(body), 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", dir)
	return calls
}

// @scenario "haven adopts a Redis that already runs without brew"
func TestEnsureAdoptsAServerWithoutBrew(t *testing.T) {
	loading := filepath.Join(t.TempDir(), "loaded")
	// Loading at the first ping, ready from the second on.
	calls := fakeCLI(t, "[ -e "+loading+" ] && echo PONG && exit 0\n: > "+loading+"\necho 'LOADING Redis is loading the dataset in memory'")
	s := New("", 6379, 512)

	port, err := s.Ensure(t.Context())
	if err != nil {
		t.Fatalf("Ensure without brew on a server that finishes loading: %v", err)
	}
	if port != 6379 {
		t.Errorf("Ensure = %d, want the configured port", port)
	}
	if raw, _ := os.ReadFile(calls); strings.Contains(string(raw), "maxmemory") {
		t.Errorf("Ensure changed the memory ceiling of a server it only adopted: %q", raw)
	}
}

// @scenario "haven adopts a Redis that already runs without brew"
func TestEnsureSaysNoServerWasReady(t *testing.T) {
	fakeCLI(t, "exit 1")
	s := &Server{port: 6379, readyWait: time.Millisecond}

	_, err := s.Ensure(t.Context())
	var missing *domain.NotInstalledError
	if err == nil || errors.As(err, &missing) {
		t.Fatalf("Ensure = %v, want an unavailable server, not a missing one", err)
	}
}

func TestEnsureReportsAMachineWithoutRedis(t *testing.T) {
	t.Setenv("PATH", t.TempDir())

	_, err := New("", 6379, 512).Ensure(t.Context())
	var missing *domain.NotInstalledError
	if !errors.As(err, &missing) {
		t.Fatalf("Ensure = %v, want NotInstalledError", err)
	}
}
