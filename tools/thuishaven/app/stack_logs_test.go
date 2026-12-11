package app

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/langwatch/langwatch/tools/thuishaven/domain"
)

// writeLog writes content to path, failing the test on error.
func writeLog(t *testing.T, path, content string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(content), 0o600); err != nil {
		t.Fatal(err)
	}
}

// readLog returns path's content, failing the test on error.
func readLog(t *testing.T, path string) string {
	t.Helper()
	b, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

// @scenario "The stack's combined log is rotated at its cap without losing its writers"
func TestStackLogIsRotatedAtItsCap(t *testing.T) {
	const capBytes = 64
	t.Run("given a log past the cap and a process appending to it, when it is rotated, then the old output moves to .1, the live file restarts and the appender keeps writing", func(t *testing.T) {
		path := filepath.Join(t.TempDir(), "stack.log")
		appender, err := os.OpenFile(path, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600)
		if err != nil {
			t.Fatal(err)
		}
		defer func() { _ = appender.Close() }()
		old := strings.Repeat("a", capBytes+36)
		if _, err := appender.WriteString(old); err != nil {
			t.Fatal(err)
		}

		rotated, err := rotateCopyTruncate(path, capBytes)
		if err != nil {
			t.Fatal(err)
		}
		if rotated != int64(len(old)) {
			t.Errorf("rotated %d bytes, want %d", rotated, len(old))
		}
		if got := readLog(t, path+".1"); got != old {
			t.Errorf(".1 holds %d bytes, want the %d the live file had", len(got), len(old))
		}
		if got := readLog(t, path); got != "" {
			t.Errorf("live file holds %q, want it restarted empty", got)
		}
		if _, err := appender.WriteString("after\n"); err != nil {
			t.Fatal(err)
		}
		if got := readLog(t, path); got != "after\n" {
			t.Errorf("live file holds %q, want the appender's next line at its start", got)
		}
		if got := readLog(t, path+".1"); got != old {
			t.Error("the appender wrote into .1: rotation broke its descriptor")
		}
	})
	t.Run("given a log under the cap, then it is left alone", func(t *testing.T) {
		path := filepath.Join(t.TempDir(), "stack.log")
		writeLog(t, path, "short\n")
		rotated, err := rotateCopyTruncate(path, capBytes)
		if err != nil || rotated != 0 {
			t.Fatalf("rotated %d, err %v; want 0, nil", rotated, err)
		}
		if _, err := os.Stat(path + ".1"); !os.IsNotExist(err) {
			t.Error("want no .1 for a log under the cap")
		}
	})
	t.Run("given no log, then nothing happens", func(t *testing.T) {
		rotated, err := rotateCopyTruncate(filepath.Join(t.TempDir(), "absent.log"), capBytes)
		if err != nil || rotated != 0 {
			t.Fatalf("rotated %d, err %v; want 0, nil", rotated, err)
		}
	})
	t.Run("given an earlier rotation, then only one generation is kept", func(t *testing.T) {
		path := filepath.Join(t.TempDir(), "stack.log")
		writeLog(t, path+".1", strings.Repeat("o", capBytes*3))
		fresh := strings.Repeat("n", capBytes+1)
		writeLog(t, path, fresh)
		if _, err := rotateCopyTruncate(path, capBytes); err != nil {
			t.Fatal(err)
		}
		if got := readLog(t, path+".1"); got != fresh {
			t.Errorf(".1 holds %d bytes, want only the newest generation's %d", len(got), len(fresh))
		}
	})
	t.Run("given a registered stack whose log is past the cap, when the daemon caps logs, then it is rotated and the rotation recorded", func(t *testing.T) {
		worktree := t.TempDir()
		_, path := domain.StackLogPaths(worktree, "demo")
		writeLog(t, path, strings.Repeat("z", capBytes+1))
		o, _ := logCapOrch(nil, false)
		o.store = &fakeStore{stacks: []domain.Stack{{Slug: "demo", WorktreeDir: worktree}}}

		o.capStackLogs(capBytes)

		if got := readLog(t, path); got != "" {
			t.Errorf("live log holds %d bytes, want it rotated", len(got))
		}
		events := o.store.ReapEvents()
		if len(events) != 1 || events[0].Kind != "stack log" || events[0].Target != "demo" {
			t.Fatalf("recorded reaps = %+v, want one stack log rotation for demo", events)
		}
	})
}
