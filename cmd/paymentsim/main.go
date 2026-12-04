// Command paymentsim runs the Stripe stand-in on its own, without the dev
// mono-binary: a test that needs only paymentsim compiles this package and
// paymentsim's dependencies instead of the whole Go data plane. Haven still runs
// it as `service paymentsim` (cmd/service/combined_dev.go). It reads the same
// PAYMENTSIM_* environment.
package main

import (
	"context"
	"os"
	"os/signal"
	"syscall"

	"go.uber.org/zap"

	"github.com/langwatch/langwatch/pkg/clog"
	"github.com/langwatch/langwatch/pkg/contexts"
	paymentsim "github.com/langwatch/langwatch/services/sims/paymentsim/cmd"
)

func main() {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	ctx = contexts.SetServiceInfo(ctx, contexts.ServiceInfo{Service: "langwatch-service-paymentsim", Version: "dev"})
	logger := clog.New(ctx, clog.Config{Level: "info"})
	ctx = clog.Set(ctx, logger)
	err := paymentsim.Root(ctx, nil)
	stop()
	if err != nil {
		logger.Error("paymentsim exited with error", zap.Error(err))
		os.Exit(1)
	}
}
