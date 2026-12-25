package cell

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"time"
)

// appsLayout: 3.37.0 and newer keep the api, the worker and the upgrade task under apps/; older ones run platform/app.
func appsLayout(root string) bool {
	_, err := os.Stat(filepath.Join(root, "apps", "tasks", "src", "main.ts"))
	return err == nil
}

// speakPlain has the traffic send plain JSON from the start: a release in the apps/ layout never spoke superjson.
func (cell *run) speakPlain() {
	for _, traffic := range []*Traffic{cell.traffic, cell.privateTraffic, cell.otherPrivate} {
		if traffic != nil {
			traffic.reloaded.Store(true)
		}
	}
}

// appsFromSchema migrates empty stores as an old release in the apps/ layout does before it serves.
func (cell *run) appsFromSchema(ctx context.Context) error {
	command := exec.CommandContext(ctx, "node", "--experimental-transform-types", "--disable-warning=ExperimentalWarning", "src/main.ts", "upgrade") // #nosec G204 -- fixed argv.
	command.Dir, command.Env = filepath.Join(cell.options.FromDir, "apps", "tasks"), cell.envWith(nil)
	out, err := command.CombinedOutput()
	_ = os.WriteFile(cell.logPath("from-schema"), out, 0o600)
	if err != nil {
		return fmt.Errorf("old release upgrade: %w: %s", err, tail(out))
	}
	return nil
}

// appsFromUp serves the old release's api and worker behind the balancer.
func (cell *run) appsFromUp(ctx context.Context) error {
	cell.fromMetricsPort, cell.fromMetricsKey = mustPort(), labMetricsKey()
	for _, spec := range []ProcSpec{
		{Name: "from-app", Dir: "api", Env: cell.envWith(map[string]string{"API_PORT": itoa(cell.fromPort), "OTEL_EXPORTER_PROMETHEUS_PORT": itoa(mustPort())})},
		{Name: "from-worker", Dir: "worker", Env: cell.envWith(map[string]string{"WORKER_METRICS_PORT": itoa(cell.fromMetricsPort), "METRICS_API_KEY": cell.fromMetricsKey,
			"OTEL_EXPORTER_PROMETHEUS_PORT": itoa(mustPort()), "VOICE_WS_PORT": itoa(mustPort())})},
	} {
		spec.Dir, spec.Log, spec.Args = filepath.Join(cell.options.FromDir, "apps", spec.Dir), cell.logPath(spec.Name), HeadStartArgs
		proc, err := Start(spec)
		if err != nil {
			return err
		}
		cell.addProc(proc)
	}
	if err := awaitHealthy(ctx, health{proc: cell.proc("from-app"), url: cell.fromURL() + "/readyz", log: cell.logPath("from-app"), within: cell.options.ReadyWithin}); err != nil {
		return err
	}
	if err := cell.balancer.Switch(cell.fromURL()); err != nil {
		return err
	}
	cell.announce("main is up")
	return nil
}

// health is a process, the URL it must answer with a 2xx, its log and how long it may take.
type health struct {
	proc     *Proc
	url, log string
	within   time.Duration
}

// awaitHealthy waits for the URL to answer, and stops as soon as the process exits.
func awaitHealthy(ctx context.Context, want health) error {
	err := waitFor(ctx, want.within, func() bool {
		status, _, err := get(ctx, httpClient, want.url)
		exited, _ := want.proc.Exited()
		return exited || (err == nil && status/100 == 2)
	})
	if exited, cause := want.proc.Exited(); exited {
		return errors.Join(fmt.Errorf("%s exited before it answered %s; see %s", want.proc.Name, want.url, want.log), cause)
	}
	if err != nil {
		return fmt.Errorf("%s on %s: %w", want.proc.Name, want.url, err)
	}
	return nil
}
