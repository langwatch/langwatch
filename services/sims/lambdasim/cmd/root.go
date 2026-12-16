// Package cmd exposes the lambdasim service entrypoint for haven's bundled simulator.
package cmd

import (
	"context"
	"fmt"
	"net"

	"go.uber.org/zap"
	"golang.org/x/sync/errgroup"

	"github.com/langwatch/langwatch/pkg/clog"
	"github.com/langwatch/langwatch/pkg/contexts"
	nlpgo "github.com/langwatch/langwatch/services/nlpgo/cmd"
	"github.com/langwatch/langwatch/services/sims/lambdasim"
)

// Root is the service entrypoint: lambdasim in front of the engine its functions run on.
func Root(ctx context.Context, _ []string) error {
	cfg := lambdasim.LoadConfig()

	info := contexts.MustGetServiceInfo(ctx)
	info.Service = "langwatch-service-lambdasim"
	ctx = contexts.SetServiceInfo(ctx, *info)

	group, groupCtx := errgroup.WithContext(ctx)
	target, err := startFunctionEngine(groupCtx, group)
	if err != nil {
		return err
	}
	cfg.Target = target
	clog.Get(ctx).Info("lambdasim faking the NLP Lambda fleet on its own function engine",
		zap.String("addr", cfg.Addr),
		zap.String("target", cfg.Target),
		zap.String("stack", cfg.Stack),
	)
	group.Go(func() error { return lambdasim.NewServer(cfg).Serve(groupCtx) })
	return group.Wait()
}

// startFunctionEngine runs nlpgo as a per-project function does, on a free loopback
// port, and returns its base URL.
func startFunctionEngine(ctx context.Context, group *errgroup.Group) (string, error) {
	var lc net.ListenConfig
	ln, err := lc.Listen(ctx, "tcp", "127.0.0.1:0")
	if err != nil {
		return "", fmt.Errorf("finding a port for the function engine: %w", err)
	}
	addr := ln.Addr().String()
	if err := ln.Close(); err != nil {
		return "", err
	}
	group.Go(func() error {
		if err := nlpgo.Run(ctx, nlpgo.Options{Addr: addr, WithoutInternalSecret: true}); err != nil {
			return fmt.Errorf("the function engine: %w", err)
		}
		return nil
	})
	return "http://" + addr, nil
}
