package redisbrew

import (
	"errors"
	"fmt"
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

// addBrewWithoutRedis puts a brew that has no Redis formula next to the client.
func addBrewWithoutRedis(t *testing.T) {
	t.Helper()
	//nolint:gosec // a test stand-in for a command must be executable
	if err := os.WriteFile(filepath.Join(os.Getenv("PATH"), "brew"), []byte("#!/bin/sh\nexit 1\n"), 0o755); err != nil {
		t.Fatal(err)
	}
}

// @scenario "haven refuses a Redis that answers but cannot be used"
func TestEnsureRefusesAServerThatAnswersButCannotBeUsed(t *testing.T) {
	for name, tc := range map[string]struct{ script, want string }{
		"when it keeps loading its data": {"echo 'LOADING Redis is loading the dataset in memory'", "LOADING"},
		"when it wants a password":       {"echo 'NOAUTH Authentication required.'", "NOAUTH"},
		"when it never replies":          {"exec /bin/sleep 60", "did not reply"},
	} {
		for _, hasBrew := range []bool{false, true} {
			t.Run(fmt.Sprintf("%s, brew installed %t", name, hasBrew), func(t *testing.T) {
				fakeCLI(t, tc.script)
				if hasBrew {
					addBrewWithoutRedis(t)
				}
				s := &Server{port: 6379, readyWait: 500 * time.Millisecond}

				started := time.Now()
				_, err := s.Ensure(t.Context())
				var missing *domain.NotInstalledError
				if err == nil || errors.As(err, &missing) {
					t.Fatalf("Ensure = %v, want a server that cannot be used, not a missing one", err)
				}
				if !strings.Contains(err.Error(), tc.want) {
					t.Errorf("Ensure = %q, want what the server said (%s)", err, tc.want)
				}
				if took := time.Since(started); took > 20*time.Second {
					t.Errorf("Ensure took %s, want it bounded by its own wait", took)
				}
			})
		}
	}
}

// @scenario "A machine without ClickHouse or Redis still runs a stack on the URL in .env"
func TestEnsureReportsABrewWithoutRedis(t *testing.T) {
	fakeCLI(t, "exit 1")
	addBrewWithoutRedis(t)

	_, err := New("", 6379, 512).Ensure(t.Context())
	var missing *domain.NotInstalledError
	if !errors.As(err, &missing) {
		t.Fatalf("Ensure = %v, want NotInstalledError", err)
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
