package packagesuites

import (
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strings"
)

// Spec: specs/ci/package-suite-integration-lane.feature

var (
	// stopsMerges matches a statement on a table named without its database.
	stopsMerges = regexp.MustCompile("SYSTEM (STOP|START) (TTL )?MERGES [\\w${}]+[\"`]")
	// ownsDatabase matches a call that gives the file tables no other file uses.
	ownsDatabase = regexp.MustCompile(`startOwn\w+\(|startEmptyTableCopies\(|startMigratedTestClickHouses?\(|createScratchClickHouse\(|CREATE DATABASE`)
)

// SharedMergeStops names every module integration test file that stops or starts merges without a
// database of its own: ClickHouse then cancels the mutations other files wait for.
func SharedMergeStops(root string) ([]string, error) {
	files, err := integrationFiles(root)
	if err != nil {
		return nil, err
	}
	var problems []string
	for _, file := range files {
		if !strings.Contains("/"+file, "/modules/") {
			continue
		}
		source, err := os.ReadFile(filepath.Join(root, filepath.FromSlash(file)))
		if err != nil {
			return nil, fmt.Errorf("read %s: %w", file, err)
		}
		if stopsMerges.Match(source) && !ownsDatabase.Match(source) {
			problems = append(problems, file)
		}
	}
	return problems, nil
}

func mergeStopLines(files []string) []string {
	lines := make([]string, len(files))
	for i, file := range files {
		lines[i] = fmt.Sprintf("::error file=%s::this file stops merges on a table other files share, which cancels the mutations they wait for. Use startEmptyTableCopies or startMigratedTestClickHouse.", file)
	}
	return lines
}
