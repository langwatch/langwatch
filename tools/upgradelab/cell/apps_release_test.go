package cell

import (
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"
)

// @scenario "An old release in the apps/ layout is built, seeded and driven as the new release is"
func TestAnOldReleaseInTheAppsLayoutBuildsAsHeadDoes(t *testing.T) {
	apps, platform := t.TempDir(), t.TempDir()
	if err := os.MkdirAll(filepath.Join(apps, "apps", "tasks", "src"), 0o750); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(apps, "apps", "tasks", "src", "main.ts"), nil, 0o600); err != nil {
		t.Fatal(err)
	}
	if got, want := FromBuild(apps), HeadBuild(apps); !reflect.DeepEqual(got, want) {
		t.Errorf("an apps/ release builds %+v, want head's build %+v", got, want)
	}
	if got := FromBuild(platform); !strings.HasPrefix(got.Output, "platform/app/") {
		t.Errorf("an older release writes %q, want platform/app", got.Output)
	}
}

// @scenario "An old release in the apps/ layout is built, seeded and driven as the new release is"
func TestTrafficSpeaksPlainJSONToAnAppsLayoutRelease(t *testing.T) {
	main, private := &Traffic{}, &Traffic{}
	(&run{traffic: main, privateTraffic: private}).speakPlain()
	if !main.reloaded.Load() || !private.reloaded.Load() {
		t.Error("traffic starts on superjson, which the release does not read")
	}
}

// @scenario "An old release in the apps/ layout is built, seeded and driven as the new release is"
func TestWaitingStopsWhenTheProcessExits(t *testing.T) {
	refusing := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, _ *http.Request) {
		writer.WriteHeader(http.StatusServiceUnavailable)
	}))
	defer refusing.Close()
	log := filepath.Join(t.TempDir(), "from-app.log")
	proc, err := Start(ProcSpec{Name: "from-app", Dir: t.TempDir(), Log: log, Args: []string{"/bin/sh", "-c", "exit 3"}})
	if err != nil {
		t.Fatal(err)
	}
	started := time.Now()
	err = awaitHealthy(t.Context(), health{proc: proc, url: refusing.URL, log: log, within: time.Minute})
	if err == nil || !strings.Contains(err.Error(), "from-app exited before it answered") || !strings.Contains(err.Error(), log) {
		t.Fatalf("err %v, want the exit named with its log", err)
	}
	if waited := time.Since(started); waited > 30*time.Second {
		t.Errorf("waited %s for a process that had exited", waited)
	}
}
