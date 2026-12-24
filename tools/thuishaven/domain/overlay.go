package domain

import (
	"errors"
	"fmt"
	"net/url"
	"os"
	"strings"
)

// DefaultLocalAPIKey is the stable local dev project API key haven seeds and
// injects when none is pinned. It is intentionally fixed and well-known so any
// worktree, script, or AI agent authenticates with the same key locally — the
// "the API key is always the same locally" contract. It is a legacy sk-lw-* full
// project key, matched by exact lookup on Project.apiKey.
const DefaultLocalAPIKey = "sk-lw-local-development-key"

// DefaultLangyInternalSecret is the stable local shared secret the control plane
// presents to the langyagent manager (and the manager requires). Fixed and
// well-known so both sides always match locally with no .env setup — the same
// "always the same locally" contract as DefaultLocalAPIKey.
const DefaultLangyInternalSecret = "langy-local-development-secret"

// LWQLClickHousePassword and LWQLPostgresReaderPassword are LangWatchQL's
// local-only passwords: fixed like PostgresRolePassword, since every stack on
// the shared servers converges the same lwql_ro role.
const (
	LWQLClickHousePassword     = "langwatch-lwql-local"
	LWQLPostgresReaderPassword = "langwatch-lwql-reader-local"
)

// ColimaHostAddress is how a container in the colima (Lima) VM reaches the Mac;
// Lima forwards it to the Mac's localhost, where brew Postgres listens.
const ColimaHostAddress = "host.lima.internal"

// DefaultRetentionDays is the platform retention default haven pins for a dev
// stack: one week, so an unseeded worktree's ClickHouse stays tiny and whole
// weekly partitions drop cleanly (the partition key is toYearWeek, so retention
// must be a whole number of weeks). Emitted as LANGWATCH_DEFAULT_RETENTION_DAYS,
// which the control plane reads ONLY outside production — it fails loud if that
// var is ever set in prod, where the default is fixed. A seeded DB overrides
// this with a two-year, partition-aligned RetentionPolicy so the seeded history
// survives. NOTHING DOES THAT TODAY: the step that pinned it (seed:retention)
// went with the platform application, and no shipped preset loads backdated
// data that would need it. Restore both together — see db.go's seedPreset.
const DefaultRetentionDays = 7

// svc looks a service up by name; a zero value is fine for the string formatting
// below when a stack is partial.
func (s Stack) svc(name string) Service {
	for _, x := range s.Services {
		if x.Name == name {
			return x
		}
	}
	return Service{}
}

// OverlayEnv returns the KEY=VALUE lines that carry the resolved hostname URLs
// + ports. They are injected directly into the environment of every child haven
// starts, and printed by `haven env` for a shell — nothing writes them to a
// file. Deriving them from the Stack (which already holds every URL/port) keeps
// this the single source of truth, and keeping them in memory means a checkout
// never holds a stale copy of a stack that has since come down.
func (s Stack) OverlayEnv() []string {
	app, gw, nlp, langy := s.svc("app"), s.svc("gateway"), s.svc("nlp"), s.svc("langyagent")
	// The API is same-origin with the app: the browser (and any agent) uses one
	// URL, app.<slug>.../api, which Vite proxies to the API backend on loopback.
	// Server-to-server callers (Vite's /api proxy, the Go gateway's control-plane
	// client, langy) dial that loopback port directly — robust, no TLS/CA, no
	// second public hostname to confuse anyone.
	apiInternal := fmt.Sprintf("http://127.0.0.1:%d", s.APIPort)
	// better-auth trusts only the origin it is told about via BASE_HOST/
	// NEXTAUTH_URL. A stack exposed through a tunnel (tailscale serve,
	// cloudflared) is reached by browsers at PublicURL, not app.URL — carry
	// that origin on those two lines only, so sign-in from the tunnel passes
	// the trusted-origin check while every other URL (LANGWATCH_ENDPOINT
	// included) stays local.
	authURL := app.URL
	if s.PublicURL != "" {
		authURL = s.PublicURL
	}
	env := []string{
		"LANGWATCH_PORTLESS=1",
		"LANGWATCH_SLUG=" + s.Slug,
		// The app's development badge names the stack instead of reading "DEV".
		"DEV_INDICATOR_LABEL=" + s.Slug,
		fmt.Sprintf("LANGWATCH_APP_PORT=%d", app.Port),
		fmt.Sprintf("LANGWATCH_API_PORT=%d", s.APIPort),
		// The api application's own name for the port it binds
		// (packages/process/src/config.ts), as WORKER_METRICS_PORT is the
		// worker's. The line above is main's monolith spelling, which it never reads.
		fmt.Sprintf("API_PORT=%d", s.APIPort),
		fmt.Sprintf("LANGWATCH_GATEWAY_PORT=%d", gw.Port),
		fmt.Sprintf("LANGWATCH_NLP_PORT=%d", nlp.Port),
		fmt.Sprintf("WORKER_METRICS_PORT=%d", s.WorkerMetricsPort),
		"BASE_HOST=" + authURL,
		"NEXTAUTH_URL=" + authURL,
		"LANGWATCH_ENDPOINT=" + app.URL,
		"LANGWATCH_API_URL=" + apiInternal,
		"LANGWATCH_NLP_SERVICE=" + nlp.URL,
		"GATEWAY_CONTROL_PLANE_URL=" + apiInternal,
		"LW_GATEWAY_BASE_URL=" + apiInternal,
		"LW_GATEWAY_PUBLIC_URL=" + gw.URL,
		// Same loopback principle as LANGWATCH_API_URL above: the control
		// plane's server-side gateway calls (codex assists) must not depend
		// on Node trusting the portless CA.
		fmt.Sprintf("LW_GATEWAY_INTERNAL_URL=http://127.0.0.1:%d", gw.Port),
		fmt.Sprintf("REDIS_DB_INDEX=%d", s.RedisDB),
		// The shared structured format on every lane, dev included
		// (dev/docs/best_practices/dev-log-format.md). Haven is always a human at
		// the console, and it is haven that renders for them — one renderer over
		// eight identical streams, instead of eight pretty consoles that each
		// invent their own clock and level column. `LOG_FORMAT=pretty` is still
		// there for a lane run bare in its own terminal.
		"LOG_FORMAT=json",
		// A tiny default retention for the dev stack: an unseeded worktree keeps a
		// week of data so ClickHouse stays small and whole weekly partitions drop
		// cleanly. Haven-dev only — the control plane fails loud if this var is set
		// in prod, where the platform default is fixed. Nothing raises it: the
		// seed:retention step that did went with the platform application, and no
		// shipped preset loads data old enough to need it (see db.go).
		fmt.Sprintf("LANGWATCH_DEFAULT_RETENTION_DAYS=%d", DefaultRetentionDays),
	}
	// The gateway spools unsent spend under os.TempDir() by default, which every stack's
	// gateway on this machine shares: one stack would ship another's spend to its own
	// control plane. Each stack spools beside its own run state instead.
	if s.WorktreeDir != "" {
		env = append(env, "LW_GATEWAY_SPEND_SPOOL_DIR="+GatewaySpendSpoolDir(s.WorktreeDir, s.Slug))
	}
	// The IdP simulator is an opt-in lane; only a worktree actually running (or
	// falling back to) one gets the pointer, so nothing reads a dead URL.
	if idp := s.svc("idp"); idp.Port != 0 && idp.URL != "" {
		// Where the simulator is, and — the part the platform cannot work out
		// on its own — that it may be TRUSTED. The engine refuses to fetch an
		// issuer's discovery document from an origin nobody vouched for,
		// which is what stops a server being pointed at an arbitrary address;
		// a simulator on a sibling hostname is exactly the arbitrary address
		// it refuses, so a local single sign-on journey cannot start without
		// this line.
		env = append(env,
			"LANGWATCH_IDPSIM_URL="+idp.URL,
			"SSO_TRUSTED_IDP_ORIGINS="+idp.URL,
		)
		env = append(env, IdpSocialSignInEnv(idp.URL)...)
		// And its NAMESERVER, because the domains a local walk claims are
		// reserved names like `acme.test` that no public resolver will ever
		// answer for. The simulator is authoritative for them and the
		// machine's resolver has never heard of it, so a domain proof that
		// does not ask it can only ever fail.
		if idp.DNSPort != 0 {
			env = append(env, fmt.Sprintf("SSO_DOMAIN_PROOF_DNS_SERVERS=127.0.0.1:%d", idp.DNSPort))
		}
	}
	// Haven serves the built Storybook itself (the design-system lane), so the ui
	// lane only frames it at /design-system and never starts `storybook dev`.
	if sb := s.svc(DesignSystemService); sb.Port != 0 && sb.URL != "" {
		env = append(env, "LANGWATCH_STORYBOOK_URL="+sb.URL)
	} else {
		env = append(env, "LANGWATCH_SKIP_STORYBOOK=1")
	}
	// Haven serves the mail studio rendered at build time (the mail-room lane), so
	// the ui lane never starts its dev server, whatever the UI mode.
	env = append(env, "LANGWATCH_SKIP_MAIL_PREVIEW=1")
	// The evaluator service, when this stack runs one (or falls back to a
	// baseline's). Without it the app keeps .env's value, where nothing listens.
	if lev := s.svc(LangevalsService); lev.Port != 0 {
		env = append(env, fmt.Sprintf("LANGEVALS_ENDPOINT=http://127.0.0.1:%d", lev.Port))
	}
	// A stable local API key so the seed always mints the same credential and any
	// agent can authenticate without rediscovering it per worktree. Emitted as
	// HAVEN_SEED_LANGWATCH_API_KEY, never LANGWATCH_API_KEY: the latter is the langwatch
	// SDK trigger, and a platform process that had it set would self-instrument into
	// its own trace ingest. The TS + Go platform entry points panic if LANGWATCH_API_KEY
	// is ever set; domain_test.go pins that this overlay never emits it.
	if s.LocalAPIKey != "" {
		env = append(env, "HAVEN_SEED_LANGWATCH_API_KEY="+s.LocalAPIKey)
	}
	// The seeded key is a legacy project key, which off this flag may only ingest
	// (modules/auth/specs/legacy-project-key-scope.feature); local scripts and
	// agents call prompts, datasets and evaluations with it.
	env = append(env, "LEGACY_PROJECT_KEY_FULL_ACCESS=1")
	// Google DLP off by default locally: no local workflow wants trace text leaving
	// for Google, and the app skips loading @google-cloud/dlp (grpc + generated
	// protos) entirely when this is set. False emits nothing, leaving .env to decide
	// — which is how you opt back in to running the DLP check locally.
	if s.DisableGoogleDLP {
		env = append(env, "LANGWATCH_DISABLE_GOOGLE_DLP=true")
	}
	// The monolith's env parse knows no "memory" classifier and would refuse to
	// boot on it, so only a modular checkout is given the stand-in judge.
	if s.MockInstantEvalJudge && !s.Layout.IsMonolith() {
		env = append(env, "INSTANT_EVAL_CLASSIFIER=memory")
	}
	// An untrusted checkout gets a private Nx cache and no daemon, so nothing it
	// computes reaches the cache trusted worktrees share (see Stack.NxPrivateDir).
	if s.NxPrivateDir != "" {
		env = append(env,
			"NX_CACHE_DIRECTORY="+s.NxPrivateDir+"/cache",
			"NX_WORKSPACE_DATA_DIRECTORY="+s.NxPrivateDir+"/workspace-data",
			"NX_DAEMON=false",
		)
	}
	if s.VoiceSocketPort != 0 {
		env = append(env, fmt.Sprintf("VOICE_WS_PORT=%d", s.VoiceSocketPort))
	}
	// The rest of the static seeded identity (see storage-seed.ts's header comment
	// for the full rationale) — same story: fixed values so any worktree or agent
	// can log in / authenticate without rediscovering them.
	env = append(env,
		"LANGWATCH_ADMIN_EMAIL="+DefaultAdminEmail,
		"LANGWATCH_ADMIN_PASSWORD="+DefaultAdminPassword,
		"LANGWATCH_PRIVATE_ACCESS_TOKEN="+DefaultPrivateAccessToken,
		"LANGWATCH_PUBLIC_ACCESS_TOKEN="+DefaultPublicAccessToken,
		// Feeds only ops's one-time platform-operator seed (skipped when IS_SAAS
		// is on); the seed shell grants the seeded admin the role directly.
		"ADMIN_EMAILS="+DefaultAdminEmail,
	)
	// langyagent (the worker manager): the control plane dials it at its loopback
	// port with the shared internal secret both sides require. Emitted whenever the
	// service has a port (local or a baseline fallback). The isolation posture
	// (LANGY_UNSAFE_DEV_DISABLE_ISOLATION) is NOT set here — it is a langyagent-only
	// concern the plan sets on the worker itself per tier (see LangyTier); the
	// control plane never reads it.
	if langy.Port != 0 {
		env = append(env,
			fmt.Sprintf("LANGY_AGENT_URL=http://127.0.0.1:%d", langy.Port),
			"LANGY_INTERNAL_SECRET="+DefaultLangyInternalSecret,
		)
		// When the worker runs inside colima (the sandboxed / container-unsafe
		// tiers), it cannot reach the control plane or the gateway at 127.0.0.1 or
		// the portless .localhost hostnames — those resolve to the container itself.
		// Hand it host-reachable overrides: colima maps host.docker.internal to the
		// macOS host (verified reaching even loopback-bound listeners), and the raw
		// ports skip the portless HTTPS proxy and its CA entirely. The control plane
		// prefers these over LANGWATCH_ENDPOINT / LW_GATEWAY_* when building the
		// worker's credentials envelope (see LangyCredentialService).
		if s.LangyTier.RunsInContainer() {
			env = append(env,
				fmt.Sprintf("LANGY_WORKER_CALLBACK_URL=http://host.docker.internal:%d", s.APIPort),
				fmt.Sprintf("LANGY_WORKER_GATEWAY_URL=http://host.docker.internal:%d", gw.Port),
			)
		} else {
			// The API refuses /api/internal/* calls that came through a proxy, and the
			// portless URL is one, so the host worker calls back on the raw API port.
			env = append(env, "LANGY_WORKER_CALLBACK_URL="+apiInternal)
		}
	}
	// haven manages one shared ClickHouse container; this stack gets its own
	// database on it. The app connects straight to loopback (HTTP, no proxy) at
	// the per-slug database, so migration counts are always this worktree's own.
	if s.ClickHouseHTTPPort != 0 && s.ClickHouseDatabase != "" {
		user, password := s.ClickHouseLogin()
		env = append(env, fmt.Sprintf("CLICKHOUSE_URL=http://%s:%s@127.0.0.1:%d/%s",
			user, password, s.ClickHouseHTTPPort, s.ClickHouseDatabase))
		// Backup-status gauges query system.backup_log, which only exists once
		// backups are configured, a production concern. The app collects them by
		// default (unset must not disarm the production alerts that read them), so
		// haven's container, which has no backups, opts out explicitly. Otherwise
		// every 15s stats tick would fail on a missing table for nothing.
		env = append(env, "CLICKHOUSE_BACKUP_METRICS_ENABLED=false")
		// The app sizes its connection pool from the server's query cap and
		// assumes a 300-query server when nobody states it. haven rendered this
		// one, so haven says so; otherwise a 64-connection pool meets a 32-query
		// server and the first burst is rejected mid-page (#8064).
		env = append(env, fmt.Sprintf("CLICKHOUSE_SERVER_MAX_CONCURRENT_QUERIES=%d", ClickHouseMaxConcurrentQueries))
	}
	// Same story for Postgres: one shared brew-managed server, a database per
	// slug, connected straight to loopback.
	if s.PostgresPort != 0 && s.PostgresDatabase != "" {
		env = append(env, fmt.Sprintf("DATABASE_URL=postgresql://%s:%s@127.0.0.1:%d/%s",
			PostgresRole, PostgresRolePassword, s.PostgresPort, s.PostgresDatabase))
	}
	// LangWatchQL: with both passwords set, lwql-provision (start:prepare:db)
	// provisions the restricted query identity. The ClickHouse user is per stack,
	// because provisioning replaces it with this database's grants; lwql_ro and
	// its password are server-wide, so the passwords are fixed, not per stack.
	if s.ClickHouseHTTPPort != 0 && s.ClickHouseDatabase != "" && s.PostgresPort != 0 && s.PostgresDatabase != "" {
		env = append(env,
			"LWQL_CLICKHOUSE_USER="+s.ClickHouseDatabase+"_lwql",
			"LWQL_CLICKHOUSE_PASSWORD="+LWQLClickHousePassword,
			"LWQL_POSTGRES_READER_PASSWORD="+LWQLPostgresReaderPassword,
			// Loopback for a native server; in the VM, 127.0.0.1 is the VM itself.
			"LWQL_POSTGRES_HOST="+s.LWQLPostgresHost(),
			// No config store renders the access model here (ClickHouseUsersConfig grants
			// the SQL rights instead), so the app writes it, named collection included.
			"LWQL_ACCESS_MODEL_MODE=sql",
		)
	}
	// Redis needs no per-slug database — REDIS_DB_INDEX above already partitions
	// worktrees by DB index on the one shared server.
	if s.RedisPort != 0 {
		env = append(env, fmt.Sprintf("REDIS_URL=redis://127.0.0.1:%d", s.RedisPort))
	}
	env = append(env, s.observabilityEnv()...)
	env = append(env, NodeOptionsEnvFromProcess())
	return append(env, s.ModeEnv...)
}

// observabilityEnv wires this stack into the shared LGTM collector — the whole
// point of haven owning the observability stack. Because haven already knows the
// slug, telemetry is tagged with it automatically: an agent debugging this
// worktree filters Grafana to langwatch.worktree="<slug>" and sees only its own
// logs, traces and metrics, even with a dozen worktrees sharing the collector.
//
// Emitted only when the stack is actually up, so a contributor who never starts
// it exports nothing and pays nothing. While it IS up, haven also mutes the
// console to warn+ (ObservabilityConsoleLevel) because the full info/debug stream
// is now in Grafana — the terminal only needs what wants a human. That is the one
// place the overlay deliberately overrides .env; it is opt-outable
// (LW_OBS_CONSOLE_LEVEL="off"), and the OTel floor stays at debug so nothing is
// lost, just relocated.
func (s Stack) observabilityEnv() []string {
	if s.ObservabilityOTLPPort == 0 {
		return TelemetryOffEnv()
	}
	otlp := fmt.Sprintf("http://127.0.0.1:%d", s.ObservabilityOTLPPort)
	env := []string{
		"OTEL_EXPORTER_OTLP_ENDPOINT=" + otlp,   // official name — TS app AND Go services (their own telemetry)
		"OTEL_DEBUG_COLLECTOR_ENDPOINT=" + otlp, // Go OTLP logs ride this; span/metric export dedupes when equal to the official endpoint
		"OTEL_LOGS_EXPORTER=otlp",
		"OTEL_METRICS_EXPORTER=otlp",
		"LOG_OTEL_LEVEL=debug",
		"OTEL_RESOURCE_ATTRIBUTES=" + ObservabilityWorktreeAttr + "=" + s.Slug,
	}
	env = append(env, RUMEnv(os.LookupEnv, otlp)...)
	// The Grafana base URL, so the app can build clickable trace/log deep links.
	// The proxied hostname when the portless proxy carries the route (stable,
	// matches every other haven surface); loopback otherwise — either way the
	// link is followed by the developer's own browser on this machine.
	if s.ObservabilityGrafanaURL != "" {
		env = append(env, "GRAFANA_BASE_URL="+s.ObservabilityGrafanaURL)
	} else if s.ObservabilityGrafanaPort != 0 {
		env = append(env, fmt.Sprintf("GRAFANA_BASE_URL=http://127.0.0.1:%d", s.ObservabilityGrafanaPort))
	}
	// Continuous profiling. Named only while Pyroscope is actually listening,
	// because the profiler is a push: with nowhere to push to, a process that
	// started one would sample itself on a timer, fail every upload, and pay the
	// native profiler's boot cost for nothing. Absence of this variable is the off
	// switch, exactly as OTEL_EXPORTER_OTLP_ENDPOINT's absence is for traces.
	//
	// The service name and the worktree tag come from the OTel variables above, so
	// a flame graph is attributable to the same service and worktree as the trace
	// beside it without a second set of identity variables to keep in step.
	if s.ObservabilityPyroscopePort != 0 {
		env = append(env, fmt.Sprintf("PYROSCOPE_SERVER_ADDRESS=http://127.0.0.1:%d", s.ObservabilityPyroscopePort))
	}
	// Quiet the console to warn+ (the full stream is in Grafana). Empty = opt-out.
	if s.ObservabilityConsoleLevel != "" {
		env = append(env, "LOG_CONSOLE_LEVEL="+s.ObservabilityConsoleLevel)
	}
	return env
}

// RUMEnv turns browser telemetry (ADR-058) on with the collector, which the
// app's OTLP proxy forwards to. A key the operator already exports when running
// `haven up` (lookup, even set empty) is left to them, so a tester can boot
// with RUM off or pointed elsewhere; haven never set RUM_SAMPLE_RATIO.
func RUMEnv(lookup func(string) (string, bool), otlp string) []string {
	var env []string
	for _, kv := range []string{
		"RUM_ENABLED=true",
		// Named so the rum module does not fall back to the deprecated OTEL endpoint and warn.
		"RUM_COLLECTOR_ENDPOINT=" + otlp,
	} {
		key, _, _ := strings.Cut(kv, "=")
		if _, isSet := lookup(key); !isSet {
			env = append(env, kv)
		}
	}
	return env
}

// LaneEnv is the line that tells one supervised child which lane it is. It is
// the same signal dev/scripts/lane.sh sets for the plain `pnpm dev` path
// (LANGWATCH_LANE) and that the Makefile's `service`/`service-watch` targets
// check before piping a Go service's own JSON through their own copy of
// dev/scripts/log-render.mjs (Makefile:141): a renderer is already in front of
// every lane haven supervises, so a nested one must not run too, or the same
// line prints twice - once rendered by the launcher script, once by haven.
// Every child gets it, not only the Go lanes that read it today, so the
// invariant holds for whatever a future recipe checks.
func LaneEnv(lane string) string {
	return "LANGWATCH_LANE=" + lane
}

// MailProviderEnvVars are the env keys that mean a developer chose where mail
// goes: a named EMAIL_PROVIDER, an SMTP endpoint, or SES switched on. Any one
// set means haven injects nothing. A bare SENDGRID_API_KEY or RESEND_API_KEY
// is a credential, not a choice (often a copied template line), and haven's
// EMAIL_PROVIDER=smtp outranks it, so local mail stays on the machine.
var MailProviderEnvVars = []string{
	"EMAIL_PROVIDER", "SMTP_URL", "SMTP_HOST", "USE_AWS_SES",
}

// HasEmailProviderConfigured reports whether resolved — the environment the
// app process will actually see, already merged with its own precedence —
// names an email provider. resolved is a plain map so callers build it once
// (process env layered over the worktree's .env) and this stays pure and
// trivially testable with a literal fixture.
func HasEmailProviderConfigured(resolved map[string]string) bool {
	for _, key := range MailProviderEnvVars {
		if resolved[key] != "" {
			return true
		}
	}
	return false
}

// MailSMTPEnv is the SMTP override that routes the app's outgoing mail at the
// local sink, or nil when the developer already configured a provider (see
// HasEmailProviderConfigured) — the sink still catches whatever is addressed
// to it directly, but haven injects nothing over a deliberate choice.
func MailSMTPEnv(resolved map[string]string, smtpPort int) []string {
	if HasEmailProviderConfigured(resolved) {
		return nil
	}
	return []string{
		"EMAIL_PROVIDER=smtp",
		"SMTP_HOST=127.0.0.1",
		fmt.Sprintf("SMTP_PORT=%d", smtpPort),
		"SMTP_SECURE=false",
	}
}

// NoMailKnob is the per-run variable `haven up --no-mail` sets.
const NoMailKnob = "HAVEN_NO_MAIL"

// NoMailEnv blanks every mail setting for `haven up --no-mail`: an empty
// variable beats the root .env under node --env-file, so the app sees no
// provider. A key only 1Password holds is out of its reach.
func NoMailEnv() []string {
	env := []string{"SENDGRID_API_KEY=", "RESEND_API_KEY="}
	for _, key := range MailProviderEnvVars {
		env = append(env, key+"=")
	}
	return env
}

// StorageProviderEnvVars are the env keys that mean a developer chose where
// objects go: a named backend, a bucket, an endpoint, or a filesystem root.
// Any one set means haven points nothing at storagesim.
var StorageProviderEnvVars = []string{
	"STORED_OBJECTS_BACKEND", "S3_BUCKET_NAME", "S3_ENDPOINT", "LANGWATCH_LOCAL_STORAGE_PATH",
}

// StorageS3Env points the product's S3 object storage at storagesim's haven
// route (endpoint), path-style (the product's default with an endpoint) under dummy
// credentials, or nil when the developer already chose object storage. The
// proxy forwards the Host header untouched, so presigned URLs verify.
func StorageS3Env(resolved map[string]string, endpoint string) []string {
	for _, key := range StorageProviderEnvVars {
		if resolved[key] != "" {
			return nil
		}
	}
	return []string{
		"STORED_OBJECTS_BACKEND=s3",
		"S3_BUCKET_NAME=langwatch",
		"S3_ENDPOINT=" + endpoint,
		"S3_ACCESS_KEY_ID=storagesim",
		"S3_SECRET_ACCESS_KEY=storagesim",
	}
}

// VoiceProviderEnv points the product's ElevenLabs provider at voicesim on
// port, or nil when the developer already named ELEVENLABS_BASE_URL. The
// storage seed stores the base URL on the ElevenLabs provider row, under a
// dummy key when none is set. VOICE_UNSAFE_ALLOW_LOOPBACK_PROVIDERS=1 is the
// product's dev switch that lets a loopback voice host through; haven sets it
// only here, beside the voicesim URL. OPENAI_BASE_URL is deliberately not set:
// the product has no audio-only OpenAI seam, and it would move every model call.
func VoiceProviderEnv(resolved map[string]string, port int) []string {
	if resolved["ELEVENLABS_BASE_URL"] != "" {
		return nil
	}
	env := []string{
		fmt.Sprintf("ELEVENLABS_BASE_URL=http://127.0.0.1:%d", port),
		VoiceLoopbackSwitch + "=1",
	}
	// The ElevenLabs credential probe goes to voicesim too; see LLMProviderEnv.
	if resolved["ALLOWED_PROXY_HOSTS"] == "" {
		env = append(env, "ALLOWED_PROXY_HOSTS=127.0.0.1")
	}
	if resolved["ELEVENLABS_API_KEY"] == "" {
		env = append(env, "ELEVENLABS_API_KEY=voicesim")
	}
	return env
}

// VoiceLoopbackSwitch is the product's dev-only switch (packages/config
// deployment-facts.ts) admitting a loopback ElevenLabs host such as voicesim.
const VoiceLoopbackSwitch = "VOICE_UNSAFE_ALLOW_LOOPBACK_PROVIDERS"

// AnalyticsProviderEnv points the product's PostHog (server and browser) and
// nurturing's Customer.io client at analyticssim's haven route, with dummy keys
// when none is set so both actually send. A host .env already names is left
// alone. POSTHOG_HOST is the routed URL because posthog-js calls it from the page.
func AnalyticsProviderEnv(resolved map[string]string, endpoint string) []string {
	var env []string
	for _, p := range []struct{ key, keyValue, host, hostValue string }{
		{"POSTHOG_KEY", "phc_analyticssim", "POSTHOG_HOST", endpoint},
		{"CUSTOMER_IO_API_KEY", "analyticssim", "CUSTOMER_IO_BASE_URL", endpoint + "/v1"},
	} {
		if resolved[p.host] != "" {
			continue
		}
		env = append(env, p.host+"="+p.hostValue)
		if resolved[p.key] == "" {
			env = append(env, p.key+"="+p.keyValue)
		}
	}
	return env
}

// OutboundSimBotToken is the dev-only internal bot token haven gives the product with outboundsim.
const OutboundSimBotToken = "xoxb-outboundsim"

// OutboundProviderEnv points the product's four internal Slack channel settings, its Slack
// Web API and webhook addresses and the internal bot (sign-up cards' channel id and token)
// at outboundsim's haven route, and
// admits local webhook URLs, each only when the resolved environment leaves it unset.
// It also names outboundsim as the base of each governance pull vendor (Databricks,
// Dataverse, OpenAI, Anthropic, Microsoft sign-in and Graph) and of Codex sign-in and turns, at
// outboundsim's direct IP-literal port: the egress fence refuses a *.localhost host,
// and only a configured base is exempt from its private-address rule.
func OutboundProviderEnv(resolved map[string]string, endpoint string, port int) []string {
	direct := fmt.Sprintf("http://127.0.0.1:%d", port)
	var env []string
	for _, c := range []struct{ key, bucket string }{
		{"SLACK_CHANNEL_SIGNUPS", "B0SIGNUPS"},
		{"SLACK_PLAN_LIMIT_CHANNEL", "B0PLANLIMIT"},
		{"SLACK_CHANNEL_SUBSCRIPTIONS", "B0SUBSCRIPTIONS"},
		{"SLACK_CHANNEL_SELF_HOSTED", "B0SELFHOSTED"},
	} {
		if resolved[c.key] == "" {
			env = append(env, c.key+"="+endpoint+"/services/T0SIM/"+c.bucket+"/x")
		}
	}
	slack := [][2]string{{"SLACK_API_BASE", endpoint + "/api"}, {"SLACK_WEBHOOK_BASE", endpoint}}
	// LANGWATCH_HAVEN_SLACK_BOT=0 keeps the sign-up cards on their webhook fallback (ADR-228),
	// as does a sign-ups webhook .env chose: with a bot token and channel the app uses the bot.
	if resolved["LANGWATCH_HAVEN_SLACK_BOT"] != "0" && resolved["SLACK_CHANNEL_SIGNUPS"] == "" {
		slack = append(slack, [2]string{"SLACK_SIGNUPS_CHANNEL_ID", "C0SIGNUPS"},
			[2]string{"SLACK_BUG_REPORTS_BOT_TOKEN", OutboundSimBotToken})
	}
	for _, a := range slack {
		if resolved[a[0]] == "" {
			env = append(env, a[0]+"="+a[1])
		}
	}
	if resolved["WEBHOOKS_UNSAFE_ALLOW_LOCAL_URLS"] == "" {
		env = append(env, "WEBHOOKS_UNSAFE_ALLOW_LOCAL_URLS=1")
	}
	for _, v := range [][2]string{
		{"DATABRICKS_WORKSPACE_BASE", direct},
		{"DATAVERSE_ENVIRONMENT_BASE", direct + "/dataverse"},
		{"OPENAI_ADMIN_API_BASE", direct + "/openai"},
		{"ANTHROPIC_ADMIN_API_BASE", direct + "/anthropic"},
		{"MICROSOFT_LOGIN_BASE", direct + "/microsoft-login"},
		{"MICROSOFT_GRAPH_API_BASE", direct + "/microsoft-graph"},
		{"CODEX_OAUTH_ISSUER", direct + "/codex-auth"},
		{"CODEX_API_BASE", direct + "/codex-api"},
		{"MANAGED_BEDROCK_STS_BASE", direct + "/sts"},
	} {
		if resolved[v[0]] == "" {
			env = append(env, v[0]+"="+v[1])
		}
	}
	return append(env, azureBlobEnv(resolved, endpoint)...)
}

// azureBlobEnv points Azure Blob object storage at outboundsim's path-style account on its
// haven route, inert unless STORED_OBJECTS_BACKEND=azure. The authority host only satisfies the
// token-mode transport check: managed identity asks IDENTITY_ENDPOINT, which haven leaves alone.
func azureBlobEnv(resolved map[string]string, endpoint string) []string {
	account := resolved["AZURE_BLOB_ACCOUNT_NAME"]
	if account == "" {
		account = "simaccount"
	}
	var env []string
	for _, v := range [][2]string{
		{"AZURE_BLOB_ENDPOINT", endpoint + "/azure-blob/" + account},
		{"AZURE_BLOB_AUTHORITY_HOST", endpoint + "/azure-login"},
	} {
		if resolved[v[0]] == "" {
			env = append(env, v[0]+"="+v[1])
		}
	}
	return env
}

// PaymentSimSecretKey and PaymentSimWebhookSecret are the dev-only pair haven
// gives billing when it points Stripe at paymentsim.
const (
	PaymentSimSecretKey     = "sk_test_paymentsim"
	PaymentSimWebhookSecret = "whsec_paymentsim"
)

// HasOwnStripe reports whether .env or the shell names any Stripe setting.
func HasOwnStripe(resolved map[string]string) bool {
	return resolved["STRIPE_SECRET_KEY"] != "" || resolved["STRIPE_WEBHOOK_SECRET"] != "" || resolved["STRIPE_API_BASE"] != ""
}

// PaymentProviderEnv points billing's Stripe client at paymentsim, only when the
// resolved environment names neither Stripe credential: billing refuses half a
// pair, and a developer's own Stripe test account is never rewired.
func PaymentProviderEnv(resolved map[string]string, endpoint string) []string {
	if HasOwnStripe(resolved) {
		return nil
	}
	return []string{"STRIPE_API_BASE=" + endpoint, "STRIPE_SECRET_KEY=" + PaymentSimSecretKey, "STRIPE_WEBHOOK_SECRET=" + PaymentSimWebhookSecret}
}

// RefuseLiveStripe refuses a dev stack a live Stripe key: it names the variable,
// never the value. Webhook secrets (whsec_) carry no live/test mark, so the key decides.
func RefuseLiveStripe(resolved map[string]string) error {
	key := resolved["STRIPE_SECRET_KEY"]
	if strings.HasPrefix(key, "sk_live_") || strings.HasPrefix(key, "rk_live_") {
		return errors.New("haven refuses a live Stripe key in STRIPE_SECRET_KEY: use a test key (sk_test_) or remove it to get paymentsim")
	}
	return nil
}

// StripeNotice is the line `haven up` prints: which Stripe billing talks to.
func StripeNotice(resolved map[string]string, isPaymentSimOn bool) string {
	switch {
	case resolved["STRIPE_API_BASE"] != "":
		return "Stripe: custom base " + resolved["STRIPE_API_BASE"]
	case HasOwnStripe(resolved):
		return "Stripe: your test key from .env"
	case isPaymentSimOn:
		return "Stripe: paymentsim"
	}
	return "Stripe: none, billing is off (`haven up +payment` starts paymentsim)"
}

// llmProbeProviders are the providers whose credential probe the model-provider
// module aims at the API root named by <PROVIDER>_BASE_URL. They get the base URL
// only: a dummy key would seed an organization-level row for each one.
var llmProbeProviders = []string{"DEEPSEEK_BASE_URL", "XAI_BASE_URL", "CEREBRAS_BASE_URL", "GROQ_BASE_URL", "GEMINI_BASE_URL"}

// LLMProviderEnv points the product's OpenAI and Anthropic providers at llmsim
// on port: the base URL the seed, the gateway and LiteLLM read, plus a dummy
// key when none is set. DeepSeek, xAI, Cerebras, Groq and Gemini get a base URL
// alone, which only their credential probe reads. A provider whose base URL .env
// already names is left alone (see specs/setup/haven-llmsim.feature). The gateway
// appends /v1 itself.
func LLMProviderEnv(resolved map[string]string, port int) []string {
	base := fmt.Sprintf("http://127.0.0.1:%d", port)
	var env []string
	for _, name := range llmProbeProviders {
		if resolved[name] == "" {
			env = append(env, name+"="+base+"/v1")
		}
	}
	// A deployment that blocks local calls (every SaaS-shaped stack) would refuse the
	// loopback probe; naming the loopback host admits the sims. Dev stacks only.
	if resolved["ALLOWED_PROXY_HOSTS"] == "" {
		env = append(env, "ALLOWED_PROXY_HOSTS=127.0.0.1")
	}
	// The seed adds Gemini and Vertex rows at llmsim unless .env names a real account.
	if resolved["HAVEN_SEED_LLMSIM_BASE_URL"] == "" {
		env = append(env, "HAVEN_SEED_LLMSIM_BASE_URL="+base)
	}
	for _, p := range []struct{ key, url, value string }{
		{"OPENAI_API_KEY", "OPENAI_BASE_URL", base + "/v1"},
		{"ANTHROPIC_API_KEY", "ANTHROPIC_BASE_URL", base},
	} {
		if resolved[p.url] != "" {
			continue
		}
		env = append(env, p.url+"="+p.value)
		if resolved[p.key] == "" {
			env = append(env, p.key+"=llmsim")
		}
		if p.url == "OPENAI_BASE_URL" {
			env = append(env, "HAVEN_SEED_LLMSIM_MODELS=1") // the seed adds error-429/500 models
		}
	}
	return env
}

// EnvMap turns KEY=VALUE lines into a map, for callers that need to look a
// value up or render the set as an object rather than replay it into a child.
func EnvMap(lines []string) map[string]string {
	m := make(map[string]string, len(lines))
	for _, line := range lines {
		key, value, ok := strings.Cut(line, "=")
		if !ok {
			continue
		}
		m[key] = value
	}
	return m
}

// PostgresLaneConnectionLimit caps one Node lane's pool: ui, api and worker
// each default to ten, which three stacks turn into the server's whole 100.
const PostgresLaneConnectionLimit = 4

// LaneDatabaseEnv names the lane on its Postgres connections (application_name,
// so pg_stat_activity can attribute them) and bounds its pool. A DATABASE_URL
// that already states either is left alone; a URL that does not parse is too.
func LaneDatabaseEnv(env []string, lane string) []string {
	out := append([]string{}, env...)
	for i, kv := range out {
		raw, ok := strings.CutPrefix(kv, "DATABASE_URL=")
		if !ok {
			continue
		}
		u, err := url.Parse(raw)
		if err != nil {
			return out
		}
		q := u.Query()
		if !q.Has("application_name") {
			q.Set("application_name", lane)
		}
		if !q.Has("connection_limit") {
			q.Set("connection_limit", fmt.Sprint(PostgresLaneConnectionLimit))
		}
		u.RawQuery = q.Encode()
		out[i] = "DATABASE_URL=" + u.String()
	}
	return out
}

// ClickHouseLogin is the login the stack's app connects as: its own once haven
// provisioned one, the shared admin login before that.
func (s Stack) ClickHouseLogin() (user, password string) {
	if s.ClickHouseUser != "" && s.ClickHousePassword != "" {
		return s.ClickHouseUser, s.ClickHousePassword
	}
	return ClickHouseUser, ClickHousePassword
}
