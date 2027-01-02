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
	stopsMerges = regexp.MustCompile("SYSTEM (STOP|START) (TTL )?MERGES [\\w${}]+ *[\"`]")
	// stopsEveryMerge matches a statement that names no table, which reaches the whole server.
	stopsEveryMerge = regexp.MustCompile("SYSTEM (STOP|START) (TTL )?MERGES *[\"`]")
	// ownsDatabase matches a call that gives the file tables no other file uses.
	ownsDatabase = regexp.MustCompile(`startOwn\w+\(|startEmptyTableCopies\(|startMigratedTestClickHouses?\(|createScratchClickHouse\(|CREATE DATABASE`)
)

// SharedMergeStops names every module integration test file, and every file such a test imports from
// a test folder, that stops or starts merges on tables other files use: ClickHouse then cancels the
// mutations those files wait for.
func SharedMergeStops(root string) ([]string, error) {
	files, err := filesNamed(root, readsClickHouse)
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
		if stopsSharedMerges(source) {
			problems = append(problems, file)
		}
	}
	return problems, nil
}

func stopsSharedMerges(source []byte) bool {
	return stopsEveryMerge.Match(source) || stopsMerges.Match(source) && !ownsDatabase.Match(source)
}

// readsClickHouse matches an integration test, and the fixtures and harnesses beside the tests.
func readsClickHouse(file string) bool {
	inTestFolder := strings.Contains(file, "/__tests__/") && strings.HasSuffix(file, ".ts")
	return integrationFile.MatchString(file) || inTestFolder && !strings.HasSuffix(file, ".unit.test.ts")
}

func mergeStopLines(files []string) []string {
	lines := make([]string, len(files))
	for i, file := range files {
		lines[i] = fmt.Sprintf("::error file=%s::this file stops merges on tables other files share, which cancels the mutations they wait for. Use startEmptyTableCopies or startMigratedTestClickHouse.", file)
	}
	return lines
}
