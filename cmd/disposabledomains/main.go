// Command disposabledomains refreshes the sign-up policy's vendored copy of the two
// community disposable-email-domains lists, merged and pinned to the commits it read.
//
// Usage: disposabledomains [-root .] [-commit <sha>] [-merged-commit <sha>]
//
// The rules live in tools/disposabledomains; this is only the process shell.
package main

import (
	"os"

	"github.com/langwatch/langwatch/tools/disposabledomains"
)

// no-test: a thin wrapper over disposabledomains.Run; tools/disposabledomains tests the refresh.
func main() {
	os.Exit(disposabledomains.Run(os.Args[1:], os.Stdout, os.Stderr))
}
