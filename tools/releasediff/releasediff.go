// Package releasediff decides whether a change is only a release: versions the
// release manifest moved, changelogs, and the manifest of the released upgrade.
// Spec: specs/ci/release-pr-checks.feature
package releasediff

import (
	"encoding/json"
	"fmt"
	"path"
	"slices"
	"strings"
)

// VersionManifest is where release-please keeps the version of every component.
const VersionManifest = ".github/.release-please-manifest.json"

const (
	upgradeManifests = "packages/upgrade/releases"
	regularFile      = "100644"
)

// Change is one changed path. The mode of a side is "000000" where the file does not exist.
type Change struct {
	Path             string
	OldMode, NewMode string
	Old, New         string
}

// Move is a version the release manifest replaces with another.
type Move struct{ From, To string }

// Moves lists the versions that differ between two contents of the release manifest.
func Moves(before, after string) ([]Move, error) {
	var old, current map[string]string
	if err := json.Unmarshal([]byte(before), &old); err != nil {
		return nil, fmt.Errorf("%s before the change: %w", VersionManifest, err)
	}
	if err := json.Unmarshal([]byte(after), &current); err != nil {
		return nil, fmt.Errorf("%s after the change: %w", VersionManifest, err)
	}
	var moves []Move
	for component, to := range current {
		if from := old[component]; from != "" && from != to {
			moves = append(moves, Move{From: from, To: to})
		}
	}
	return moves, nil
}

// Beyond lists the paths whose change is more than a release, each with the reason.
func Beyond(changes []Change) ([]string, error) {
	var moves []Move
	for _, change := range changes {
		if change.Path != VersionManifest {
			continue
		}
		var err error
		if moves, err = Moves(change.Old, change.New); err != nil {
			return nil, err
		}
	}
	var beyond []string
	for _, change := range changes {
		if reason := beyondRelease(change, moves); reason != "" {
			beyond = append(beyond, change.Path+": "+reason)
		}
	}
	return beyond, nil
}

// beyondRelease says why a change is more than a release, or nothing where it is not.
func beyondRelease(change Change, moves []Move) string {
	if change.NewMode != regularFile {
		return "deleted, or not a regular file"
	}
	if path.Base(change.Path) == "CHANGELOG.md" || isUpgradeManifest(change.Path, moves) {
		return ""
	}
	if change.OldMode != regularFile {
		return "added"
	}
	before, after := strings.Split(change.Old, "\n"), strings.Split(change.New, "\n")
	if len(before) != len(after) {
		return "lines added or removed"
	}
	for i := range before {
		if before[i] != after[i] && !isMoved(before[i], after[i], moves) {
			return fmt.Sprintf("line %d changes more than a released version", i+1)
		}
	}
	return ""
}

// isUpgradeManifest reports whether the path is the upgrade manifest of a version being released.
func isUpgradeManifest(file string, moves []Move) bool {
	return slices.ContainsFunc(moves, func(m Move) bool {
		return file == path.Join(upgradeManifests, m.To+".json")
	})
}

// isMoved reports whether a line differs only by one released version.
func isMoved(before, after string, moves []Move) bool {
	return slices.ContainsFunc(moves, func(m Move) bool {
		return strings.ReplaceAll(before, m.From, m.To) == after
	})
}
