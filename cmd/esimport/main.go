// Command esimport brings the traces a LangWatch of version 1 or 2 kept in Elasticsearch into a
// self-hosted version 3. The guide is docs/self-hosting/upgrade-v3.mdx.
package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/langwatch/langwatch/tools/esimport"
)

func main() {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	code := run(ctx, os.Args[1:])
	stop()
	os.Exit(code)
}

// run exits 0 when everything is there, 1 when the import stopped or a count is short, and 2 on
// a wrong flag.
func run(ctx context.Context, args []string) int {
	options, err := esimport.ParseOptions(args, esimport.Surroundings{
		Getenv: os.Getenv, Now: time.Now().UTC(), Stderr: os.Stderr,
	})
	if errors.Is(err, flag.ErrHelp) {
		return 0
	}
	if err != nil {
		_, _ = fmt.Fprintln(os.Stderr, "esimport:", err)
		return 2
	}
	summary, err := esimport.Run(ctx, options, os.Stderr)
	if summary != nil {
		if printed := summary.Print(os.Stdout, options.JSON); printed != nil {
			_, _ = fmt.Fprintln(os.Stderr, "esimport:", printed)
		}
	}
	if err != nil {
		_, _ = fmt.Fprintln(os.Stderr, "esimport:", err)
		return 1
	}
	return 0
}
