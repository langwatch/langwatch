package cmd

import (
	"context"
	"errors"
	"io"
	"os"
	"time"

	"golang.org/x/sys/unix"

	"github.com/langwatch/langwatch/tools/thuishaven/app"
	"github.com/langwatch/langwatch/tools/thuishaven/domain"
)

// runKeep is the hidden `haven keep <slug>`, the stack's keeper (section 11.1
// of dev/docs/plans/haven-one-go-process-2026-10-09.md). The up's base
// environment replaces this process's own before any lane starts; it is never
// printed.
func runKeep(ctx context.Context, d deps, inv invocation) error {
	if len(inv.args) != 1 {
		return errors.New("usage: haven keep <slug>")
	}
	plan, err := d.orch.ReadKeeperPlan(inv.args[0])
	if err != nil {
		return err
	}
	app.ApplyPlanEnv(plan)
	// The keeper boots the stack: its runs count as that boot's own work while
	// someone waits on it (domain.ResolveCapacity).
	_ = os.Setenv("HAVEN_BOOT", inv.args[0])
	return d.orch.Keep(ctx, inv.args[0], plan)
}

// isSessionLeader is true for an up started under Setsid (`-d`, the terminal
// viewer's child, the hub): it hands over and exits, owning nothing.
func isSessionLeader() bool {
	sid, err := unix.Getsid(0)
	return err == nil && sid == os.Getpid()
}

// detachedMarker is set on the child startDetachedUp backgrounds. Without it,
// under `go run` isSessionLeader alone took that child for a foreground up: it
// owned the stack and followed its own log.
const detachedMarker = domain.DetachedUpMarker

// isForegroundUp is whether this up stays the stack's owner after the hand-over.
func isForegroundUp(sessionLeader, detached bool) bool { return !sessionLeader && !detached }

// takeDetachedMarker reports the marker and clears it, so nothing the stack
// starts inherits it and mistakes itself for the detached child.
func takeDetachedMarker() bool {
	v := os.Getenv(detachedMarker)
	_ = os.Unsetenv(detachedMarker)
	return v == "1"
}

// followChunkBytes bounds one copy between owner checks: a log that never
// reaches EOF must not starve the check.
const followChunkBytes = 4 << 20

// followAsOwner is the foreground up after its hand-over (D7): it prints the
// keeper's log until it is stopped or its launching group goes, then downs
// the stack. A stack it does not own, or one downed elsewhere, ends it quietly.
func followAsOwner(ctx context.Context, d deps) error {
	slug, err := d.orch.ResolveSlug(d.params)
	if err != nil {
		return err
	}
	self := os.Getpid()
	if !d.orch.IsStackOwner(slug, self) {
		return nil
	}
	f, err := os.Open(stackLogPath(d.worktree, slug))
	if err != nil {
		return err
	}
	defer func() { _ = f.Close() }()
	_, _ = f.Seek(0, io.SeekEnd)
	ownerGone := followLog(ctx, logFollow{
		src:     f,
		out:     followSink(os.Stdout, f),
		every:   300 * time.Millisecond,
		isOwner: func() bool { return d.orch.IsStackOwner(slug, self) },
	})
	if ownerGone {
		return nil
	}
	return d.orch.Down(context.WithoutCancel(ctx), d.params, false)
}

// logFollow is one follow of the stack log: what it reads, where it prints,
// and how often it asks whether this up still owns the stack.
type logFollow struct {
	src     io.Reader
	out     io.Writer
	every   time.Duration
	isOwner func() bool
}

// followLog copies src to out until ctx ends (false) or the stack stops being
// this up's (true).
func followLog(ctx context.Context, f logFollow) bool {
	t := time.NewTicker(f.every)
	defer t.Stop()
	for {
		_, _ = io.Copy(f.out, io.LimitReader(f.src, followChunkBytes))
		select {
		case <-ctx.Done():
			return false
		case <-t.C:
			if !f.isOwner() {
				return true
			}
		}
	}
}

// followSink is where the follow prints: out, unless out is the log itself,
// where each read would be appended back onto the file it came from, forever.
// The follow keeps running on io.Discard: an owner that exits downs its stack.
func followSink(out, log *os.File) io.Writer {
	outInfo, outErr := out.Stat()
	logInfo, logErr := log.Stat()
	if outErr == nil && logErr == nil && os.SameFile(outInfo, logInfo) {
		return io.Discard
	}
	return out
}
