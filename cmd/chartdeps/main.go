// Command chartdeps builds a chart's dependencies (helm dependency build)
// with its remote subcharts read from a local cache instead of the network.
// A miss downloads the archive with bounded retries and checks it against
// the repository index digest before caching it.
//
// Usage (helm on PATH):
//
//	go run ./cmd/chartdeps [-chart charts/langwatch] [-cache DIR]
//
// The cache defaults to $LANGWATCH_HELM_SUBCHART_CACHE, else
// <user cache dir>/langwatch/helm-subcharts (~/.cache/... on Linux), the
// path CI restores with .github/actions/helm-subchart-cache.
//
// Spec: specs/ci/helm-subchart-cache.feature
package main

import (
	"context"
	"flag"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"time"

	"github.com/langwatch/langwatch/tools/chartdeps"
)

// no-test: wiring over tools/chartdeps, whose tests cover the cache, the retry and the mirror.
func main() {
	chart := flag.String("chart", "charts/langwatch", "chart directory")
	cache := flag.String("cache", defaultCache(), "subchart cache directory")
	flag.Parse()
	if err := run(*chart, *cache); err != nil {
		fmt.Fprintln(os.Stderr, "chartdeps:", err)
		os.Exit(1)
	}
}

func run(chart, cache string) error {
	ctx := context.Background()
	deps, err := chartdeps.RemoteDependencies(chart)
	if err != nil {
		return err
	}
	fetch := chartdeps.Fetcher{Client: &http.Client{Timeout: 2 * time.Minute}, Attempts: 4, Backoff: 5 * time.Second, Log: os.Stderr}
	cached := make([]chartdeps.Cached, 0, len(deps))
	for _, dep := range deps {
		c, err := fetch.Ensure(ctx, cache, dep)
		if err != nil {
			return err
		}
		cached = append(cached, c)
	}
	work, err := os.MkdirTemp("", "chartdeps-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(work)
	mirror, err := chartdeps.StartMirror(ctx, work, cached)
	if err != nil {
		return err
	}
	defer mirror.Close()
	return mirror.HelmBuild(ctx, chart, os.Stdout)
}

func defaultCache() string {
	if dir := os.Getenv("LANGWATCH_HELM_SUBCHART_CACHE"); dir != "" {
		return dir
	}
	base, err := os.UserCacheDir()
	if err != nil {
		base = os.TempDir()
	}
	return filepath.Join(base, "langwatch", "helm-subcharts")
}
