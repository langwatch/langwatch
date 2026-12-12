package cmd

import (
	"context"
	"io"
	"os"
	"path/filepath"
	"testing"
	"time"
)

// @scenario "A detached up hands the stack over even when go run leads its session"
func TestTheDetachedChildIsNeverTheStacksOwner(t *testing.T) {
	t.Run("given a detached child that is not its session's leader, the go run shape, then it is not a foreground client", func(t *testing.T) {
		if isForegroundUp(false, true) {
			t.Error("the detached marker must make the child a non-owner")
		}
	})
	t.Run("given a session leader without the marker, then it is not a foreground client", func(t *testing.T) {
		if isForegroundUp(true, false) {
			t.Error("a session leader must stay a non-owner")
		}
	})
	t.Run("given neither, then it is the foreground client that owns the stack", func(t *testing.T) {
		if !isForegroundUp(false, false) {
			t.Error("a plain foreground up must own its stack")
		}
	})
	t.Run("given the backgrounded up's environment, then it carries the marker and the trusted root", func(t *testing.T) {
		env := detachedUpEnv("/home/dev/langwatch")
		if !containsEnv(env, detachedMarker+"=1") {
			t.Errorf("env lacks %s=1", detachedMarker)
		}
		if !containsEnv(env, "HAVEN_TRUSTED_REPO_ROOT=/home/dev/langwatch") {
			t.Error("env lacks the trusted root")
		}
	})
	t.Run("given the marker is set, when the up takes it, then it reports detached and the stack it starts never inherits it", func(t *testing.T) {
		t.Setenv(detachedMarker, "1")
		if !takeDetachedMarker() {
			t.Fatal("want the marker reported")
		}
		if _, ok := os.LookupEnv(detachedMarker); ok {
			t.Error("want the marker cleared from this process's environment")
		}
	})
	t.Run("given no marker, when the up takes it, then it reports not detached", func(t *testing.T) {
		t.Setenv(detachedMarker, "")
		if takeDetachedMarker() {
			t.Error("an empty marker must not read as detached")
		}
	})
}

// endlessLog never reaches EOF: the shape of a log fed back into itself.
type endlessLog struct{}

func (endlessLog) Read(p []byte) (int, error) {
	for i := range p {
		p[i] = 'x'
	}
	return len(p), nil
}

// ownerFor is an owner check that says yes n times, then no.
func ownerFor(n int) func() bool {
	calls := 0
	return func() bool {
		calls++
		return calls <= n
	}
}

// runFollow runs followLog and fails the test if it has not returned within 2s.
func runFollow(t *testing.T, ctx context.Context, f logFollow) bool {
	t.Helper()
	done := make(chan bool, 1)
	go func() { done <- followLog(ctx, f) }()
	select {
	case gone := <-done:
		return gone
	case <-time.After(2 * time.Second):
		t.Fatal("followLog never returned: the owner check was starved")
		return false
	}
}

// @scenario "An owner whose output is its own stack log never copies the log into itself"
func TestFollowingTheStackLogNeverCopiesItIntoItself(t *testing.T) {
	t.Run("given stdout is the stack log itself, then the follow prints to io.Discard", func(t *testing.T) {
		path := filepath.Join(t.TempDir(), "stack.log")
		out, err := os.OpenFile(path, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600)
		if err != nil {
			t.Fatal(err)
		}
		defer func() { _ = out.Close() }()
		log, err := os.Open(path)
		if err != nil {
			t.Fatal(err)
		}
		defer func() { _ = log.Close() }()
		if followSink(out, log) != io.Discard {
			t.Error("want io.Discard when stdout and the log are the same file")
		}
	})
	t.Run("given stdout is another file, then the follow prints to it", func(t *testing.T) {
		dir := t.TempDir()
		out, err := os.Create(filepath.Join(dir, "out"))
		if err != nil {
			t.Fatal(err)
		}
		defer func() { _ = out.Close() }()
		log, err := os.Create(filepath.Join(dir, "stack.log"))
		if err != nil {
			t.Fatal(err)
		}
		defer func() { _ = log.Close() }()
		if followSink(out, log) != io.Writer(out) {
			t.Error("want stdout when it is not the log")
		}
	})
	t.Run("given a log that never reaches EOF, when the stack stops being ours, then the owner check still fires", func(t *testing.T) {
		gone := runFollow(t, context.Background(), logFollow{
			src: endlessLog{}, out: io.Discard, every: 5 * time.Millisecond, isOwner: ownerFor(1),
		})
		if !gone {
			t.Error("want the follow to end because the owner is gone")
		}
	})
	t.Run("given stdout is the log, when a line lands and the owner goes, then the log does not grow past that line", func(t *testing.T) {
		path := filepath.Join(t.TempDir(), "stack.log")
		out, err := os.OpenFile(path, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600)
		if err != nil {
			t.Fatal(err)
		}
		defer func() { _ = out.Close() }()
		log, err := os.Open(path)
		if err != nil {
			t.Fatal(err)
		}
		defer func() { _ = log.Close() }()
		line := "keeper: services starting\n"
		if _, err := out.WriteString(line); err != nil {
			t.Fatal(err)
		}
		runFollow(t, context.Background(), logFollow{
			src: log, out: followSink(out, log), every: 5 * time.Millisecond, isOwner: ownerFor(1),
		})
		fi, err := os.Stat(path)
		if err != nil {
			t.Fatal(err)
		}
		if fi.Size() != int64(len(line)) {
			t.Errorf("log is %d bytes, want %d: the follow copied the log into itself", fi.Size(), len(line))
		}
	})
	t.Run("given the follow is stopped, then it reports that so the caller downs the stack", func(t *testing.T) {
		ctx, cancel := context.WithCancel(context.Background())
		cancel()
		if runFollow(t, ctx, logFollow{src: endlessLog{}, out: io.Discard, every: time.Hour, isOwner: ownerFor(1 << 30)}) {
			t.Error("want a stopped follow, not an owner gone")
		}
	})
}
