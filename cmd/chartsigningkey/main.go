// Command chartsigningkey asserts the langwatch chart hands the private endpoints signing key to the
// app and the workers only (ADR-203).
//
// Usage (helm on PATH, chart dependencies built):
//
//	go run ./cmd/chartsigningkey [-chart charts/langwatch]
//
// Spec: specs/security/org-private-model-endpoints.feature
package main

import (
	"flag"
	"fmt"
	"os"
	"path/filepath"

	"github.com/langwatch/langwatch/tools/charts3region"
	"github.com/langwatch/langwatch/tools/chartsigningkey"
)

// no-test: renders once and calls chartsigningkey.Check, which tools/chartsigningkey tests.
func main() {
	chart := flag.String("chart", "charts/langwatch", "path to the langwatch chart")
	flag.Parse()

	chartDir, err := filepath.Abs(*chart)
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
	manifest, err := charts3region.HelmRender(chartDir)()
	if err == nil {
		err = chartsigningkey.Check(manifest)
	}
	if err != nil {
		fmt.Printf("FAIL %v\n", err)
		os.Exit(1)
	}
	fmt.Println("ok   the signing key reaches the app and the workers only")
}
