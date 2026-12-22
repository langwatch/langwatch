// Package langyagent is the langyagent manager — process-pool model.
//
// One pod, one of THIS process. Per conversation, we spawn a dedicated
// `langy-worker` subprocess and route all of that conversation's turns to it.
// Credentials are NEVER held by the manager process; they arrive in each
// request body, get injected into the worker subprocess's env at spawn time,
// and die with the subprocess. This is the only thing that makes per-session
// isolation real — the OS kernel won't let worker A read worker B's env even
// though they live in the same pod. See ADR-033 (isolation) and ADR-047 (this
// re-home).
//
// HTTP API:
//
//	POST /worker/{create,revive,continue}  (Bearer ${LANGY_INTERNAL_SECRET})
//	                                                 → application/x-ndjson turn stream
//	                                                   (intent labels; same turn logic)
//	POST /warm  /worker/probe                        → pre-flight (spawn / liveness)
//	GET  /health                                     → "ok (N/MAX workers)" (legacy alias)
//	GET  /healthz /readyz /startupz                  → k8s probes (pkg/health)
//
// Scaling & lifecycle (see ADR-047 "Durability, restart, and scaling"):
//   - SINGLE REPLICA ONLY. Workers live in-memory keyed by conversationId; the
//     chart pins replicaCount=1 with a render-time guard. Not horizontally
//     scalable until conversation-sticky routing exists.
//   - Workers are CHILDREN of this process (PID 1 in the pod). If the manager
//     restarts, the pod restarts and every worker dies with it; SESSIONS_ROOT
//     is wiped on boot. Conversations resume by lazily respawning a fresh
//     worker on the next turn — durable state (history, per-session key) lives
//     outside this process, in the control plane. A turn that was mid-flight
//     when the pod died is lost (no idempotency yet — event-sourced recovery is
//     a later PR in the stack).
package langyagent

import (
	"context"
	"fmt"
	"net/url"
	"os"
	"strings"
	"time"

	"github.com/langwatch/langwatch/pkg/clog"
	"github.com/langwatch/langwatch/pkg/config"
)

// Config is the manager's runtime configuration. Loaded from env at startup via
// pkg/config (env tags → Hydrate, validate tags → Validate); not reloaded —
// operators restart the pod to change anything.
type Config struct {
	Environment string        `env:"ENVIRONMENT"`
	Log         clog.Config   `env:"LOG"`
	OTel        config.OTel   `env:"OTEL"`
	Server      config.Server `env:"SERVER"`

	// Port is the HTTP listen port. Kept as its own env var (PORT) rather than
	// SERVER_ADDR so the existing deployment contract is unchanged; Server.Addr
	// is derived from it in LoadConfig.
	Port int `env:"PORT" validate:"gt=0,lte=65535"`

	// InternalSecret is the service-to-service bearer secret the control plane
	// presents on /chat. Required — the manager fails fast without it.
	InternalSecret string `env:"LANGY_INTERNAL_SECRET" validate:"required"`
	// InternalSecretPrev is also accepted on the inbound routes while
	// InternalSecret rotates. Outbound calls always sign with InternalSecret.
	InternalSecretPrev string `env:"LANGY_INTERNAL_SECRET_PREVIOUS"`

	MaxWorkers         int    `env:"LANGY_MAX_WORKERS"          validate:"gt=0"`
	WorkerIdleMS       int64  `env:"LANGY_WORKER_IDLE_MS"       validate:"gt=0"`
	WorkerMaxAgeMS     int64  `env:"LANGY_WORKER_MAX_AGE_MS"    validate:"gt=0"`
	ReaperIntervalMS   int64  `env:"LANGY_REAPER_INTERVAL_MS"   validate:"gt=0"`
	ReadinessTimeoutMS int64  `env:"LANGY_READINESS_TIMEOUT_MS" validate:"gt=0"`
	SessionsRoot       string `env:"SESSIONS_ROOT"              validate:"required"`

	// MaxTurnMS bounds one turn end to end, at most the 4h the control plane
	// keeps a running turn admitted; TurnIdleMS stops a turn that produced
	// nothing but heartbeats for that long with no tool call open
	// (app/turnwatchdog.go). WorkerMaxAge() shrinks to fit a full turn.
	MaxTurnMS  int64 `env:"LANGY_MAX_TURN_MS"  validate:"gt=0,lte=14400000"`
	TurnIdleMS int64 `env:"LANGY_TURN_IDLE_MS" validate:"gt=0"`

	// ShutdownHandoffDeadlineMS (ADR-048) is the wall-clock budget the manager
	// gives each live worker to checkpoint on SIGTERM before the process-group
	// kill. The `deadline` posted to a worker is now + this. MUST leave room for
	// the drain: LoadConfig fails closed if
	// ShutdownHandoffDeadlineMS + ShutdownDrainBudgetMS >= GracefulSeconds*1000
	// (see the ADR-048 deadline math — SIGKILL is uncatchable, so the whole
	// handoff+drain must fit inside the graceful window, which the operator sizes
	// below the pod terminationGracePeriodSeconds).
	ShutdownHandoffDeadlineMS int64 `env:"LANGY_SHUTDOWN_HANDOFF_DEADLINE_MS" validate:"gte=0"`
	// ShutdownDrainBudgetMS (ADR-048) is the time reserved AFTER the handoff for
	// the worker-pool drain (per-worker SIGINT -> 2s grace -> SIGKILL, authproxy
	// teardown, margin). Subtracted from the graceful window so the handoff
	// deadline can never eat the drain budget out from under the kill.
	ShutdownDrainBudgetMS int64 `env:"LANGY_SHUTDOWN_DRAIN_BUDGET_MS" validate:"gte=0"`

	// Egress enforcement (ADR-076). These configure the per-worker egress
	// forward proxy the manager spawns for each worker (see adapters/egress).
	//
	// EgressFqdnFloor is the operator-owned always-allowed set (github /
	// gateway / control plane) — a floor, not a per-project policy. Additive to
	// each project's customer allow-list (which rides the credentials envelope);
	// never a ceiling by itself unless EgressEnforceFloor is on. Comma-separated
	// (config.Hydrate has no []string support) and split in cmd.
	EgressFqdnFloor string `env:"LANGY_EGRESS_FQDN_FLOOR"`
	// EgressRequireTLS refuses cleartext forwards and non-:443 CONNECTs
	// (rung 1a). Default ON — worker egress is HTTPS already, so this is the
	// always-safe rung. (A malformed bool env fails the pod closed at startup.)
	EgressRequireTLS bool `env:"LANGY_EGRESS_REQUIRE_TLS"`
	// EgressEnforceFloor makes the floor a hard ceiling for projects that set
	// no allow-list (rung 3 "always-on floor"). Default OFF so the stock
	// posture stays monitor-only: an install that configures nothing upgrades
	// into watching, not blocking.
	EgressEnforceFloor bool `env:"LANGY_EGRESS_ENFORCE_FLOOR"`
	// EgressSNICrossCheck peeks the TLS ClientHello SNI as an anti-fronting
	// cross-check of the CONNECT authority. Default ON.
	EgressSNICrossCheck bool `env:"LANGY_EGRESS_SNI_CROSSCHECK"`

	// GithubHost is the GitHub host a worker's gh and git talk to. Blank is
	// github.com (production); a dev stack names its GitHub stand-in, e.g.
	// "github.<slug>.langwatch.localhost:1355" (see adapters/github).
	GithubHost string `env:"LANGY_GITHUB_HOST"`

	// MirrorTraceEndpoint + MirrorTraceKey address the operator-designated
	// mirror project — the mirror lane (ADR-061): a SECONDARY EXPORTER for the
	// turn's gen_ai trace data (the worker's model/tool spans), so the
	// operator can watch real Langy turns with LangWatch's own trace tools
	// (on LangWatch's SaaS the destination is its production Langy project).
	// When set, the relay's second export ALSO posts a copy of each worker
	// trace batch to <endpoint>/api/otel/v1/traces, authenticated with the key
	// as a Bearer token. PRODUCT configuration, deliberately not OTEL_*: that
	// namespace configures LangWatch's own telemetry only (pkg/config/otel.go),
	// and the mirror is a product destination holding a project API key. Unset
	// (the default) leaves the mirror lane dormant. The key is a static
	// project API key held by this Go manager only — never by a TS platform
	// process (the platform self-ingest guard is untouched).
	MirrorTraceEndpoint string `env:"LANGY_MIRROR_TRACE_ENDPOINT"`
	MirrorTraceKey      string `env:"LANGY_MIRROR_TRACE_KEY"`

	// WorkspaceRoot is the directory the manager materializes the embedded skills
	// tree into at boot (workerpool.New → internal/assets.MaterializeSkills), and
	// that setupWorkerHome symlinks ${WorkspaceRoot}/skills into each worker home.
	// AGENTS.md is NOT here — it is read from the embedded binary. In the container
	// this is /workspace (an emptyDir). Overridable so the manager can run OUTSIDE
	// the container in local dev, where `/workspace` cannot be created at the
	// filesystem root — point it at any writable dir (the manager fills skills/
	// itself). Independent of SESSIONS_ROOT (the per-conversation home dirs).
	WorkspaceRoot string `env:"LANGY_WORKSPACE_ROOT" validate:"required"`

	// UnsafeDevDisableIsolation disables the ADR-033 per-worker UID sandbox: no
	// os.Chown of worker homes/config to a per-conversation UID, and no setuid
	// Credential on the worker subprocess (it runs as the manager's own user).
	// This exists ONLY so the manager can spawn a worker on a LOCAL DEV box where
	// it runs as an unprivileged user — there, the chown and the setuid Credential
	// both fail with EPERM (they require root + CAP_SETUID/CAP_SETGID/CAP_CHOWN)
	// and no worker can start at all. Enabling it DESTROYS sibling-worker
	// isolation: every worker runs under one UID, so worker A can read worker B's
	// plaintext credentials on the shared volume. It MUST only ever be used
	// locally — LoadConfig hard-refuses it whenever ENVIRONMENT is not a
	// local-like value (see environmentPermitsUnsafeDev), so it can never be
	// switched on in production.
	UnsafeDevDisableIsolation bool `env:"LANGY_UNSAFE_DEV_DISABLE_ISOLATION"`

	// PiWorkerBinaryPath is the langy-worker executable a worker spawns
	// (resolved via PATH when bare). Env-overridable so a host-tier dev manager
	// can point at a locally built binary (<repo root>/.bin/langy-worker) without
	// installing it on PATH.
	PiWorkerBinaryPath string `env:"LANGY_PI_WORKER_BINARY_PATH"`
}

const (
	defaultPort               = 8080
	defaultMaxWorkers         = 20
	defaultWorkerIdleMS       = 600_000    // 10 min
	defaultWorkerMaxAgeMS     = 18_000_000 // 5h: one hour inside the 6h Langy session key lifetime
	defaultReadinessTimeoutMS = 15_000     // 15s (the chart raises this to 60s for gVisor cold boot)
	defaultReaperIntervalMS   = 30_000     // 30s
	defaultMaxTurnMS          = 14_400_000 // 4h: the control plane's admission window
	defaultTurnIdleMS         = 1_200_000  // 20 min
	defaultSessionsRoot       = "/workspace/sessions"
	defaultWorkspaceRoot      = "/workspace"
	defaultGracefulSeconds    = 10
	// defaultMaxBodyBytes caps a turn body at 32 MiB: room for the largest
	// allowed images (domain.MaxTurnImages of domain.MaxTurnImageBytes, ~27 MiB
	// as base64) plus prompt, history seed and credentials, while still bounding
	// what a hostile manager-internal caller can make the pod buffer.
	defaultMaxBodyBytes = 32 << 20
	// ADR-048 shutdown-handoff budgets (ms). Defaults sum to 8s, comfortably
	// under the 10s default graceful window; the operator sizes
	// terminationGracePeriodSeconds above the graceful window.
	defaultShutdownHandoffDeadlineMS = 5_000
	defaultShutdownDrainBudgetMS     = 3_000
)

func defaultConfig() Config {
	return Config{
		Environment: "local",
		Port:        defaultPort,
		Server: config.Server{
			GracefulSeconds:     defaultGracefulSeconds,
			MaxRequestBodyBytes: defaultMaxBodyBytes,
		},
		MaxWorkers:                defaultMaxWorkers,
		WorkerIdleMS:              defaultWorkerIdleMS,
		WorkerMaxAgeMS:            defaultWorkerMaxAgeMS,
		ReaperIntervalMS:          defaultReaperIntervalMS,
		ReadinessTimeoutMS:        defaultReadinessTimeoutMS,
		MaxTurnMS:                 defaultMaxTurnMS,
		TurnIdleMS:                defaultTurnIdleMS,
		SessionsRoot:              defaultSessionsRoot,
		WorkspaceRoot:             defaultWorkspaceRoot,
		PiWorkerBinaryPath:        "langy-worker",
		ShutdownHandoffDeadlineMS: defaultShutdownHandoffDeadlineMS,
		ShutdownDrainBudgetMS:     defaultShutdownDrainBudgetMS,
		// ADR-076 rung 1a + SNI cross-check are the always-safe rungs; both
		// default ON. Unset env leaves these defaults (Hydrate skips empty env),
		// so an install that configures nothing still requires TLS and cross-
		// checks SNI. EgressEnforceFloor defaults OFF (zero value) — the floor
		// stays monitor-only until an operator flips it after reading monitoring.
		EgressRequireTLS:    true,
		EgressSNICrossCheck: true,
		OTel: config.OTel{
			// Left unset so an operator-supplied ratio is distinguishable
			// from the default; resolved in LoadConfig.
			SampleRatio: config.UnsetSampleRatio,
		},
	}
}

// LoadConfig hydrates the service config from environment variables.
func LoadConfig(ctx context.Context) (Config, error) {
	cfg := defaultConfig()
	if err := config.Hydrate(&cfg); err != nil {
		return Config{}, err
	}
	cfg.OTel.SampleRatioSet = os.Getenv("OTEL_SAMPLE_RATIO") != ""
	// Derive the listen address from PORT (kept as its own env var). Set after
	// Hydrate so PORT always wins over any stray SERVER_ADDR.
	cfg.Server.Addr = fmt.Sprintf(":%d", cfg.Port)
	if err := cfg.OTel.Resolve(); err != nil {
		return Config{}, err
	}
	if err := cfg.Log.Validate(); err != nil {
		return Config{}, err
	}
	if err := config.Validate(ctx, cfg); err != nil {
		return Config{}, err
	}
	// Fail closed: the unsafe UID-isolation bypass may only be armed in a
	// local-like environment. Checked AFTER hydrate+validate so cfg.Environment
	// reflects the real ENVIRONMENT value. environmentPermitsUnsafeDev is an
	// allowlist, so any non-local environment (production, staging, an unknown
	// "prod-eu", or an empty value that isn't the local default) refuses the flag.
	if cfg.UnsafeDevDisableIsolation && !environmentPermitsUnsafeDev(cfg.Environment) {
		return Config{}, fmt.Errorf(
			"LANGY_UNSAFE_DEV_DISABLE_ISOLATION cannot be enabled when ENVIRONMENT=%q — per-worker isolation may only be disabled in local development",
			cfg.Environment,
		)
	}
	// The mirror lane (ADR-061) is configured whole or not at all: an endpoint
	// without a key would POST unauthenticated into a 401 forever, and a key
	// without an endpoint is a credential mounted for nothing. Both are config
	// mistakes best caught at boot, not discovered on a silent dashboard.
	if (cfg.MirrorTraceEndpoint == "") != (cfg.MirrorTraceKey == "") {
		return Config{}, fmt.Errorf(
			"LANGY_MIRROR_TRACE_ENDPOINT and LANGY_MIRROR_TRACE_KEY must be set together (or both left unset for no mirror)",
		)
	}
	if cfg.MirrorTraceEndpoint != "" {
		if err := validateMirrorEndpoint(cfg.MirrorTraceEndpoint); err != nil {
			return Config{}, err
		}
	}
	// ADR-048 deadline math: the handoff budget plus the drain budget must fit
	// strictly inside the graceful shutdown window, so the worker-authored
	// checkpoint AND the process-group kill that follows both complete before the
	// graceful deadline — which the operator in turn sizes below the pod's
	// terminationGracePeriodSeconds (SIGKILL is uncatchable). A config that
	// violates this would post a `deadline` the worker cannot meet before the kill.
	gracefulMS := int64(cfg.Server.GracefulSeconds) * 1000
	if gracefulMS > 0 && cfg.ShutdownHandoffDeadlineMS+cfg.ShutdownDrainBudgetMS >= gracefulMS {
		return Config{}, fmt.Errorf(
			"LANGY_SHUTDOWN_HANDOFF_DEADLINE_MS (%d) + LANGY_SHUTDOWN_DRAIN_BUDGET_MS (%d) must be < the graceful shutdown window (%d ms) — see ADR-048 deadline math",
			cfg.ShutdownHandoffDeadlineMS, cfg.ShutdownDrainBudgetMS, gracefulMS,
		)
	}
	if cfg.WorkerMaxAge() <= 0 {
		return Config{}, fmt.Errorf(
			"LANGY_MAX_TURN_MS (%d) + LANGY_READINESS_TIMEOUT_MS (%d) + 5 min leave no worker age inside the 6h session key; lower one of them",
			cfg.MaxTurnMS, cfg.ReadinessTimeoutMS,
		)
	}
	return cfg, nil
}

// validateMirrorEndpoint rejects a mirror endpoint that could never receive a
// POST: not a URL, or not http/https. Caught at boot for the same reason the
// OTel config fails closed there — a broken destination is invisible from
// inside the running service.
func validateMirrorEndpoint(endpoint string) error {
	u, err := url.Parse(endpoint)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
		return fmt.Errorf(
			"LANGY_MIRROR_TRACE_ENDPOINT must be an http(s) base URL, got %q", endpoint,
		)
	}
	return nil
}

// environmentPermitsUnsafeDev reports whether env is a local-like environment in
// which the ADR-033 per-worker UID sandbox may be disabled. It is an ALLOWLIST,
// not a production denylist: only the explicitly-listed local-like values return
// true, so a novel or misconfigured environment name (e.g. "prod-eu", "staging",
// or an empty string) fails closed and NEVER permits the bypass. Matching is
// case-insensitive and trims surrounding whitespace.
func environmentPermitsUnsafeDev(env string) bool {
	switch strings.ToLower(strings.TrimSpace(env)) {
	case "local", "dev", "development", "test":
		return true
	default:
		return false
	}
}

// WorkerIdle is the idle duration after which a worker is reaped.
func (c Config) WorkerIdle() time.Duration {
	return time.Duration(c.WorkerIdleMS) * time.Millisecond
}

// sessionKeyLifetime mirrors the Langy session key lifetime the control plane
// mints for each worker; mintToSpawnSlack covers the dispatch between the
// mint and the spawn, before the readiness wait starts.
const (
	sessionKeyLifetime = 6 * time.Hour
	mintToSpawnSlack   = 5 * time.Minute
)

// WorkerMaxAge is the age after which a worker is retired between turns,
// shortened so a full-length turn started just before it still ends inside
// the worker's session key, counting the key's time spent before readiness.
func (c Config) WorkerMaxAge() time.Duration {
	configured := time.Duration(c.WorkerMaxAgeMS) * time.Millisecond
	beforeReady := mintToSpawnSlack + c.ReadinessTimeout()
	return min(configured, sessionKeyLifetime-beforeReady-c.MaxTurn())
}

// MaxTurn bounds one turn end to end.
func (c Config) MaxTurn() time.Duration {
	return time.Duration(c.MaxTurnMS) * time.Millisecond
}

// TurnIdle is how long a turn may produce nothing but heartbeats with no tool
// call open before it is stopped.
func (c Config) TurnIdle() time.Duration {
	return time.Duration(c.TurnIdleMS) * time.Millisecond
}

// ReadinessTimeout is how long a spawn waits for a worker to become ready.
func (c Config) ReadinessTimeout() time.Duration {
	return time.Duration(c.ReadinessTimeoutMS) * time.Millisecond
}

// ReaperInterval is the idle-sweep tick.
func (c Config) ReaperInterval() time.Duration {
	return time.Duration(c.ReaperIntervalMS) * time.Millisecond
}

// ShutdownHandoffDeadline is the budget a live worker gets to checkpoint on
// SIGTERM before the process-group kill (ADR-048).
func (c Config) ShutdownHandoffDeadline() time.Duration {
	return time.Duration(c.ShutdownHandoffDeadlineMS) * time.Millisecond
}

// ShutdownDrainBudget is the time reserved after the handoff for the worker
// drain (ADR-048).
func (c Config) ShutdownDrainBudget() time.Duration {
	return time.Duration(c.ShutdownDrainBudgetMS) * time.Millisecond
}
