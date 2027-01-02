package releasediff

import (
	"bytes"
	"context"
	"fmt"
	"os/exec"
	"strings"
)

// Repository is the git checkout at a path.
type Repository string

// Read lists what changed between two commits.
func (r Repository) Read(ctx context.Context, from, to string) ([]Change, error) {
	raw, err := r.git(ctx, "diff", "--raw", "--no-abbrev", "--no-renames", "--no-ext-diff", "-z", from, to, "--")
	if err != nil {
		return nil, err
	}
	fields := strings.Split(strings.TrimSuffix(raw, "\x00"), "\x00")
	if raw == "" {
		return nil, nil
	}
	if len(fields)%2 != 0 {
		return nil, fmt.Errorf("git diff --raw printed %d fields, want pairs", len(fields))
	}
	changes := make([]Change, 0, len(fields)/2)
	for i := 0; i < len(fields); i += 2 {
		change, err := r.readChange(ctx, fields[i], fields[i+1])
		if err != nil {
			return nil, err
		}
		changes = append(changes, change)
	}
	return changes, nil
}

// readChange reads both sides of one `:oldmode newmode oldblob newblob status` record.
func (r Repository) readChange(ctx context.Context, record, file string) (Change, error) {
	parts := strings.Fields(strings.TrimPrefix(record, ":"))
	if len(parts) != 5 {
		return Change{}, fmt.Errorf("git diff --raw record %q: want 5 fields", record)
	}
	change := Change{Path: file, OldMode: parts[0], NewMode: parts[1]}
	var err error
	if change.Old, err = r.blob(ctx, parts[0], parts[2]); err != nil {
		return Change{}, err
	}
	change.New, err = r.blob(ctx, parts[1], parts[3])
	return change, err
}

func (r Repository) blob(ctx context.Context, mode, id string) (string, error) {
	// Only a regular file is compared; a link, a submodule or a missing side has no content here.
	if mode != regularFile {
		return "", nil
	}
	return r.git(ctx, "cat-file", "blob", id)
}

func (r Repository) git(ctx context.Context, args ...string) (string, error) {
	cmd := exec.CommandContext(ctx, "git", args...)
	cmd.Dir = string(r)
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	out, err := cmd.Output()
	if err != nil {
		return "", fmt.Errorf("git %s: %w: %s", strings.Join(args, " "), err, strings.TrimSpace(stderr.String()))
	}
	return string(out), nil
}
