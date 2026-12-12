package app

import (
	"errors"
	"io"
	"io/fs"
	"os"
	"strconv"

	"go.uber.org/zap"

	"github.com/langwatch/langwatch/tools/thuishaven/domain"
)

// stackLogMaxBytesEnv overrides the stack-log cap so a test can reach rotation
// without writing 2 GB.
const stackLogMaxBytesEnv = "HAVEN_STACK_LOG_MAX_BYTES"

// stackLogCap resolves the cap once, when the daemon starts: a positive integer
// byte count from the environment, else the 2 GB default. An invalid value
// warns once and falls back; unset or empty falls back silently.
func (o *Orchestrator) stackLogCap() int64 {
	raw := os.Getenv(stackLogMaxBytesEnv)
	if raw == "" {
		return domain.StackLogMaxBytes
	}
	n, err := strconv.ParseInt(raw, 10, 64)
	if err != nil || n <= 0 {
		o.log.Warn("ignoring invalid "+stackLogMaxBytesEnv+", using the default",
			zap.String("value", raw), zap.Int64("default", domain.StackLogMaxBytes))
		return domain.StackLogMaxBytes
	}
	return n
}

// capStackLogs rotates every registered stack's combined log once it outgrows
// maxBytes, recording each rotation like any other reclamation.
func (o *Orchestrator) capStackLogs(maxBytes int64) {
	for _, s := range o.store.Stacks() {
		if s.WorktreeDir == "" {
			continue
		}
		_, path := domain.StackLogPaths(s.WorktreeDir, s.Slug)
		rotated, err := rotateCopyTruncate(path, maxBytes)
		if err != nil {
			o.log.Warn("could not rotate stack log", zap.String("slug", s.Slug), zap.Error(err))
			continue
		}
		if rotated > 0 {
			o.recordReap("stack log", s.Slug, domain.HumanBytes(rotated)+" rotated to .1 past its cap")
			o.log.Info("rotated oversized stack log", zap.String("slug", s.Slug), zap.Int64("bytes", rotated))
		}
	}
}

// rotateCopyTruncate copies a log past maxBytes to <path>.1 and empties it in
// place. Not a rename: every writer holds an inherited O_APPEND descriptor, which
// would follow the renamed file and grow .1 without end; emptying the same inode
// lands their next write at offset 0. Returns the bytes rotated, 0 under the cap.
func rotateCopyTruncate(path string, maxBytes int64) (int64, error) {
	fi, err := os.Stat(path)
	if errors.Is(err, fs.ErrNotExist) {
		return 0, nil
	}
	if err != nil || fi.Size() <= maxBytes {
		return 0, err
	}
	src, err := os.Open(path)
	if err != nil {
		return 0, err
	}
	defer func() { _ = src.Close() }()
	// Owner-only, like the live log: it carries seeded credentials.
	dst, err := os.OpenFile(path+".1", os.O_CREATE|os.O_TRUNC|os.O_WRONLY, 0o600)
	if err != nil {
		return 0, err
	}
	_ = dst.Chmod(0o600)
	// Bounded by the size seen: a writer outpacing the copy must not keep it from ending.
	n, copyErr := io.Copy(dst, io.LimitReader(src, fi.Size()))
	if err := errors.Join(copyErr, dst.Close()); err != nil {
		return 0, err
	}
	if err := os.Truncate(path, 0); err != nil {
		return 0, err
	}
	return n, nil
}
