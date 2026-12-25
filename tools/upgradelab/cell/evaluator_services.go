package cell

import (
	"context"
	"errors"
	"fmt"
	"maps"
	"os"
	"os/exec"
	"path/filepath"
	"time"
)

// evaluatorServices are what runs beside the releases: a stand-in for every model, the old release's Python
// evaluator service (a recorder after the switch) and each release's own execution engine.
type evaluatorServices struct {
	simPort  int
	recorder *serviceRecorder
}

func (services *evaluatorServices) close() {
	if services.recorder != nil {
		_ = services.recorder.Close()
	}
}

func (services *evaluatorServices) simURL() string {
	return "http://127.0.0.1:" + itoa(services.simPort)
}

// appsBuildScript prepares a checkout in the apps/ layout to serve its API and its worker; the UI is left out.
const appsBuildScript = `export NX_DAEMON=false && pnpm install --frozen-lockfile --prefer-offline --filter "@langwatch/platform-api..." --filter "@langwatch/worker..." --filter "@langwatch/tasks..." && pnpm start:prepare:files && pnpm ensure:built`

// AppsBuild prepares either release of an evaluators run.
func AppsBuild(root string) Build {
	return Build{Root: root, Output: "apps/api/node_modules", Args: []string{"bash", "-c", appsBuildScript}}
}

func (run *evaluatorRun) build(ctx context.Context) error {
	for name, dir := range map[string]string{"from": run.options.FromDir, "head": run.options.HeadDir} {
		if err := AppsBuild(dir).Ensure(ctx, run.logPath(name+"-build")); err != nil {
			return err
		}
		if err := buildService(ctx, dir); err != nil {
			return err
		}
	}
	venv := exec.CommandContext(ctx, "uv", "sync", "--frozen", "--no-dev", "--all-extras")
	venv.Dir = run.evaluatorServiceDir()
	if out, err := venv.CombinedOutput(); err != nil {
		return fmt.Errorf("uv sync in %s: %w: %s", venv.Dir, err, tail(out))
	}
	return nil
}

func (run *evaluatorRun) evaluatorServiceDir() string {
	return filepath.Join(run.options.FromDir, "services", "langevals")
}

// serviceBinary is each checkout's own Go service binary: the engines of two releases differ.
func serviceBinary(root string) string {
	return filepath.Join(root, ".claude", "tmp", "upgradelab", "bin", "service")
}

func buildService(ctx context.Context, root string) error {
	command := exec.CommandContext(ctx, "go", "build", "-tags", "dev", "-o", serviceBinary(root), "./cmd/service") // #nosec G204 -- fixed argv.
	command.Dir = root
	if out, err := command.CombinedOutput(); err != nil {
		return fmt.Errorf("build the service binary in %s: %w: %s", root, err, tail(out))
	}
	return nil
}

// startOldServices starts the model stand-in, the Python evaluator service and the old release's engine, and
// points the old release at them.
func (run *evaluatorRun) startOldServices(ctx context.Context) error {
	run.services.simPort = mustPort()
	if err := run.startService(ctx, serviceSpec{name: "llmsim", root: run.options.HeadDir, health: run.services.simURL() + "/healthz",
		env: map[string]string{"LLMSIM_ADDR": "127.0.0.1:" + itoa(run.services.simPort)}}); err != nil {
		return err
	}
	port := mustPort()
	evaluators := "http://127.0.0.1:" + itoa(port)
	if err := run.startService(ctx, serviceSpec{name: "langevals", dir: run.evaluatorServiceDir(), health: evaluators + "/healthcheck",
		args: []string{"uv", "run", "--frozen", "--no-dev", "--all-extras", "python", "langevals/server.py"},
		env: map[string]string{"PORT": itoa(port), "DISABLE_EVALUATORS_PRELOAD": "true", "OPENAI_API_KEY": "llmsim",
			"OPENAI_BASE_URL": run.services.simURL() + "/v1"}}); err != nil {
		return err
	}
	maps.Copy(run.env, map[string]string{"LANGEVALS_ENDPOINT": evaluators, "ALLOWED_PROXY_HOSTS": "127.0.0.1"})
	return run.startEngine(ctx, "from-nlpgo", run.options.FromDir)
}

// replaceServices stops the old release with its services, then points head at its own engine and the recorder.
func (run *evaluatorRun) replaceServices(ctx context.Context) error {
	run.stopFrom()
	run.proc("langevals").Stop(20 * time.Second)
	run.proc("from-nlpgo").Stop(20 * time.Second)
	recorder, err := startServiceRecorder(ctx)
	if err != nil {
		return err
	}
	run.services.recorder = recorder
	maps.Copy(run.env, map[string]string{"LANGEVALS_ENDPOINT": recorder.url, "FEATURE_FLAG_FORCE_ENABLE": "release_online_evaluations_editor"})
	return run.startEngine(ctx, "head-nlpgo", run.options.HeadDir)
}

func (run *evaluatorRun) startEngine(ctx context.Context, name, root string) error {
	port := mustPort()
	engine := "http://127.0.0.1:" + itoa(port)
	run.env["LANGWATCH_NLP_SERVICE"] = engine
	return run.startService(ctx, serviceSpec{name: name, service: "nlpgo", root: root, health: engine + "/healthz",
		env: map[string]string{"SERVER_ADDR": "127.0.0.1:" + itoa(port), "ALLOWED_PROXY_HOSTS": "127.0.0.1",
			"LANGWATCH_ENDPOINT": run.url(), "LANGWATCH_NLP_INTERNAL_SECRET": run.env["LANGWATCH_NLP_INTERNAL_SECRET"]}})
}

// serviceSpec is one side process; without args it is a service of the root's own Go binary.
type serviceSpec struct {
	name, service, root, dir, health string
	args                             []string
	env                              map[string]string
}

func (run *evaluatorRun) startService(ctx context.Context, spec serviceSpec) error {
	if spec.args == nil {
		name := spec.service
		if name == "" {
			name = spec.name
		}
		spec.args, spec.dir = []string{serviceBinary(spec.root), name}, spec.root
	}
	for _, key := range processKeys {
		if value, ok := os.LookupEnv(key); ok {
			spec.env[key] = value
		}
	}
	proc, err := Start(ProcSpec{Name: spec.name, Dir: spec.dir, Log: run.logPath(spec.name), Args: spec.args, Env: Env(spec.env)})
	if err != nil {
		return err
	}
	run.addProc(proc)
	return run.awaitHealthy(ctx, proc, spec.health)
}

func (run *evaluatorRun) awaitHealthy(ctx context.Context, proc *Proc, url string) error {
	err := waitFor(ctx, run.options.ReadyWithin, func() bool {
		status, _, err := get(ctx, httpClient, url)
		exited, _ := proc.Exited()
		return exited || (err == nil && status/100 == 2)
	})
	if exited, cause := proc.Exited(); exited {
		return errors.Join(fmt.Errorf("%s exited before it answered %s; see %s", proc.Name, url, run.logPath(proc.Name)), cause)
	}
	if err != nil {
		return fmt.Errorf("%s on %s: %w", proc.Name, url, err)
	}
	return nil
}

// appsFromSchema migrates empty stores as an old release in the apps/ layout does before it serves.
func (run *evaluatorRun) appsFromSchema(ctx context.Context) error {
	command := exec.CommandContext(ctx, "node", "--experimental-transform-types", "--disable-warning=ExperimentalWarning", "src/main.ts", "upgrade") // #nosec G204 -- fixed argv.
	command.Dir, command.Env = filepath.Join(run.options.FromDir, "apps", "tasks"), run.envWith(nil)
	out, err := command.CombinedOutput()
	_ = os.WriteFile(run.logPath("from-schema"), out, 0o600)
	if err != nil {
		return fmt.Errorf("old release upgrade: %w: %s", err, tail(out))
	}
	return nil
}

// appsFromUp serves the old release's api and worker behind the balancer.
func (run *evaluatorRun) appsFromUp(ctx context.Context) error {
	for _, spec := range []ProcSpec{
		{Name: "from-app", Dir: "api", Env: run.envWith(map[string]string{"API_PORT": itoa(run.fromPort), "OTEL_EXPORTER_PROMETHEUS_PORT": itoa(mustPort())})},
		{Name: "from-worker", Dir: "worker", Env: run.envWith(map[string]string{"WORKER_METRICS_PORT": itoa(mustPort()),
			"OTEL_EXPORTER_PROMETHEUS_PORT": itoa(mustPort()), "VOICE_WS_PORT": itoa(mustPort())})},
	} {
		spec.Dir, spec.Log, spec.Args = filepath.Join(run.options.FromDir, "apps", spec.Dir), run.logPath(spec.Name), HeadStartArgs
		proc, err := Start(spec)
		if err != nil {
			return err
		}
		run.addProc(proc)
	}
	if err := run.awaitHealthy(ctx, run.proc("from-app"), run.fromURL()+"/readyz"); err != nil {
		return err
	}
	return run.balancer.Switch(run.fromURL())
}
