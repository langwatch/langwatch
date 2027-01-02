// Command releasediff prints `only=true` when a pull request changes nothing but
// what a release changes: versions, changelogs and the upgrade manifest.
// langwatch-app-ci.yml skips the type checks, lint and suites on that answer alone.
// Spec: specs/ci/release-pr-checks.feature
//
// Usage:
//
//	go run ./cmd/releasediff -from <merge base> -to <head> >> "$GITHUB_OUTPUT"
package main

import (
	"context"
	"flag"
	"fmt"
	"os"
	"time"

	"github.com/langwatch/langwatch/tools/releasediff"
)

func main() {
	from := flag.String("from", "", "the merge base of the pull request")
	to := flag.String("to", "", "the head commit of the pull request")
	flag.Parse()
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	err := run(ctx, *from, *to)
	cancel()
	if err != nil {
		fmt.Fprintf(os.Stderr, "releasediff: %v\n", err)
		os.Exit(1)
	}
}

// no-test: wiring over git and stdout; tools/releasediff tests each step.
func run(ctx context.Context, from, to string) error {
	changes, err := releasediff.Repository(".").Read(ctx, from, to)
	if err != nil {
		return err
	}
	beyond, err := releasediff.Beyond(changes)
	if err != nil {
		return err
	}
	for _, path := range beyond {
		fmt.Fprintf(os.Stderr, "releasediff: %s\n", path)
	}
	fmt.Printf("only=%t\n", len(changes) > 0 && len(beyond) == 0)
	return nil
}
