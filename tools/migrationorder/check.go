package migrationorder

import (
	"cmp"
	"fmt"
	"regexp"
	"slices"
	"strconv"
	"strings"
)

// Input is one migration set seen from three refs: the tip of the base branch,
// the branch head, and the merge base the branch forked at.
type Input struct {
	Set Set
	// BaseRef is the ref being compared against, e.g. "origin/main". It names the
	// branch in the findings and in the commands that fix them.
	BaseRef string
	// Base are the entries on the tip of the base branch.
	Base []string
	// Head are the entries on the branch head.
	Head []string
	// MergeBase are the entries that existed where the branch forked.
	MergeBase []string
	// Touched are the entries the branch modified, renamed or deleted.
	Touched []string
	// Misplaced are migration entries present under a forbidden, non-canonical
	// root at the branch head. Values are repository-relative paths.
	Misplaced []string
	// Released are the entries on release lines other than the base branch
	// (origin/main for a PR into a long-running branch). A migration that has
	// shipped there has run on real databases under that exact name, so a
	// branch carrying it is porting history, not adding a migration, and it
	// must keep the name.
	Released []string
	// ReleasedRefs name the release lines Released was read from, for findings.
	ReleasedRefs []string
	// Diverged are released entries the branch head carries with contents that
	// differ from the release line's copy. The name alone does not make a port
	// history: databases that ran the release recorded that name for its SQL.
	Diverged []Divergence
	// Copies are the entries the branch head adds whose contents are identical
	// to a touched base entry's, read only for renumberCandidates.
	Copies []Copy
	// AddedAt is the commit time each renumber candidate and every base entry
	// sharing its key first reached the base branch, read only for addedLast.
	// An entry whose add commit git cannot find is absent.
	AddedAt map[string]int64
}

// Copy is an entry the branch head adds with the contents From had on base.
type Copy struct {
	From string
	To   string
}

// Divergence is a released migration the branch carries with other contents.
type Divergence struct {
	// Entry is the migration name, as it appears under the set's directory.
	Entry string
	// Ref is the release line whose copy differs.
	Ref string
	// Path is the repository-relative path of the copy on Ref, which may sit
	// under one of the set's previous directories.
	Path string
}

// Finding is one migration that is out of order, and how to fix it.
type Finding struct {
	Set string `json:"set"`
	// Entry is the migration at fault.
	Entry string `json:"entry"`
	// Problem is one plain sentence.
	Problem string `json:"problem"`
	// Fix is the shell command that resolves it, empty when the fix is a naming
	// decision only the author can make.
	Fix string `json:"fix"`
}

// Check reports the migrations the branch adds that are out of order.
//
// Only what the branch adds is judged. Migrations already on the base branch are
// history and stay as they are, save one repair: moving, unchanged, the
// later-merged of two goose files sharing a key to a free key (renumbered).
func Check(in Input) []Finding {
	var findings []Finding

	for _, misplaced := range slices.Sorted(slices.Values(in.Misplaced)) {
		entry := misplacedEntry(misplaced, in.Set)
		fix := fmt.Sprintf("git mv %s %s", shellArg(misplaced), shellArg(in.Set.Directory+"/"+entry))
		problem := fmt.Sprintf("is outside the canonical migration root %s", in.Set.Directory)
		if slices.Contains(in.Head, entry) {
			problem = fmt.Sprintf("duplicates %s under the canonical migration root", entry)
			fix = fmt.Sprintf("git rm -r %s", shellArg(misplaced))
		}
		findings = append(findings, Finding{
			Set:     in.Set.Name,
			Entry:   misplaced,
			Problem: problem,
			Fix:     fix,
		})
	}

	existing := map[string]bool{}
	for _, entry := range slices.Concat(in.Base, in.MergeBase, in.Released) {
		existing[entry] = true
	}

	base := strings.TrimPrefix(in.BaseRef, "origin/")

	// Keys are taken by everything ever seen on either ref: a migration deleted
	// from the base branch after this branch forked has still run somewhere, so
	// its key is not free to reuse.
	taken, highest := keysOf(slices.Concat(in.Base, in.MergeBase), in.Set)

	// A released migration the branch ports keeps its name, and with it its key:
	// a migration the branch adds may not share that key either.
	portedKeys, highestPorted := keysOf(portedEntries(in), in.Set)

	// Every key on a release line, ported or not: where the set's database
	// keeps one row per key, none of them is free (Set.ReleaseKeysTaken).
	releasedKeys, highestReleased := keysOf(in.Released, in.Set)

	var added []migration
	var addedFindings []Finding
	for _, entry := range addedEntries(in) {
		key, ok := keyOf(entry, in.Set)
		if !ok {
			addedFindings = append(addedFindings, Finding{
				Set:     in.Set.Name,
				Entry:   entry,
				Problem: fmt.Sprintf("has no ordering key, so it has no place in the sequence — migrations are named %s", in.Set.Format),
			})
			continue
		}
		added = append(added, migration{entry: entry, key: key})
	}
	slices.SortFunc(added, func(a, b migration) int { return cmp.Compare(a.key, b.key) })

	// Suggested keys are handed out above everything in play — the newest on the
	// base branch, the released migrations this branch ports, and anything this
	// branch already numbered — so a suggestion never lands on a key that is
	// itself taken, and two clashing migrations get two different answers.
	free := max(highest, highestPorted)
	if in.Set.ReleaseKeysTaken {
		free = max(free, highestReleased)
	}
	for _, m := range added {
		free = max(free, m.key)
	}
	suggest := func(entry string) string {
		free++
		_, suffix, _ := strings.Cut(entry, "_")
		return fmt.Sprintf("git mv %s %s%s%s",
			shellArg(in.Set.Directory+"/"+entry),
			shellArg(in.Set.Directory+"/"), in.Set.Render(free), shellArg("_"+suffix))
	}

	for _, m := range added {
		twin := slices.ContainsFunc(added, func(other migration) bool {
			return other.key == m.key && other.entry != m.entry
		})

		switch {
		case in.Set.RetiredKeys[m.key] != "":
			addedFindings = append(addedFindings, Finding{
				Set:     in.Set.Name,
				Entry:   m.entry,
				Problem: fmt.Sprintf("takes key %d, which is retired (%s), and a database already past it would skip this file", m.key, in.Set.RetiredKeys[m.key]),
				Fix:     suggest(m.entry),
			})
		case taken[m.key] != "":
			addedFindings = append(addedFindings, Finding{
				Set:     in.Set.Name,
				Entry:   m.entry,
				Problem: fmt.Sprintf("takes key %d, which %s already took on %s", m.key, taken[m.key], base),
				Fix:     suggest(m.entry),
			})
		case m.key < highest:
			addedFindings = append(addedFindings, Finding{
				Set:     in.Set.Name,
				Entry:   m.entry,
				Problem: fmt.Sprintf("is numbered below %d, the newest migration on %s, so it runs out of order or not at all", highest, base),
				Fix:     suggest(m.entry),
			})
		case portedKeys[m.key] != "":
			addedFindings = append(addedFindings, Finding{
				Set:     in.Set.Name,
				Entry:   m.entry,
				Problem: fmt.Sprintf("shares key %d with %s, a released migration this branch ports", m.key, portedKeys[m.key]),
				Fix:     suggest(m.entry),
			})
		case in.Set.ReleaseKeysTaken && releasedKeys[m.key] != "":
			addedFindings = append(addedFindings, Finding{
				Set:   in.Set.Name,
				Entry: m.entry,
				Problem: fmt.Sprintf("takes key %d, which %s already took on %s, released or not, and one database cannot record two migrations at one version",
					m.key, releasedKeys[m.key], strings.Join(in.ReleasedRefs, ", ")),
				Fix: suggest(m.entry),
			})
		case twin:
			addedFindings = append(addedFindings, Finding{
				Set:     in.Set.Name,
				Entry:   m.entry,
				Problem: fmt.Sprintf("shares key %d with another migration in this branch", m.key),
				Fix:     suggest(m.entry),
			})
		}
	}

	flagged := map[string]bool{}
	for _, finding := range addedFindings {
		flagged[finding.Entry] = true
	}

	for _, entry := range slices.Sorted(slices.Values(in.Touched)) {
		if existing[entry] && !renumbered(in, entry, flagged) {
			findings = append(findings, Finding{
				Set:     in.Set.Name,
				Entry:   entry,
				Problem: "already merged, and migrations that have run somewhere cannot change",
				Fix:     fmt.Sprintf("git checkout %s -- %s", in.BaseRef, shellArg(in.Set.Directory+"/"+entry)),
			})
		}
	}

	for _, divergence := range slices.SortedFunc(slices.Values(in.Diverged), func(a, b Divergence) int {
		return cmp.Compare(a.Entry, b.Entry)
	}) {
		findings = append(findings, Finding{
			Set:     in.Set.Name,
			Entry:   divergence.Entry,
			Problem: fmt.Sprintf("differs from %s:%s, and migrations that have run somewhere cannot change", divergence.Ref, divergence.Path),
			Fix:     restoreReleased(divergence, in.Set),
		})
	}

	return append(findings, addedFindings...)
}

// addedEntries are the head entries no ref in play already had, sorted.
func addedEntries(in Input) []string {
	existing := map[string]bool{}
	for _, entry := range slices.Concat(in.Base, in.MergeBase, in.Released) {
		existing[entry] = true
	}
	var added []string
	for _, entry := range slices.Sorted(slices.Values(in.Head)) {
		if !existing[entry] {
			added = append(added, entry)
		}
	}
	return added
}

// renumberCandidates are the touched entries whose move could repair a key
// the base tip holds twice in a set whose runner refuses that: gone from the
// head, never released, and with a sibling on that key the branch leaves alone.
func renumberCandidates(in Input) []string {
	if !in.Set.ReleaseKeysTaken {
		return nil
	}
	var candidates []string
	for _, entry := range slices.Sorted(slices.Values(in.Touched)) {
		if !slices.Contains(in.Base, entry) || slices.Contains(in.Head, entry) || slices.Contains(in.Released, entry) {
			continue
		}
		if slices.ContainsFunc(baseTwins(in, entry), func(twin string) bool {
			return !slices.Contains(in.Touched, twin)
		}) {
			candidates = append(candidates, entry)
		}
	}
	return candidates
}

// baseTwins are the other base entries sharing entry's key.
func baseTwins(in Input, entry string) []string {
	key, ok := keyOf(entry, in.Set)
	if !ok {
		return nil
	}
	var twins []string
	for _, other := range in.Base {
		otherKey, ok := keyOf(other, in.Set)
		if ok && otherKey == key && other != entry {
			twins = append(twins, other)
		}
	}
	return twins
}

// addedLast reports whether entry reached the base branch strictly after every
// other base entry on its key: a database built from base in between recorded
// the key for the earlier one, so only the later copy may move. A tie or an
// unknown time could be either, and refuses.
func addedLast(in Input, entry string) bool {
	at, ok := in.AddedAt[entry]
	if !ok {
		return false
	}
	for _, twin := range baseTwins(in, entry) {
		if twinAt, known := in.AddedAt[twin]; !known || twinAt >= at {
			return false
		}
	}
	return true
}

// renumbered reports whether the branch moved entry, the later-merged renumber
// candidate on its key, to exactly one added entry with its contents, which no
// other entry moved to and which passes every added-entry rule (flagged holds
// the ones that did not).
func renumbered(in Input, entry string, flagged map[string]bool) bool {
	if !renumberable(in, entry) {
		return false
	}
	var targets []string
	for _, c := range in.Copies {
		if c.From == entry {
			targets = append(targets, c.To)
		}
	}
	if len(targets) != 1 || flagged[targets[0]] || !slices.Contains(addedEntries(in), targets[0]) {
		return false
	}
	sources := 0
	for _, c := range in.Copies {
		if c.To == targets[0] {
			sources++
		}
	}
	return sources == 1
}

// renumberable reports whether entry is a renumber candidate that merged after
// every twin on its key.
func renumberable(in Input, entry string) bool {
	return slices.Contains(renumberCandidates(in), entry) && addedLast(in, entry)
}

// portedEntries are the released entries the branch head carries that the base
// branch never had: migrations the branch ports from a release line.
func portedEntries(in Input) []string {
	onBase := map[string]bool{}
	for _, entry := range slices.Concat(in.Base, in.MergeBase) {
		onBase[entry] = true
	}
	var ported []string
	for _, entry := range in.Head {
		if !onBase[entry] && slices.Contains(in.Released, entry) {
			ported = append(ported, entry)
		}
	}
	return ported
}

// restoreReleased is the command that puts the release line's copy of a
// diverged migration back under the set's directory.
func restoreReleased(divergence Divergence, set Set) string {
	target := set.Directory + "/" + divergence.Entry
	if divergence.Path == target {
		return fmt.Sprintf("git checkout %s -- %s", shellArg(divergence.Ref), shellArg(target))
	}
	return fmt.Sprintf("git rm -r -q %s && git checkout %s -- %s && git mv %s %s",
		shellArg(target), shellArg(divergence.Ref), shellArg(divergence.Path),
		shellArg(divergence.Path), shellArg(target))
}

func misplacedEntry(misplaced string, set Set) string {
	for _, directory := range set.ForbiddenDirectories {
		if entry, found := strings.CutPrefix(misplaced, directory+"/"); found {
			return entry
		}
	}
	return misplaced
}

type migration struct {
	entry string
	key   int64
}

var plainArg = regexp.MustCompile(`^[A-Za-z0-9._/-]+$`)

// shellArg single-quotes s unless it needs no quoting. Entry names are chosen
// by the PR under review, and the findings end up in a bot comment as commands
// to copy-paste — a hostile name must not smuggle an expansion into them.
func shellArg(s string) string {
	if plainArg.MatchString(s) {
		return s
	}
	return "'" + strings.ReplaceAll(s, "'", `'\''`) + "'"
}

func keyOf(entry string, set Set) (int64, bool) {
	match := set.Key.FindStringSubmatch(entry)
	if match == nil {
		return 0, false
	}
	key, err := strconv.ParseInt(match[1], 10, 64)
	if err != nil {
		return 0, false
	}
	return key, true
}

func keysOf(entries []string, set Set) (map[int64]string, int64) {
	keys := map[int64]string{}
	highest := int64(-1)
	for _, entry := range entries {
		key, ok := keyOf(entry, set)
		if !ok {
			continue
		}
		keys[key] = entry
		highest = max(highest, key)
	}
	return keys, highest
}
