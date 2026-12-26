// Command esimport brings the traces a LangWatch of version 1 or 2 kept in Elasticsearch into a
// self-hosted version 3. The guide is docs/self-hosting/upgrade-v3.mdx.
package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/langwatch/langwatch/tools/esimport"
)

func main() {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	code := run(ctx, os.Args[1:], os.Stdout)
	stop()
	os.Exit(code)
}

// run exits 0 when everything is there, 1 when the import stopped, a trace is missing or the
// summary could not be written, and 2 on a wrong flag.
func run(ctx context.Context, args []string, stdout io.Writer) int {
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
		err = errors.Join(err, summary.Print(stdout, options.JSON))
	}
	if err != nil {
		_, _ = fmt.Fprintln(os.Stderr, "esimport:", err)
		return 1
	}
	return 0
}
