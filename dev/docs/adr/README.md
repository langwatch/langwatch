# Architecture Decision Records (ADRs)

Document **important technical and architectural decisions** — context, trade-offs, and consequences.

Reusable framework decisions live with their packages:

- [Eventing decisions](../../../packages/eventing/adrs/README.md)
- [Group Queue decisions](../../../packages/group-queue/adrs/README.md)
- [API decisions](../../../packages/api/adrs/README.md)

## Decisions

| #                                                                                     | Decision                                                                                                                   | Status                    |
| ------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- | ------------------------- |
| [001](./001-rbac.md)                                                                  | RBAC with Org → Team → Project hierarchy                                                                                   | Accepted                  |
| [003](./003-logging.md)                                                               | Logging and tracing infrastructure                                                                                         | Accepted                  |
| [004](./004-docker-dev-environment.md)                                                | Docker dev environment with Make targets                                                                                   | Accepted                  |
| [005](./005-feature-flags.md)                                                         | Feature flags via PostHog                                                                                                  | Superseded                |
| [018](./018-form-validation-and-save.md)                                              | Form validation and Save button behavior                                                                                   | Accepted                  |
| [021](./021-multi-scope-targeting-and-tenancy.md)                                     | Multi-scope targeting and single-org tenancy enforcement                                                                   | Accepted                  |
| [022](./022-data-retention.md)                                                        | Per-tenant per-category data retention enforced by ClickHouse-native TTL                                                   | Accepted                  |
| [024](./024-cold-path-tiered-storage.md)                                              | Cold-path tiered storage for retention-managed tables                                                                      | Accepted                  |
| [025](./025-remove-orphan-sweep.md)                                                   | Remove the PG orphan sweep entirely                                                                                        | Accepted                  |
| [026](./026-per-trigger-dispatch-timing.md)                                           | Per-trigger dispatch timing — cadence and trace-readiness debounce                                                         | Accepted                  |
| [027](./027-typed-dispatcherror-contract.md)                                          | Typed `DispatchError` contract for dispatch endpoints                                                                      | Accepted                  |
| [031](./031-trigger-email-abuse-protections.md)                                       | Trigger email abuse protections — per-trigger cap, per-project daily cap, unsubscribe                                      | Accepted                  |
| [032](./032-datasets-s3-jsonl.md)                                                     | Datasets stored as S3 JSONL chunks                                                                                         | Accepted                  |
| [033](./033-langy-worker-network-isolation-under-gvisor.md)                           | Langy worker network isolation under gVisor                                                                                | Draft                     |
| [034](./034-event-sourced-analytics-materialization.md)                               | Event-sourced analytics materialization — slim + rollup ClickHouse tables                                                  | Accepted                  |
| [035](./035-persist-class-debounce.md)                                                | Persist-class actions ride the settle → cadence outbox path                                                                | Accepted                  |
| [036](./036-liquid-templates-for-trigger-notifications.md)                            | Liquid templates for user-customizable trigger notifications                                                               | Accepted                  |
| [037](./037-automation-operator-surfaces.md)                                          | Automation operator surfaces — authoring drawer & dispatch-health view                                                     | Accepted                  |
| [038](./038-intent-forked-onboarding-governance-vs-llmops.md)                         | Onboarding forks on a first-class Organization intent                                                                      | Accepted                  |
| [040](./040-webhook-http-request-automation-channel.md)                               | Webhook (generic HTTP request) automation channel                                                                          | Proposed                  |
| [041](./041-modern-block-kit-notification-template-suite.md)                          | Modern Block Kit notification template suite                                                                               | Proposed                  |
| [042](./042-local-observability-stack.md)                                             | Local observability stack (logs, traces, metrics → Grafana)                                                                | Accepted                  |
| [043](./043-automation-facet-model.md)                                                | Automations as orthogonal facets (name / type / subject / cadence / severity / delivery)                                   | Proposed                  |
| [044](./044-scheduled-reports-automation-kind.md)                                     | Scheduled reports — a schedule-triggered automation kind + generic event-sourcing scheduler                                | Proposed                  |
| [045](./045-domain-errors-handled-boundary.md)                                        | Handled errors as the handled-error boundary (TS `HandledError` ⇔ Go `herr`)                                               | Accepted                  |
| [046](./046-event-sourced-langy-conversations.md)                                     | Event-sourced Langy conversations                                                                                          | Superseded in part by 049 |
| [047](./047-langy-foundations.md)                                                     | Langy foundations — hexagonal Go service, caller-scoped sessions                                                           | Accepted                  |
| [048](./048-langy-shutdown-handoff.md)                                                | Langy worker shutdown-handoff — checkpoint on SIGTERM, resume on the next worker                                           | Proposed                  |
| [049](./049-langy-projection-independent-reactions.md)                                | Langy pilots projection-independent reactions                                                                              | Accepted                  |
| [050](./050-langy-versioned-prompts-and-dogfood-evals.md)                             | Langy's prompts in the versioned prompt registry + dogfood scenarios/evals                                                 | Proposed                  |
| [053](./053-tenant-aware-egress-and-workload-isolation.md)                            | Tenant-aware egress and per-workload sandbox isolation                                                                     | Proposed                  |
| [057](./057-token-gated-trace-sharing.md)                                             | Token-gated trace sharing (ShareLink)                                                                                      | Accepted                  |
| [058](./058-full-stack-trace-correlation-browser-rum.md)                              | Full-stack trace correlation — browser RUM into the internal trace                                                         | Draft                     |
| [059](./059-event-sourced-langy-frontend.md)                                          | Event-sourced Langy frontend — shared projections in `packages/langy`                                                      | Accepted                  |
| [060](./060-langy-model-emitted-blocks.md)                                            | The model's in-stream data channel — derived cards and choice questions                                                    | Accepted                  |
| [061](./061-langy-trace-dual-export.md)                                               | Langy turns export twice — the customer's trace, and ours                                                                  | Accepted                  |
| [068](./068-windowed-clickhouse-reads.md)                                             | One windowed ClickHouse read with a measured fallback (`queryWindowed`)                                                    | Accepted                  |
| [070](./070-modular-package-architecture.md)                                          | Packages enforce bounded contexts and one-way runtime dependencies                                                         | Accepted                  |
| [071](./071-coding-agent-session-immutable-storage-anchor.md)                         | A storage anchor is immutable and platform-assigned — take the moving column out of the dedup scope                        | Accepted                  |
| [076](./076-langy-egress-enforcement.md)                                              | Langy egress enforcement — monitor first, enforce last (implemented)                                                       | Accepted                  |
| [077](./077-langy-dual-stream.md)                                                     | Langy dual-stream — raw token fast-path alongside the durable event-sourced stream                                         | Accepted                  |
| [078](./078-langy-user-turn-controls.md)                                              | Langy user-initiated turn controls — stop for real, continue, resume-on-refresh                                            | Accepted                  |
| [079](./079-card-selection-is-deterministic.md)                                       | Card selection is deterministic — the model supplies data, never presentation (amended 2026-07-22)                         | Accepted                  |
| [081](./081-lwql-table-function-and-ssrf-policy.md)                                   | LangWatchQL analytics SQL blocks user-supplied table functions, by AST policy and by grants                                | Accepted                  |
| [082](./082-lwql-analytics-views-invoker-column-grants-final-dedup.md)                | The LangWatchQL `analytics.*` schema is invoker-rights views, column grants, and `FINAL`                                   | Accepted                  |
| [083](./083-lwql-diagnostics-read-the-single-parse.md)                                | LangWatchQL diagnostics read the validator's single parse, never a second one                                              | Accepted                  |
| [084](./084-lwql-postgres-mapping-tenant-predicate.md)                                | PostgreSQL-resident data is reached through an approved view, a policed engine table, and a view-carried tenant predicate  | Accepted                  |
| [085](./085-lwql-chart-runtime-without-eval.md)                                       | The LangWatchQL chart runtime runs without `eval` — ahead-of-time schema validator, interpreted expressions, injected data | Accepted                  |
| [092](./092-unified-authorization-engine.md)                                          | Unified authorization engine — one registry, one resolver, every principal                                                 | Proposed                  |
| [094](./094-simulation-execution-on-process-manager-substrate.md)                     | Simulation execution on the process-manager substrate — durable execute/cancel intents, stall & cancel-grace watchdogs     | Accepted                  |
| [101](./101-feature-package-surfaces.md)                                              | Feature ownership roots contain physical contract, server, and optional web packages                                       | Accepted                  |
| [102](./102-runtime-composition-roots.md)                                             | One application package contains separate app and worker runtimes                                                          | Superseded in part by 111 |
| [103](./103-standard-schema-api-boundary.md)                                          | Feature contracts use Zod 4 behind Standard Schema                                                                         | Accepted                  |
| [104](./104-runtime-environment-configuration.md)                                     | Runtime roots validate environment and inject semantic configuration                                                       | Accepted                  |
| [105](./105-mcp-access-via-discover-catalogues.md)                                    | RPC services are MCP-accessible through one adapter over the rpc.discover catalogues                                       | Proposed                  |
| [110](./110-grant-aggregates-are-grants.md)                                           | A grant aggregate is a grant, not an organization                                                                          | Proposed                  |
| [111](./111-physical-application-workspaces.md)                                       | Physical application workspaces preserve the current deployment topology                                                   | Accepted                  |
| [112](./112-singular-feature-ownership.md)                                            | Product domains use singular feature ownership                                                                             | Accepted                  |
| [113](./113-explicit-runtime-boot.md)                                                 | Explicit runtime boot owns configuration and application construction                                                      | Accepted                  |
| [128](./128-public-rest-and-internal-trpc.md)                                         | Public REST and internal tRPC are separate transport surfaces                                                              | Accepted                  |
| [131](./131-better-auth-is-a-boundary-over-identity-services.md)                      | better-auth is a boundary tier of classes over identity services, not a place that queries Prisma                          | Accepted                  |
| [135](./135-lint-and-format-toolchain.md)                                             | One linter, one formatter, and four places a rule may live                                                                 | Proposed                  |
| [136](./136-package-and-layer-boundaries.md)                                          | Which package may name which, and in which direction                                                                       | Proposed                  |
| [137](./137-module-source-grammar.md)                                                 | A module's source layout is a grammar, not a convention                                                                    | Proposed                  |
| [138](./138-persistence-containment.md)                                               | Prisma stops at the repository seam                                                                                        | Proposed                  |
| [139](./139-errors-results-and-naming.md)                                             | A name states what a call answers with                                                                                     | Proposed                  |
| [140](./140-complexity-and-readability-budgets.md)                                    | Two complexity metrics, and the budgets that go with them                                                                  | Proposed                  |
| [141](./141-platform-invariants.md)                                                   | The invariants a single file can be checked against                                                                        | Proposed                  |
| [142](./142-test-quality-rules.md)                                                    | A test that cannot fail is worse than no test                                                                              | Proposed                  |
| [143](./143-formatting.md)                                                            | oxfmt is the only formatter, and it reads one configuration                                                                | Proposed                  |
| [136](./136-lwql-app-functions-identity-udfs.md)                                      | LangWatchQL app functions are projection UDFs plus a post-execution hydration stage                                        | Accepted                  |
| [153](./153-instant-eval-run-is-a-judgment-job.md)                                    | An Instant Eval run is a judgment job over the same statement, not a monitor run                                           | Accepted                  |
| [150](./150-nx-task-runner.md)                                                        | Nx is the workspace task runner, over inferred pnpm targets                                                                | Accepted                  |
| [154](./154-one-reference-door-two-query-languages.md)                                | One reference door describes both query languages, and every consumer reads it                                             | Accepted                  |
| [157](./157-lwql-postgres-catalog-derived-opt-out.md)                                 | The PostgreSQL half of the LangWatchQL catalog is derived from the Prisma manifest, opt-out                                | Accepted                  |
| [158](./158-purpose-scoped-uploads.md)                                                | Purpose-scoped uploads: a file is uploaded to a signed URL, confirmed, and attached by reference                           | Accepted                  |
| [159](./159-the-app-owns-the-lwql-access-model.md)                                    | The app owns the LangWatchQL access model — one definition, two emitters, delivered to every pod                           | Superseded in part by 259 |
| [160](./160-internal-consoles-are-go-served-react.md)                                 | Internal consoles are Vite-built React, served by their Go owner, on one internal design kit                               | Accepted                  |
| [166](./166-grant-scoped-data-access.md)                                              | Grant-scoped data access                                                                                                   | Accepted                  |
| [167](./167-outbound-delivery.md)                                                     | Outbound delivery: each destination kind owns its sending                                                                  | Accepted                  |
| [168](./168-one-process-dev-with-debounced-module-reload.md)                          | One-process dev with debounced module reload                                                                               | Proposed                  |
| [171](./171-developer-seat.md)                                                        | The Developer seat, a member who owns a personal project and nothing shared                                                | Accepted                  |
| [172](./172-oversized-payloads-live-under-expirable-prefixes.md)                      | Oversized payloads live under expirable prefixes, never in a stored object                                                 | Accepted                  |
| [174](./174-instant-evals-judge-call-is-metered.md)                                   | An LLM judge on Instant Evals is one metered, budget-checked call answered by a leaf module                                | Superseded in part by 190 |
| [177](./177-aggregate-project-reads-member-projects-through-grants.md)                | An aggregate project reads its member projects through shared grants                                                       | Accepted                  |
| [180](./180-scenario-run-hooks.md)                                                    | Scenario run hooks: setup and teardown on connected agents                                                                 | Proposed                  |
| [181](./181-tsrs-runs-behind-tsc.md)                                                  | tsrs runs behind `tsc`                                                                                                     | Proposed                  |
| [183](./183-vitest-workers-cache-module-loading.md)                                   | Vitest workers cache how they load installed packages                                                                      | Proposed                  |
| [184](./184-isolated-jsdom-files-share-a-worker.md)                                   | Isolated jsdom test files share a worker instead of starting a process each                                                | Proposed                  |
| [185](./185-docs-session-credentials.md)                                              | Short-lived credentials for the documentation playground                                                                   | Accepted                  |
| [186](./186-test-changed-runs-the-tests-an-edit-reaches.md)                           | `test:changed` runs the tests an edit reaches, from a kept import graph                                                    | Proposed                  |
| [187](./187-async-inserts-waiting-for-a-slot-share-a-statement.md)                    | Async inserts waiting for a statement slot share one statement                                                             | Proposed                  |
| [188](./188-pi-as-a-natively-instrumented-coding-agent.md)                            | pi as a natively instrumented coding agent                                                                                 | Proposed                  |
| [189](./189-instant-eval-result-storage.md)                                           | One table for every Instant Evals judgment, recalled before judging                                                        | Accepted                  |
| [190](./190-instant-evals-routed-judgement-is-priced-from-summed-call-cost.md)        | A routed Instant Evals judgement is priced from the summed cost of its calls, at the one published markup                  | Proposed                  |
| [191](./191-capitalised-names-get-a-second-person-pass.md)                            | A name written in capitals gets a second person pass                                                                       | Proposed                  |
| [192](./192-grok-as-a-natively-instrumented-coding-agent.md)                          | Grok is a natively instrumented coding agent, read from its own OTLP logs and metrics                                      | Proposed                  |
| [193](./193-platform-calls-on-stored-credentials-report-usage.md)                     | Platform calls on stored credentials report their usage to the spend ledger                                                | Accepted                  |
| [194](./194-scenario-agent-connector.md)                                              | Scenario Connector: a new agent type that LangWatch hosts                                                                  | Proposed                  |
| [195](./195-outbound-proxy-in-the-egress-fence.md)                                    | The egress fence carries a request through the outbound proxy                                                              | Proposed                  |
| [196](./196-vitest-transform-cache-is-shared-across-checkouts.md)                     | Vitest's transform cache is shared across checkouts                                                                        | Proposed                  |
| [197](./197-routed-reads-are-sent-read-only-so-an-abandoned-read-stops.md)            | Routed reads are sent read-only, so an abandoned read stops                                                                | Proposed                  |
| [198](./198-clickhouse-serverless-access-tiers-rolling-passwords-and-token-logins.md) | clickhouse-serverless access: tiers, rolling passwords and OIDC token logins, rendered as files                            | Superseded in part by 259 |
| [199](./199-clickhouse-serverless-backups-run-in-the-ch-config-sidecar.md)            | clickhouse-serverless backups run in the ch-config sidecar, decided by pure functions                                      | Accepted                  |
| [201](./201-pii-redaction-model-call-is-metered.md)                                   | A PII redaction model call is priced per character and metered like Instant Evals                                          | Proposed                  |
| [202](./202-ops-agent-access.md)                                                      | The ops agent reaches a customer organization only through a passkey-approved, one-hour key                                | Accepted                  |
| [203](./203-private-model-endpoints-staff-own-addresses-customers-own-names.md)       | Private model endpoints: staff own the addresses, customers own the names                                                  | Proposed                  |
| [205](./205-billing-only-is-a-flagged-membership.md)                                  | Billing only is a flagged Lite membership, not a new organization role                                                     | Proposed                  |
| [206](./206-nx-remote-cache-in-s3.md)                                                 | Nx remote cache in S3, trusted by who wrote it                                                                             | Accepted                  |
| [207](./207-a-long-strict-span-is-split-across-model-calls-by-the-caller.md)          | A long Strict span is split across PII redaction model calls by the caller                                                 | Accepted                  |
| [208](./208-a-privacy-rule-may-name-api-keys.md)                                      | A privacy rule may name API keys among who sees its restricted content                                                     | Accepted                  |
| [209](./209-suspend-an-abusive-account-in-one-step.md)                                | Suspend an abusive account in one step, through each owner's API, and undo it                                              | Accepted                  |
| [210](./210-credentials-record-their-lineage-and-stop-with-their-person.md)           | Credentials record their lineage and stop with the person they descend from                                                | Accepted                  |
| [212](./212-one-cli-login-reaches-every-organization.md)                              | One CLI login reaches every organization, one key per organization following its owner                                     | Accepted                  |
| [213](./213-the-pii-evaluator-runs-on-the-pii-redaction-model.md)                     | The PII evaluator and guardrail run only on the PII model, for paid organizations                                          | Accepted                  |
| [230](./230-scenario-fixtures-are-dropped.md)                                         | Scenario fixtures are dropped; an object or list is an ordinary parameter value                                            | Accepted                  |
| [232](./232-team-langy.md)                                                            | Team Langy: one Langy per scope, team and private conversations                                                            | Proposed; Decided in part |
| [233](./233-one-saved-langy-session-per-scope.md)                                     | One saved Langy session per scope, resumed when work arrives                                                               | Proposed                  |
| [234](./234-evaluator-engine-union.md)                                                | An evaluator version names its engine; evaluatorType is the derived alias                                                  | Accepted                  |
| [235](./235-online-evaluation-query.md)                                               | An online evaluation is defined by a LangWatchQL query                                                                     | Proposed                  |
| [236](./236-judge-structured-is-a-forced-tool-call-priced-at-the-call.md)             | A judge call is a forced tool call, answered with its usage and cost                                                       | Accepted                  |
| [237](./237-setup-and-teardown-report-what-changed.md)                                | Setup and teardown report what changed                                                                                     | Proposed                  |
| [238](./238-online-llm-judge-runs-in-typescript.md)                                   | An online LLM judge runs in TypeScript, and fails on the answers its evaluator marks                                       | Accepted                  |
| [239](./239-online-evaluation-trace-matching.md)                                      | A trace-level match plan is checked in the trace filter language at preparation                                            | Proposed                  |
| [240](./240-decision-model-judge-asks-several-questions-with-a-reason-on-fail.md)     | A decision model judge asks several questions in one request, and a reason code on a fail                                  | Accepted                  |
| [241](./241-online-evaluation-daily-cap.md)                                           | An online evaluation holds part of its daily cap before each judge call                                                    | Superseded by ADR-275     |
| [242](./242-online-code-engine-runs-inline-code-with-named-variables.md)              | An online code engine runs inline code with named variables, and a template's code is inline                               | Accepted                  |
| [243](./243-online-evaluation-cost-estimate.md)                                       | The cost strip estimates a draft online evaluation through LangWatchQL, cached by the normalised WHERE                     | Accepted                  |
| [244](./244-testing-an-unsaved-online-evaluation.md)                                  | Testing an unsaved online evaluation runs it on a few matched traces and reports nothing                                   | Accepted                  |
| [245](./245-online-evaluation-results.md)                                             | The online evaluations list and Results tab read evaluation_runs by when each run was scheduled                            | Accepted                  |
| [246](./246-online-evaluation-microbatch.md)                                          | A trace-level plan that needs ClickHouse runs as a one-minute micro-batch per project                                      | Proposed                  |
| [247](./247-online-deterministic-engine.md)                                           | A deterministic online evaluation reads its result from a column of its own query                                          | Proposed                  |
| [248](./248-lwql-span-output-first-user-message-max-tool-repeats.md)                  | Three app functions for online evaluation variables: span_output, first_user_message, max_tool_repeats                     | Proposed                  |
| [249](./249-online-evaluation-judge-prompt-caching.md)                                | Prompt caching for online evaluation judges                                                                                | Proposed                  |
| [250](./250-prepaid-credits-are-spent-first.md)                                       | Prepaid credits are spent first, for every organisation, and pay only what the bill would charge                           | Accepted                  |
| [251](./251-a-trace-id-that-addresses-no-trace-is-refused-where-it-enters.md)         | A trace id that is blank or holds a NUL byte (or is the all-zero OTLP id) is refused where a span enters                   | Accepted                  |
| [252](./252-prepaid-credits-pay-for-langwatch-models-calls.md)                        | Prepaid credits pay for API calls to LangWatch models                                                                      | Proposed                  |
| [253](./253-credits-auto-top-up.md)                                                   | Auto top-up charges the saved card the same amount plus tax when spend takes the balance below a threshold                 | Proposed                  |
| [254](./254-online-evaluation-dependent-runs.md)                                      | Online evaluations that run after another evaluation's result                                                              | Proposed                  |
| [259](./259-clickhouse-access-is-provisioned-over-sql-into-keeper.md)                 | ClickHouse access is provisioned over SQL into Keeper                                                                      | Accepted                  |
| [268](./268-sign-in-with-claude-is-a-social-method.md)                                | Sign in with Claude is a social sign-in method mounted through genericOAuth                                                | Accepted                  |
| [269](./269-workflow-evaluators-follow-the-latest-published-version.md)               | Workflow evaluators follow the latest published version unless pinned                                                      | Accepted                  |
| [270](./270-a-virtual-key-budget-caps-langwatch-models-calls.md)                      | A virtual key's budget caps its LangWatch models calls; the organisation's payer pays                                      | Accepted                  |
| [272](./272-a-personal-project-is-private-to-its-owner.md)                            | A personal project is private to its owner; one switch per organisation, off by default, lets its admins look inside       | Accepted                  |
| [274](./274-online-evaluations-move-to-engines-and-queries.md)                        | Online evaluations move to LangWatch engines and trace queries by two tenant steps                                         | Proposed                  |
| [275](./275-online-evaluation-spend-is-checked-and-charged-on-the-gateway-ledger.md)  | Online evaluation spend is checked and charged on the gateway budget ledger                                                | Proposed                  |
| [276](./276-the-models-playground-runs-through-the-models-door.md)                    | The Models Playground runs through the models door, paid as a model call                                                   | Accepted                  |
| [277](./277-online-evaluation-backfill.md)                                            | An online evaluation is backfilled from a date by a background job over stored traces                                      | Proposed                  |
| [278](./278-the-pii-model-reads-around-chosen-patterns.md)                            | The PII model reads only the text around the patterns a Strict rule names                                                  | Draft                     |
| [279](./279-background-outbox-work-gives-way-to-a-busy-database.md)                   | Background outbox work gives way to a busy database                                                                        | Accepted                  |
| [280](./280-a-signed-in-mcp-client-lists-langwatch-models-on-the-platform.md)         | A signed-in MCP client lists LangWatch models on the platform and is offered no organization tool                          | Accepted                  |
| [281](./281-language-detection-runs-in-nlpgo.md)                                      | Language detection runs in nlpgo, on a small copy of lingua-go                                                             | Superseded by 286         |
| [282](./282-a-guardrail-passes-only-what-its-evaluator-judged.md)                     | A guardrail passes only what its evaluator judged, within 30 seconds                                                       | Proposed                  |
| [283](./283-judge-corrections-and-review-batches.md)                                  | Corrections are annotations, examples live on the judge engine, reviews come in batches                                    | Proposed                  |
| [285](./285-a-gateway-guardrail-names-its-evaluator-and-label.md)                     | A gateway guardrail names its evaluator, label and variables; only fast engines run                                        | Accepted                  |
| [286](./286-language-detection-asks-a-decision-model.md)                              | Language detection becomes a judge                                                                                         | Accepted                  |
| [287](./287-exact-checks-run-on-the-code-engine.md)                                   | Exact checks run on the code engine                                                                                        | Proposed                  |
| [288](./288-the-remaining-langevals-checks-become-judges.md)                          | The remaining langevals checks become judges                                                                               | Accepted                  |
| [290](./290-langy-fills-in-the-online-evaluation-editor.md)                           | Langy fills in the online evaluation editor, never saves, and tests after a yes to the price                               | Proposed                  |
| [291](./291-the-comparison-judge-runs-in-typescript.md)                               | The Comparison judge runs in TypeScript                                                                                    | Accepted                  |
| [292](./292-no-evaluator-falls-back-to-langevals.md)                                  | No LLM judge and no exact check falls back to langevals                                                                    | Accepted                  |
| [295](./295-a-streamed-answer-is-held-for-a-slow-guardrail.md)                        | A streamed answer is held until its slow guardrails have judged it                                                         | Accepted                  |

Package-local decisions are indexed beside their owners. The framework
records are the [Eventing ADR index](../../../packages/eventing/adrs/README.md)
and [Group Queue ADR index](../../../packages/group-queue/adrs/README.md).

## When to Write an ADR

- Long-lasting or hard to reverse
- Affects multiple teams/services
- Tools, frameworks, data models, protocols, patterns
- Impacts costs, performance, or maintainability

Skip for small implementation details or experiments.

## How to Write

1. **One decision per ADR** — keep it focused
2. **Keep it short** — 1-2 pages max
3. **Write for the future** — assume someone reads this in 2 years
4. **Be honest about trade-offs** — no decision is perfect
5. **Use narrative** — explain reasoning, not just bullet points

Use [`TEMPLATE.md`](./TEMPLATE.md) for new ADRs. Name: `NNN-short-title.md`

## Status

- **Draft** → initial write-up
- **Proposed** → under discussion
- **Accepted** → in effect
- **Superseded** → replaced by later ADR
- **Deprecated** → no longer relevant
