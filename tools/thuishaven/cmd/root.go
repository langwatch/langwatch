// Package cmd is thuishaven's composition root: it builds the adapters, injects
// them into the application core, and dispatches subcommands. It is the only
// package that knows about every other one — the dependency graph is one-way.
package cmd

import (
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"

	"go.uber.org/zap"

	"github.com/langwatch/langwatch/pkg/contexts"
	"github.com/langwatch/langwatch/tools/thuishaven/adapters/claudesettings"
	"github.com/langwatch/langwatch/tools/thuishaven/adapters/claudestate"
	"github.com/langwatch/langwatch/tools/thuishaven/adapters/clickhousedocker"
	"github.com/langwatch/langwatch/tools/thuishaven/adapters/clickhousenative"
	"github.com/langwatch/langwatch/tools/thuishaven/adapters/codexsettings"
	"github.com/langwatch/langwatch/tools/thuishaven/adapters/colima"
	"github.com/langwatch/langwatch/tools/thuishaven/adapters/dashboard"
	"github.com/langwatch/langwatch/tools/thuishaven/adapters/dockerjanitor"
	"github.com/langwatch/langwatch/tools/thuishaven/adapters/fileregistry"
	"github.com/langwatch/langwatch/tools/thuishaven/adapters/hygiene"
	"github.com/langwatch/langwatch/tools/thuishaven/adapters/jobscratch"
	"github.com/langwatch/langwatch/tools/thuishaven/adapters/portlessproxy"
	"github.com/langwatch/langwatch/tools/thuishaven/adapters/postgresbrew"
	"github.com/langwatch/langwatch/tools/thuishaven/adapters/prereqs"
	"github.com/langwatch/langwatch/tools/thuishaven/adapters/procmetrics"
	"github.com/langwatch/langwatch/tools/thuishaven/adapters/procsupervisor"
	"github.com/langwatch/langwatch/tools/thuishaven/adapters/redisbrew"
	"github.com/langwatch/langwatch/tools/thuishaven/adapters/semaphore"
	"github.com/langwatch/langwatch/tools/thuishaven/adapters/system"
	"github.com/langwatch/langwatch/tools/thuishaven/app"
	"github.com/langwatch/langwatch/tools/thuishaven/domain"
)

// tsgoLimits resolves the tsgo governor's knobs (ADR-095) from the machine
// with env overrides; a knob set to 0 disables its rule, and
// HAVEN_TSGO_RUN_MAX_RSS_MB=0 disables the governor entirely.
func tsgoLimits(ram uint64) domain.TsgoLimits {
	l := domain.DefaultTsgoLimits(ram)
	if mb := envInt("HAVEN_TSGO_RUN_MAX_RSS_MB", -1); mb >= 0 {
		l.RunMaxRSS = int64(mb) << 20
	}
	if mb := envInt("HAVEN_TSGO_LSP_MAX_RSS_MB", -1); mb >= 0 {
		l.LSPMaxRSS = int64(mb) << 20
	}
	if mb := envInt("HAVEN_TSGO_TOTAL_BUDGET_MB", -1); mb >= 0 {
		l.TotalBudget = int64(mb) << 20
	}
	l.LSPIdleTTL = envDuration("HAVEN_TSGO_LSP_IDLE_TTL", l.LSPIdleTTL)
	return l
}

// browserLimits resolves the headless browser governor's knobs with env
// overrides (0 disables a rule). Its memory ceiling is the browser-memory-mb
// limit plus headroom, so the daemon refuses lanes long before a kill.
func browserLimits() domain.BrowserLimits {
	l := domain.DefaultBrowserLimits()
	l.MaxRSS = domain.BrowserKillRSS(browserMemoryMB())
	if pct := envInt("HAVEN_BROWSER_SHELL_MAX_CPU_PCT", -1); pct >= 0 {
		l.MaxCPU = float64(pct)
	}
	l.CPUSustain = envDuration("HAVEN_BROWSER_SHELL_CPU_SUSTAIN", l.CPUSustain)
	l.MaxAge = envDuration("HAVEN_BROWSER_SHELL_MAX_AGE", l.MaxAge)
	l.IdleTTL = envDuration("HAVEN_BROWSER_SHELL_IDLE_TTL", l.IdleTTL)
	return l
}

// browserOwnerRoots is the main checkout holding root: a worktree under
// .worktrees resolves to its main checkout, whose prefix covers every worktree.
func browserOwnerRoots(root string) []string {
	if root == "" {
		return nil
	}
	if main, _, found := strings.Cut(root, "/.worktrees/"); found {
		root = main
	}
	return []string{root}
}

// orphanLimits are the orphan sweep's defaults, each overridable (0 disables).
func orphanLimits() domain.OrphanLimits {
	l := domain.DefaultOrphanLimits()
	l.Grace = envDuration("HAVEN_ORPHAN_GRACE", l.Grace)
	l.TypecheckMaxAge = envDuration("HAVEN_TYPECHECK_MAX_AGE", l.TypecheckMaxAge)
	return l
}

// Root parses the global flags, wires the object graph, and dispatches. The three
// steps are separate so none of them grows the others: meta commands answer
// before anything is built, wire() is the only place adapters are constructed,
// and the command table is a table, not a ladder of branches.
func Root(ctx context.Context, logger *zap.Logger, version string, args []string) error {
	args, profile := stripProfileFlags(args)
	defer profile.start()()
	var hasAgentFlag bool
	args, hasAgentFlag = stripFlag(args, "--agent")
	isAgent := hasAgentFlag || resolveAgent()

	if handled, err := runMetaCommand(args, version); handled {
		return err
	}
	args, stackFlag, err := stripStackFlag(args)
	if err != nil {
		return err
	}

	// SIGINT/SIGTERM cancel the context. Supervisors hard-kill child process
	// groups immediately; command cleanup then deregisters routes and resources.
	ctx, stop := signal.NotifyContext(ctx, syscall.SIGINT, syscall.SIGTERM)
	defer stop()

	// Simulator children need no registry, git checkout or infrastructure setup.
	if len(args) > 0 && (args[0] == "simulator" || args[0] == "static" || args[0] == "docs-mount") {
		ctx = contexts.SetServiceInfo(ctx, contexts.ServiceInfo{
			Version: version, Environment: "development",
		})
		return (deps{}).dispatch(ctx, args[0], args[1:])
	}

	name := ""
	if len(args) > 0 {
		name = args[0]
	}
	// The slot wraps every check start; it needs no worktree, so no git and no wiring.
	if isSlotCommand(args) {
		if _, _, err := resolveTarget(name, stackFlag, "", isAgent); err != nil {
			return err
		}
		return (deps{isAgent: isAgent}).dispatch(ctx, args[0], args[1:])
	}
	cwd, _ := os.Getwd()
	worktree, target, err := resolveTarget(name, stackFlag, gitTopLevel(cwd), isAgent)
	if err != nil {
		return err
	}
	d := wire(logger, isAgent, worktree, target)

	// Bare `haven`: the status summary and the grouped help, never interactive.
	if len(args) == 0 {
		return printBareHaven(d)
	}
	return d.dispatch(ctx, args[0], args[1:])
}

// isSlotCommand reports `haven machine slot …`, the one machine-wide command on
// the start path of every check, which runs against no stack.
func isSlotCommand(args []string) bool {
	return len(args) > 1 && args[0] == "machine" && args[1] == "slot"
}

// runMetaCommand answers the subcommands that need no wiring at all, so `haven
// help` works in a directory where git or the adapters would fail.
func runMetaCommand(args []string, version string) (handled bool, err error) {
	if len(args) == 0 {
		return false, nil
	}
	switch args[0] {
	case "help", "-h", "--help":
		// `haven help <topic>` drills in; bare help stays short enough to read.
		topic := strings.Join(args[1:], " ")
		body, ok := helpTopic(topic)
		if !ok {
			// An unknown topic is a failed request, not help. Returning it as an
			// error puts the list on stderr and the failure in the exit code.
			return true, errors.New(strings.TrimSpace(body))
		}
		fmt.Print(body)
		return true, nil
	case "version", "-v", "--version":
		fmt.Println(version)
		return true, nil
	}
	return false, nil
}

// deps is the wired object graph a command runs against.
type deps struct {
	orch     *app.Orchestrator
	dash     app.Dashboard
	params   app.UpParams
	opts     app.PlanOptions
	worktree string
	isAgent  bool
	// target is the stack named by --stack or HAVEN_STACK; empty means this
	// worktree's own.
	target string
}

// wire builds every adapter and injects them into the application core. It is the
// only function that knows the full dependency graph.
// The workspace root is the whole of the "where does haven run things" answer:
// every lane is `pnpm --filter <package>` from here and .env lives here. It is
// the targeted stack's worktree, or the one containing the working directory.
func wire(logger *zap.Logger, isAgent bool, worktree, target string) deps {

	naming := domain.DefaultNaming(devEnv("LANGWATCH_LOCAL_TLD"))
	proxy := portlessproxy.New(naming, worktree)
	store := fileregistry.New(havenHome())
	sup := procsupervisor.New(isAgent)
	sys := system.New()
	hyg := hygiene.New()
	sem := semaphore.New(havenHome())
	sharedURL := func(svc string) string {
		scheme, port := proxy.Endpoint()
		return naming.URL(svc, "", scheme, port)
	}

	// ClickHouse and the observability container tier share one colima VM (not
	// Docker Desktop): its ceiling is explicit and per-profile, so neither
	// container can quietly take the machine. Both containers are sized against this machine's RAM/CPU.
	ram, cpus := sys.TotalMemory(), runtime.NumCPU()
	settings := store.ReadMachineSettings()
	rt := colima.New(envOr("HAVEN_COLIMA_PROFILE", "default"), colimaLimits(ram, cpus), sup).WithHome(havenHome()).
		WithRefusal(func() error { return store.ReadMachineSettings().RefuseVM("") })
	chRuntime, ch := managedClickHouse(rt, settings)
	pg := postgresbrew.New(envOr("HAVEN_PG_FORMULA", domain.DefaultPostgresFormula), envInt("HAVEN_PG_PORT", domain.DefaultPostgresPort))
	rds := redisbrew.New(
		envOr("HAVEN_REDIS_FORMULA", ""), // "": valkey or redis, whichever is installed
		envInt("HAVEN_REDIS_PORT", domain.DefaultRedisPort),
		envInt("HAVEN_REDIS_MAXMEMORY_MB", domain.DefaultRedisMaxMemoryMB),
	)
	obs := observabilityStack(rt, observabilityLimits(ram, cpus), settings)
	obsTier, _, _ := selectedObservabilityTier(settings)

	// The console floor haven imposes while the observability stack is up: default
	// warn, because the full info/debug stream is in Grafana and the terminal only
	// needs what wants a human. LW_OBS_CONSOLE_LEVEL overrides it; "off"/"none"/""
	// opts out and leaves the console to .env.
	obsConsoleLevel := "warn"
	if v, ok := dotenvLookup("LW_OBS_CONSOLE_LEVEL"); ok {
		obsConsoleLevel = v
	}
	if obsConsoleLevel == "off" || obsConsoleLevel == "none" {
		obsConsoleLevel = ""
	}

	// Resolved through the operator's own .env as well as the shell, because a
	// knob read only from the shell would let haven's default beat a .env line
	// that says otherwise — and the opt-in would silently not work. This is the
	// one knob haven both reads and writes, and it can be read from .env safely
	// only because haven's overlay is never written to a file: there is no
	// output of haven's for this to read back as if it were the operator's
	// preference.
	disableDLP, disableDLPSet := dotenvLookup("LANGWATCH_DISABLE_GOOGLE_DLP")

	cfg := app.Config{
		CheckEnv:      slotCheckEnv(),
		CheckPressure: os.Getenv("CHECK_PRESSURE"),
		Naming:        naming,
		Home:          havenHome(),
		IdleTTL:       envDuration("HAVEN_IDLE_TTL", 4*time.Hour),
		// Four days spans a long weekend away from a worktree; a fortnight (the
		// old default) meant a dozen dead stacks' databases sat on the shared
		// ClickHouse's small memory cap before the first prune ever fired.
		DBIdleTTL:               envDuration("HAVEN_DB_TTL", 4*24*time.Hour),
		ClickHousePressure:      app.DefaultClickHousePressure(),
		TestContainerTTL:        envDuration("HAVEN_TESTCONTAINER_TTL", domain.DefaultTestContainerTTL),
		RunningTestContainerTTL: envDuration("HAVEN_TESTCONTAINER_RUNNING_TTL", domain.DefaultRunningTestContainerTTL),
		Tsgo:                    tsgoLimits(ram),
		Browser:                 browserLimits(),
		BrowserOwnerRoots:       browserOwnerRoots(trustedRepoRoot()),
		Orphans:                 orphanLimits(),
		Duplicates:              app.DuplicateLimitsFromEnv(devEnv),
		HeartbeatEvery:          30 * time.Second,
		DaemonArgv:              selfArgv(trustedRepoRoot(), "daemon"),
		SimulatorArgv:           simulatorArgv(),
		GoWatchArgv:             goWatchArgv(),
		UIWatchArgv:             uiWatchArgv(),
		UpArgv:                  selfArgv(worktree, "up"),
		ServiceArgv:             selfArgv(worktree, "service"),
		KeepArgv:                selfArgv(trustedRepoRoot(), "keep"),
		IsAgent:                 isAgent,
		PortlessDisabled:        devEnv("PORTLESS") == "0",
		ShouldManageClickHouse:  devEnv("LANGWATCH_HAVEN_CH") != "0",
		// Opt-in on purpose: "no stack registered" does not mean nobody is
		// querying — the documented native test mode (LANGWATCH_TEST_CLICKHOUSE_URL)
		// and `haven db url clickhouse` both reach this server with no stack up,
		// and a default-on stop would yank it out from under them.
		ShouldStopClickHouseIdle: devEnv("LANGWATCH_HAVEN_CH_STOP_IDLE") == "1",
		ClickHousePostgresHost:   chRuntime.PostgresHost(),
		ClickHouseRuntime:        chRuntime,
		ObservabilityTier:        obsTier,
		ShouldManagePostgres:     devEnv("LANGWATCH_HAVEN_PG") != "0",
		ShouldManageRedis:        devEnv("LANGWATCH_HAVEN_REDIS") != "0",
		RedisDBOverride:          app.RedisDBOverrideFromEnv(devEnv("LANGWATCH_HAVEN_REDIS_DB")),
		PublicURL:                app.PublicURLFromEnv(),
		// On by default: agents debug from it. Native on macOS, so it holds no VM
		// open (see observabilityStack). LANGWATCH_HAVEN_OBS=0 opts out.
		ShouldStartObservability:   devEnv("LANGWATCH_HAVEN_OBS") != "0",
		LocalAPIKey:                envOr("LANGWATCH_LOCAL_API_KEY", domain.DefaultLocalAPIKey),
		RepoRoot:                   worktree,
		ObservabilityConsoleLevel:  obsConsoleLevel,
		ShouldDisableGoogleDLP:     shouldDisableGoogleDLP(disableDLP, disableDLPSet),
		ShouldMockInstantEvalJudge: devEnv(domain.InstantEvalMockJudgeEnv) == "1",
		LaneMemory: domain.LaneMemoryCaps{
			UIMB:     envInt(domain.UILaneMemoryEnv, domain.DefaultUILaneMemoryMB),
			APIMB:    envInt(domain.APILaneMemoryEnv, domain.DefaultAPILaneMemoryMB),
			WorkerMB: envInt(domain.WorkerLaneMemoryEnv, domain.DefaultWorkerLaneMemoryMB),
		},
		JobsRoot:   jobsRoot(),
		ClaudeHome: claudeHome(),
		ClaudeTmp:  claudeTmpRoot(),
		OwnJobDirs: ownJobDirs(),
	}

	orch := app.New(app.Deps{
		Cfg: cfg, Proxy: proxy, Store: store, Sup: sup, Sys: sys,
		CH: ch, PG: pg, RDS: rds, Obs: obs, Hyg: hyg, Sem: sem, Daemon: dashboard.Client{},
		Container: rt, Janitor: dockerjanitor.New(rt), Jobs: jobscratch.New(),
		State:   claudestate.New(),
		ProcTel: procmetrics.New(observabilityEndpoints().OTLPHTTPPort),
		Claude:  claudesettings.New(), Codex: codexsettings.New(),
		Prereqs: prereqs.New(), Log: logger,
	})
	return deps{
		orch: orch,
		dash: dashboard.New(dashboard.Config{
			LogDir:    orch.LogDir,
			Stacks:    store.Stacks,
			SharedURL: sharedURL,
			Probes: dashboard.Probes{
				PortInUse:    sys.PortInUse,
				ProcessAlive: sys.ProcessAlive,
			},
			Extras: func() dashboard.Extras { return dashboardExtras(orch.HubView(worktree, worktree)) },
			Naming: naming,
			StackURL: func(svc, slug string) string {
				scheme, port := proxy.Endpoint()
				return naming.URL(svc, slug, scheme, port)
			},
			IdPTenants: dashboard.FetchIdPTenants,
			// The lifecycle actions the hub offers, over HTTP. Restart bounces a
			// live stack's children; Start brings up a worktree that has none (and
			// refuses any directory git does not list as one); Down and Destroy
			// are `haven down` and `haven down --destroy --stack <slug>` for one stack.
			Actions: dashboard.Actions{
				Restart: orch.RestartStackQuiet,
				Start:   orch.StartWorktreeStack,
				Down:    orch.DownStack,
				Destroy: orch.DestroyStack,
				// Add one service to a live stack.
				StartService: orch.StartStackService,
				StopService:  orch.StopStackService,
				Seed:         orch.SeedStack,
				SeedReport:   orch.SeedReport,
				// The up's hand-over: the daemon is the one place keepers start.
				StartKeeper: orch.StartKeeper,
			},
			Limits:          dashboard.Limits{Report: limitsReport, Set: setLimit, Unset: unsetLimit},
			MachineSettings: dashboard.MachineSettings{Report: orch.MachineSettingsView, Set: orch.SetMachineSetting},
			CLIReads:        dashboardCLIReads(orch),
			Browser:         dashboardBrowser(),
		}),
		params:   app.UpParams{WorktreeDir: worktree, Branch: gitBranch(worktree), ExplicitSlug: explicitSlug(target), IsBaseline: os.Getenv("HAVEN_BASELINE") == "1", IsLinkedWorktree: gitIsLinkedWorktree(worktree), UntrustedCheckout: os.Getenv("HAVEN_UNTRUSTED_CHECKOUT") == "1"},
		opts:     optionsFromEnv(worktree),
		worktree: worktree,
		isAgent:  isAgent,
		target:   target,
	}
}

// explicitSlug is the slug a run is pinned to: the targeted stack, else
// LANGWATCH_SLUG.
func explicitSlug(target string) string {
	if target != "" {
		return target
	}
	return os.Getenv("LANGWATCH_SLUG")
}

// jobsRoot is where agent job directories live. HAVEN_JOBS_ROOT overrides it;
// the default is Claude Code's own ~/.claude/jobs. Empty when the home
// directory cannot be resolved, which disables the reclaim rather than guessing
// at a path to delete inside.
func jobsRoot() string {
	if v := devEnv("HAVEN_JOBS_ROOT"); v != "" {
		return v
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return ""
	}
	return filepath.Join(home, ".claude", "jobs")
}

// claudeHome is where Claude Code keeps its own state. HAVEN_CLAUDE_HOME
// overrides it; the default is ~/.claude. Empty when the home directory cannot
// be resolved, which turns the report off rather than reading a guessed path.
func claudeHome() string {
	if v := devEnv("HAVEN_CLAUDE_HOME"); v != "" {
		return v
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return ""
	}
	return filepath.Join(home, ".claude")
}

// claudeTmpRoot is the per-user directory Claude Code writes working files to
// outside its home. HAVEN_CLAUDE_TMP overrides it; the default is
// /tmp/claude-<uid>, which is where it is on both macOS and Linux — note it is
// NOT $TMPDIR, which on macOS is a per-user folder Claude does not use for this.
func claudeTmpRoot() string {
	if v := devEnv("HAVEN_CLAUDE_TMP"); v != "" {
		return v
	}
	return "/tmp/claude-" + strconv.Itoa(os.Getuid())
}

// ownJobDirs names the job directory haven was launched from, so a cleanup
// never reclaims the scratch it is standing in. Both spellings are read because
// the two harnesses that set one do not agree on the name.
func ownJobDirs() []string {
	var dirs []string
	for _, key := range []string{"HAVEN_JOB_DIR", "CLAUDE_JOB_DIR"} {
		if v := os.Getenv(key); v != "" {
			dirs = append(dirs, v)
		}
	}
	return dirs
}

// observabilityEndpoints are fixed ports rather than ephemeral ones: the gcx CLI
// and any agent all need to find the stack without asking haven first.
func observabilityEndpoints() domain.ObservabilityEndpoints {
	e := domain.DefaultObservabilityEndpoints()
	e.GrafanaPort = envInt("LW_OBS_GRAFANA_PORT", e.GrafanaPort)
	e.OTLPHTTPPort = envInt("LW_OBS_OTLP_HTTP_PORT", e.OTLPHTTPPort)
	e.OTLPGRPCPort = envInt("LW_OBS_OTLP_GRPC_PORT", e.OTLPGRPCPort)
	e.PyroscopePort = envInt("LW_OBS_PYROSCOPE_PORT", e.PyroscopePort)
	return e
}

// managedClickHouse picks the shared server's runtime (HAVEN_CH_RUNTIME, else
// native where a binary is pinned): a bad statement is reported, then the
// container is used, the way a bad LANGWATCH_HAVEN_REDIS_DB is ignored. With
// the vm setting off it is native, or the install line and a refused VM.
func managedClickHouse(rt *colima.Runtime, settings domain.MachineSettings) (domain.ClickHouseRuntime, app.ClickHouse) {
	chRuntime, err := settings.ClickHouseRuntimeFor(devEnv("HAVEN_CH_RUNTIME"), runtime.GOOS, runtime.GOARCH)
	switch {
	case err != nil && settings.VMOff:
		fmt.Fprintf(os.Stderr, "haven: %v\n", err)
	case err != nil:
		fmt.Fprintf(os.Stderr, "haven: %v; using the ClickHouse container\n", err)
	}
	if artifact, ok := domain.ClickHouseNativeArtifactFor(runtime.GOOS, runtime.GOARCH); ok && chRuntime == domain.ClickHouseRuntimeNative {
		return chRuntime, clickhousenative.New(havenHome(), artifact, clickHouseLimits())
	}
	return chRuntime, clickhousedocker.New(rt, havenHome(), envOr("HAVEN_CH_IMAGE", domain.ClickHouseImage), clickHouseLimits())
}

// clickHouseLimits applies the proven-in-production memory tuning, sized to this
// machine's RAM, with the container ceiling overridable by env.
func clickHouseLimits() domain.ClickHouseLimits {
	l := domain.DefaultClickHouseLimits(system.New().TotalMemory())
	if mb := envInt("LANGWATCH_HAVEN_CH_MEMORY_MB", 0); mb > 0 {
		l.ContainerMemoryMB = mb
		l.MaxServerMemory = int64(mb) * 9 / 10 * (1 << 20)
	}
	if envTruthy("HAVEN_CLICKHOUSE_FULL_LOGS") {
		l.LightweightLogsEnabled = false
	}
	l.SystemLogTTLDays = envInt("HAVEN_CLICKHOUSE_LOG_TTL_DAYS", l.SystemLogTTLDays)
	return l
}

// colimaLimits is the shape haven gives a VM it creates; the knobs are the
// limits catalogue's, so a settings-file value reaches here through devEnv.
func colimaLimits(ram uint64, cpus int) domain.ColimaLimits {
	l := domain.DefaultColimaLimits(ram, cpus)
	if n := envInt("HAVEN_COLIMA_CPUS", 0); n > 0 {
		l.CPUs = n
	}
	if n := envInt("HAVEN_COLIMA_MEMORY_GIB", 0); n > 0 {
		l.MemoryGiB = n
	}
	return l
}

func observabilityLimits(ram uint64, cpus int) domain.ObservabilityLimits {
	l := domain.DefaultObservabilityLimits(ram, cpus)
	if mb := envInt("LW_OBS_MEMORY_MB", 0); mb > 0 {
		l.MemoryMB = mb
	}
	return l
}

func optionsFromEnv(repoRoot string) app.PlanOptions {
	isOneProcess, _, _ := readOneProcess()
	return app.PlanOptions{
		ShouldGoWatch:           devEnv("LANGWATCH_GO_WATCH") != "0",
		ShouldRunGoAsOneProcess: isOneProcess,
		ShouldSeed:              os.Getenv("LANGWATCH_SEED") == "1",
		// The langyagent isolation request; `up` settles it against this machine
		// (domain.ResolveLangyTier). Off macOS the default is the sandboxed tier in
		// colima; on macOS it is the host tier. LANGY_UNSAFE_CONTAINER relaxes the
		// sandbox inside the VM; LANGY_UNSAFE_HOST_ACCESS=1 picks the host, =0 refuses it.
		LangyTierRequest: langyTierRequest(),
		IsStub:           os.Getenv("HAVEN_STUB") == "1",
		RepoRoot:         repoRoot,
	}
}

// readOneProcess reads the switch that splits (=0) or folds the Go lane and the
// simulators: LANGWATCH_DEV_ONE_PROCESS, with the old
// LANGWATCH_GO_ONE_PROCESS read only when the new name is unset.
func readOneProcess() (isOneProcess, isAlias bool, err error) {
	newVal, _ := dotenvLookup("LANGWATCH_DEV_ONE_PROCESS")
	oldVal, _ := dotenvLookup("LANGWATCH_GO_ONE_PROCESS")
	return resolveOneProcess(newVal, oldVal)
}

// resolveOneProcess is the pure rule: an empty value is unset, "0" splits and
// anything else folds; the alias is refused when it disagrees with the new name.
func resolveOneProcess(newVal, oldVal string) (isOneProcess, isAlias bool, err error) {
	if !isSet(oldVal) {
		return newVal != "0", false, nil
	}
	if !isSet(newVal) {
		return oldVal != "0", true, nil
	}
	if (newVal != "0") != (oldVal != "0") {
		return newVal != "0", true, fmt.Errorf(
			"LANGWATCH_DEV_ONE_PROCESS=%s and LANGWATCH_GO_ONE_PROCESS=%s disagree — LANGWATCH_DEV_ONE_PROCESS is the one switch for the Go lane; remove LANGWATCH_GO_ONE_PROCESS",
			newVal, oldVal,
		)
	}
	return newVal != "0", true, nil
}

// checkOneProcessEnv refuses a disagreeing pair and warns once that the old
// name is deprecated.
func checkOneProcessEnv(warn io.Writer) error {
	_, isAlias, err := readOneProcess()
	if isAlias && err == nil {
		fmt.Fprintln(warn, "haven: LANGWATCH_GO_ONE_PROCESS is deprecated; LANGWATCH_DEV_ONE_PROCESS=0 now splits the Go lane from the sims lane")
	}
	return err
}

// langyTierRequest reads the two isolation knobs and the environment this
// checkout describes. Host access is tri-state on purpose: unset is an opinion
// nobody has expressed (and the only one `up` may answer for the developer),
// while a falsey value is an explicit refusal of the host tier.
func langyTierRequest() domain.LangyTierRequest {
	hostAccess, hostAccessSet := dotenvLookup("LANGY_UNSAFE_HOST_ACCESS")
	isTruthy := hostAccess == "1" || hostAccess == "true"
	return domain.LangyTierRequest{
		UnsafeContainer:   envTruthy("LANGY_UNSAFE_CONTAINER"),
		UnsafeHostAccess:  hostAccessSet && isTruthy,
		HostAccessRefused: hostAccessSet && !isTruthy,
		IsDevelopment:     domain.IsDevelopmentEnvironment(devEnv("NODE_ENV"), devEnv("ENVIRONMENT")),
		IsMacOS:           runtime.GOOS == "darwin",
	}
}

// removedSelectionEnv are the pre-ADR-064 ways to choose services. Selection is
// sticky and reported now, so honouring an env var would make `haven status`
// lie about the stack it just started — and silently ignoring one would run
// services the developer believes they turned off. They are refused with their
// replacement instead, exactly like a removed command spelling.
//
// The two worker knobs are refused on ANY value, not just the one that used to
// change what ran: the background worker is its own application now, nothing
// reads either variable, and a .env still carrying one describes a topology
// that no longer exists.
var removedSelectionEnv = []struct {
	name        string
	applied     func(value string) bool
	replacement string // the sticky command that does the same thing
	note        string // said instead when nothing replaces it
}{
	{name: "LANGWATCH_SKIP_NLP", applied: isTrue, replacement: "haven up -nlp"},
	{name: "LANGWATCH_SKIP_AIGATEWAY", applied: isTrue, replacement: "haven up -gateway"},
	{name: "LANGWATCH_SKIP_LANGYAGENT", applied: isTrue, replacement: "haven up -langy"},
	{
		name:    "WORKERS_IN_PROCESS",
		applied: isSet,
		note:    "the background worker is its own process (apps/worker) — every stack runs the ui, api and workers lanes, and nothing reads this variable",
	},
	{
		name:    "START_WORKERS",
		applied: isSet,
		note:    "the workers lane always runs, so nothing reads this variable",
	},
}

// isTrue reads a removed knob for intent, not for one literal.
//
// The consumers outside haven each spell truthiness their own way — the preset
// launchers test LANGWATCH_SKIP_* against "1", other readers accept "true" — so
// matching any one of them exactly would let the others through. And the two
// directions of being wrong are not symmetric: refusing a value that never did
// anything costs one line deleted from a .env, while missing one means haven
// silently runs a service the developer believes they turned off, which is the
// failure this whole mechanism exists to prevent. So the predicate reads
// generously.
func isTrue(v string) bool {
	switch strings.ToLower(strings.TrimSpace(v)) {
	case "1", "true", "yes", "on":
		return true
	}
	return false
}

// isSet is "the variable carries a value at all", in either direction. It is
// what a knob nothing reads any more wants: there is no value of
// WORKERS_IN_PROCESS that describes a topology this repository still has, so
// naming it is a stale line to delete whichever way it was set. An empty value
// does not count — blanking a line is how a .env unsets a knob, and there is no
// intent left in it to refuse.
func isSet(v string) bool { return strings.TrimSpace(v) != "" }

// rejectRemovedSelectionEnv fails `up` when a removed selection variable is still
// set to the value that used to matter, naming the one command that replaces it.
// The replacement is sticky, so this is a one-time fix per worktree.
func rejectRemovedSelectionEnv() error {
	for _, knob := range removedSelectionEnv {
		v, ok := dotenvLookup(knob.name)
		if !ok || !knob.applied(v) {
			continue
		}
		if knob.replacement == "" {
			return fmt.Errorf("%s=%s no longer does anything — %s", knob.name, v, knob.note)
		}
		return fmt.Errorf(
			"%s=%s no longer selects services — the choice is sticky per worktree now: run `%s` once",
			knob.name, v, knob.replacement,
		)
	}
	return nil
}

// resolveAgent turns agent mode on for AI drivers: HAVEN_AGENT, a coding agent's own env (CLAUDECODE, CODEX_*), NO_COLOR, or a
// non-terminal stdout — unless FORCE_COLOR asks us to keep color under a pipe.
func resolveAgent() bool {
	if os.Getenv("HAVEN_AGENT") == "1" || agentEnvSet(os.Environ()) {
		return true
	}
	if os.Getenv("NO_COLOR") != "" {
		return true
	}
	if os.Getenv("FORCE_COLOR") != "" {
		return false
	}
	fi, err := os.Stdout.Stat()
	return err != nil || fi.Mode()&os.ModeCharDevice == 0
}

func havenHome() string {
	if v := devEnv("LANGWATCH_PORTLESS_HOME"); v != "" {
		return v
	}
	home, _ := os.UserHomeDir()
	return filepath.Join(home, ".langwatch", "portless")
}

// selfArgv builds how to re-invoke haven for the daemon: the installed/built
// binary directly, or `go run <repoRoot>/cmd/haven` under the ephemeral `go run`
// binary.
//
// repoRoot must be the TRUSTED checkout haven's own source is read from, never
// the directory the child will run in. `haven pr --throwaway` and `haven pr` deliberately
// set a child's cwd to an unreviewed PR checkout, and a relative "./cmd/haven"
// resolves against that cwd — which would compile and run the PR's own copy of
// the orchestrator, with the docker socket, the overlay writer and teardown, and
// before any install-time guard could matter.
func selfArgv(repoRoot, subcommand string) []string {
	exe, err := os.Executable()
	if err == nil && !strings.Contains(exe, "go-build") && !strings.HasPrefix(exe, os.TempDir()) {
		return []string{exe, subcommand}
	}
	return []string{"go", "run", goRunPackage(repoRoot), subcommand}
}

// goRunPackage resolves haven's own package against the trusted repo root. It
// must never return a relative path when a root is known: `go run` resolves a
// relative package against the child's working directory, and both `haven pr --throwaway`
// and `haven pr` set that to an unreviewed PR checkout containing its own
// cmd/haven.
func goRunPackage(repoRoot string) string {
	if repoRoot == "" {
		return "./cmd/haven"
	}
	return filepath.Join(repoRoot, "cmd", "haven")
}

// trustedRepoRoot answers "whose haven source may this process re-invoke".
//
// It is not derived from cwd on a re-invoked process: `haven pr --throwaway` and `haven pr`
// point a child's cwd at an unreviewed PR checkout, so cwd there is exactly the
// thing that must not be trusted. The parent hands the root down explicitly
// through the process environment (never through .env — that file lives in the
// checkout being sandboxed); only a first invocation falls back to cwd.
func trustedRepoRoot() string {
	if v := os.Getenv("HAVEN_TRUSTED_REPO_ROOT"); v != "" {
		return v
	}
	cwd, _ := os.Getwd()
	return gitTopLevel(cwd)
}

// childEnvWithTrustedRoot is the environment for a haven child that will run with
// its cwd inside an untrusted checkout, carrying the trusted root forward so the
// child (and the daemon it may spawn) keeps resolving haven's source from it.
func childEnvWithTrustedRoot(repoRoot string) []string {
	return append(os.Environ(), "HAVEN_TRUSTED_REPO_ROOT="+repoRoot)
}

// runHavenUpIn re-invokes haven's own `up` with cwd set to a PR worktree, so the
// whole provision/supervise pipeline runs there (haven derives everything from
// cwd). Foreground: it blocks supervising the stack until the user stops it,
// inheriting stdio so the stack banner + logs stream through.
func runHavenUpIn(ctx context.Context, dir string, untrustedCheckout bool) error {
	// dir is a PR worktree, which for a fork PR is unreviewed code: haven's own
	// source must still come from the trusted checkout, and the child must carry
	// that root forward rather than re-deriving it from its cwd.
	root := trustedRepoRoot()
	argv := selfArgv(root, "up")
	cmd := exec.CommandContext(ctx, argv[0], argv[1:]...)
	cmd.Dir = dir
	cmd.Env = childEnvWithTrustedRoot(root)
	if untrustedCheckout {
		cmd.Env = append(cmd.Env, "HAVEN_UNTRUSTED_CHECKOUT=1")
	}
	cmd.Stdout = os.Stdout
	cmd.Stderr = os.Stderr
	cmd.Stdin = os.Stdin
	// On Ctrl-C (ctx cancel), ask `haven up` to shut down gracefully with SIGTERM
	// instead of exec's default SIGKILL, so its stack deregistration/cleanup runs.
	// WaitDelay bounds that grace so a wedged child can't hang the shell forever.
	cmd.Cancel = func() error { return cmd.Process.Signal(syscall.SIGTERM) }
	cmd.WaitDelay = 10 * time.Second
	return cmd.Run()
}

// runSwitch resolves a worktree by name and prints its directory. A process
// cannot change its parent shell's cwd, so the actual cd happens in the shell
// function `haven self shell-init` emits — this command just answers "where".
func runSwitch(d deps, inv invocation) error {
	if inv.has("--list") {
		for _, t := range d.orch.SwitchTargets(d.worktree) {
			fmt.Println(t.Name)
		}
		return nil
	}
	query := ""
	if len(inv.args) > 0 {
		query = inv.args[0]
	}
	if query == "" {
		fmt.Println("Switchable worktrees (● = up):")
		for _, t := range d.orch.SwitchTargets(d.worktree) {
			mark := " "
			if t.IsUp {
				mark = "●"
			}
			fmt.Printf("  %s %-28s %s\n", mark, t.Name, t.Dir)
		}
		fmt.Println("\nTo make `haven switch <name>` cd your shell, add to ~/.zshrc:")
		fmt.Println(`  eval "$(haven self shell-init)"`)
		return nil
	}
	dir, err := d.orch.ResolveSwitch(d.worktree, query)
	if err != nil {
		return err
	}
	d.orch.FocusWorktree(dir)
	fmt.Println(dir)
	return nil
}

// runFocus prints the focused stack, or with a slug makes that stack the focus.
func runFocus(_ context.Context, d deps, inv invocation) error {
	if len(inv.args) == 0 {
		if slug := d.orch.FocusedSlug(); slug != "" {
			fmt.Printf("focus: %s\n", slug)
		} else {
			fmt.Println("focus: none")
		}
		return nil
	}
	slug, err := d.orch.SetFocus(inv.args[0])
	if err != nil {
		return err
	}
	fmt.Printf("focus: %s\n", slug)
	return nil
}

// shellInitScript is what `eval "$(haven self shell-init)"` installs: a haven()
// wrapper that turns `haven switch <name>` into a real cd, plus zsh completion
// of the worktree names.
const shellInitScript = `haven() {
  case "$1" in
    switch)
      shift
      if [ $# -eq 0 ]; then command haven switch; return; fi
      local dir
      dir="$(command haven switch "$@")" || return
      cd "$dir"
      ;;
    *) command haven "$@" ;;
  esac
}
if [ -n "$ZSH_VERSION" ]; then
  _haven_complete() {
    if [ "${words[2]}" = "switch" ]; then
      local -a targets
      targets=(${(f)"$(command haven switch --list 2>/dev/null)"})
      compadd -a targets
    fi
  }
  compdef _haven_complete haven
fi
`

// stackLogPath is where a detached `haven up -d` streams its output: this
// worktree is known directly here, before the stack has even registered, so
// it is built straight from domain.StackLogPaths rather than a registry lookup.
func stackLogPath(worktreeDir, slug string) string {
	_, combined := domain.StackLogPaths(worktreeDir, slug)
	return combined
}

// detachedStack describes a stack startDetachedUp just backgrounded.
type detachedStack struct {
	slug    string
	pid     int
	logPath string
}

// startDetachedUp backgrounds `haven up`: it re-invokes haven's own up in a new
// session with stdout/stderr streaming to the per-slug combined log file, then
// returns immediately. The child owns provisioning + supervision; its process
// group survives this terminal, so only `haven down` stops it.
func startDetachedUp(d deps, rest []string) (detachedStack, error) {
	slug, err := d.orch.ResolveSlug(d.params)
	if err != nil {
		return detachedStack{}, err
	}
	logPath := stackLogPath(d.worktree, slug)
	if err := os.MkdirAll(filepath.Dir(logPath), 0o700); err != nil {
		return detachedStack{}, err
	}
	root := trustedRepoRoot()
	argv := detachedUpArgv(root, rest)
	cmd := exec.Command(argv[0], argv[1:]...)
	cmd.Dir = d.worktree
	cmd.Env = detachedUpEnv(root)
	// Owner-only: the detached log captures seed output, which includes the
	// admin password and access tokens.
	f, ferr := os.OpenFile(logPath, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600)
	if ferr != nil {
		return detachedStack{}, fmt.Errorf("opening log file %s: %w", logPath, ferr)
	}
	// Chmod too — the mode above only applies on create, and older runs
	// created this file 0644.
	if err := f.Chmod(0o600); err != nil {
		_ = f.Close()
		return detachedStack{}, fmt.Errorf("securing log file %s: %w", logPath, err)
	}
	cmd.Stdout, cmd.Stderr = f, f
	cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
	if err := cmd.Start(); err != nil {
		_ = f.Close()
		return detachedStack{}, err
	}
	_ = f.Close()
	go func() { _ = cmd.Wait() }() // reap if it exits while we're still around
	return detachedStack{slug: slug, pid: cmd.Process.Pid, logPath: logPath}, nil
}

// detachedUpEnv is the backgrounded up's environment: the trusted root, plus
// the marker that makes it hand the stack over whatever leads its session.
func detachedUpEnv(repoRoot string) []string {
	return append(childEnvWithTrustedRoot(repoRoot), detachedMarker+"=1")
}

// detachedUpArgv builds the argv of the backgrounded `haven up`. The detach
// flags are dropped: the child IS the detached run, and passing them on would
// have it background itself again, forever.
//
// Everything else is carried through untouched, which is what makes `haven up`
// and `haven up -d` the same stack: both run this identical child, so it writes
// the same per-service captures, and `haven logs` cannot tell them apart.
func detachedUpArgv(repoRoot string, rest []string) []string {
	argv := selfArgv(repoRoot, "up")
	for _, a := range rest {
		if a != "-d" && a != "--detach" {
			argv = append(argv, a)
		}
	}
	return argv
}

// runUpDetached is `haven up -d`: background the stack and return.
func runUpDetached(d deps, rest []string) error {
	st, err := startDetachedUp(d, rest)
	if err != nil {
		return err
	}
	fmt.Printf("stack %q starting detached (pid %d)\n", st.slug, st.pid)
	fmt.Printf("  logs:   haven logs -f    (%s)\n", st.logPath)
	fmt.Printf("  stop:   haven down\n")
	return nil
}

// runUpAttached is `haven up` in a human's terminal: the stack still runs in
// the background (same detached launcher as -d), and this process merely
// attaches the interactive log view on top — so closing the view, or the
// terminal, never takes the stack down. `haven down` is what stops it.
func runUpAttached(ctx context.Context, d deps, rest []string) error {
	st, err := startDetachedUp(d, rest)
	if err != nil {
		return err
	}
	defer claimBootWait(ctx, d, st.slug)()
	logDir, _ := domain.StackLogPaths(d.worktree, st.slug)
	if err := runUpViewer(ctx, viewerTarget{slug: st.slug, logPath: st.logPath, logDir: logDir, session: d.sessionActions(st.slug)}, preferredGroup(rest)); err != nil {
		return err
	}
	fmt.Printf("detached — stack %q keeps running in the background\n", st.slug)
	fmt.Printf("  logs:   haven logs -f   ·   attach again: haven up   ·   stop: haven down\n")
	return nil
}

// preferredGroup picks the log group `up` should open on: the service the last
// `+svc` delta just added — you asked for it, you want to watch it come up.
func preferredGroup(rest []string) string {
	preferred := ""
	for _, a := range rest {
		if len(a) > 1 && a[0] == '+' {
			preferred = a[1:]
		}
	}
	return preferred
}

// stdoutIsTTY reports whether a human terminal is on the other end — what
// decides between the attached log view and plain foreground streaming.
func stdoutIsTTY() bool {
	fi, err := os.Stdout.Stat()
	return err == nil && fi.Mode()&os.ModeCharDevice != 0
}

// stdinIsTTY reports whether there is a human at the other end of stdin.
//
// Separate from stdoutIsTTY because the two travel apart: a terminal keeps
// stdout while stdin comes from a pipe that never closes, and anything that
// reads a line then waits forever with its prompt already on screen.
func stdinIsTTY() bool {
	fi, err := os.Stdin.Stat()
	return err == nil && fi.Mode()&os.ModeCharDevice != 0
}

// upRunsAttached decides how `haven up` presents itself. A human terminal gets
// the background stack plus the attached log view on top, so quitting the view
// detaches and leaves the stack running.
//
// A pipe (`make haven up | tee`) or an agent gets neither: the alt-screen
// viewer would render escape codes into the pipe, so up streams plainly in the
// foreground instead — and because that path never backgrounds the launcher,
// the stack is this process's own children and Ctrl-C takes it down with them.
func upRunsAttached(isAgent, isTTY bool) bool { return !isAgent && isTTY }

// prWorktreeBase is where `haven pr` puts new PR worktrees: HAVEN_WORKTREE_DIR if
// set, else the sibling `worktrees/` dir next to the main checkout (matching the
// existing layout, e.g. .../langwatch/worktrees).
func prWorktreeBase(dir string) string {
	if v := devEnv("HAVEN_WORKTREE_DIR"); v != "" {
		return v
	}
	return filepath.Join(filepath.Dir(gitMainWorktree(dir)), "worktrees")
}

// gitMainWorktree returns the repo's primary checkout (the first entry of `git
// worktree list`), which is the anchor the sibling worktrees/ dir hangs off —
// stable no matter which linked worktree haven pr was invoked from.
func gitMainWorktree(dir string) string {
	out, err := exec.Command("git", "-C", dir, "worktree", "list", "--porcelain").Output()
	if err != nil {
		return gitTopLevel(dir)
	}
	for _, line := range strings.Split(string(out), "\n") {
		if rest, ok := strings.CutPrefix(line, "worktree "); ok {
			return strings.TrimSpace(rest)
		}
	}
	return gitTopLevel(dir)
}

func stripFlag(args []string, flag string) ([]string, bool) {
	var out []string
	found := false
	for _, a := range args {
		if a == flag {
			found = true
			continue
		}
		out = append(out, a)
	}
	return out, found
}

// runUpgrade reinstalls the haven binary from this checkout via go install,
// after building the consoles it embeds (the hub, stack home and the sim
// consoles). A console that fails to build only warns: the binary serves a
// page naming `make haven-web` in its place.
func runUpgrade(ctx context.Context, d deps, _ invocation) error {
	web := exec.CommandContext(ctx, "make", "--no-print-directory", "haven-web")
	web.Dir = d.worktree
	web.Stdout, web.Stderr = os.Stdout, os.Stderr
	if err := web.Run(); err != nil {
		fmt.Fprintf(os.Stderr, "haven-web did not build (%v); run `make haven-web` to see why\n", err)
	}
	cmd := exec.CommandContext(ctx, "go", "install", "./cmd/haven")
	cmd.Dir = d.worktree
	cmd.Stdout, cmd.Stderr = os.Stdout, os.Stderr
	if err := cmd.Run(); err != nil {
		return fmt.Errorf("install updated haven: %w", err)
	}
	fmt.Println("haven binary updated; restart the active launcher to load it (haven restart)")
	return nil
}

// devEnv reads one of haven's own knobs: the process environment first, then
// the operator's .env at the workspace root.
//
// The same precedence Prisma and tsx give the app's settings, and for the same
// reason: a preference like "never manage ClickHouse, this machine runs a
// native one" belongs next to the CLICKHOUSE_URL it goes with, travels into
// every new worktree with the .env the checkout hook copies, and is still
// overridable by exporting the variable for a single run.
//
// Deliberately not used for the switches that describe one run rather than one
// machine: LANGWATCH_SLUG, HAVEN_BASELINE, LANGWATCH_SEED, HAVEN_SEED_TRACES,
// HAVEN_STUB, HAVEN_AGENT, HAVEN_NO_MAIL, NO_COLOR, FORCE_COLOR. Every worktree inherits the
// same .env, so a slug or a baseline marker pinned there would claim all of
// them at once, and a seed flag would re-seed on every up. Keep this list and
// the ENVIRONMENT section of help.go in step.
func devEnv(key string) string {
	v, _ := resolveKnob(key, processKnobs())
	return v
}

// dotenvLookup is devEnv's two-value form, for knobs that distinguish "set to
// empty" from "not set at all".
func dotenvLookup(key string) (string, bool) {
	return resolveKnob(key, processKnobs())
}

// shouldDisableGoogleDLP decides whether haven forces
// LANGWATCH_DISABLE_GOOGLE_DLP=true into every stack's overlay.
//
// Google DLP is off by default locally: no local workflow should ship trace text
// to Google, and the app then skips loading the @google-cloud/dlp SDK entirely.
// A value the operator did set is read exactly the way the app reads it — the
// repo's boolean rule is a case-insensitive "true", everything else false (see
// env-create.mjs) — so "false", "FALSE" and "0" mean the same thing on both
// sides of the boundary. Only an absent or "true" value makes haven force the
// override; anything else leaves .env to govern, which is how you opt back in to
// exercising DLP locally against real credentials.
func shouldDisableGoogleDLP(value string, isSet bool) bool {
	return !isSet || strings.EqualFold(value, "true")
}

// knobLayers are the sources a knob resolves from, highest first. The dotenv
// and settings layers are thunks so a file is never read when a layer above
// already answers.
type knobLayers struct {
	lookup   func(string) (string, bool)
	dotenv   func() map[string]string
	settings func() map[string]string
}

// processKnobs is the real machine: the process environment, the operator's
// .env, then the limits settings file.
func processKnobs() knobLayers {
	return knobLayers{lookup: os.LookupEnv, dotenv: dotenvKnobs, settings: settingsKnobs}
}

// resolveKnob is the precedence itself, kept pure so it can be tested without a
// checkout on disk: process env, then .env, then the limits settings file.
func resolveKnob(key string, layers knobLayers) (string, bool) {
	v, _, ok := resolveKnobSource(key, layers)
	return v, ok
}

// resolveKnobSource is resolveKnob that also names the layer: env, .env or
// settings. Only a catalog limit's knob reads the settings file, which also
// keeps havenHome (where that file lives) from resolving through itself.
func resolveKnobSource(key string, layers knobLayers) (string, string, bool) {
	if v, ok := layers.lookup(key); ok {
		return v, "env", true
	}
	if v, ok := layers.dotenv()[key]; ok {
		return v, ".env", true
	}
	if domain.IsLimitEnv(key) {
		if v, ok := layers.settings()[key]; ok {
			return v, "settings", true
		}
	}
	return "", "", false
}

// dotenvKnobs loads the dotenv layers once per process, from the workspace root
// of the checkout haven was invoked in — where every application resolves them.
func dotenvKnobs() map[string]string {
	dotenvOnce.Do(func() {
		cwd, _ := os.Getwd()
		dotenvVars = domain.LoadDotenv(dotenvRoot(cwd))
	})
	return dotenvVars
}

// dotenvRoot finds the workspace root .env lives in without spawning git: the
// nearest ancestor holding a .git entry (a linked worktree's is a file).
// Outside any checkout, git itself answers.
func dotenvRoot(dir string) string {
	if root, ok := nearestGitAncestor(dir); ok {
		return root
	}
	return gitTopLevel(dir)
}

// nearestGitAncestor walks up from dir to the first directory with a .git entry.
func nearestGitAncestor(dir string) (string, bool) {
	for dir != "" {
		if _, err := os.Lstat(filepath.Join(dir, ".git")); err == nil {
			return dir, true
		}
		parent := filepath.Dir(dir)
		if parent == dir {
			return "", false
		}
		dir = parent
	}
	return "", false
}

var (
	dotenvOnce sync.Once
	dotenvVars map[string]string
)

// envTruthy reports whether an env var is set to a common "on" value. Accepts the
// two spellings haven's flags already use across the codebase ("1" / "true").
func envTruthy(key string) bool {
	v := devEnv(key)
	return v == "1" || v == "true"
}

func envOr(key, def string) string {
	if v := devEnv(key); v != "" {
		return v
	}
	return def
}

func envInt(key string, def int) int {
	if v := devEnv(key); v != "" {
		var n int
		if _, err := fmt.Sscanf(v, "%d", &n); err == nil {
			return n
		}
	}
	return def
}

func envDuration(key string, def time.Duration) time.Duration {
	if v := devEnv(key); v != "" {
		if d, err := time.ParseDuration(v); err == nil {
			return d
		}
	}
	return def
}
