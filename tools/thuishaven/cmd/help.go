package cmd

import (
	"fmt"
	"strings"
)

// Help is layered, and the layering is the point. `haven --help` is what you
// read when you have forgotten a command's NAME, so it lists names and nothing
// else — every flag on every command, plus thirty environment variables, buries
// exactly the line you came for. The detail is not deleted, it is one command
// away: `haven help <command>` for flags, `haven help env` for the knobs,
// `haven help hosts` for the hostname scheme.
//
// The COMMANDS section is generated from the command table, so a command cannot
// exist without being documented and every flag shown is one the parser
// actually accepts.

var helpText = `thuishaven (haven) — LangWatch local-dev orchestrator, your apps' home port.

Every worktree gets its own stack, reachable by hostname rather than by port:
app|gateway|nlp.<slug>.langwatch.localhost. Bare "haven" prints this with a
status summary; the interactive hub is "haven hub".

USAGE
    haven <command> [flags]

` + commandsHelp() + `
GLOBAL FLAGS
    --stack <slug>   the stack to act on (else HAVEN_STACK, else this worktree's)
    --json [a,b]     versioned JSON {"v":1,...}; a field list selects fields
    --agent          agent mode: no prompts, no colour, detach (automatic with
                     no terminal, or under CLAUDECODE, CODEX_* and the like)

EXIT CODES
    0 ok · 64 usage (also a retired spelling) · 65 not running · 66 timeout
    67 refused by the machine gate · 1-63 a wrapped command's own code

EXAMPLES
    haven up                     # stack up in the background + attached log view
    haven up +llm -langy         # add or drop services here, now and from now on
    haven defaults +llm          # every new stack on this machine starts with llm
    haven wait --for ready       # block until this stack answers
    haven status --json stacks   # one field of the report, for an agent
    haven logs nlp -f            # follow one service live
    haven sim                    # every simulator: running here, console, verbs, skill
    haven sim mail list --json   # what mailsim caught
    haven obs traces --json      # this stack's recent root spans
    haven db seed demo           # reseed in place, dropping nothing
    haven pr 4913 --throwaway    # a PR in a sandbox that quitting destroys
    haven down --destroy --yes   # stop the stack and drop its databases

MORE
    haven help <command>         # what it does, and every flag it takes (haven help sim mail)
    haven help env               # environment variables, and where they resolve from
    haven help hosts             # the hostname scheme and the shared machine-wide URLs
`

var hostsHelpText = `Hostnames — no ports to juggle.

Each worktree's slug is its own directory name, normalized (e.g. a checkout at
.../worktrees/portless is the "portless" stack). Its services are reachable by
hostname through the portless proxy:

    app.portless.langwatch.localhost         App — the UI, and its API at /api
    gateway.portless.langwatch.localhost     AI Gateway (Go)
    nlp.portless.langwatch.localhost         NLP engine (Go)
    clickhouse.portless.langwatch.localhost  ClickHouse (this stack's own DB, HTTP)

The eleven simulators each have a console at <name>.<slug>.langwatch.localhost: mail,
idp, storage, payment and telemetry run by default; llm, voice, analytics, outbound, lambda and github come with
"haven up +llm +voice +analytics +outbound +lambda +github". Billing uses paymentsim unless .env sets a Stripe
key; "haven up" prints which. "haven sim --json" lists every one: running
here or not, its console, its verbs and its skill. Read one's output with "haven logs
<name>". Drive one from a terminal with "haven sim mail|idp|llm|analytics|outbound|payment|storage|voice|telemetry|lambda|github
<verb>" (--json on every read).

    mail|idp|storage|llm|voice|analytics|outbound|telemetry|lambda|github.portless.langwatch.localhost

Two more only when the worktree asked for them ("haven up +design-system +mail-room"):

    design-system.portless.langwatch.localhost  The design system's Storybook
    mail-room.portless.langwatch.localhost      The mail studio

The design system takes a shorter spelling too: "ds" stands in for
"design-system". The mail studio has no alias — its hostname is
mail-room.<slug>, full stop.

The app and its API share ONE origin: open app.<slug>.langwatch.localhost for the
UI and hit app.<slug>.langwatch.localhost/api for the API — one URL, not two.

Postgres has no routed hostname: unlike ClickHouse (HTTP), it speaks its own
wire protocol, which the HTTP proxy can't carry — "haven db url postgres" (or
DATABASE_URL from "haven env --reveal") is the real, loopback connection string:
plain "haven env" masks every classified secret and strips the credential out of
a connection string, so paste that one into an issue and the reveal into a shell.

Shared, machine-wide (one daemon, all worktrees):

    langwatch.localhost                dashboard — which worktree runs what
    observability.langwatch.localhost  the local Grafana LGTM stack
    telemetry.langwatch.localhost      OTLP fan-out to every running stack

.localhost resolves to 127.0.0.1 natively (no /etc/hosts, no DNS, no sudo).
`

var envHelpText = `Environment variables.

    Most of the knobs below also resolve from .env, so a lasting
    preference like "this machine runs native
    ClickHouse, never provision one" lives next to the URL it belongs with and
    travels into every new worktree. An exported variable still wins, for
    overriding a single run.

    These describe ONE run rather than one machine, so they are read from the
    process environment only: LANGWATCH_SLUG, HAVEN_BASELINE, LANGWATCH_SEED,
    HAVEN_SEED_TRACES, HAVEN_STUB, HAVEN_AGENT, HAVEN_NO_MAIL, NO_COLOR, FORCE_COLOR,
    HAVEN_TRUSTED_REPO_ROOT, HAVEN_UNTRUSTED_CHECKOUT, HAVEN_DETACHED,
    HAVEN_JOB_DIR, CLAUDE_JOB_DIR. Every worktree shares one
    .env, so pinning a slug or a baseline marker there would apply it to all of
    them, and a seed flag would re-seed on every up.

    HAVEN_TRUSTED_REPO_ROOT, HAVEN_UNTRUSTED_CHECKOUT and HAVEN_DETACHED are
    set by haven for its own children and are deliberately NOT read from .env:
    the first two carry a trust decision into a process whose cwd is an
    unreviewed PR checkout, and that checkout has a .env of its own.
    HAVEN_TRUSTED_REPO_ROOT names the checkout haven reads its own source from
    when it re-invokes itself; HAVEN_UNTRUSTED_CHECKOUT=1 tells up to install
    without lifecycle scripts. HAVEN_DETACHED=1 marks the child "haven up -d"
    backgrounds, so it hands the stack over even when "go run" leads its session.

  Identity and routing
    LANGWATCH_SLUG=<slug>        Pin this worktree's slug (else the normalized
                                 worktree directory name, cached).
    LANGWATCH_LOCAL_TLD=test     Use a different TLD (default: localhost).
    HAVEN_BASELINE=1             Mark this stack as the shared default others fall
                                 back to for services they don't run themselves.
    PORTLESS=0                   Bypass the portless proxy entirely — no proxy
                                 install/start/trust, no hostname routing. Each
                                 service is served plain HTTP on its own
                                 loopback port instead (still at its usual
                                 app.<slug>.langwatch.localhost hostname, which
                                 resolves to loopback with no proxy needed).
                                 The escape hatch for a machine where the
                                 proxy's TLS handshake won't come up.
    HAVEN_AGENT=1                Plain, colorless, redraw-free output (also on
                                 with --agent, NO_COLOR, or a non-terminal stdout)
                                 — zero token waste when an AI agent drives haven.

  Machine load: slots, pressure and reaping
    HAVEN_TYPECHECK_SLOTS=N      Cap concurrent "haven machine typecheck" runs (default:
                                 the shared CHECK_SLOTS policy).
    HAVEN_TYPECHECK_MAX_RSS_MB   Kill a typecheck run over this RSS (default 6144
                                 = 6 GiB) or over 10 minutes wall-clock — a
                                 runaway typecheck shouldn't sit on a slot
                                 forever. Per slot: an --affected run
                                 holding N slots may use N times this.
    CHECK_SLOTS=N                Concurrent checks across optional agent hooks,
                                 "haven machine slot run" and "haven machine typecheck". The
                                 default uses available machine capacity; plain
                                 repository scripts run directly. A live queue
                                 owner is recognized through CHECK_QUEUE_HELD
                                 so descendants do not take another slot.
                                 "slot run" counts core units: cores less two
                                 (8 of 10) when green, half amber, a quarter red;
                                 N here is N checks of two units. --class test
                                 weighs VITEST_MAX_WORKERS (2, at most 4), others 2.
    CHECK_PRESSURE=green|amber|red
                                 Hint the memory pressure a queued run starts
                                 with. Once it waits, haven's own reading
                                 replaces the hint. Load above one task per core
                                 cuts the units too, to 2/3 of the cores at least.
    HAVEN_SLOT_HELD=1            Set by "haven machine run" inside the command it spawns:
                                 this run is already admitted, do not admit again.
    HAVEN_STACK_LOG_MAX_BYTES=N  Rotate a stack's combined log past N bytes (default
                                 2147483648 = 2 GB); for testing rotation. Read
                                 when the daemon starts; invalid falls back.
    HAVEN_IDLE_TTL=4h            Reap a stack whose heartbeat is older than this.
    HAVEN_DB_TTL=96h             Background-prune databases whose worktree has not
                                 been up for this long (default 4 days; 0 disables).
                                 Only databases haven itself created are considered,
                                 and lw_main is always kept.
    HAVEN_PRUNE_STALE_DAYS=5     Idle age at which "haven machine clean" pre-ticks a
                                 worktree for deletion (--stale-days N overrides).
                                 Temporary and merged worktrees are pre-ticked on
                                 their class instead, whatever their age.
    HAVEN_JOBS_ROOT=<dir>        Where agent job directories live (default
                                 ~/.claude/jobs). "haven machine clean" and the daemon
                                 reclaim a cold job's scratch and keep its
                                 state.json + timeline.jsonl. Cold means terminal
                                 for more than 48h, or untouched for a week; a job
                                 that finished more recently is reached only by
                                 "haven machine clean --include-recent". Empty disables it.

  Services and data
    LANGWATCH_SEED=1             Seed the DB during up.
    LANGWATCH_GO_WATCH=0         Keep the Go watcher off even under haven up --watch
                                 or --hmr (where haven rebuilds and swaps the Go
                                 child on a change).
    LANGWATCH_DEV_ONE_PROCESS=0  Split the go lane (data plane + sims) into go and
                                 sims. The Node lanes do not read it: --hmr always
                                 runs Vite as its own ui lane (ADR-168).
                                 haven up --force switches a running stack.
                                 LANGWATCH_GO_ONE_PROCESS is a deprecated alias,
                                 refused when it disagrees.
    HAVEN_WORKTREE_DIR=<dir>     Where haven pr creates PR worktrees (default: the
                                 sibling worktrees/ dir next to the checkout).
    LANGWATCH_LOCAL_API_KEY      Stable local dev API key haven seeds + injects
                                 (default sk-lw-local-development-key) — every
                                 worktree and agent authenticates with the same
                                 key. Same story for the rest of the seeded
                                 identity (admin login, PATs) — see
                                 the seed script's header comment.

  Outbound
    LANGWATCH_HAVEN_SLACK_BOT=0  Leave the sim bot token and card channel unset: sign-up cards
                                 use the webhook and the ops bug-report alert stays off.

  ClickHouse
    LANGWATCH_HAVEN_CH=0         Do not manage ClickHouse (use .env CLICKHOUSE_URL).
    LANGWATCH_HAVEN_CH_STOP_IDLE=1  Daemon stops the CH container when no stacks run.
    LANGWATCH_HAVEN_CH_MEMORY_MB    CH container memory ceiling in MB (default 3/64 of RAM, 1536-4096).
    HAVEN_CH_IMAGE=<image>       Override the pinned Altinity ClickHouse image.
    HAVEN_CH_RUNTIME=native|container  Where ClickHouse runs (default native on macOS, container elsewhere).
    HAVEN_CLICKHOUSE_FULL_LOGS=1 Keep ClickHouse's stock logging. By default
                                 haven disables the high-volume system logs
                                 (text_log, trace_log, the metric logs), caps
                                 the rest, and quiets the server log to
                                 warnings with a small bounded rotation.
    HAVEN_CLICKHOUSE_LOG_TTL_DAYS=7  How long the kept system logs live.

  Postgres and Redis
    LANGWATCH_HAVEN_PG=0         Do not manage Postgres (use .env DATABASE_URL).
    HAVEN_PG_FORMULA=postgresql@16  brew formula to start if none is running
                                 (an already-running postgresql@NN, any version,
                                 is always reused as-is instead).
    HAVEN_PG_PORT=5432           Port to expect/start Postgres on.
    LANGWATCH_HAVEN_REDIS=0      Do not manage Redis (use .env REDIS_URL).
    LANGWATCH_HAVEN_REDIS_DB=N   Pin this worktree's Redis DB index (0-15). Use when a
                                 non-haven process from another worktree holds a DB the
                                 allocator cannot see, to avoid sharing its job queue.
    LANGWATCH_HAVEN_PUBLIC_URL=https://host[:port]   Origin browsers use when the stack
                                 sits behind a tunnel; BASE_HOST and NEXTAUTH_URL carry
                                 it so sign-in works from there.
    HAVEN_REDIS_FORMULA=valkey   brew formula to start if none is running. Unset:
                                 the one brew already started, else an installed
                                 valkey, else an installed redis, else valkey.
    HAVEN_REDIS_PORT=6379        Port to expect/start Redis on.
    HAVEN_REDIS_MAXMEMORY_MB=512 maxmemory ceiling applied to the managed Redis
                                 (writes fail loudly at the cap instead of the
                                 machine paging; 0 disables the cap).

  Machine limits (also: haven machine limits [set <name> <value> | unset <name>])
    Each is a knob below, and a settings file in haven's home holds what
    "haven machine limits set" saves. Precedence: environment > .env > settings > default.
    LW_OBS_MEMORY_MB             Observability container memory ceiling in MB.
    HAVEN_COLIMA_CPUS            CPUs of a colima VM haven creates (never resizes one).
    HAVEN_COLIMA_MEMORY_GIB      Memory of a colima VM haven creates, in GiB.
    HAVEN_TEST_WORKERS=N         Machine-wide cap on unit test workers.
    HAVEN_UI_MAX_RSS_MB=2048     Vite ui lane's memory ceiling; over it the lane is killed
                                 and restarted. 0 disables.
    HAVEN_API_MAX_RSS_MB=2560    api and worker ceilings; they share the --hmr api lane,
    HAVEN_WORKER_MAX_RSS_MB=2560 capped at their sum. 0 on either disables.
    HAVEN_INSTANT_EVAL_MOCK_JUDGE=1  Judge Instant Evals with the app's deterministic
                                 memory judge (INSTANT_EVAL_CLASSIFIER=memory); modular
                                 checkouts only, from the next haven up. Default 0.
    (also LANGWATCH_HAVEN_CH_MEMORY_MB and HAVEN_REDIS_MAXMEMORY_MB, above.)

  Containers, langy and observability
    HAVEN_COLIMA_PROFILE=name    colima profile ClickHouse + container-tier obs run on
                                 (default: default). A profile haven creates is
                                 capped; one that already exists is never resized.
    LANGWATCH_HAVEN_OBS=0        Skip starting the observability stack on "up".
                                 On by default. On macOS it runs natively (brew
                                 grafana, prometheus, loki plus Tempo 3.1.0,
                                 Alloy 1.20.1 and Pyroscope 2.3.2, which haven fetches and
                                 sha256-checks into its home); no VM.
    LANGWATCH_HAVEN_OBS_TIER=x   native | container. Default native on macOS,
                                 container (the LGTM image on colima) elsewhere.
    HAVEN_OBS_TEMPO_BIN=<path>   Tempo binary for the native tier, instead of the
                                 pinned download (PATH when none is pinned).
    HAVEN_OBS_ALLOY_BIN=<path>   Alloy binary for the native tier, likewise.
    HAVEN_OBS_PYROSCOPE_BIN=<p>  Pyroscope binary for the native tier, likewise.
    HAVEN_OBS_IMAGE=<image>      Override the pinned LGTM bundle image.
    LW_OBS_GRAFANA_PORT=3000     Grafana port (also LW_OBS_OTLP_HTTP_PORT=4318,
                                 LW_OBS_OTLP_GRPC_PORT=4317).
    LANGY_UNSAFE_CONTAINER=1     Run the langyagent worker in colima with the
                                 per-worker UID sandbox off. Default (neither
                                 flag) keeps the sandbox on off macOS; on macOS
                                 the default is the host tier, no colima.
    LANGY_UNSAFE_HOST_ACCESS=1   Run the langyagent worker as a bare host process
                                 with no colima and no VM boundary, so it has
                                 full host access. The fast-iteration tier.
                                 A development stack on macOS, or with no
                                 container runtime, resolves to it on its own
                                 and says so on "up"; LANGY_UNSAFE_HOST_ACCESS=0
                                 refuses that and keeps the sandboxed tier in
                                 colima (langy does not start without a runtime).
    HAVEN_LANGY_IMAGE_REGISTRY   Registry ref (e.g. ghcr.io/langwatch/langyagent)
                                 to pull a CI-published langy image for the
                                 current content hash instead of building.
`

// helpTopic resolves `haven help <topic>`: a named topic, or any command.
// It reports ok=false for a topic it does not know, so asking for one is a
// failure rather than a successful print of an apology — a script that names a
// topic which has since been renamed should learn about it from the exit code.
func helpTopic(topic string) (string, bool) {
	topic = strings.TrimSpace(topic)
	switch topic {
	case "":
		return helpText, true
	case "env", "environment":
		return envHelpText, true
	case "hosts", "hostnames":
		return hostsHelpText, true
	}
	if body, ok := commandHelp(topic); ok {
		return body, true
	}
	return fmt.Sprintf("haven: no help for %q.\n\nTopics: env, hosts\nCommands: %s\n",
		topic, strings.Join(commandNames(), ", ")), false
}
