# LangWatch NLP-Go — Shared Contract

**Status:** v1.0 (2026-06-07) — migration complete, Python `langwatch_nlp` removed. nlpgo is the sole NLP engine.
**Owners:** @sarah (engine + dataset/code/HTTP blocks), @ash (LLM block + gateway client + proxy + topic clustering glue + infra/FF)
**Purpose:** Single source of truth for the Go NLP service. Every BDD spec under `specs/nlp-go/` and every implementation in `services/nlpgo/` must agree with this file. Disagreements get resolved here first, code changes second.

> **History:** This file began as the `langwatch_nlp` (Python) to Go migration contract. The migration reached 100% and the Python service was deleted. Sections describing the dual-engine / parallel-deployment phase have been rewritten to the Go-only end state. Git history holds the prior contract.

---

## 1. Goals & non-goals

**Goals**

- nlpgo is the **only** NLP execution engine. It produces byte-equivalent results to the deleted Python `langwatch_nlp` for every supported workflow shape.
- The playground proxy is a thin in-process dispatch in front of the Go AI Gateway (`services/aigateway/`). No LiteLLM.
- The deployable artifact (self-hosted image + production Lambda) is Go-only at the application layer. No Python framework or service. The single remaining Python dependency is a minimal stdlib `python3` interpreter used to sandbox user code blocks (see §7).
- DSPy and LiteLLM are gone entirely. The engine is plain Go structs + a stateless prompt builder; the proxy is plain HTTP.

**Non-goals**

- Rewriting topic clustering in Go. It stays on Python, hosted by **langevals** (the workspace member at `services/langevals/evaluators/topic_clustering/`). The TS app routes topic clustering unconditionally to `${LANGEVALS_ENDPOINT}/topics/{batch,incremental}_clustering`. `langevals` remains a separate Python service (evaluators + presidio PII + topic clustering); it is **not** in scope for this removal.
- Backwards-incompatible URL or DSL changes for customers. The Studio JSON schema is frozen; only internal interfaces moved.
- Removing the code-block feature. User code blocks keep working via the bundled stdlib `python3` sandbox (§7).

---

## 2. Service layout

| Component                    | Repo             | Path                                                                                    |
| ---------------------------- | ---------------- | --------------------------------------------------------------------------------------- |
| Go NLP service (sole engine) | `langwatch`      | `services/nlpgo/` (a subcommand of `cmd/service/main.go`)                               |
| Self-hosted NLP image        | `langwatch`      | `infra/docker/Dockerfile.go-services`, target `nlp` (Go binary + slim stdlib `python3`) |
| Helm                         | `langwatch`      | `charts/langwatch/templates/langwatch_nlp/` (single Go container)                       |
| BDD specs                    | `langwatch`      | `specs/nlp-go/`                                                                         |
| Production Lambda artifact   | `langwatch-saas` | `infrastructure/langwatch_nlp_lambda.tf` + saas runtime packaging                       |

The Python `langwatch_nlp/` directory has been **deleted**. The Go service mirrors `services/aigateway/` patterns: chi/v5 router, structured logging, env hydration, `pkg/lifecycle` graceful shutdown, OTel via the shared provider, panic recovery middleware.

---

## 3. Process topology — single Go process, no Python service

In both **Lambda** (production) and **pod** (k8s/self-hosted) we run **one Go process**. There is no uvicorn child and no reverse proxy. The only Python that ever runs is a short-lived `python3` subprocess spawned per code-block node (§7), which exits when the node finishes.

```
  request  --->  +------------------------------------+
                 | nlpgo (Go)   <-- the only process   |
                 |  /go/*       handled in-process     |
                 |  /healthz /readyz /startupz         |
                 |  anything else -> 502 (go-only)     |
                 +------------------------------------+
                                 |
                                 |  per code-block node, transient:
                                 v
                 +------------------------------------+
                 | python3 -c <runner>  (stdlib only)  |
                 |  source from the binary, never on   |
                 |  disk; exits with the node          |
                 +------------------------------------+
```

- **Port assignments (local & in-pod):** app=5560, **nlpgo=5561** (it inherits the port the Python service used so callers and `LANGWATCH_NLP_SERVICE` are unchanged), aigateway=5563. On Lambda nlpgo binds `$PORT` (8080).
- **No `NLPGO_BYPASS`.** There is no Python service to fall back to. The lever and the dual-process entry script are removed.
- nlpgo no longer manages any long-lived child. The code-block `python3` subprocess is owned per-invocation by the code-block executor (timeout, process-group kill and a sweep for processes that detached from it), not by the service lifecycle. The process does mark itself `PR_SET_CHILD_SUBREAPER` so those detached processes reparent to it and can be killed — see §7.

**Path prefix:** `/go/*` (e.g. `/go/studio/execute_sync`, `/go/studio/execute`, `/go/proxy/v1/...`). The TS app always routes to `/go/*`; there is no legacy non-prefixed path. The prefix is retained as a stable routing key (kept to avoid a needless churn of the `LANGWATCH_NLP_SERVICE` contract and saas wiring). Any non-`/go/` request to nlpgo returns a typed 502 "go-only mode" so a misrouted caller fails loudly.

---

## 4. Authentication

The Python NLP service has no application-layer auth today — its security posture is Lambda Function URL + URL secrecy + restrictive Security Group. **The Go path inherits the same posture:** no HMAC, no Bearer token on `/go/*`. nlpgo and uvicorn share the container's network surface; both are unauthenticated and rely on the surrounding infrastructure (FunctionURL/VPC/SG) for ingress control.

Earlier drafts of this spec described an `LW_NLPGO_INTERNAL_SECRET` HMAC bridge. That bridge was removed when nlpgo pivoted to importing the AI Gateway dispatcher as a library (see §8). Without an HTTP hop between nlpgo and the gateway there is nothing to authenticate at the wire layer; per-request credentials travel in-process as `domain.Credential` values, not as base64-encoded HTTP headers.

Hardening the underlying ingress posture (e.g. retrofitting the Python path with mutual TLS, or moving off Lambda Function URLs) is tracked as a separate workstream after the migration completes.

---

## 5. Workflow DSL — frozen schema reference

The DSL is defined in `langwatch_nlp/langwatch_nlp/studio/types/dsl.py`. Go structs in `services/nlpgo/app/engine/dsl/` MUST round-trip-deserialize every JSON shape that file produces.

**Top-level:** `Workflow{ workflow_id, version_id, api_key, nodes: Node[], edges: Edge[], state: ExecutionState, ... }`.

**Node kinds (v1 in scope):**

- `entry` — Dataset entry point (records + train/test split + `entry_selection`).
- `signature` — LLM call (Ash owns the executor).
- `code` — User Python code, sandboxed (see §7).
- `http` — Outbound HTTP call (Liquid template body, JSONPath response extraction).
- `end` — Terminal node, defines workflow output shape.
- `prompting_technique` — Decorator referenced by signature nodes (`ChainOfThought`, `MultiHop`, `ReAct`); v1 supports at minimum `ChainOfThought` (hidden `reasoning` field) — others tracked as follow-up.

**Node kinds (v1 out of scope, return 501 if encountered):**

- `agent`, `evaluator`, `retriever`, `custom`. Workflows containing these stay on the Python path (the TS-side feature-flag check returns false when any node kind is unsupported by Go).

**Field types:** `str`, `image`, `float`, `int`, `bool`, `list[*]`, `dict`, `json_schema`, `chat_messages`, `signature`, `llm`, `dataset`, `code`. All must be parseable; `image`/`chat_messages` carry chat-history semantics (see §10).

**Edges:** `Edge{ source_node, source_handle, target_node, target_handle }`. The DAG is built at request time, not at compile time.

---

## 6. Streaming contract (`/go/studio/execute`)

Server-Sent Events. Event shapes match `langwatch_nlp.studio.types.events.StudioServerEvent`:

| event                    | data                                                                                                                |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------- |
| `is_alive_response`      | `{}` — heartbeat every `NLPGO_ENGINE_STREAM_HEARTBEAT_SECONDS` (default 15). Matches Python `IsAliveResponse.type`. |
| `execution_state_change` | `{ trace_id, state: { status, nodes: { <node_id>: { status, inputs, outputs, error?, cost?, duration_ms? } } } }`   |
| `done`                   | `{ trace_id, status: "success" \| "error", result }`                                                                |
| `error`                  | `{ trace_id, payload: { stack?, message } }`                                                                        |

- Idle timeout = `NLPGO_ENGINE_STREAM_IDLE_TIMEOUT_SECONDS` (default 720). It is a **silence budget, not a wall clock**: every event emitted restarts it, so a long run that keeps reporting progress is never cut off. On timeout the handler emits a terminal `error` frame carrying `idle_timeout` and closes; the frame carries the code rather than a 504 because the SSE headers are committed before the first event drains. Enforced in the drain loop of `adapters/httpapi/handlers.go` (`sseStream.drain` / `writeIdleTimeout`) — `app/engine/stream.go` defers idle detection to the handler because only the handler observes whether a frame reached the client.
- Client cancellation: closing the connection MUST cancel in-flight node executions (cooperative; nodes check ctx).
- The sync endpoint `/go/studio/execute_sync` runs the same engine and returns the final `done` payload as JSON when complete.

---

## 7. Code-block sandbox — the only Python in the artifact

The code block runs **arbitrary user Python**. This is the single reason the artifact ships a `python3` interpreter, and it is the only Python dependency left after `langwatch_nlp` was deleted.

- The runner + a `dspy` stub are **embedded in the Go binary** via `//go:embed` at `services/nlpgo/app/engine/blocks/codeblock/{runner.py,fake_dspy.py}`. Neither is ever written to the filesystem: the runner goes to the interpreter as `python3 -s -c <source>` and the stub rides in the payload, so no execution loads code from a path user code can write. Nothing extra is copied into the image.
- For each code-block invocation, the executor spawns that transient subprocess (default interpreter `python3` from PATH, override `NLPGO_ENGINE_SANDBOX_PYTHON`; the unprefixed `SANDBOX_PYTHON` both runtime images set is honored as a deployed alias — see §15), answers the interpreter's request for the user code + JSON inputs over the payload channel, and reads a JSON result file.
- Each invocation works in a directory of its own, with a random name inside a per-process root under `TMPDIR` that carries no read permission, so one execution cannot list the root to find another's. The directory is removed when the invocation ends.
- **One invocation cannot read another's process.** The interpreter is handed nothing of the run at `exec`: no payload on a descriptor, no credential or directory in its variables, no path on its command line. Each of those is readable from `/proc` by a process running as the same user, and a descriptor can be cloned there in the moment before the runner makes itself non-dumpable (`PR_SET_DUMPABLE 0`), which a handshake cannot undo. Once hidden, the runner asks for its payload over an abstract unix socket and the engine answers by the pid `SO_PEERCRED` reports for the connecting process: one payload, to that interpreter, once, and an ask from any other process is answered with nothing. A platform with no such socket (a developer's macOS checkout) reads the payload from stdin instead; where the socket exists and cannot be bound, the executor refuses to be built rather than serving over stdin. Its own stderr file is unlinked and lives in the scratch root, so a cloned descriptor carries neither a name nor the run's directory. The engine sets the same flag on itself. AWS Lambda's seccomp refuses that prctl (EPERM), so the image also ships the engine, the Lambda Web Adapter and the interpreter **execute-only** (mode 0711): a process that execs a file its user cannot read is made non-dumpable by the kernel itself, with no syscall to refuse. Lambda must read an extension to start it, so `/opt/extensions/lambda-adapter` is a small readable launcher (`cmd/lambdaextension`): it drops every variable the exposure check below counts as a credential (one list, `pkg/cloudcredentials`) from its environment, which the adapter never needs, and execs the real adapter, kept execute-only at `/opt/lwa/lambda-adapter` under the same file name it registers as. The engine then checks the outcome once at start-up, in one of two modes: **strict** when nothing a code block could read holds what it must not, or **disabled** otherwise; no setting runs code blocks without it. Disabled means one of: the engine's own `/proc` files are readable (the prctl was refused and its binary is readable); the prctl was refused and the interpreter is readable, so the runner cannot hide a run; or another process this user can read carries an ambient cloud credential (`AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `AWS_SESSION_TOKEN`, `AWS_CONTAINER_AUTHORIZATION_TOKEN`, `AZURE_CLIENT_SECRET`), which on Lambda is the adapter. The error fits the holder: for a process that started the engine (a developer's shell or IDE that exports `AWS_*`) it says to stop that process and start the engine from a process started without the variable (unsetting it in that shell leaves it in the environment `/proc` shows, which is the one the process was started with, and the check reads every process this user can, not only the engine's ancestors), for one in another PID namespace to stop it or run the engine in a namespace of its own with its own `/proc` mounted, and only for a process started beside the engine to ship its binary execute-only. Every code block then returns an error naming the exposure, the start-up record `nlpgo_code_block_hide_mode` names it at warn, and other blocks keep working. The runner checks its own outcome too: after the prctl, a runner that is still readable fails the run. Where the platform also refuses `PR_SET_CHILD_SUBREAPER` (Lambda does), orphans cannot be adopted and swept, so the engine asks the runner to keep the run in its process group: before any user code the runner installs a seccomp filter that refuses `setsid` and `setpgid` (and every non-native syscall ABI), and killing the group at the end of the run then kills everything the run started. The engine probes once at start-up whether the platform lets it install that filter. AWS Lambda refuses `PR_SET_NO_NEW_PRIVS`, so there the run is not confined and teardown sweeps instead (only on Lambda, whose sandbox holds no other process of this user's; a platform elsewhere that refuses both keeps the process group alone, so there a child that calls `setsid` can outlive its run): besides the group, it kills every orphan that init (or the engine's parent) adopted after the engine started and that no running execution can account for, so a process in a session of its own is gone once the run returns or times out. The platform's own processes, the web adapter among them, predate the engine and are never claimed. The start-up record names the choice (`teardown`: `group`, `confined` or `strays`) and what the platform answered to each prctl (`prctl` for `PR_SET_DUMPABLE`, `subreaper`, and `confinement` naming the refused prctl). A swept process is killed through a pidfd once its start time confirms the pid still names it. Where the platform refuses pidfds it gets a plain kill right after the same check, which narrows the window for a reused pid to that one call and cannot close it. On Lambda the runner also keeps user code off the Lambda runtime API (`AWS_LAMBDA_RUNTIME_API`), which hands out the function's invocations. That is a second layer, not the boundary: the boundary is that an invocation carries only the project's own run and no secret shared across projects. Before any user code, an audit hook that is never removed refuses, inside the interpreter, a connection or send to the API's port on any loopback or unspecified address, to any link-local address or by unresolved name; starting another program (`_posixsubprocess.fork_exec`, which raises no audit event, is removed, and `_imp` refuses to create that module again, or a fresh `_imp`, by any name or loader; a forked child keeps the hook); `ctypes` and `_ctypes` by name, and the runner never loads them where the hook runs, because once loaded their types stay reachable through `object.__subclasses__()` and write memory through a pointer with no audit event: a runner that exec already hid skips the `prctl`, one that needed ctypes for its seccomp filters re-executes itself (same process, fresh interpreter) before the hook and any user code and reads its payload from a descriptor it left open, and a runner that finds `_ctypes` loaded fails the run; a native module from outside the read-only library directories (resolved by the kernel, not by `os.path`); a sub-interpreter, which would start without the hook; opening a file named `mem` whose directory the kernel resolves into `/proc`, so `/proc/<pid>/mem` by any path or working directory, and a relative `mem` through `os.open`, which may resolve it against a directory descriptor the hook is not shown (the run's own file named `mem` opens through `open()` or an absolute path); and a symlink to any file named `mem`; and bytecode user code supplies, which can corrupt memory past any audit hook: building or replacing a code object, unmarshalling one, and loading a cached module file from anywhere but the read-only library directories (the import system re-reads the file itself and `marshal` accepts only those exact bytes, once, on that thread, so a signal handler or finaliser that runs meanwhile gets nothing; a cache beside a module user code wrote is ignored for its source; and frozen modules load by name only, whatever bytes a caller passes; asyncio still loads, because `types.coroutine` wraps a generator function instead of building a code object, so on Lambda such a generator cannot `yield from` a native coroutine; `signal.getsignal` reports the handler the caller installed). Its functions close over nothing and read no global: what they judge with is bound as their defaults before user code runs, so patching a module afterwards changes nothing. One that holds power (the original module creator, the marshal allowance, the frozen-module loader, the signal installer) takes all of it as one positional-only tuple, so a caller that reaches it can replace all of it or none, and takes only exact types, so no property, key or sequence of the caller's runs inside it (the module-creation guard reads an exact `ModuleSpec`'s own fields, never its attributes); and the hook refuses reading those defaults or the functions' code, setting their attributes, replacing any function's code (a signal relay's among them), walking the garbage collector, installing a tracer, profiler or another audit hook, and listing other threads' frames. Where the platform allows seccomp filters it also refuses `execve` and `execveat`, except the runner's own `execveat` of the interpreter it opened for that re-execution; Lambda does not. This fence is defence in depth, not the boundary: the native limits are, the syscall filter and the egress proxy where the platform allows them, and an invocation that carries only its own project's run. The limit: a hook shares the interpreter with the code it judges. Code that runs while the hook, a module creation or a cached-module load is in progress (a finaliser or a signal handler) and holds a frame object it took earlier can walk to their frames and use what they hold; only a hook and guards in native code close that, and they are the follow-up. It cannot take one there: `signal.signal` hands a handler no frame, and `sys._getframe` and the frame of a traceback or generator are refused while one is in progress. A judgement in progress keeps frames from its own thread only, and it judges a path at one moment: another thread or process that swaps a directory for a symlink between the judgement and the open gets past it. A runner that cannot install the hook fails the run. The engine hands the runner the endpoint as an address (a name is resolved once, at start-up), and with the endpoint set a readable interpreter disables code blocks, because its runner would load ctypes to hide each run. Where the platform allows seccomp filters, a run reaches the network only through the engine's egress proxy, which refuses the API's port at any loopback or unspecified address, or the address it names, by any name the operator's allow-list admits: before it dials, and again on the address a connection landed on. The NLP service's HTTP block refuses link-local destinations whatever the policy says, as the AI gateway does. Where it holds, this keeps the pod values the allowlist withholds (database, ClickHouse and instance credentials) out of reach of a code block that goes looking. The limit: a process user code starts is a fresh `exec` and dumpable again, and it inherits the run's credential and directory, so a concurrent invocation can read those from such a child while it runs. Only a uid per invocation closes that.
- At most `NLPGO_ENGINE_CODE_BLOCK_MAX_CONCURRENT_RUNS` runs start at once in one process. A run over the limit waits for at most half of its own limit or of the caller's deadline, whichever is sooner, then ends with `code_runner_busy`. Its own limit starts with its turn. Runs start in the order they came, except that one whose request says `X-LangWatch-Run-Priority: background` lets the others go first, at most 3 in a row. The header covers only the runs of its own request: a workflow, evaluator or agent that this run calls through LangWatch is a new request without it, so its code goes with the runs that go first. The caller names its deadline in `X-LangWatch-Timeout-Ms`; without one the engine counts 5 minutes for this wait only, which sets no deadline on the run. A run gives its turn away while it has a connection to the host and port of `LANGWATCH_ENDPOINT` open, where the platform allows the egress proxy. The limit is soft: a run that takes its turn back goes on beside the one that got it, until one of them ends.
- Hard wall-clock timeout enforced from Go via `context.WithTimeout` + process-group SIGKILL (`NLPGO_ENGINE_CODE_BLOCK_TIMEOUT_SECONDS`, default 600).
- **Nothing an invocation starts outlives it.** Every exit path — output, user-code error, timeout — kills the interpreter's process group, and a process that detached from it with `setsid` is found as a child of the engine, which marks itself `PR_SET_CHILD_SUBREAPER` so orphans reparent there instead of to PID 1. Teardown kills and reaps those too. Where the platform refuses `PR_SET_CHILD_SUBREAPER`, Lambda keeps the run confined or swept as described in the item above; a platform elsewhere that also refuses confinement offers only the process group, and a `setsid` child there can outlive its run. Adoption says an execution started a process, not which one, so a process that also erased the run's token and working directory is only swept once it is older than every execution still running: sweeping one late beats killing another tenant's live helper. That holds only where the engine adopts nothing but its own descendants. An engine that is its container's PID 1 (the shipped k8s and compose images start no init) adopts every orphan in the container, an `exec` session's included, so there an orphan is claimed only by the run's token or directory or, for a fork of the interpreter that never exec'd (non-dumpable, so neither mark is readable), by the interpreter's own command line, which it keeps and `/proc` shows to the same user; a process that exec'd and erased both marks would outlive its run. An engine that is PID 1 therefore does not rely on the group: it confines each run to it (refusing `setsid` and `setpgid`) where the platform allows the filter, and keeps the group alone, with that limit, only where it does not. User code keeps `setsid` and `setpgid` where the engine runs below an init (compose `init: true`, or an init in the image), its `PR_SET_CHILD_SUBREAPER` took and the interpreter is readable: that is when the process group alone holds a run, and otherwise the run is confined or swept as above. No capability, cgroup write, PID namespace or second UID is required, which is what keeps it working in the shipped container (non-root, all capabilities dropped, read-only root filesystem). The `NLPGO_ENGINE_` prefix is not optional: `EngineConfig` is mounted on the root config with `env:"NLPGO_ENGINE"` and `pkg/config.Hydrate` chains nested `env` tags with `_`, so the bare leaf name is read by nothing.
- That timeout is a **ceiling**, not only a default. A code node may carry a `timeout_ms` parameter, but it can only ask for a SHORTER budget; a larger number does not win. Same rule for the three sibling blocks that call out of the process — see §15 and `specs/nlp-go/block-timeouts.feature`.
- stdout/stderr captured and surfaced in `execution_state_change` for the node.
- **Runner is stdlib.** `runner.py` + `fake_dspy.py` import only the Python standard library. User `import dspy` resolves to the bundled stub (Module/Prediction/Signature/InputField/OutputField/Predict); the real dspy/litellm are not present.
- **Curated user batteries.** User code is expected to reach for common utilities (`requests`, `httpx`, `pydantic`, `sqlglot`, `markdown`, `jsonschema`, `rapidfuzz`, data libs), so the sandbox ships a small, explicit, maintained set installed from `services/nlpgo/app/engine/blocks/codeblock/sandbox-requirements.txt`. This is the SAME file in the self-hosted image and the Lambda artifact, and it is published in docs as "what is available in a code block." It deliberately does NOT carry the old mega-image (litellm, dspy, fastapi, torch, boto3, google-cloud-aiplatform); those were an accident of bundling, not a contract. The list is right-sized against a production import histogram of real code blocks.
- **Image requirement:** a `python3` interpreter plus the `sandbox-requirements.txt` packages (e.g. `distroless/python3` or `python3-minimal` as the base, `pip install -r` on top). It does NOT need any langwatch_nlp dependency.

This keeps the feature-parity floor for code blocks while the artifact stays Go-only at the application layer (the only Python is the interpreter + a curated utility set, not a Python service).

---

## 8. AI Gateway integration — library, not HTTP

nlpgo imports the AI Gateway as an in-process Go package and dispatches
through `services/aigateway/dispatcher`. Per-request credentials are passed
directly as `domain.Credential` values; there is no second HTTP hop, no
HMAC, no `LW_GATEWAY_BASE_URL` in the Studio path. Studio code-block
sandboxing isolates user Python at the subprocess boundary (see §7), so the
gateway library and the user's Python sandbox never share an address space.

What the in-process dispatcher does NOT skip:

- Provider routing through Bifrost (real provider HTTP calls).
- Per-provider error classification + retry (Bifrost-internal).
- Streaming pass-through with raw-byte preservation.

What it does skip (vs. the HTTP `/v1/*` path used by SDK/CLI customers):

- Virtual-key auth — nlpgo brings credentials per-call.
- Rate limiting — internal traffic, not customer-facing.
- Budget tracking — no VK to debit.
- Cache rules / guardrails — Studio runs decide for themselves.

The standard VK + `/v1/*` HTTP path is unchanged for SDK / CLI / customer
Bifrost-passthrough traffic. nlpgo and the HTTP path coexist on different
process surfaces but share the same Bifrost router.

### 8.1 Per-request credential shape

`domain.Credential` carries the provider id + the provider-specific credential
material. nlpgo's `services/nlpgo/adapters/dispatcheradapter/` translates the
inbound `litellm_params` (Studio shape) or `x-litellm-*` headers (playground
shape) into a Credential before calling the dispatcher.

Credential material per provider — all populated fields are strings unless
noted:

```
openai:    { api_key, api_base?, organization? }
anthropic: { api_key, api_base? }
azure:     { api_key, api_base, api_version, use_azure_gateway?: bool,
             extra_headers?: map<string,string> }
bedrock:   { aws_access_key_id, aws_secret_access_key, aws_session_token?,
             aws_region_name, aws_bedrock_runtime_endpoint? }
vertex_ai: { vertex_credentials: <JSON SA key>, vertex_project, vertex_location }
gemini:    { api_key }
custom:    { api_key, api_base }
```

#### Security notes

- Inline credentials never appear in any log line at any level.
- nlpgo logs `nlpgo_llm_dispatched` with request id + project id only, never
  with secret values or even key prefixes.
- Credentials live only in the per-request `domain.Credential` value; they
  are not cached, persisted, or written to OTel attributes.

---

## 9. Provider credential injection — translation matrix

Today the TS app injects credentials in two shapes:

- **Studio runs:** baked into `workflow.nodes[*].data.parameters[*].value.litellm_params` by `prepareLitellmParams()`. DSPy/LiteLLM read them per-node.
- **Proxy / playground:** passed as `x-litellm-*` request headers (`x-litellm-api_key`, `x-litellm-aws_access_key_id`, `x-litellm-vertex_credentials`, …).

nlpgo's gateway client must accept **both shapes** and translate to gateway requests. The `litellm_params` translator (Ash, in `services/nlpgo/adapters/litellm/`) is the single point that knows about provider quirks: Azure `api_version`/`resource_name`, AWS Bedrock STS keys, Vertex SA JSON, custom `model_alias` mappings.

Reasoning model rules (must be preserved):

- Models matching `^(o1|o3|o4|o5|gpt-5)` force `temperature=1.0` and `max_tokens >= 16000`.
- Anthropic temperature is clamped to `[0,1]`.
- `reasoning|reasoning_effort|thinkingLevel|effort` are normalized to a single field.
- Model id translation: `anthropic/claude-opus-4.5 → anthropic/claude-opus-4-5`.

---

## 10. Multi-turn chat preservation

Workflows pass `chat_messages` between nodes. The engine MUST:

- Preserve role+content+tool_calls across node boundaries (regression: commit `cb76144a6`).
- Not collapse history; downstream nodes receive the full message list, not just the last assistant turn.
- Serialize tool_call arguments as canonical JSON to avoid byte drift across the gateway.

---

## 11. Feature flag

- Key: `release_nlp_go_engine_enabled`.
- **Registry default: `true`** — new projects route through nlpgo by default. The legacy Python pipeline is the opt-out path (PostHog rule, operator-store row, or `NLPGO_BYPASS=1` on the pod for a chart-wide kill switch).
- Backend: `featureFlagService` (PostHog when configured, in-memory otherwise).
- Distinct id: **projectId**. Per-project rollout / opt-out.
- Env override: `RELEASE_NLP_GO_ENGINE_ENABLED=0` to force-disable; `FEATURE_FLAG_FORCE_ENABLE=release_nlp_go_engine_enabled` to pin it on regardless of backend state.
- Decision points (TS app): `runWorkflow.ts`, `playground.ts`, and the Topic runner. **All three** flip together so a project sees the same path everywhere.
- When on (default):
  - **runWorkflow + playground:** TS app prepends `/go` and routes to nlpgo (single container with Go front-door + Python child).
  - **topic clustering:** TS app routes to **langevals** at `${LANGEVALS_BASE_URL}/topics/{batch,incremental}_clustering` (new langevals workspace member). The langwatch_nlp side is bypassed.
- When off (per-project opt-out):
  - All three call sites stay on the legacy paths (langwatch_nlp), bit-identical to today's traffic.

The library pivot for nlpgo→aigateway (see §8) removed the LW_NLPGO_INTERNAL_SECRET HMAC bridge — both /go/* and the langevals /topics/* hops follow today's no-auth posture (Lambda Function URL + URL secrecy + restrictive SG).

---

## 12. Observability

- Every request carries `X-LangWatch-Request-Id` (echoed if present, else generated as `req_<30hex>`).
- One JSON access-log line per request (method, path, status, duration_ms, request_id, project_id when known).
- OTel: spans per request, plus per-node spans inside execution. Customer trace bridge identical to gateway pattern.
- Panics → 500 with JSON envelope; stack trace logged.

## 12.5 Telemetry — origin attribution

Every span emitted by nlpgo and every gateway span served on its behalf MUST
carry the attribute `langwatch.origin` naming the entrypoint that initiated
the work. This is set by the TS app at the request boundary and propagated
through every child span without further intervention by handlers.

### Wire format

The TS app sends header `X-LangWatch-Origin: <origin>` on every call to nlpgo
or to the AI Gateway. nlpgo:

1. Reads the header at the front-door middleware.
2. Stashes the value in the request context via `originctx.With(ctx, origin)`.
3. Sets attribute `langwatch.origin` on the request span.
4. The engine threads the same context through every block executor.
5. The gateway client adds `X-LangWatch-Origin: <origin>` to outbound requests.
6. The code-sandbox subprocess receives `LANGWATCH_ORIGIN=<origin>` in env.

### Canonical origins

| Origin             | Set by                                                                                                                   |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------ |
| `workflow`         | `runWorkflow.ts` — Studio "Run" button                                                                                   |
| `evaluation`       | `runEvaluation.ts` — evaluation suite runs                                                                               |
| `playground`       | `playground.ts` — Prompt Playground                                                                                      |
| `scenario`         | `scenarios/.../*-agent.adapter.ts`                                                                                       |
| `topic_clustering` | `modules/topic/process/src/intents/topic-clustering-runner.intent.ts` — worker batches                                   |
| `optimize`         | (LEGACY only) — DSPy optimization runs; never produced by Go engine. If observed in /go/* traffic, nlpgo logs a warning. |
| `unknown`          | Default when no header is present                                                                                        |

Unknown values are not rejected — they are recorded verbatim. Operators can
investigate via the access log's `missing_origin_header` warning.

### Span naming

- Front-door request: `nlpgo.http.request`
- Engine root: `nlpgo.engine.run`
- Per-block: `nlpgo.engine.<kind>` (e.g. `nlpgo.engine.signature`)
- Gateway client: child span on the same trace; the gateway's own span is the
  outbound HTTP child.

### Required attributes

On every nlpgo + gateway span:

- `langwatch.origin`
- `langwatch.project_id`
- `langwatch.request_id`
- `langwatch.workflow_id` (when known)
- `langwatch.trace_id` (the LangWatch trace id, distinct from OTel trace id)

On the LLM gateway-call span specifically:

- `gen_ai.system` (provider id)
- `gen_ai.request.model`
- `gen_ai.usage.input_tokens`
- `gen_ai.usage.output_tokens`
- `gen_ai.usage.total_tokens`

### Security

- Inline credentials are never recorded as span attributes.
- The X-LangWatch-Inline-Credentials header value is never logged.
- API key prefixes (last 4 chars) MAY be recorded for ops debugging, but only
  on the gateway's internal trace pile, never on the customer trace bridge.

---

## 13. Test policy

- Unit tests for translators, parsers, DAG resolver — `tests/unit/`.
- Integration tests for engine + each block — `tests/integration/`. **Real HTTP server**, real fixtures from `langwatch_nlp/tests/`. No mocks for cross-component flow.
- Provider matrix tests (Ash) — `tests/matrix/` with `//go:build live_<provider>` tags, real keys from `.env`.
- Each spec scenario in `specs/nlp-go/*.feature` MUST have at least one corresponding test. We do not ship without specs and tests aligned.

---

## 14. Open questions

- [ ] Are there workflows in production using `prompting_technique` other than `ChainOfThought`? Pull from telemetry once the spec is reviewed.
- [ ] What's the SLA on uvicorn child-process restart latency? Affects Lambda cold start budget.
- [ ] Confirm the Lambda Web Adapter handles `RESPONSE_STREAM` mode against a Go upstream (it should — adapter is upstream-agnostic — but verify with one live test).
- [ ] Embeddings for topic clustering — does the Python side switch to gateway HTTP in this PR, or do we ship that as a follow-up?

---

## 15. Configuration — the operator env knobs

This section is the complete list. A variable not named here is read by nothing in `services/nlpgo/`.

### The prefix rule

`services/nlpgo/config.go` declares two levels, and `pkg/config.Hydrate` chains nested `env` tags with `_`:

- **Root leaves are bare.** They are the platform-wide names every service in the mono-binary shares (`pkg/config.Server`, `pkg/clog.Config`, `pkg/config.OTel`) plus the product-wide egress switches. They carry no `NLPGO_` prefix because they are not nlpgo's to name, and because the Helm chart and both runtime images already set them under these names.
- **Engine leaves are prefixed `NLPGO_ENGINE_`.** `EngineConfig` is mounted as ``Engine EngineConfig `env:"NLPGO_ENGINE"` ``, so every leaf under it resolves to `NLPGO_ENGINE_<LEAF>`. These are the knobs that belong to this engine and to nothing else. **The prefix is not optional** — the bare leaf name is read by nothing.

Two engine knobs additionally accept a bare **deployed alias**, resolved in `services/nlpgo/cmd/root.go`. The aliases are not legacy debt to clean up: they are the names live deployments set, and removing either one breaks a running deployment.

| Prefixed knob                     | Deployed alias       | Who sets the alias                                                        | Precedence                                         |
| --------------------------------- | -------------------- | ------------------------------------------------------------------------- | -------------------------------------------------- |
| `NLPGO_ENGINE_LANGWATCH_BASE_URL` | `LANGWATCH_ENDPOINT` | `charts/.../langwatch_nlp/deployment.yaml`, and terraform on every Lambda | prefixed wins; alias is trailing-slash-trimmed     |
| `NLPGO_ENGINE_SANDBOX_PYTHON`     | `SANDBOX_PYTHON`     | `infra/docker/Dockerfile.go-services`                                     | prefixed wins; a blank alias is not an interpreter |

### Root knobs (bare names)

| Variable                                                         | Default                  | Read at                                                                         |
| ---------------------------------------------------------------- | ------------------------ | ------------------------------------------------------------------------------- |
| `ENVIRONMENT`                                                    | `local`                  | `cmd/root.go` → `contexts.ServiceInfo.Environment`                              |
| `BLOCK_LOCAL_HTTP_CALLS`                                         | `false`                  | `cmd/root.go` → `httpblock.SSRFOptions.AllowLocal` **and** `dispatcher.Options` |
| `REQUIRE_HTTPS_CUSTOM_ENDPOINTS`                                 | `false`                  | `cmd/root.go` → `dispatcher.Options`                                            |
| `ALLOWED_PROXY_HOSTS`                                            | empty                    | `cmd/root.go` → SSRF allow-list (comma-separated)                               |
| `SERVER_ADDR`                                                    | `:5562`                  | `serve.go` → `http.Server.Addr`                                                 |
| `SERVER_GRACEFUL_SECONDS`                                        | `10`                     | `serve.go` → `lifecycle.WithGraceful`                                           |
| `SERVER_MAX_REQUEST_BODY_BYTES`                                  | 32 MiB                   | `serve.go` → `httpapi.RouterDeps.MaxRequestBodyBytes`                           |
| `LOG_LEVEL`, `LOG_FORMAT`, `LOG_CONSOLE_LEVEL`, `LOG_OTEL_LEVEL` | see `pkg/clog`           | `deps.go` → `clog.New`                                                          |
| `OTEL_*` (the `pkg/config.OTel` set)                             | see `pkg/config/otel.go` | `deps.go` → `configureNLPGoOTel`                                                |

`SERVER_DRAIN_DELAY_SECONDS` exists on the shared `pkg/config.Server` struct but nlpgo never calls `lifecycle.WithDrainDelay`, so setting it here does nothing. It is left in place because the field is shared, not nlpgo's to remove.

Three further root variables are documented here so the list is complete. `LANGWATCH_ENDPOINT` is the customer-trace export destination (`Config.LangWatchEndpoint`, see §12), and `cmd/root.go` `resolveLangWatchBaseURL` also reads it straight from the process environment as the fallback base URL. `NLPGO_SPAN_SYNC=1` (`Config.SpanSync`, test-only) swaps the batch span processor for a synchronous one. `AWS_LAMBDA_RUNTIME_API` is read straight from the process environment by `codeblock.New`: set means the engine is on AWS Lambda, which picks the run teardown and keeps user code off that API (§7). `AWS_LAMBDA_FUNCTION_NAME` is read by nothing in nlpgo.

### Engine knobs (`NLPGO_ENGINE_` prefix)

| Variable                                      | Default                                                                                                                    | Read at                                                                                    |
| --------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `NLPGO_ENGINE_STREAM_HEARTBEAT_SECONDS`       | `15`                                                                                                                       | `serve.go` `resolveStreamHeartbeat` → `httpapi.RouterDeps.StreamHeartbeat`                 |
| `NLPGO_ENGINE_STREAM_IDLE_TIMEOUT_SECONDS`    | `720`                                                                                                                      | `serve.go` `resolveStreamIdleTimeout` → `httpapi.RouterDeps.StreamIdleTimeout`             |
| `NLPGO_ENGINE_CODE_BLOCK_TIMEOUT_SECONDS`     | `600`                                                                                                                      | `cmd/root.go` `newCodeExecutor` → `codeblock.Options.DefaultTimeout`                       |
| `NLPGO_ENGINE_CODE_BLOCK_MAX_CONCURRENT_RUNS` | 4 for each CPU of the container's limit, at least 2; without a limit or on AWS Lambda, 8 for each CPU, counting at least 2 | `cmd/root.go` `newCodeExecutor` → `codeblock.Options.MaxConcurrentRuns`                    |
| `NLPGO_ENGINE_HTTP_BLOCK_TIMEOUT_SECONDS`     | `720`                                                                                                                      | `cmd/root.go` `newHTTPExecutor` → `httpblock.Options.DefaultTimeout`                       |
| `NLPGO_ENGINE_AGENT_WORKFLOW_TIMEOUT_SECONDS` | `720`                                                                                                                      | `cmd/root.go` `newAgentWorkflowRunner` → `agentblock.WorkflowRunnerOptions.DefaultTimeout` |
| `NLPGO_ENGINE_EVALUATOR_TIMEOUT_SECONDS`      | `720`                                                                                                                      | `cmd/root.go` `newEvaluatorExecutor` → `evaluatorblock.Options.DefaultTimeout`             |
| `NLPGO_ENGINE_ALLOWED_PROXY_HOSTS`            | empty                                                                                                                      | `cmd/root.go` — fallback used only when the bare `ALLOWED_PROXY_HOSTS` is empty            |
| `NLPGO_ENGINE_EGRESS_STRICT_PUBLIC_ONLY`      | `false`                                                                                                                    | `cmd/root.go` → `httpblock.SSRFOptions.StrictPublicOnly`                                   |
| `NLPGO_ENGINE_SANDBOX_PYTHON`                 | `python3`                                                                                                                  | `cmd/root.go` `resolveSandboxPython` → `codeblock.Options.Python`                          |
| `NLPGO_ENGINE_LANGWATCH_BASE_URL`             | empty                                                                                                                      | `cmd/root.go` `resolveLangWatchBaseURL` → engine callbacks + code-block sandbox endpoint   |

### The four block-timeout knobs are ceilings

`CODE_BLOCK`, `HTTP_BLOCK`, `AGENT_WORKFLOW` and `EVALUATOR` each serve two jobs at once: the budget for a node that names none, and the upper bound on a node that does. A node's own `timeout_ms` may ask for a shorter budget; a larger number is discarded. The clamp sits immediately above the `context.WithTimeout` call in each executor so no caller can route around it, and missing / zero / negative all read as "use the configured default" rather than "expire now". Pinned by `specs/nlp-go/block-timeouts.feature` and the `Rule:` block in `specs/nlp-go/code-block.feature`.

### The platform holds a companion ceiling of its own

`NLPGO_ENGINE_CODE_BLOCK_TIMEOUT_SECONDS` bounds how long the agent's Python may run. It does not bound how long the _caller_ is willing to hold the HTTP request open, and the LangWatch platform's scenario worker keeps its own bound for that: `NLP_FETCH_MAX_TIMEOUT_MS` (default `900000`, i.e. 15 minutes), read per call by `resolveMaxFetchTimeoutMs` in `platform/app/src/server/nlpgo/timeouts.ts` and forwarded into the scenario child process by `buildChildProcessEnv` in `platform/app/src/server/scenarios/execution/child-environment.ts`. It is a platform variable, not an engine one — nothing in `services/nlpgo/` reads it — and it follows the same clamp-never-reject contract as the engine knobs: unset / empty / non-numeric / non-finite / zero / negative all fall back to the default rather than failing the run.

**Raising the engine ceiling past 15 minutes means raising this one too.** The shipped defaults happen to order correctly (900s platform > 720s engine family), so the engine gets to enforce and report its own timeout first, but nothing enforces that ordering. An operator who raises `NLPGO_ENGINE_CODE_BLOCK_TIMEOUT_SECONDS` above `NLP_FETCH_MAX_TIMEOUT_MS` gets the platform aborting the fetch first, and the caller sees a generic fetch-side timeout instead of the engine's diagnosis.
