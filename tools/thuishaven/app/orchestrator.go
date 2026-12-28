package app

import (
	"context"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"go.uber.org/zap"

	"github.com/langwatch/langwatch/tools/thuishaven/domain"
)

// Orchestrator wires the domain to the ports. It is the entry point for every
// haven subcommand.
type Orchestrator struct {
	cfg   Config
	proxy Proxy
	store Store
	sup   Supervisor
	sys   System
	ch    ClickHouse
	pg    Postgres
	rds   Redis
	obs   Observability
	hyg   Hygiene
	sem   Semaphore
	// uiBuild replaces the one-shot UI build in tests; nil runs UIBuildShell.
	uiBuild func(ctx context.Context, dir string, out io.Writer) error
	// daemon is the up's line to the daemon, which starts every keeper.
	daemon DaemonClient
	// keeperRespawns is when the daemon last respawned each slug's keeper, for
	// the backoff and the crash-loop give-up (D3). Daemon tick only.
	keeperRespawns map[string][]time.Time
	// waitDownSince is when each service's port was first seen down, so a short
	// restart never moves its route to the wait page. Daemon tick only.
	waitDownSince map[string]time.Time
	// container is the colima VM the langyagent worker runs on in its container
	// tiers (see domain.LangyTier). May be nil in tests that never launch it.
	container ContainerRuntime
	// janitor sweeps leaked testcontainers off that same VM. Nil in tests that
	// never reap.
	janitor ContainerJanitor
	// jobs is the agent job scratch under ~/.claude/jobs. Nil when no jobs root
	// is configured, and in tests that never reclaim one.
	jobs JobScratch
	// claudeState reads the rest of what Claude Code keeps under its home —
	// transcripts, session files, caches — for the report that attributes them to
	// a worktree. Nil when no Claude home is configured; it never deletes.
	claudeState ClaudeState
	// claude edits Claude Code's own settings, which only `haven self setup` does.
	// Nil everywhere else, including in tests that never install a feature.
	claude AgentHookSettings
	codex  AgentHookSettings
	// prereqs looks at (and installs onto) the machine itself, which only
	// `haven self install` does. Nil elsewhere; see prereqTools for what a graph
	// without one reports.
	prereqs PrereqTools
	// goos is the platform prerequisites are planned and installed for. Empty
	// means the running one; tests pin it to exercise the macOS install path.
	goos string
	log  *zap.Logger

	// isGoverning guards the slow half of a pressure tick, which runs off the
	// tick so publishing stays bounded. governance is what a caller waits on to
	// know that half has finished.
	isGoverning atomic.Bool
	governance  sync.WaitGroup
	// clickHouseFocus is the slug whose workload last got the focused weight.
	// Daemon tick only.
	clickHouseFocus string
	// clickHouseWeighted is whether clickHouseFocus has been written at all.
	clickHouseWeighted bool

	// procActivity is the process watch's cross-tick idle clock (ADR-095),
	// touched only from the daemon's monitor loop. procTel ships the watch's
	// observations to the local observability stack; nil means unobserved.
	procActivity map[int]tsgoSeen
	// browserActivity is the headless browser governor's cross-tick CPU clock.
	browserActivity map[int]browserSeen
	procTel         ProcTelemetry
	// orphanTermed is every pid the orphan sweep has SIGTERMed and when, so a
	// later sweep SIGKILLs the ones that ignored it; orphanSweptAt paces it.
	orphanTermed  map[int]orphanTerm
	orphanSweptAt time.Time
	// cycleSamples is the one `ps` a monitor tick shares between its sweeps;
	// nil outside a tick (see processSamples).
	cycleSamples atomic.Pointer[func() []ProcessSample]
	// orphanWorktrees is the repository's worktree list, re-read at most every
	// worktreeIdleTTL: sibling checkouts sit outside the main root.
	orphanWorktrees   []string
	orphanWorktreesAt time.Time
	// idleReadings caches each worktree's last-commit clock for the hub, which
	// the TUI and the web dashboard read concurrently.
	idleMu       sync.Mutex
	idleReadings map[string]idleReading
	// runtimeIdleSince is when the VM was first seen unused with auto-stop on;
	// zero while something uses it. Daemon tick only.
	runtimeIdleSince time.Time
}

// Deps is the injected object graph. A struct rather than a positional
// parameter list, because thirteen positional dependencies is a call nobody can
// read and one whose neighbors can be transposed without the compiler noticing.
type Deps struct {
	Cfg       Config
	Proxy     Proxy
	Store     Store
	Sup       Supervisor
	Sys       System
	CH        ClickHouse
	PG        Postgres
	RDS       Redis
	Obs       Observability
	Hyg       Hygiene
	Sem       Semaphore
	Daemon    DaemonClient
	Container ContainerRuntime
	Janitor   ContainerJanitor
	Jobs      JobScratch
	State     ClaudeState
	ProcTel   ProcTelemetry
	Claude    AgentHookSettings
	Codex     AgentHookSettings
	Prereqs   PrereqTools
	Log       *zap.Logger
}

// New builds an Orchestrator from its injected dependencies.
//
// Log is optional and defaults to a no-op: the orchestrator logs from paths a
// caller cannot predict (a Redis database collision, a janitor sweep), so a
// Deps built without one would panic there instead of at construction.
func New(d Deps) *Orchestrator {
	if d.Log == nil {
		d.Log = zap.NewNop()
	}
	return &Orchestrator{
		cfg: d.Cfg, proxy: d.Proxy, store: d.Store, sup: d.Sup, sys: d.Sys,
		ch: d.CH, pg: d.PG, rds: d.RDS, obs: d.Obs, hyg: d.Hyg, sem: d.Sem, daemon: d.Daemon,
		container: d.Container, janitor: d.Janitor, jobs: d.Jobs, claudeState: d.State, procTel: d.ProcTel, claude: d.Claude, codex: d.Codex,
		prereqs: d.Prereqs, log: d.Log,
	}
}

// UpParams identify the worktree `up` runs in (resolved by the composition root).
type UpParams struct {
	WorktreeDir      string
	Branch           string
	ExplicitSlug     string // from LANGWATCH_SLUG; wins over the derived/cached slug
	IsBaseline       bool   // this stack is the shared default others fall back to
	IsLinkedWorktree bool   // a `git worktree add` checkout, not the primary clone
	// UntrustedCheckout marks a checkout whose package.json is not this repo's
	// own — a fork PR under `haven pr`. It suppresses install lifecycle scripts,
	// which would otherwise run fork-authored code with the developer's
	// environment before a single service starts.
	UntrustedCheckout bool
	// StartedAt is when this up began; its progress lines count from it.
	StartedAt time.Time
}

// resolveSlug applies the precedence: explicit > cache > derived (then cached).
func (o *Orchestrator) resolveSlug(p UpParams) (string, error) {
	if p.ExplicitSlug != "" {
		if !domain.ValidSlug(p.ExplicitSlug) {
			return "", domain.ErrInvalidSlug(p.ExplicitSlug)
		}
		return p.ExplicitSlug, nil
	}
	// The primary checkout's directory is the repo name itself ("langwatch"),
	// which would collide with the project label to produce the doubled
	// app.langwatch.langwatch.localhost. Key its slug on the branch instead — and
	// deliberately skip the path cache, since the branch (and so the slug) changes
	// under the same directory. Linked worktrees keep their stable per-directory
	// slug.
	if !p.IsLinkedWorktree {
		// Use the branch slug unless another worktree already owns it (a linked
		// worktree whose directory name derives the same slug). Reusing it there
		// would clobber their registry entry, so fall through to DeriveSlug, which
		// disambiguates. Our own prior stack (same worktree dir) is not a conflict —
		// re-running `up` on the same branch must keep the same slug.
		if s := domain.SlugFromBranch(p.Branch); s != "" && !o.slugOwnedByOther(s, p.WorktreeDir) {
			return s, nil
		}
	}
	if s, ok := o.store.ReadSlugCache(p.WorktreeDir); ok && domain.ValidSlug(s) {
		return s, nil
	}
	s := domain.DeriveSlug(p.WorktreeDir, o.store.TakenSlugs())
	_ = o.store.WriteSlugCache(p.WorktreeDir, s)
	return s, nil
}

// provision resolves the slug, allocates ports, registers the hostnames, writes
// the overlay + registry entry; the caller starts the heartbeat. It returns the stack
// and a cleanup that deregisters the routes and drops the registry entry. When
// shouldManageDBs is set it also ensures the shared ClickHouse + Postgres servers
// and this stack's databases on them before the overlay is written, so
// CLICKHOUSE_URL/DATABASE_URL are in the overlay from the printed stack's first line.
func (o *Orchestrator) provision(ctx context.Context, p UpParams, opts PlanOptions, shouldManageDBs bool) (domain.Stack, func(), error) {
	slug, err := o.resolveSlug(p)
	if err != nil {
		return domain.Stack{}, nil, err
	}
	nSvc := len(domain.PerWorktreeServices)
	ports, err := o.sys.FreePorts(nSvc + 6)
	if err != nil {
		return domain.Stack{}, nil, err
	}
	// Endpoint just reads portless's own local state files (proxy.port/proxy.tls);
	// it never invokes the binary, so it is always safe to call, even under
	// PORTLESS=0 with no proxy installed.
	proxyScheme, proxyPort := o.proxy.Endpoint()
	// ports[0..nSvc-1] back the routed services (app/gateway/nlp/langyagent, in
	// PerWorktreeServices order); ports[nSvc] is the API backend behind app's /api,
	// ports[nSvc+1] the worker metrics endpoint, ports[nSvc+2] the IdP
	// simulator's verification nameserver, and ports[nSvc+3] the mail sink's SMTP
	// listener — both reached by address rather than by hostname, so neither can
	// go through the proxy. ports[nSvc+4] is the worker's voice socket, ports[nSvc+5] outboundsim's https.
	redisDB, exclusive := o.allocateRedisDB(slug)
	if !exclusive {
		fmt.Printf(
			"  warning: all %d Redis databases are in use, so %q shares db %d with another stack.\n"+
				"  They will share a job queue while writing to separate ClickHouse databases,\n"+
				"  which lands work in the wrong stack. Take a stack down before continuing.\n",
			domain.RedisDBCount, slug, redisDB,
		)
	}

	st := domain.Stack{
		Slug: slug, WorktreeDir: p.WorktreeDir, Branch: p.Branch,
		// Detected once, here, and read by everything downstream: the plan, the
		// one-shot jobs, the lanes status reports and the names restart accepts.
		Layout:      detectLayout(p.WorktreeDir),
		LauncherPID: o.sys.Getpid(), LauncherStart: o.sys.ProcessStart(o.sys.Getpid()), RedisDB: redisDB,
		APIPort: ports[nSvc], WorkerMetricsPort: ports[nSvc+1], VoiceSocketPort: ports[nSvc+4], OutboundTLSPort: ports[nSvc+5], LocalAPIKey: o.cfg.LocalAPIKey, IsBaseline: p.IsBaseline,
		PublicURL:            o.cfg.PublicURL,
		LangyTier:            opts.LangyTier,
		Mode:                 opts.DeploymentMode.Name,
		ModeEnv:              opts.DeploymentMode.Env,
		ModeOverriddenBy:     opts.ModeOverriddenBy,
		EffectiveMode:        domain.EffectiveMode(opts.DeploymentMode.Name, opts.ModeOverriddenBy),
		Refresh:              opts.Selection.Refresh,
		AppOff:               opts.Selection.AppOff,
		LangyImage:           opts.langyImageTag,
		DisableGoogleDLP:     o.cfg.ShouldDisableGoogleDLP,
		MockInstantEvalJudge: o.cfg.ShouldMockInstantEvalJudge,
		PortlessDisabled:     o.cfg.PortlessDisabled,
	}
	if p.UntrustedCheckout {
		st.NxPrivateDir = o.nxPrivateDir(slug)
	}
	var routes []func()
	for i, r := range domain.PerWorktreeServices {
		svc := domain.Service{
			Name: r.Name, Role: r.Role, Port: ports[i],
			Hostname: o.cfg.Naming.Hostname(r.Name, slug),
		}
		// A service this worktree opts out of (gateway/nlp/langyagent) resolves to a
		// live baseline stack's copy when one exists, so its URL stays defined. With
		// no baseline to fall back to it is genuinely unavailable: drop the
		// preallocated port so it is neither routed (dead 502) nor emitted into the
		// overlay (e.g. a LANGY_AGENT_URL/LANGY_INTERNAL_SECRET for a dead
		// socket). The app is always local.
		if r.Name == domain.IdPService {
			svc.DNSPort = ports[nSvc+2]
		}
		// A built UI (still or watch): no Vite, the api serves the bundle, so the app hostname is the API port.
		if r.Name == "app" && opts.Selection.IsBuiltUI() && !st.Layout.IsMonolith() {
			svc.Port = st.APIPort
		}
		// With the docs on, the app hostname routes to the docs lane's mount, which
		// serves /docs and hands every other path to svc.Port (plan_devtools.go).
		if r.Name == "app" && runsLocally(domain.DocsService, opts) && !st.Layout.IsMonolith() {
			svc.RoutePort = ports[domain.PerWorktreeIndex(domain.DocsService)]
		}
		if r.Name == domain.LLMService && runsLocally(r.Name, opts) {
			if port := o.stableLLMPort(slug); port != 0 {
				svc.Port = port
			}
		}
		if r.Name == domain.MailService {
			svc.SMTPPort = ports[nSvc+3]
		}
		if !runsLocally(r.Name, opts) {
			if base, ok := o.baselineService(r.Name); ok {
				// The nameserver/SMTP listener comes with it: a fallback idp or
				// mail sink answers on the baseline's own listener, not on the
				// port this stack allocated for a service it is not running.
				svc.Port, svc.DNSPort, svc.SMTPPort, svc.IsFallback = base.Port, base.DNSPort, base.SMTPPort, true
			} else {
				svc.Port, svc.DNSPort, svc.SMTPPort = 0, 0, 0
			}
		}
		// Portless enabled: the proxy routes every service through one shared
		// scheme+port by hostname, so the URL is defined even for a dead route (a
		// 502, by design — see above). Disabled: each service is reached directly
		// on its own loopback port; a genuinely unavailable one has no port to
		// reach it on, so it gets no URL either.
		if !o.cfg.PortlessDisabled || svc.Port != 0 {
			scheme, port := o.serviceEndpoint(proxyScheme, proxyPort, svc.Port)
			svc.URL = o.cfg.Naming.URL(r.Name, slug, scheme, port)
		}
		// The extra ways in (see domain.ServiceHostAliases): every alias points at
		// the same listener, so nobody has to remember whether the design system
		// answers to `ds`. Recorded on the service, so teardown removes exactly
		// what was registered.
		for _, alias := range domain.ServiceHostAliases[r.Name] {
			svc.Aliases = append(svc.Aliases, o.cfg.Naming.Hostname(alias, slug))
		}
		st.Services = append(st.Services, svc)
		if svc.Port != 0 && !o.cfg.PortlessDisabled {
			routes = append(routes, o.registerRoute(svc.Name, slug, svc.RouteTarget()))
			for _, alias := range domain.ServiceHostAliases[r.Name] {
				routes = append(routes, o.registerRoute(alias, slug, svc.RouteTarget()))
			}
		}
	}
	// The Hono API additionally gets its own routed hostname
	// (api.<slug>.langwatch.localhost, domain.APIService), alongside the
	// same-origin app.<slug>.../api path Vite still proxies - additive, not a
	// replacement, so nothing that already reaches the API through app's own
	// origin changes. Unlike gateway/nlp/langyagent, the API never opts out:
	// it runs wherever app does, so its port is always live once APIPort is.
	if st.APIPort != 0 {
		apiSvc := domain.Service{
			Name:     domain.APIService,
			Role:     "Hono API - its own hostname, alongside app.<slug>.../api",
			Port:     st.APIPort,
			Hostname: o.cfg.Naming.Hostname(domain.APIService, slug),
		}
		scheme, port := o.serviceEndpoint(proxyScheme, proxyPort, apiSvc.Port)
		apiSvc.URL = o.cfg.Naming.URL(domain.APIService, slug, scheme, port)
		st.Services = append(st.Services, apiSvc)
		if !o.cfg.PortlessDisabled {
			routes = append(routes, o.registerRoute(domain.APIService, slug, apiSvc.Port))
		}
	}
	// Before any route or record exists, so a refusal leaves nothing behind.
	if shouldManageDBs {
		if err := o.ensureDatabases(ctx, &st); err != nil {
			return domain.Stack{}, nil, err
		}
	}
	inParallel(routes)
	o.linkObservability(ctx, &st)
	o.registerStackHomeWithDaemon(slug)
	st.UpdatedAt = o.sys.Now()
	o.retireOverlayFiles(p.WorktreeDir)
	if err := o.store.SaveStack(st); err != nil {
		return domain.Stack{}, nil, err
	}
	_ = o.store.WriteFocus(slug)
	cleanup := func() {
		if !o.cfg.PortlessDisabled {
			var removals []func()
			for _, s := range st.Services {
				removals = append(removals, func() { o.proxy.Remove(s.Name, slug) })
				for _, alias := range domain.ServiceHostAliases[s.Name] {
					removals = append(removals, func() { o.proxy.Remove(alias, slug) })
				}
			}
			inParallel(removals)
		}
		o.store.RemoveStack(slug)
	}
	// Start (or refresh) the databases' idle clock: the daemon prunes databases
	// whose slug has not been up for DBIdleTTL, and this is what "up" means.
	// A silently stale clock could get this stack's databases pruned as idle
	// once it unregisters, so a failed write fails the up.
	if err := o.store.TouchDBActivity(st.Slug); err != nil {
		cleanup()
		return domain.Stack{}, nil, fmt.Errorf("recording database activity for %q: %w", st.Slug, err)
	}
	o.printStack(st)
	return st, cleanup, nil
}

// heartbeat keeps the stack's UpdatedAt fresh so the daemon's reaper can tell a
// live-but-quiet stack from a launcher that has gone away.
func (o *Orchestrator) heartbeat(ctx context.Context, st domain.Stack) {
	every := o.cfg.HeartbeatEvery
	if every <= 0 {
		every = 30 * time.Second
	}
	t := time.NewTicker(every)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
			// A record removed (down, a failed hand-over) or taken by another
			// launcher is never written back: that resurrected a stack with no routes.
			cur, ok := o.stackBySlug(st.Slug)
			if !ok || cur.LauncherPID != st.LauncherPID {
				return
			}
			// The record as it is now: a live ±service rewrites its services.
			cur.UpdatedAt = o.sys.Now()
			_ = o.store.SaveStack(cur)
		}
	}
}

// ensurePortlessProxy installs, trusts, and starts the portless proxy — part of
// `up`'s bootstrap, not a separate command, so a fresh machine self-configures
// on the first `haven up` (each step idempotent). PORTLESS=0 skips all of it:
// the escape hatch for a machine where the proxy's TLS handshake won't come up
// (#7117). Callers must then serve every service plain HTTP on its own loopback
// port instead, with no proxy involved — see provision's use of
// Config.PortlessDisabled.
func (o *Orchestrator) ensurePortlessProxy() error {
	if o.cfg.PortlessDisabled {
		return nil
	}
	if err := o.ensurePortlessInstalled(); err != nil {
		return err
	}
	if err := preflightPortlessCA(); err != nil {
		return err
	}
	if err := o.proxy.EnsureReady(); err != nil {
		return fmt.Errorf("could not start the portless proxy: %w", err)
	}
	return nil
}

// ensurePortlessInstalled brings the machine to the one pinned portless
// version, saying in a single line what it did. Nothing to do is silent, so an
// ordinary `up` stays quiet; an install or an upgrade that fails refuses the up
// with the hand command that would fix it. Idempotent: the pinned version
// already being present is the common path and runs npm not at all.
func (o *Orchestrator) ensurePortlessInstalled() error {
	switch domain.PlanPortless(o.proxy.Installed(), o.proxy.Version()) {
	case domain.PortlessInstall:
		fmt.Printf("portless is not installed — installing %s (one time)…\n", domain.PortlessPackage())
	case domain.PortlessUpgrade:
		fmt.Printf("portless %s is installed and haven pins %s — upgrading…\n",
			o.proxy.Version(), domain.PortlessPackage())
	case domain.PortlessUnknownVersion:
		fmt.Printf("portless is installed but would not report its version — haven pins %s; leaving it alone\n",
			domain.PortlessPackage())
		return nil
	case domain.PortlessReady:
		return nil
	}
	if err := o.proxy.Install(); err != nil {
		return fmt.Errorf("could not install %s automatically (%w) — install it by hand (npm install -g %s) and re-run `haven up`",
			domain.PortlessPackage(), err, domain.PortlessPackage())
	}
	return nil
}

// portlessCASerialPath is the CA serial openssl maintains while signing the
// per-host certificates portless serves.
func portlessCASerialPath(home string) string {
	return filepath.Join(home, ".portless", "ca.srl")
}

// preflightPortlessCA stops the up when portless's CA serial file exists but
// cannot be written.
//
// openssl WRITES the serial as it signs (`-CAserial`), so a ca.srl left
// root-owned by an earlier sudo run makes every per-host signing fail — and
// the failure is silent: portless leaves a ZERO-BYTE .pem behind instead of
// erroring, the proxy then serves that hostname with no certificate at all,
// and the handshake dies with "no peer certificate available".
//
// That symptom is indistinguishable from the SAN gap of #7117, which is
// already fixed (per-stack SANs ship in the cert request). Without this check
// the next person reads the dead handshake as that bug returning and goes
// looking for a fix that is already in the tree. Naming the real cause here is
// the whole point.
//
// Reporting only, never repairing: the file is root-owned because something
// outside haven ran as root, and deleting another user's files is not a dev
// tool's call. An unreadable home dir or any non-permission error is left to
// portless to report — this check answers one question and stays quiet
// otherwise.
func preflightPortlessCA() error {
	home, err := os.UserHomeDir()
	if err != nil {
		return nil
	}
	return preflightPortlessCAIn(home)
}

// preflightPortlessCAIn is preflightPortlessCA against an explicit home, so the
// check can be exercised without touching the developer's own ~/.portless.
func preflightPortlessCAIn(home string) error {
	srl := portlessCASerialPath(home)
	if _, err := os.Stat(srl); err != nil {
		// No serial yet — portless creates one owned by whoever runs it.
		return nil
	}
	f, err := os.OpenFile(srl, os.O_WRONLY, 0)
	if err == nil {
		_ = f.Close()
		return nil
	}
	if !errors.Is(err, fs.ErrPermission) {
		return nil
	}
	// The diagnostic line names the absolute path so there is no doubt WHICH
	// file; the command lines below stay on `~` because they are meant to be
	// pasted into a shell, and a home directory with a space in it (or any
	// other shell metacharacter) would splice an interpolated absolute path
	// into the wrong arguments. `~/.portless/ca.srl` IS this file — the path
	// is always $HOME/.portless/ca.srl — so nothing is lost by the shorthand.
	return fmt.Errorf(
		"portless's CA serial is not writable by you: %s\n"+
			"openssl writes it while signing, so every per-host certificate comes out EMPTY and the proxy serves no certificate at all — the handshake failure looks exactly like the SAN bug of #7117, which is already fixed.\n"+
			"Clear the root-owned leftovers and the empty certs they produced, then re-run `haven up` (no sudo needed — the directory is yours):\n"+
			"  rm -f ~/.portless/ca.srl ~/.portless/proxy.tls\n"+
			"  find ~/.portless/host-certs -name '*.pem' -size 0 -delete",
		srl)
}

// serviceEndpoint resolves how one routed service is actually reachable.
// Portless enabled: every service shares the proxy's own scheme+port —
// hostname routing (not the port) is what tells them apart. PORTLESS=0: there
// is no proxy, so a service is reached directly on its own loopback port over
// plain HTTP. The single decision point provision and ensureClickHouse both
// resolve their service URL through.
func (o *Orchestrator) serviceEndpoint(proxyScheme string, proxyPort, ownPort int) (scheme string, port int) {
	if o.cfg.PortlessDisabled {
		return "http", ownPort
	}
	return proxyScheme, proxyPort
}

// Up is the launcher hook `make haven up` runs, in either routing mode.
func (o *Orchestrator) Up(ctx context.Context, p UpParams, opts PlanOptions) error {
	p.StartedAt = time.Now()
	if err := domain.RefuseLiveStripe(resolvedDevEnv(p.WorktreeDir)); err != nil {
		return err
	}
	if err := o.ensurePortlessProxy(); err != nil {
		return err
	}
	slug, err := o.resolveSlug(p)
	if err != nil {
		return err
	}
	// The isolation tier is resolved before anything reads it: it is persisted on
	// the stack, threaded into the overlay, the plan and restart, and compared by
	// the reconcile guard, so a tier settled later would be a different tier in
	// each of them.
	o.resolveLangyTier(ctx, &opts)
	// Resolve the langy image tag before anything else: it is pure file hashing,
	// and the reconcile guard needs it to notice a source edit under an
	// unchanged selection (same services, new bytes — still a restart).
	o.resolveLangyImageTag(&opts)
	// Serialize `up` per slug: two concurrent runs could both pass the
	// already-running guard and then both register the same slug. The lock is
	// held only through guard + registration — holding it across supervision
	// would make `up --force` wait forever on the launcher it is meant to
	// replace (flocks die with their process, so a killed launcher can't leak
	// the slot).
	release, _, err := o.sem.Acquire(ctx, "up-"+slug, 1)
	if err != nil {
		return err
	}
	registering := true
	endRegistration := func() {
		if registering {
			registering = false
			release()
		}
	}
	defer endRegistration()
	if run, ok := o.DocsOnly(p); ok {
		return fmt.Errorf("the docs already run alone here (pid %d) at %s; `haven down` first, then start the stack", run.PID, run.URL)
	}
	// Only services differ and the keeper replans: start and stop those lanes alone.
	if err := o.applySelectionLive(ctx, p, opts); !errors.Is(err, errNotLive) {
		return err
	}
	proceed, err := o.reconcileRunningStack(p, opts)
	if err != nil {
		return err
	}
	if !proceed {
		return nil
	}
	o.ensureDaemon(p.WorktreeDir)
	st, cleanup, err := o.provision(ctx, p, opts, true)
	if err != nil {
		return err
	}
	stopBeat := o.startHeartbeat(ctx, st)
	isHandedOver := false
	defer func() {
		stopBeat()
		if !isHandedOver {
			removeKeeperPlan(st.WorktreeDir, st.Slug)
			cleanup()
		}
	}()
	endRegistration()
	fmt.Printf("  %s\n", opts.Selection.DescribeForLayout(st.Layout))
	fmt.Printf("  %s\n\n", domain.StripeNotice(resolvedDevEnv(p.WorktreeDir), opts.Selection.Payment))

	seed, err := o.prepareWorktree(ctx, p, st)
	if err != nil {
		return err
	}
	o.EnsureGateHookForUp(p.WorktreeDir)
	opts.langyDockerHost = o.langyContainerHost(ctx, st, &opts)
	o.ensureLangyWorkerBinary(ctx, st, &opts)
	o.ensureLangyCLI(ctx, st, &opts)
	isLangyDropped := !opts.Selection.Langy && dropLocalLangyAgent(&st)
	children := o.planChildren(st, opts, p.WorktreeDir)
	retireStaleSimsCapture(children)
	stopBeat()
	if isLangyDropped {
		_ = o.store.SaveStack(st)
	}
	plan := o.keeperPlan(children, opts.IsForegroundClient)
	if !opts.Selection.AppOff {
		plan.Seed = seed // with the app off nothing would ever report ready to seed
	}
	sayPhase(p.StartedAt, "services starting")
	if err := o.handOver(ctx, st, plan); err != nil {
		return err
	}
	isHandedOver = true
	return nil
}

// resolveLangyTier settles the langyagent isolation posture from the developer's
// flags and this machine, and says so when the machine decided it.
//
// A development stack with no container runtime resolves to the host tier
// instead of the sandboxed default it cannot run: haven is a local-dev
// orchestrator, and the alternative was langy silently deselected at launch. It
// is printed as well as logged, because a quieter isolation posture than the one
// the developer believes they have has to be visible in the terminal they are
// looking at. A non-development stack, or an explicit LANGY_UNSAFE_HOST_ACCESS=0,
// keeps the fail-closed behaviour.
func (o *Orchestrator) resolveLangyTier(ctx context.Context, opts *PlanOptions) {
	req := opts.LangyTierRequest
	req.ContainerRuntimeAvailable = o.container != nil && o.container.Available(ctx)
	tier, notice := domain.ResolveLangyTier(req)
	opts.LangyTier = tier
	if refusal := o.machineSettings().RefuseVM("sandboxed Langy"); refusal != nil && tier.RunsInContainer() && opts.Selection.Langy {
		// Refused, never dropped to the unsandboxed host tier.
		fmt.Printf("  langyagent: %v\n", refusal)
		opts.Selection.Langy = false
		return
	}
	// Said only when this stack actually runs langy: a worktree that opted out
	// has no isolation posture to be surprised by.
	if notice == "" || !opts.Selection.Langy {
		return
	}
	fmt.Printf("  langyagent: %s\n", notice)
	o.log.Warn("langyagent tier resolved to the host runner", zap.String("reason", notice), zap.String("tier", tier.String()))
}

// resolveLangyImageTag derives the content-addressed langy image tag for a
// container-tier selection, falling back to the plain dev tag when the hash
// cannot be computed. No-op when langy is deselected or running on the host.
func (o *Orchestrator) resolveLangyImageTag(opts *PlanOptions) {
	if !opts.Selection.Langy || !opts.LangyTier.RunsInContainer() {
		return
	}
	if tag, err := langyImageTag(opts.RepoRoot); err == nil {
		opts.langyImageTag = tag
	} else {
		o.log.Warn("could not derive the langy image tag — using the plain dev tag", zap.Error(err))
		opts.langyImageTag = langyImage
	}
}

// prepareWorktree runs the pre-boot lanes: dependency install, codegen and the
// workspace build. A modular checkout's worker runs the upgrade when it boots
// (ARCHITECTURE.md, "Migrations are not the api's job"), so its seed comes back
// for the keeper to run once the api reports ready. A monolith still migrates
// and seeds here, before its services boot; a migration failure stops the up.
func (o *Orchestrator) prepareWorktree(ctx context.Context, p UpParams, st domain.Stack) (*KeeperSeed, error) {
	// Stale dependencies install themselves before anything needs them. Lifecycle
	// scripts (the repo's postinstall) run for the developer's own worktree and
	// are suppressed for an untrusted one — `haven pr` sanitises the fork install
	// it runs itself, and reaches this path immediately afterwards, so the two
	// have to agree or the guard is void.
	// DOTENV_CONFIG_QUIET drops dotenv v17's promo line for any one-shot script
	// that loads it via `import "dotenv/config"`; `pnpm -s` drops the lifecycle
	// banner. Keeps the codegen/prepare/seed lanes as quiet as the services.
	env := append(append(st.OverlayEnv(), o.credentialEnv(st.Slug, p.WorktreeDir)...), simulatorsEnv(domain.SelectionFromStack(st), st, p.WorktreeDir)...)
	env = append(env, "DOTENV_CONFIG_QUIET=true", o.compileCacheEnv(st.Slug))
	sayPhase(p.StartedAt, "dependencies")
	if err := o.ensureDeps(ctx, p.WorktreeDir, depsInstall{WithLifecycleScripts: !p.UntrustedCheckout, Env: nxEnv(st)}); err != nil {
		return nil, err
	}
	run := prepRun{UpParams: p, Stack: st, Env: env}
	jobs := prepShellsFor(st.Layout)
	if err := o.runBuildJobs(ctx, run, jobs); err != nil {
		return nil, err
	}
	if jobs.Prepare != "" {
		return nil, o.migrateThenSeed(ctx, run, jobs)
	}
	job, ok := o.seedJob(p, seedRun{Slug: st.Slug, Env: env, Shell: jobs.Seed})
	if !ok {
		return nil, nil
	}
	return &KeeperSeed{Job: job, ReadyURL: st.ReadinessURL(), Since: p.StartedAt}, nil
}

// prepRun is one up's preparation: what was asked, the stack, the jobs' env.
type prepRun struct {
	UpParams
	Stack domain.Stack
	Env   []string
}

// runBuildJobs runs codegen, which may fail without stopping the up, then the
// workspace build, which stops it: a lane cannot import a package never built.
func (o *Orchestrator) runBuildJobs(ctx context.Context, run prepRun, jobs prepShells) error {
	st := run.Stack
	if jobs.Codegen == "" {
		fmt.Println("  codegen: left to the app lane, which runs it on its way up")
	} else {
		sayPhase(run.StartedAt, "codegen")
		if err := o.runOnceJob(ctx, onceJob{Slug: st.Slug, WorktreeDir: st.WorktreeDir, Name: "codegen", Dir: run.WorktreeDir, Shell: jobs.Codegen, Env: append(o.nxParallelEnv(), run.Env...)}); err != nil {
			o.log.Warn("codegen (start:prepare:files) failed (continuing)", zap.Error(err))
		}
	}
	if jobs.Build == "" {
		return nil
	}
	sayPhase(run.StartedAt, "build")
	if err := o.runOnceJob(ctx, onceJob{Slug: st.Slug, WorktreeDir: st.WorktreeDir, Name: "build", Dir: run.WorktreeDir, Shell: jobs.Build, Env: run.Env}); err != nil {
		return fmt.Errorf("building the workspace packages the services import failed: %w", err)
	}
	return nil
}

// migrateThenSeed is a monolith's blocking migration, then its seed. Migrations
// failing on an existing database STOP the up: continuing would boot the app onto
// a half-migrated schema, and silently dropping the data is never haven's call.
func (o *Orchestrator) migrateThenSeed(ctx context.Context, run prepRun, jobs prepShells) error {
	st := run.Stack
	sayPhase(run.StartedAt, "migrations")
	if err := o.runOnceJob(ctx, onceJob{Slug: st.Slug, WorktreeDir: st.WorktreeDir, Name: "prepare", Dir: run.WorktreeDir, Shell: jobs.Prepare, Env: run.Env}); err != nil {
		return fmt.Errorf("migrations failed — nothing was dropped; fix the migration, or run `haven db reset` for a fresh database: %w", err)
	}
	if job, ok := o.seedJob(run.UpParams, seedRun{Slug: st.Slug, Env: run.Env, Shell: jobs.Seed}); ok {
		sayPhase(run.StartedAt, "seed")
		o.runSeedJob(ctx, job)
	}
	return nil
}

// sayPhase prints one line of an up's progress: the time since it began, then
// the phase now starting. A long up is never minutes of silence.
func sayPhase(since time.Time, phase string) {
	fmt.Printf("  [%6s] %s\n", time.Since(since).Round(time.Second), phase)
}

// compileCacheEnv points Node at the stack's compile cache. The one-shot jobs
// share it with the lanes: Node 24 caches the TypeScript transform as well as
// V8 code, which is most of every cold `--experimental-transform-types` start.
func (o *Orchestrator) compileCacheEnv(slug string) string {
	return "NODE_COMPILE_CACHE=" + filepath.Join(o.cfg.Home, "node-compile-cache", slug)
}

// prepShells is which one-shot job an up runs for a layout, by script. Prepare
// is the blocking migration; Build the workspace packages the lanes import.
type prepShells struct{ Codegen, Build, Prepare, Seed string }

// prepShellsFor resolves the one-shot jobs from the checkout's layout. A
// modular checkout migrates nothing before boot (its worker runs the upgrade)
// but builds the dist packages its lanes import. A monolith migrates through
// its own package's script, since no worker of its own runs it, and leaves
// codegen to its dev:app script, which runs the same codegen itself.
func prepShellsFor(layout domain.Layout) prepShells {
	if layout.IsMonolith() {
		return prepShells{Prepare: monolithScript("start:prepare:db"), Seed: seedScript}
	}
	return prepShells{
		Codegen: "pnpm --silent run start:prepare:files",
		Build:   "pnpm --silent run ensure:built",
		Seed:    seedScript,
	}
}

// seedScript is the seed both layouts define at their workspace root.
const seedScript = "pnpm --silent run prisma:seed"

// seedRun is which stack is being seeded, with what environment, and which of
// the checkout's own seed scripts runs it.
type seedRun struct {
	Slug  string
	Env   []string
	Shell string
}

// prepareDBShell migrates both datastores in one process: `haven db reset` and
// the play sandbox run it, since neither has a booting worker to do it for them.
const prepareDBShell = "pnpm --silent run start:prepare:db"

// seedJob is the up's idempotent seed, or false when it must not run. With no
// haven-managed DATABASE_URL the seed would inherit .env's, so that URL is
// guarded exactly as `haven db seed` guards it: never seed a non-local database.
func (o *Orchestrator) seedJob(p UpParams, seed seedRun) (onceJob, bool) {
	if !hasEnvKey(seed.Env, "DATABASE_URL") {
		if err := o.guardInheritedSeedEnv(p.WorktreeDir); err != nil {
			o.log.Warn("skipping seed — inherited database URL is not local", zap.Error(err))
			fmt.Printf("haven: %v — skipping seed\n", err)
			return onceJob{}, false
		}
	}
	return onceJob{Slug: seed.Slug, WorktreeDir: p.WorktreeDir, Name: "seed", Dir: p.WorktreeDir, Shell: seedShell(seed.Shell, seed.Env), Env: seed.Env}, true
}

// runSeedJob runs the seed; a failed seed is said, never fatal.
func (o *Orchestrator) runSeedJob(ctx context.Context, job onceJob) bool {
	if err := o.runOnceJob(ctx, job); err != nil {
		o.log.Warn("seed failed (continuing)", zap.Error(err))
		return false
	}
	return true
}

// langyContainerHost prepares the colima-backed langy runtime for the
// container tiers (the sandboxed default and container-unsafe), returning the
// docker socket the worker container should run against. On failure it fails
// closed — langy is deselected rather than silently dropped to the unsafe
// host runner — and tells the user the explicit opt-in for host mode.
func (o *Orchestrator) langyContainerHost(ctx context.Context, st domain.Stack, opts *PlanOptions) string {
	if !opts.Selection.Langy || !st.LangyTier.RunsInContainer() {
		return ""
	}
	dh, err := o.prepareLangyContainer(ctx, st, langyImageOptions{RepoRoot: opts.RepoRoot, ForceRebuild: opts.ShouldRebuildImages})
	if err != nil {
		o.log.Warn("langyagent container unavailable — skipping it (set LANGY_UNSAFE_HOST_ACCESS=1 to run the worker on the host instead)",
			zap.String("tier", st.LangyTier.String()), zap.Error(err))
		opts.Selection.Langy = false
		return ""
	}
	return dh
}

// langyImageOptions is where the langy image build runs from, and whether it
// is rebuilt even when the content hash already has an image.
type langyImageOptions struct {
	RepoRoot     string
	ForceRebuild bool
}

// prepareLangyContainer brings colima up and ensures the stack's
// content-addressed langy image exists on it, returning the docker socket the
// worker container should run against. Unchanged inputs → the tag already
// exists and this is a sub-second check; a configured registry may satisfy a
// new tag with a pull; otherwise it builds once, until the inputs change again.
func (o *Orchestrator) prepareLangyContainer(ctx context.Context, st domain.Stack, opts langyImageOptions) (string, error) {
	repoRoot, image, forceRebuild := opts.RepoRoot, st.LangyImage, opts.ForceRebuild
	if o.container == nil {
		return "", fmt.Errorf("no container runtime configured")
	}
	if image == "" {
		image = langyImage
	}
	dockerHost, err := o.container.Ensure(ctx)
	if err != nil {
		return "", fmt.Errorf("colima (%s): %w", o.container.Profile(), err)
	}
	shell := langyImageEnsureShell(image, forceRebuild, langyImagePullRef(image))
	fmt.Printf("  langyagent: ensuring container image %s (a first build can take a few minutes)…\n", image)
	job := onceJob{Slug: st.Slug, WorktreeDir: st.WorktreeDir, Name: "langy-image", Dir: repoRoot, Shell: shell, Env: []string{"DOCKER_HOST=" + dockerHost}}
	if err := o.runOnceJob(ctx, job); err != nil {
		return "", fmt.Errorf("build %s: %w", image, err)
	}
	return dockerHost, nil
}

// UpStub is the verification path: it provisions the stack exactly like Up, then
// stands echo servers up on the service ports (via the injected echo starter)
// instead of the real apps, so the whole resolve -> alias -> registry ->
// dashboard -> routing chain is exercised without Postgres/ClickHouse/Redis.
func (o *Orchestrator) UpStub(ctx context.Context, p UpParams, echo func(ports []int)) error {
	o.ensureDaemon(p.WorktreeDir)
	st, cleanup, err := o.provision(ctx, p, PlanOptions{
		Selection: domain.Selection{Gateway: true, NLP: true, Langy: true},
	}, false)
	if err != nil {
		return err
	}
	defer cleanup()
	go o.heartbeat(ctx, st)
	var ports []int
	for _, s := range st.Services {
		ports = append(ports, s.Port)
	}
	echo(ports)
	<-ctx.Done()
	return nil
}

// reconcileRunningStack decides what `up` does about an already-running stack
// (ADR-064: no refusal, no force flag). Nothing registered — or a stale entry
// whose launcher died — is cleaned up and provisioning proceeds. A live stack
// that already matches the selection is a friendly no-op. A live stack with a
// different selection is taken over: the old launcher is terminated and waited
// on, and this process restarts the stack with the new selection.
func (o *Orchestrator) reconcileRunningStack(p UpParams, opts PlanOptions) (proceed bool, err error) {
	slug, err := o.resolveSlug(p)
	if err != nil {
		return false, err
	}
	st, ok := o.stackBySlug(slug)
	if !ok || st.LauncherPID == o.sys.Getpid() {
		return true, nil
	}
	if !o.launcherIsOurs(st) {
		// A dead launcher's registry entry must never block up. Clean it up
		// and take its hostnames down with it. A route that outlives its stack
		// is worse than no route: the kernel hands that loopback port to the
		// next process that asks, and the proxy then serves an unrelated
		// worktree's dev server on this stack's hostname (HTML 404s from a
		// stranger, instead of a connection that fails).
		if !st.PortlessDisabled {
			o.removeStackRoutes(slug, st.Services)
		}
		removeKeeperPlan(st.WorktreeDir, slug) // a dead keeper's plan must not be respawned from
		o.store.RemoveStack(slug)
		return true, nil
	}
	// Everything that makes the running stack differ from what was asked for.
	// A term missing here becomes a silent no-op: `up` reports "nothing to do"
	// while the stack keeps running under the old settings.
	// The mode rides on Selection but a stack record derives none from its
	// services, so it is compared on its own below.
	requested := opts.Selection
	requested.Mode = ""
	selectionMatches := domain.SelectionFromStack(st) == requested
	modeMatches := st.Mode == opts.DeploymentMode.Name && slices.Equal(st.ModeEnv, opts.DeploymentMode.Env)
	imageMatches := st.LangyImage == opts.langyImageTag
	// The langy isolation posture is a security property, not a preference:
	// re-running `up` after unsetting LANGY_UNSAFE_CONTAINER must actually put
	// the UID sandbox back, not report a match.
	tierMatches := st.LangyTier == opts.LangyTier
	// PORTLESS is a machine/run-level knob (Config, not PlanOptions), so it isn't
	// covered by selectionMatches — compare it explicitly, or flipping PORTLESS=0
	// on a stack that is already up silently keeps serving the old mode (through
	// a proxy the operator just asked to bypass, defeating the whole escape
	// hatch — see #7117).
	portlessMatches := st.PortlessDisabled == o.cfg.PortlessDisabled
	if !opts.ShouldForce && !opts.ShouldRebuildImages && selectionMatches && modeMatches && imageMatches && tierMatches && portlessMatches {
		fmt.Printf("stack %q is already running (launcher pid %d) and matches the selection — nothing to do\n", slug, st.LauncherPID)
		fmt.Printf("  bounce a service: haven restart [service] · restart everything: haven up --force · stop: haven down\n")
		return false, nil
	}
	switch {
	case opts.ShouldForce:
		fmt.Printf("stack %q is running — replacing it (-f)\n", slug)
	case opts.ShouldRebuildImages:
		fmt.Printf("stack %q is running — replacing it to rebuild its images (--rebuild)\n", slug)
	case !portlessMatches:
		fmt.Printf("stack %q is running with a different PORTLESS setting — restarting it to match\n", slug)
	case !modeMatches:
		fmt.Printf("stack %q is running a different deployment mode — restarting it with the requested one\n", slug)
	case !tierMatches:
		fmt.Printf("stack %q is running under a different langy isolation tier — restarting it with the requested one\n", slug)
	case !imageMatches:
		fmt.Printf("stack %q is running an older langy image (its build inputs changed) — restarting it\n", slug)
	case st.Refresh != opts.Selection.Refresh:
		fmt.Printf("stack %q is running %s — restarting it %s\n", slug, st.Refresh.Name(), opts.Selection.Refresh.Name())
	default:
		fmt.Printf("stack %q is running with a different selection — restarting it here with the new one\n", slug)
	}
	o.sys.Terminate(st.LauncherPID)
	o.waitForProcessesDead([]int{st.LauncherPID})
	removeKeeperPlan(st.WorktreeDir, slug)
	return true, nil
}

// removeStackRoutes deregisters every hostname a slug can own: the ones every
// stack always plans for, the ones this stack actually persisted, and the two
// datastore aliases. The union is the point: a stack that died mid-provision,
// or one written by an older haven, has fewer services on record than it
// registered routes for, and any name left behind keeps resolving to a port the
// kernel has since reissued.
func (o *Orchestrator) removeStackRoutes(slug string, services []domain.Service) {
	seen := make(map[string]bool)
	var removals []func()
	remove := func(name string) {
		if name == "" || seen[name] {
			return
		}
		seen[name] = true
		removals = append(removals, func() { o.proxy.Remove(name, slug) })
	}
	removeWithAliases := func(name string) {
		remove(name)
		for _, alias := range domain.ServiceHostAliases[name] {
			remove(alias)
		}
	}
	for _, r := range domain.PerWorktreeServices {
		removeWithAliases(r.Name)
	}
	for _, s := range services {
		removeWithAliases(s.Name)
	}
	remove(domain.ClickHouseService)
	remove(domain.PostgresService)
	inParallel(removals)
}

// registerRoute is one route registration, deferred so provision can run them
// all at once. A failure only warns: the service still runs on its own port.
func (o *Orchestrator) registerRoute(name, slug string, port int) func() {
	return func() {
		if err := o.proxy.Register(name, slug, port); err != nil {
			o.log.Warn("alias registration failed", zap.String("host", o.cfg.Naming.Hostname(name, slug)), zap.Error(err))
		}
	}
}

// inParallel runs every call at once and waits for all of them. Each portless
// call is a Node CLI start (0.3s idle, seconds under load) and portless locks
// its route store, so a stack's dozen routes need not queue behind each other.
func inParallel(calls []func()) {
	var wg sync.WaitGroup
	for _, call := range calls {
		wg.Go(call)
	}
	wg.Wait()
}

// Down tears the current worktree's stack down from anywhere: it stops a live
// launcher (the supervised children die with their process group), removes the
// routes, and drops the registry entry. Databases are KEPT, always — no flag
// on down can discard data; fresh data is `haven db reset`, and long-unused
// databases are pruned in the background by the daemon (DBIdleTTL) or via
// `haven machine clean`.
func (o *Orchestrator) Down(ctx context.Context, p UpParams, force bool) error {
	slug, err := o.resolveSlug(p)
	if err != nil {
		return err
	}
	st, ok := o.stackBySlug(slug)
	if ok && st.LauncherPID != o.sys.Getpid() && o.launcherIsOurs(st) {
		if force {
			// -f: no grace — SIGKILL the launcher's whole process group at once,
			// for the stack that is wedged or just needs to be gone NOW.
			o.sys.KillGroup(st.LauncherPID)
			fmt.Printf("killed launcher group (pid %d) — -f skips graceful shutdown\n", st.LauncherPID)
		} else {
			o.sys.Terminate(st.LauncherPID)
			o.waitForProcessesDead([]int{st.LauncherPID})
			fmt.Printf("stopped launcher (pid %d)\n", st.LauncherPID)
		}
	}
	// Use the mode the stack was actually provisioned under, not this run's
	// PORTLESS — `PORTLESS=0 haven down` on a stack that registered its aliases
	// under portless must still remove them, or they leak (dangling routes that
	// can later point at a reused loopback port). No registry entry (already
	// torn down, or never registered) leaves nothing to go on but this run's
	// setting.
	portlessDisabled := o.cfg.PortlessDisabled
	if ok {
		portlessDisabled = st.PortlessDisabled
	}
	if !portlessDisabled {
		o.removeStackRoutes(slug, st.Services)
	}
	o.stopNxDaemon(ctx, p.WorktreeDir)
	if ok {
		removeKeeperPlan(st.WorktreeDir, slug)
	}
	removeKeeperPlan(p.WorktreeDir, slug)
	o.store.RemoveStack(slug)
	fmt.Printf("stack %q torn down (databases kept — `haven db reset` for fresh ones)\n", slug)
	o.keepProxyForOtherStacks()
	o.stopColimaIfIdle(ctx)
	return nil
}

// keepProxyForOtherStacks restarts the machine-wide portless proxy if it is
// down while a stack is still registered. Down never stops the proxy (only
// `down --all` does); this is the net for a proxy that went away with a
// process group, and what reload and daemon restart run once they are done.
func (o *Orchestrator) keepProxyForOtherStacks() {
	if o.cfg.PortlessDisabled || o.proxy.Running() {
		return
	}
	for _, st := range o.store.Stacks() {
		if st.PortlessDisabled {
			continue
		}
		if err := o.proxy.EnsureReady(); err != nil {
			o.log.Warn("down: could not restart the shared portless proxy", zap.Error(err))
		}
		return
	}
}

// ensureClickHouse starts the shared managed clickhouse-server (if not already
// up), creates this stack's isolated database, registers the always-resolving
// clickhouse.<slug> route, and records the endpoint on the stack so OverlayEnv
// emits CLICKHOUSE_URL. Failures: see sharedServer.unavailable.
func (o *Orchestrator) ensureClickHouse(ctx context.Context, st *domain.Stack) error {
	if o.ch == nil || !o.cfg.ShouldManageClickHouse {
		return nil
	}
	server := sharedServer{name: "ClickHouse", envURL: "CLICKHOUSE_URL", optOut: "LANGWATCH_HAVEN_CH=0", mayBeMissing: true}
	port, err := o.ch.Ensure(ctx)
	if err != nil {
		return server.unavailable(o.log, err)
	}
	db := domain.DatabaseForSlug(st.Slug)
	if err := o.ch.EnsureDatabase(ctx, db); err != nil {
		return server.unavailable(o.log, fmt.Errorf("create database %q: %w", db, err))
	}
	st.ClickHouseHTTPPort = port
	st.ClickHouseDatabase = db
	st.ClickHousePostgresHost = o.cfg.ClickHousePostgresHost
	o.ensureClickHouseStackAccess(ctx, st)
	proxyScheme, proxyPort := o.proxy.Endpoint()
	scheme, epPort := o.serviceEndpoint(proxyScheme, proxyPort, port)
	st.Services = append(st.Services, domain.Service{
		Name: domain.ClickHouseService, Role: "ClickHouse (this stack's DB)", Port: port,
		Hostname: o.cfg.Naming.Hostname(domain.ClickHouseService, st.Slug),
		URL:      o.cfg.Naming.URL(domain.ClickHouseService, st.Slug, scheme, epPort),
	})
	if !o.cfg.PortlessDisabled {
		if err := o.proxy.Register(domain.ClickHouseService, st.Slug, port); err != nil {
			o.log.Warn("clickhouse alias registration failed", zap.Error(err))
		}
	}
	return nil
}

// ensurePostgres starts (or reuses) the shared brew-managed Postgres, creates
// this stack's isolated database, registers the always-resolving postgres.<slug>
// route, and records the endpoint on the stack so OverlayEnv emits DATABASE_URL.
// Failures: see sharedServer.unavailable. A machine with no Postgres at all is
// refused too, since the DATABASE_URL in .env would then be migrated.
func (o *Orchestrator) ensurePostgres(ctx context.Context, st *domain.Stack) error {
	if o.pg == nil || !o.cfg.ShouldManagePostgres {
		return nil
	}
	server := sharedServer{name: "Postgres", envURL: "DATABASE_URL", optOut: "LANGWATCH_HAVEN_PG=0"}
	if !o.pg.Running() {
		fmt.Println("  postgres is not ready, waiting for it…")
	}
	port, err := o.pg.Ensure(ctx)
	if err != nil {
		return server.unavailable(o.log, err)
	}
	db := domain.DatabaseForSlug(st.Slug)
	if err := o.pg.EnsureDatabase(ctx, db); err != nil {
		return server.unavailable(o.log, fmt.Errorf("create database %q: %w", db, err))
	}
	st.PostgresPort = port
	st.PostgresDatabase = db
	// No portless route: unlike ClickHouse (HTTP), Postgres speaks its own wire
	// protocol, so an https://postgres.<slug>... URL through the HTTP proxy would
	// just 502 — confirmed live (curl returns 502, portless can't speak Postgres
	// wire protocol). But the hostname still resolves to loopback natively, so we
	// list it as a real connection target on the shared port (the app connects the
	// same way via DATABASE_URL; `haven postgres url` prints it).
	st.Services = append(st.Services, domain.Service{
		Name: domain.PostgresService, Role: "Postgres (this stack's DB)", Port: port,
		Hostname: o.cfg.Naming.Hostname(domain.PostgresService, st.Slug),
		URL:      fmt.Sprintf("%s:%d", o.cfg.Naming.Hostname(domain.PostgresService, st.Slug), port),
	})
	return nil
}

// ensureDatabases readies the three shared servers for this stack. ClickHouse
// comes last because it is the only one that adds a route.
func (o *Orchestrator) ensureDatabases(ctx context.Context, st *domain.Stack) error {
	for _, ensure := range []func(context.Context, *domain.Stack) error{o.ensurePostgres, o.ensureRedis, o.ensureClickHouse} {
		if err := ensure(ctx, st); err != nil {
			return err
		}
	}
	return nil
}

// sharedServer names one shared server in what haven says when it cannot use it.
type sharedServer struct {
	name, envURL, optOut string
	// mayBeMissing lets a machine without this server go on with the URL in .env.
	mayBeMissing bool
}

// unavailable refuses to start the stack: the URL in .env can point at data
// other stacks use. Only a server this machine does not have (NotInstalledError)
// may still leave the stack to .env, with a warning.
func (s sharedServer) unavailable(log *zap.Logger, cause error) error {
	var missing *domain.NotInstalledError
	if s.mayBeMissing && errors.As(cause, &missing) {
		log.Warn(s.name+" is not installed; using the "+s.envURL+" in .env", zap.Error(cause))
		return nil
	}
	return fmt.Errorf("%[1]s is not available for this stack: %[2]w\n"+
		"  Haven does not use the %[3]s in .env instead, because other stacks may use the same data.\n"+
		"  `haven self doctor` shows the shared servers; run the command again once %[1]s is up.\n"+
		"  To use the %[3]s in .env on purpose, set %[4]s", s.name, cause, s.envURL, s.optOut)
}

// ensureRedis starts (or reuses) the shared brew-managed Redis and records its
// port on the stack so OverlayEnv emits REDIS_URL. No per-slug database is
// needed — RedisDB (set in provision) already partitions worktrees by DB index
// on the one server. Failures: see sharedServer.unavailable.
func (o *Orchestrator) ensureRedis(ctx context.Context, st *domain.Stack) error {
	if o.rds == nil || !o.cfg.ShouldManageRedis {
		return nil
	}
	port, err := o.rds.Ensure(ctx)
	if err != nil {
		server := sharedServer{name: "Redis", envURL: "REDIS_URL", optOut: "LANGWATCH_HAVEN_REDIS=0", mayBeMissing: true}
		return server.unavailable(o.log, err)
	}
	st.RedisPort = port
	// Like Postgres, Redis speaks a raw TCP protocol portless can't proxy, but the
	// hostname resolves to loopback, so list it as a real connection target on the
	// shared port. Worktrees are partitioned by RedisDB index, not by server.
	st.Services = append(st.Services, domain.Service{
		Name: domain.RedisService, Role: fmt.Sprintf("Redis (this stack's DB %d)", st.RedisDB), Port: port,
		Hostname: o.cfg.Naming.Hostname(domain.RedisService, st.Slug),
		URL:      fmt.Sprintf("%s:%d", o.cfg.Naming.Hostname(domain.RedisService, st.Slug), port),
	})
	return nil
}

// seedShell wraps a prisma:seed command with a best-effort feature-flag upsert:
// once the seed lands, haven flips the dev feature set on (domain.SeededFeatureFlags)
// so a fresh stack opens on Langy, governance, and the event-sourced surfaces
// rather than the shipped-off defaults. Appended only when the seed targets a
// managed database — the env carries the provably-local per-slug DATABASE_URL
// (the same URL prisma:seed used); an inherited-.env seed is left untouched.
//
// The upsert is runtime-gated by HAVEN_SEED_FEATURE_FLAGS (set it to 0 to opt
// out) and chained with `|| echo` so a missing psql or a transient hiccup never
// fails the seed — enabling the dev feature set is a convenience, not a boot
// requirement. `key` is the FeatureFlag primary key, so the write is idempotent.
//
// It then grants the seeded admin the platform-operator role through ops's
// recovery task (ARCHITECTURE.md, "Operator bootstrap"): ADMIN_EMAILS only feeds
// a one-time seed that never runs when IS_SAAS is on. Idempotent, best-effort.
func seedShell(base string, env []string) string {
	if !hasEnvKey(env, "DATABASE_URL") {
		return base
	}
	shell := base
	if sql := domain.FeatureFlagSeedSQL(); sql != "" {
		shell += ` && if [ "$HAVEN_SEED_FEATURE_FLAGS" != "0" ]; then ` +
			`psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -qtA -c ` + shellSingleQuoted(sql) +
			` || echo "haven: feature-flag seed skipped (continuing)"; fi`
	}
	return shell + ` && { pnpm --silent --filter @langwatch/tasks task grant-platform-operator ` +
		`"${LANGWATCH_ADMIN_EMAIL:-` + domain.DefaultAdminEmail + `}"` +
		` || echo "haven: platform-operator grant skipped (continuing)"; }`
}

// shellSingleQuoted wraps s in single quotes for safe embedding in a bash -lc
// command, escaping any embedded single quotes via the '\” idiom.
func shellSingleQuoted(s string) string {
	return "'" + strings.ReplaceAll(s, "'", `'\''`) + "'"
}

// guardInheritedSeedEnv validates the database URLs a seed with no managed-DB
// overlay would inherit, resolved at the child's real precedence (process env
// over the merged dotenv layers).
func (o *Orchestrator) guardInheritedSeedEnv(lwDir string) error {
	return domain.GuardSeedTargets(nil, domain.LoadDotenv(lwDir), os.Getenv)
}

// hasEnvKey reports whether a KEY=VALUE slice already sets key.
func hasEnvKey(env []string, key string) bool {
	prefix := key + "="
	for _, e := range env {
		if strings.HasPrefix(e, prefix) {
			return true
		}
	}
	return false
}

// runIngestScript runs one live-stack seed script through the running stack's
// collector — the real pipeline, not a ClickHouse side door — so the stack must
// be up. No shipped preset names a script today (db.go's seedPreset says why);
// this is the seam they come back through, and it stays tested against a
// preset the tests own. It
// talks to the app's loopback port over plain HTTP (portless terminates TLS in
// front of it; Node does not trust the proxy's CA). The scripts deliberately
// use the collector + event-sourcing commands rather than inserting read
// models, so a seed exercises the event log and projection workers customers
// run.
func (o *Orchestrator) runIngestScript(ctx context.Context, p UpParams, retryCmd, script string) error {
	env, err := o.liveSeedEnv(p, retryCmd)
	if err != nil {
		return err
	}
	return o.sup.RunOnce(ctx, script, p.WorktreeDir, "pnpm run "+script, env)
}

// liveSeedEnv returns the running stack's complete environment overlay plus a
// loopback collector endpoint. The complete overlay matters for seeders that
// write both Postgres and ClickHouse; inheriting .env would silently
// target the primary checkout instead of this worktree's isolated databases.
func (o *Orchestrator) liveSeedEnv(p UpParams, retryCmd string) ([]string, error) {
	slug, err := o.resolveSlug(p)
	if err != nil {
		return nil, err
	}
	st, ok := o.stackBySlug(slug)
	if !ok || !o.sys.ProcessAlive(st.LauncherPID) {
		return nil, fmt.Errorf("stack %q is not running — sample data goes through the real collector, so start it (haven up) and re-run `%s`", slug, retryCmd)
	}
	var appPort int
	for _, svc := range st.Services {
		if svc.Name == "app" && !svc.IsFallback {
			appPort = svc.Port
		}
	}
	if appPort == 0 || !o.sys.PortInUse(appPort) {
		return nil, fmt.Errorf("stack %q's app is not answering yet — wait for it to boot and re-run `%s`", slug, retryCmd)
	}
	env := append([]string{}, st.OverlayEnv()...)
	env = append(env,
		fmt.Sprintf("HAVEN_SEED_ENDPOINT=http://127.0.0.1:%d", appPort),
		"HAVEN_SEED_LANGWATCH_API_KEY="+o.cfg.LocalAPIKey,
	)
	return env, nil
}

// runsLocally reports whether this worktree runs the service itself (vs
// falling back to the baseline), per its sticky selection. app is always local.
func runsLocally(name string, opts PlanOptions) bool {
	switch name {
	case "gateway":
		return opts.Selection.Gateway
	case "nlp":
		return opts.Selection.NLP
	case "langyagent":
		return opts.Selection.Langy
	case "idp":
		return opts.Selection.IDP
	case domain.MailService:
		return opts.Selection.Mail
	case domain.DesignSystemService:
		return opts.Selection.DesignSystem
	case domain.MailRoomService:
		return opts.Selection.MailRoom
	case domain.DocsService:
		return opts.Selection.Docs
	case domain.LangevalsService:
		return opts.Selection.Langevals
	case domain.StorageService:
		return opts.Selection.Storage
	case domain.VoiceService:
		return opts.Selection.Voice
	case domain.LLMService:
		return opts.Selection.LLM
	case domain.AnalyticsService:
		return opts.Selection.Analytics
	case domain.OutboundService:
		return opts.Selection.Outbound
	case domain.PaymentService:
		return opts.Selection.Payment
	case domain.TelemetryService:
		return opts.Selection.Telemetry
	case domain.LambdaService:
		return opts.Selection.Lambda
	case domain.GithubService:
		return opts.Selection.Github
	case domain.McpService:
		return opts.Selection.Mcp
	default:
		return true
	}
}

// slugOwnedByOther reports whether a registered stack from a different worktree
// already holds this slug — reusing it would overwrite their registry entry.
func (o *Orchestrator) slugOwnedByOther(slug, worktreeDir string) bool {
	for _, st := range o.store.Stacks() {
		if st.Slug == slug && st.WorktreeDir != worktreeDir {
			return true
		}
	}
	return false
}

// baselinePort routes an opted-out service's hostname to a live baseline stack.
func (o *Orchestrator) baselineService(service string) (domain.Service, bool) {
	return domain.BaselineService(o.store.Stacks(), service, o.sys.ProcessAlive)
}

func (o *Orchestrator) printStack(st domain.Stack) {
	fmt.Printf("\n  thuishaven: stack %q  (redis db %d)\n", st.Slug, st.RedisDB)
	for _, s := range st.Services {
		target := fmt.Sprintf("127.0.0.1:%d", s.Port)
		if s.IsFallback {
			target = fmt.Sprintf("baseline :%d", s.Port)
		}
		fmt.Printf("    %-10s %s  ->  %s\n", s.Name, s.URL, target)
		// The same-origin path stays worth its own line too, even though api
		// also gets its own row further down (domain.APIService, appended to
		// st.Services after this loop): app.<slug>.../api is what the browser
		// and existing tooling reach the API through day to day.
		if s.Name == "app" && st.APIPort != 0 {
			fmt.Printf("    %-10s %s/api  ->  127.0.0.1:%d\n", "└ api", s.URL, st.APIPort)
		}
	}
	scheme, port := o.proxy.Endpoint()
	fmt.Printf("    %-10s %s\n\n", "hub", o.cfg.Naming.URL(domain.HubService, "", scheme, port))
}

// stableLLMPort is the port llmsim keeps for a slug across restarts and
// reconciles: its registered one while the stack is registered, else the slug's
// own, probed past every port another stack holds and any live listener.
func (o *Orchestrator) stableLLMPort(slug string) int {
	taken := map[int]bool{}
	stacks := o.store.Stacks()
	for i := range stacks {
		port := llmPortOf(stacks[i])
		if stacks[i].Slug == slug && port != 0 {
			return port
		}
		taken[port] = true
	}
	return domain.AllocateLLMPort(slug, func(port int) bool { return taken[port] || o.sys.PortInUse(port) })
}

func llmPortOf(st domain.Stack) int {
	for _, svc := range st.Services {
		if svc.Name == domain.LLMService {
			return svc.Port
		}
	}
	return 0
}

// allocateRedisDB picks this stack's Redis database, keeping the one it already
// holds when it has one and otherwise avoiding every database a live stack is
// using.
//
// Reusing the registered value is what makes the assignment stable across
// restarts: the slug's hash is only a starting point, so a stack that had to
// probe away from it once must not drift back on the next `up`.
//
// An explicit LANGWATCH_HAVEN_REDIS_DB wins over both, for the neighbor the
// allocator cannot see: it only knows haven-managed stacks, so a plain-`pnpm
// dev` neighbor holding a database is invisible to it, and the operator's pin
// is the way around that neighbor. A pin onto a database another MANAGED stack
// already holds is refused instead: that collision is one haven can see, and
// two stacks on one database share the job queue, which is the failure the pin
// exists to avoid.
func (o *Orchestrator) allocateRedisDB(slug string) (int, bool) {
	isPinned := o.cfg.RedisDBOverride != nil
	pinned := 0
	if isPinned {
		pinned = *o.cfg.RedisDBOverride
	}

	taken := map[int]bool{}
	var registered = -1
	stacks := o.store.Stacks()
	for i := range stacks {
		if stacks[i].Slug == slug {
			registered = stacks[i].RedisDB
			continue
		}
		taken[stacks[i].RedisDB] = true
	}

	if isPinned {
		if !taken[pinned] {
			return pinned, true
		}
		o.log.Warn("LANGWATCH_HAVEN_REDIS_DB names a database another haven stack holds; allocating a free one instead",
			zap.String("slug", slug),
			zap.Int("pinned", pinned),
		)
	}
	// Db 0 is what every process outside haven's registry (the primary checkout,
	// a plain `pnpm dev`) uses by default, so a managed stack never takes it.
	taken[0] = true
	if registered >= 0 && !taken[registered] {
		return registered, true
	}
	return domain.AllocateRedisDB(slug, taken)
}

// redisDBFor reports the Redis database a slug's stack uses, preferring the
// value recorded when it was provisioned.
//
// Recomputing the hash here instead would report a different database than the
// stack actually runs on, for any stack that had to probe away from its
// preferred index — which is precisely the stacks a collision affected.
func (o *Orchestrator) redisDBFor(slug string) int {
	stacks := o.store.Stacks()
	for i := range stacks {
		if stacks[i].Slug == slug {
			return stacks[i].RedisDB
		}
	}
	return domain.RedisDBForSlug(slug)
}
