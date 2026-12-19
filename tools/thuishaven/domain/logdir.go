package domain

import "path/filepath"

// HavenLogsRoot is where a worktree's own logs live: <worktree>/.haven/logs
// (ruling 2026-09-29). It is rooted in the checkout or worktree the stack runs
// from, not the shared haven home, so removing that directory — a `haven
// destroy`, or a tool simply deleting its own worktree —
// takes every log it ever wrote with it.
func HavenLogsRoot(worktreeDir string) string {
	return filepath.Join(worktreeDir, ".haven", "logs")
}

// StackLogPaths is where one stack's logs live under HavenLogsRoot: dir is its
// per-service capture directory (and job journal), combined is the single file
// a detached `haven up` streams its own output into.
func StackLogPaths(worktreeDir, slug string) (dir, combined string) {
	root := HavenLogsRoot(worktreeDir)
	return filepath.Join(root, slug), filepath.Join(root, slug+".log")
}

// StackLogMaxBytes is the most a stack's combined log may grow to before the
// daemon rotates it, keeping one generation (<slug>.log.1): about 4 GB at most.
// A detached up that followed its own log filled it to 213 GB.
const StackLogMaxBytes int64 = 2 << 30

// GatewaySpendSpoolDir is one stack's own gateway spend spool, in the owner-only run
// dir beside the logs, so two stacks' gateways never drain each other's spend.
func GatewaySpendSpoolDir(worktreeDir, slug string) string {
	return filepath.Join(filepath.Dir(HavenLogsRoot(worktreeDir)), "run", slug, "gateway-spend-spool")
}
