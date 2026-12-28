package migrationorder

import (
	"bytes"
	"context"
	"fmt"
	"os/exec"
	"slices"
	"strconv"
	"strings"
)

// Repo reads migration entries out of a git repository.
type Repo struct {
	Root string
}

// Inputs collects every migration set as it looks against baseRef.
//
// Ordering is judged against the tip of baseRef rather than the merge base: a
// branch is stale exactly when the base branch has moved ahead of it, so the
// merge base would be blind to the failure this check exists to catch.
//
// releasedRefs name release lines besides baseRef; their entries are history
// (see Input.Released).
func (r Repo) Inputs(ctx context.Context, baseRef string, releasedRefs ...string) ([]Input, error) {
	mergeBase, err := r.git(ctx, "merge-base", baseRef, "HEAD")
	if err != nil {
		return nil, err
	}
	mergeBase = strings.TrimSpace(mergeBase)

	inputs := make([]Input, 0, len(Sets))
	for i := range Sets {
		in, err := r.input(ctx, Sets[i], comparedRefs{base: baseRef, mergeBase: mergeBase, released: releasedRefs})
		if err != nil {
			return nil, err
		}
		inputs = append(inputs, in)
	}
	return inputs, nil
}

// comparedRefs are the refs one check run reads a migration set at.
type comparedRefs struct {
	base      string
	mergeBase string
	released  []string
}

// input reads one migration set at every ref the check compares.
func (r Repo) input(ctx context.Context, set Set, refs comparedRefs) (Input, error) {
	in := Input{Set: set, BaseRef: refs.base, ReleasedRefs: refs.released}
	var err error
	if in.Base, err = r.entriesAtAny(ctx, refs.base, set); err != nil {
		return Input{}, err
	}
	if in.Head, err = r.entriesAt(ctx, "HEAD", set.Directory); err != nil {
		return Input{}, err
	}
	if in.MergeBase, err = r.entriesAtAny(ctx, refs.mergeBase, set); err != nil {
		return Input{}, err
	}
	if in.Touched, err = r.touchedSince(ctx, refs.base, set.Directory); err != nil {
		return Input{}, err
	}
	if in.Released, err = r.releasedEntries(ctx, set, refs.released); err != nil {
		return Input{}, err
	}
	if in.Misplaced, err = r.misplacedEntries(ctx, set); err != nil {
		return Input{}, err
	}
	if in.Diverged, err = r.divergedPorts(ctx, in, refs.released); err != nil {
		return Input{}, err
	}
	if in.Copies, err = r.copiesOf(ctx, in); err != nil {
		return Input{}, err
	}
	if in.AddedAt, err = r.addedAtOf(ctx, in); err != nil {
		return Input{}, err
	}
	return in, nil
}

// releasedEntries reads the set's entries on every release line.
func (r Repo) releasedEntries(ctx context.Context, set Set, refs []string) ([]string, error) {
	var released []string
	for _, ref := range refs {
		entries, err := r.entriesAtAny(ctx, ref, set)
		if err != nil {
			return nil, err
		}
		released = append(released, entries...)
	}
	return released, nil
}

// divergedPorts compares every released entry the branch head carries, and the
// base branch does not, with each release line's copy of it, wherever that copy
// lives there: the set's directory or one it previously lived at. Git object ids
// stand for the contents, a blob for a ClickHouse file and a tree for a Prisma
// directory.
func (r Repo) divergedPorts(ctx context.Context, in Input, refs []string) ([]Divergence, error) {
	var diverged []Divergence
	for _, entry := range portedEntries(in) {
		divergence, found, err := r.divergence(ctx, setEntry{set: in.Set, entry: entry}, refs)
		if err != nil {
			return nil, err
		}
		if found {
			diverged = append(diverged, divergence)
		}
	}
	return diverged, nil
}

// setEntry is one migration entry of a set.
type setEntry struct {
	set   Set
	entry string
}

// divergence reports the first release line whose copy of p differs from the
// branch head's.
func (r Repo) divergence(ctx context.Context, p setEntry, refs []string) (Divergence, bool, error) {
	head, err := r.objectID(ctx, "HEAD", p.set.Directory+"/"+p.entry)
	if err != nil {
		return Divergence{}, false, err
	}
	for _, ref := range refs {
		path, released, err := r.copyAt(ctx, ref, p)
		if err != nil {
			return Divergence{}, false, err
		}
		if path != "" && released != head {
			return Divergence{Entry: p.entry, Ref: ref, Path: path}, true, nil
		}
	}
	return Divergence{}, false, nil
}

// copyAt finds p on ref under the set's directory or a previous one,
// returning its path and object id, or an empty path when ref lacks it.
func (r Repo) copyAt(ctx context.Context, ref string, p setEntry) (string, string, error) {
	for _, directory := range slices.Concat([]string{p.set.Directory}, p.set.PreviousDirectories) {
		entries, err := r.entriesAt(ctx, ref, directory)
		if err != nil {
			return "", "", err
		}
		if !slices.Contains(entries, p.entry) {
			continue
		}
		path := directory + "/" + p.entry
		id, err := r.objectID(ctx, ref, path)
		if err != nil {
			return "", "", err
		}
		return path, id, nil
	}
	return "", "", nil
}

// copiesOf pairs each renumber candidate, as the base tip has it, with every
// entry the branch head adds that has the same object id, and so the same bytes.
func (r Repo) copiesOf(ctx context.Context, in Input) ([]Copy, error) {
	candidates := renumberCandidates(in)
	if len(candidates) == 0 {
		return nil, nil
	}
	added, err := r.headEntriesByID(ctx, in.Set, addedEntries(in))
	if err != nil {
		return nil, err
	}
	var copies []Copy
	for _, entry := range candidates {
		path, id, err := r.copyAt(ctx, in.BaseRef, setEntry{set: in.Set, entry: entry})
		if err != nil {
			return nil, err
		}
		if path == "" {
			continue
		}
		for _, to := range added[id] {
			copies = append(copies, Copy{From: entry, To: to})
		}
	}
	return copies, nil
}

// addedAtOf reads when each renumber candidate and its base twins first
// reached the base branch, leaving out an entry whose add commit git cannot find.
func (r Repo) addedAtOf(ctx context.Context, in Input) (map[string]int64, error) {
	var entries []string
	for _, candidate := range renumberCandidates(in) {
		entries = append(entries, candidate)
		entries = append(entries, baseTwins(in, candidate)...)
	}
	slices.Sort(entries)
	addedAt := map[string]int64{}
	for _, entry := range slices.Compact(entries) {
		at, found, err := r.addedAt(ctx, in.BaseRef, setEntry{set: in.Set, entry: entry})
		if err != nil {
			return nil, err
		}
		if found {
			addedAt[entry] = at
		}
	}
	return addedAt, nil
}

// addedAt is the earliest commit time at which ref's first-parent line added p
// under the set's directory or a previous one: when the base branch itself, not
// the branch p was written on, first carried it. A later move between set
// directories is a second add, and the earliest one wins over it.
func (r Repo) addedAt(ctx context.Context, ref string, p setEntry) (int64, bool, error) {
	args := []string{"log", "--first-parent", "--no-renames", "--diff-filter=A", "--format=%ct", "--end-of-options", ref, "--"}
	for _, directory := range slices.Concat([]string{p.set.Directory}, p.set.PreviousDirectories) {
		args = append(args, directory+"/"+p.entry)
	}
	out, err := r.git(ctx, args...)
	if err != nil {
		return 0, false, err
	}
	var earliest int64
	found := false
	for _, line := range lines(out) {
		at, err := strconv.ParseInt(line, 10, 64)
		if err != nil {
			return 0, false, fmt.Errorf("commit time %q for %s: %w", line, p.entry, err)
		}
		if !found || at < earliest {
			earliest, found = at, true
		}
	}
	return earliest, found, nil
}

// headEntriesByID groups the set's entries at HEAD by their object id.
func (r Repo) headEntriesByID(ctx context.Context, set Set, entries []string) (map[string][]string, error) {
	byID := map[string][]string{}
	for _, entry := range entries {
		id, err := r.objectID(ctx, "HEAD", set.Directory+"/"+entry)
		if err != nil {
			return nil, err
		}
		byID[id] = append(byID[id], entry)
	}
	return byID, nil
}

func (r Repo) objectID(ctx context.Context, ref, path string) (string, error) {
	out, err := r.git(ctx, "rev-parse", "--verify", "--end-of-options", ref+":"+path)
	if err != nil {
		return "", err
	}
	return strings.TrimSpace(out), nil
}

// misplacedEntries lists the entries under the set's forbidden roots at HEAD,
// as repository-relative paths.
func (r Repo) misplacedEntries(ctx context.Context, set Set) ([]string, error) {
	var misplaced []string
	for _, directory := range set.ForbiddenDirectories {
		entries, err := r.entriesAt(ctx, "HEAD", directory)
		if err != nil {
			return nil, err
		}
		for _, entry := range entries {
			misplaced = append(misplaced, directory+"/"+entry)
		}
	}
	return misplaced, nil
}

// entriesAtAny reads the set's entries at ref from its current directory and
// every previous one, so a branch that only relocates merged migrations (a repo
// restructure) does not see them as newly added.
func (r Repo) entriesAtAny(ctx context.Context, ref string, set Set) ([]string, error) {
	entries, err := r.entriesAt(ctx, ref, set.Directory)
	if err != nil {
		return nil, err
	}
	for _, dir := range set.PreviousDirectories {
		previous, err := r.entriesAt(ctx, ref, dir)
		if err != nil {
			return nil, err
		}
		entries = append(entries, previous...)
	}
	slices.Sort(entries)
	return slices.Compact(entries), nil
}

func (r Repo) entriesAt(ctx context.Context, ref, directory string) ([]string, error) {
	out, err := r.git(ctx, "ls-tree", "-r", "--name-only", ref, "--", directory)
	if err != nil {
		return nil, err
	}
	return TopLevelEntries(lines(out), directory), nil
}

func (r Repo) touchedSince(ctx context.Context, baseRef, directory string) ([]string, error) {
	// --no-renames: rename detection would report only the destination path,
	// letting a renamed merged migration slip past the immutability guard. As
	// delete-plus-add, the merged name stays visible here.
	out, err := r.git(ctx, "diff", "--name-only", "--no-renames", "--diff-filter=MDR", baseRef+"...HEAD", "--", directory)
	if err != nil {
		return nil, err
	}
	return TopLevelEntries(lines(out), directory), nil
}

func (r Repo) git(ctx context.Context, args ...string) (string, error) {
	cmd := exec.CommandContext(ctx, "git", append([]string{"-C", r.Root}, args...)...) //nolint:gosec // argv array, no shell; fixed git subcommands with CI-controlled refs
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	out, err := cmd.Output()
	if err != nil {
		return "", fmt.Errorf("git %s: %w: %s", strings.Join(args, " "), err, strings.TrimSpace(stderr.String()))
	}
	return string(out), nil
}

// TopLevelEntries reduces git paths to the migration entries directly under
// directory: a file for ClickHouse, a directory for Prisma.
func TopLevelEntries(paths []string, directory string) []string {
	prefix := directory + "/"
	seen := map[string]bool{}
	var entries []string
	for _, path := range paths {
		if !strings.HasPrefix(path, prefix) {
			continue
		}
		entry, _, _ := strings.Cut(strings.TrimPrefix(path, prefix), "/")
		if entry == "" || entry == "migration_lock.toml" || seen[entry] {
			continue
		}
		seen[entry] = true
		entries = append(entries, entry)
	}
	slices.Sort(entries)
	return entries
}

func lines(out string) []string {
	out = strings.TrimSpace(out)
	if out == "" {
		return nil
	}
	return strings.Split(out, "\n")
}
