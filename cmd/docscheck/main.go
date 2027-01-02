// Command docscheck fails when the docs sources disagree with themselves or with
// the product: a page in no navigation group, a redirect that dead-ends, an
// OpenAPI $ref that names nothing, a release the chart no longer ships, or a
// documented command, tool or docs link that does not exist. The docs site
// serves such pages, so this check reads the sources and needs no build.
//
// Usage: docscheck [-root .] [-docs docs] [-chart charts/langwatch/Chart.yaml] [-json]
//
// The rules live in pkg/docsscan and the loading in tools/docscheck; this is
// only the process shell.
package main

import (
	"os"

	"github.com/langwatch/langwatch/tools/docscheck"
)

func main() {
	os.Exit(docscheck.Run(os.Args[1:], os.Stdout, os.Stderr))
}
