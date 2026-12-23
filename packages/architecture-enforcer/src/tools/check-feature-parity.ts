#!/usr/bin/env -S node --experimental-transform-types
/**
 * Feature-parity check: every `@integration` / `@unit` scenario in every
 * `.feature` file under a configured specification root must be bound to at
 * least one test via a `@scenario "<title>"` JSDoc annotation.
 *
 * Enforces the "Feature File Parity" rule from
 * dev/docs/TESTING_PHILOSOPHY.md. Without this check, feature files can drift
 * into documentation that nobody verifies.
 *
 * Polarity: enforce-all by default, and fail closed. Two ratcheted deny-lists
 * carry the migration debt, and both only ever shrink:
 *
 *   - `LEGACY_UNBOUND` — files with enforced-but-unbound scenarios.
 *   - `LEGACY_INERT`   — files that yield NO enforced scenario at all, because
 *                        nothing in them is tagged. Without this list such a
 *                        file reports `0/0 scenarios bound · ✓ all bound` and
 *                        passes, which is an assertion of coverage that does
 *                        not exist. Any file that becomes inert and is not on
 *                        the list is a hard failure.
 *
 * Shrinking both lists toward zero is the work tracked by #3338.
 *
 * Usage:
 *   pnpm check:feature-parity              # exit 1 if any enforced unbound
 *   pnpm check:feature-parity --json       # machine-readable report
 */

import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

/**
 * Walks up from this file until `pnpm-workspace.yaml` turns up — the one
 * file every worktree has exactly once, at the root. Unlike a fixed
 * `../..` count, this doesn't break when the tool moves.
 */
function findRepoRoot(from: string): string {
  let directory = from;

  for (;;) {
    const marker = join(directory, "pnpm-workspace.yaml");
    if (existsSync(marker)) return directory;

    const parent = dirname(directory);

    if (parent === directory) {
      throw new Error(
        `pnpm-workspace.yaml not found above ${from}; is this inside the repository?`,
      );
    }

    directory = parent;
  }
}

const REPO_ROOT = findRepoRoot(__dirname);

/**
 * Every tree that holds `.feature` files. Package-owned specifications are listed explicitly
 * for the same reason as the SDK tree: a package boundary must not make its behavioural
 * contracts invisible to the repository-wide parity gate.
 */
function discoverPackageSpecRoots(packagesRoot: string): string[] {
  if (!existsSync(packagesRoot)) return [];

  const roots: string[] = [];

  const visit = (directory: string) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name === "node_modules") continue;

      const path = join(directory, entry.name);

      if (entry.name === "specs") {
        roots.push(path);
      } else {
        visit(path);
      }
    }
  };

  visit(packagesRoot);

  return roots.toSorted();
}

const SPECS_ROOTS = [
  resolve(REPO_ROOT, "specs"),
  ...discoverPackageSpecRoots(resolve(REPO_ROOT, "packages")),
  ...discoverPackageSpecRoots(resolve(REPO_ROOT, "modules")),
  ...discoverPackageSpecRoots(resolve(REPO_ROOT, "enterprise")),
  ...discoverPackageSpecRoots(resolve(REPO_ROOT, "apps")),
  resolve(REPO_ROOT, "sdks/typescript/specs"),
] as const;

/**
 * Test roots scanned for `@scenario` bindings. Every `.test.ts`, `.spec.ts` /
 * `.test.tsx` file under these roots is parsed for annotations. A binding
 * matches by scenario title, so proximity of the feature file to the test
 * is not required — any test in these roots can bind any scenario.
 */
const DEFAULT_TEST_ROOTS: string[] = [
  // The Langy dogfood scenario suite (apps/ui/e2e/langy) runs against a live
  // stack, so it is not in any CI vitest lane — but its scenario tests are
  // still the binding surface for @e2e-tagged specs about Langy's
  // conversational behavior. Without this root those specs could only be
  // @unimplemented. It is reached through the "apps" root below.
  "packages",
  // The module trees: every module's own suite, core and Enterprise alike.
  "modules",
  "enterprise",
  // The process compositions (apps/api, apps/ui, apps/worker, apps/server). Code moving out of
  // the platform application took its tests with it — the worker's liveness/metrics server is
  // the first — and without this root every scenario those tests bind would silently become
  // unbound the moment the code left, which reads as "the spec was never enforced" rather than
  // as a move.
  "apps",
  // Langy's pi-harness wrapper: the process that turns the manager's config
  // into pi's model registry and speaks the stdio protocol. Scenarios about
  // what the wrapper generates can only bind from its own vitest suite.
  "services/langyworker/src",
  "mcp/typescript/src",
  "sdks/typescript/src",
  "sdks/typescript/__tests__",
  "sdks/python/src",
  // The identity front-door e2e pass runs against a live app with no other
  // suite behind it — a Playwright ceremony against a real virtual WebAuthn
  // authenticator and a real Postgres-backed verification token is the only
  // place several of these scenarios are proven end-to-end. Without this
  // root their `@scenario` bindings would be invisible to the checker even
  // though the tests exist and run in `e2e-ci.yml`.
  "dev/tests",
  // The agent plugin is hand-authored manifests plus a bundle, so its only
  // tests are the ones that read those manifests and spawn that bundle. Without
  // this root, every scenario describing what the published plugin does could
  // only be @unimplemented.
  "plugins",
  // The seed runner's tests bind specs/setup/seedgen-runner.feature.
  "tools/seedgen/runner/src",
  // The contributor-only backend launcher (tools/dev-runtime): the API and the
  // worker in one local process. Its boot order and its shutdown ordering —
  // drain the worker, then close the API listener — are asserted by its own
  // vitest suite and by nothing else.
  "tools/dev-runtime/src",
  // What we SHIP as instructions is behavior too: the skill sources and the
  // assistant's rules are tested here (and nowhere else), so scenarios about
  // what an instruction teaches can only bind from this root.
  "skills/_tests",
  // CI guards run under `node --test` from the workflow that uses them, not
  // vitest, and their tests live beside them. Without this root, a scenario
  // describing what a guard refuses could only ever be @unimplemented.
  ".github/scripts",
  // dev/scripts' own JS/TS logic is tested with `node --test`, not vitest,
  // and lives beside the scripts it tests — DEFAULT_BATS_TEST_ROOTS already
  // scans this directory for `.bats` files; this is the `.test.mjs`
  // counterpart. Without it, dev-tooling scenarios could only ever be @unimplemented.
  "dev/scripts/__tests__",
  // dev/nx plugins' own logic is tested with `node --test` beside them.
  "dev/nx/__tests__",
  "dev/scripts/upgrade-rehearsal/__tests__",
];

/**
 * Roots scanned for `.bats` shell tests. Shell-driven dev-environment
 * behavior (compose overrides, worktree setup) is tested with
 * bats, not vitest — without this scan path, scenarios that describe
 * shell behavior would have no way to satisfy parity and would be stuck
 * on `@unimplemented` forever. Bats bindings use the same `@scenario`
 * token, expressed as a hash-comment above an `@test "..." {` line —
 * blank lines and further comments may sit between the two.
 */
const DEFAULT_BATS_TEST_ROOTS: string[] = ["dev/scripts/__tests__"];

/**
 * Roots scanned for `.sh` shell tests. Helm chart behaviour is verified by
 * rendering the chart, which needs helm and its built dependencies, so those
 * suites live beside the chart and run in the chart workflow rather than under
 * vitest or bats. Without this scan path their scenarios could only be
 * @unimplemented or bound to assertions on template *text* — and asserting
 * that a template contains `ceil` passes just as happily when it says `floor`,
 * which is the vacuous check rendering exists to replace.
 *
 * Bindings use the same `@scenario` token as bats, expressed as a
 * hash-comment above a `test_<name>() {` function — blank lines and further
 * comments may sit between the two.
 */
const DEFAULT_SHELL_TEST_ROOTS: string[] = [
  // CI's own shell steps. The secrets gate is scoped by a shell script and
  // proved correct by running the real scanners against fixture repositories,
  // which is neither a vitest nor a bats suite — without this root, scenarios
  // about which commits a blocking gate examines could only be @unimplemented.
  ".github/scripts/__tests__",
  "charts/langwatch/tests",
  // The gateway subchart carries its own drain-timing suite, run by the
  // `helm` job in go-services.yaml rather than by the umbrella chart's
  // workflow, because that job is what the gateway chart's path filter
  // already triggers.
  "charts/gateway/tests",
  // ClickHouse serverless Helm sub-chart rendering tests, verifying that
  // keeper-backed access storage configuration is correctly rendered at all
  // replica counts through template assertions in e2e.sh and e2e-overlays.sh.
  "charts/clickhouse-serverless/tests",
];

/**
 * Roots scanned for Go `_test.go` files. Go-side scenarios use the same
 * `@scenario` token as TS, but the proximity check looks for a
 * `func TestXxx(t *testing.T) {` line instead of `it(` / `test(`. Without
 * this scan path, scenarios pinned to Go integration tests under
 * `services/nlpgo/` would have no way to satisfy parity and would either
 * require @unimplemented forever or a fake TS skip-stub.
 */
const DEFAULT_GO_TEST_ROOTS: string[] = [
  "services/nlpgo",
  "services/aigateway",
  // The Langy worker manager. Its specs (egress enforcement, worker isolation,
  // shutdown handoff) are satisfied by Go tests and by nothing else, so without
  // this root those scenarios could only ever be @unimplemented or bound to a
  // TS stub that proves nothing.
  "services/langyagent",
  // The IdP simulator. Its scenarios (OIDC/SAML/SCIM/domain verification,
  // specs/setup/idp-simulator.feature) are satisfied by Go tests and by
  // nothing else.
  "services/sims/idpsim",
  // The mail sink. Its service-side scenarios (SMTP intake, the message API,
  // security headers, the browser inbox — specs/setup/mail-sink.feature) are
  // satisfied by Go tests and by nothing else.
  "services/sims/mailsim",
  // The other simulators haven runs (LLM, storage, analytics, voice, outbound,
  // telemetry) and the fuzz and worker suites: their specs/setup scenarios bind
  // only from Go tests.
  "services/sims/llmsim",
  "services/sims/storagesim",
  "services/sims/analyticssim",
  "services/sims/voicesim",
  "services/sims/outboundsim",
  "services/sims/paymentsim",
  "services/sims/telemetrysim",
  "services/sims/lambdasim",
  "services/sims/githubsim",
  "services/sims/mcpsim",
  // The Go scenario runner: its child-contract and fence scenarios bind only from Go tests.
  "services/scenariorunner",
  "tools/workerrun",
  "tools/seedgen",
  // The Go SDK. Its span-attribute scenarios (typed input/output envelopes,
  // binary content parts, metadata hoisting, data capture) are satisfied by Go
  // tests and by nothing else, so without this root those scenarios could only
  // ever be @unimplemented or bound to a TS test that exercises a different
  // SDK — a binding that reads green while proving nothing about Go.
  "sdks/go",
  "pkg",
  "tools/thuishaven",
  "tools/herrgen",
  // CI's own behaviour is behaviour too — how a job checks out, which
  // toolchain it compiles with. The ciguard tests are the only thing that
  // asserts it, so scenarios under specs/ci/ can only bind from this root.
  // Without it those feature files report "all bound" while binding nothing.
  "tools/ciguard",
  // The Lambda extension launcher: only its Go tests assert which variables the
  // web adapter starts without (specs/nlp-go/code-block.feature).
  "cmd/lambdaextension",
  // The wait for CI's background datastore containers (specs/ci/app-ci-datastores.feature).
  "tools/waitcontainers",
  "tools/apipostgres",
  "tools/deployimpact",
  "tools/operatornotes",
  "tools/cachesweep",
  "tools/migrationorder",
  // The README link checker, for the same reason: specs/ci/readme-link-check.feature
  // describes what CI asserts about the README, and only these Go tests assert it.
  "tools/linkcheck",
  // The ECR chart push: which package it pushes and which digest it reports
  // for the deploy to pin (specs/ci/publish-prerelease-charts-to-ecr.feature).
  "tools/chartpush",
  // The main-red Slack post (specs/ci/package-suite-integration-lane.feature).
  "tools/slacknotify",
  // Whether an immutable ECR tag may be skipped, and the Lambda re-tag
  // (specs/ci/publish-ecr-images.feature).
  "tools/ecrtag",
  // The docs deploy's redirect store and its job (specs/ci/docs-deploy.feature).
  "tools/docsdeploy",
  "tools/chartheap",
  // Evaluator Lambda images start in their memory (specs/setup/langevals-lambda-memory.feature).
  "tools/lambdaboot",
  "tools/charts3region",
  // The chart dependency build from the subchart cache (specs/ci/helm-subchart-cache.feature).
  "tools/chartdeps",
  // The PII model image a release copies (specs/ci/pii-redaction-model-release.feature).
  "tools/newestimage",
  // How the package-suites weights are measured from main's job logs
  // (specs/ci/package-suites-weights.feature).
  "tools/suiteweights",
  // The package suite runner: discovery, the shard split and the pool
  // (specs/ci/package-suite-integration-lane.feature, specs/ci/nightly-suite.feature).
  "tools/packagesuites",
  // The gateway-matrix seed: which providers it seeds from which credentials,
  // and that Bedrock stays keyless (specs/ci/gateway-matrix-seed.feature).
  "tools/matrixseed",
  // Its command writes the bootstrapped step output the later steps gate on.
  "cmd/matrixseed",
  // The CLI half of the same tool: the verdict-to-exit-code step is the part
  // CI gates on, so the "check fails" / "check passes" scenarios bind here.
  "cmd/linkcheck",
  // The docs structure check loads pages from disk; which files count as pages binds here.
  "tools/docscheck",
  // The mono-binary's own dispatch, including the combined Go development
  // process (`service combined`). Which services it hosts, what telemetry
  // identity each keeps and which address variable each binds are asserted
  // here and nowhere else.
  "cmd/service",
  // upgradelab: snapshot format, restore guards, scrub and generation (specs/upgrade/*.feature)
  // are asserted by these Go tests only.
  "tools/upgradelab",
  // telemetrysim: presets, rates, fuzz replay and its control API
  // (specs/setup/haven-telemetrysim.feature) are asserted by these Go tests only.
  "services/sims/telemetrysim",
  // ClickHouse serverless chart configuration rendering. Scenarios describing
  // keeper-backed replicated access storage binding through unit tests in
  // internal/render/render_test.go that verify the XML config is generated
  // correctly across topology transitions.
  "infra/clickhouse-serverless",
];

/**
 * Roots scanned for Python `test_*.py` files. Python-side scenarios
 * (langevals scorers) use the same `@scenario` token as TS/Go; binding
 * is satisfied when the next non-blank, non-comment line is a
 * `def test_...` function. Without this scan path, scenarios pinned to
 * langevals scorers would have no way to satisfy parity short of a
 * misleading TS stub.
 */
const DEFAULT_PYTHON_TEST_ROOTS: string[] = ["services/langevals", "sdks/python"];

/**
 * Feature files whose unbound `@unit` / `@integration` scenarios are tolerated (non-fatal)
 * during migration. These files still parse; their counts surface in the `legacy` block of
 * `--json` output and in the human-readable summary so shrinkage is visible.
 */
const LEGACY_UNBOUND: string[] = [
  // sdks/typescript/specs is absent from THIS list, but do not read that as
  // "the tree is fully resolved" — it is not. Adding the tree to SPECS_ROOTS
  // made it discoverable, and every scenario in it that carries a `@unit` /
  // `@integration` tag is bound. Most of its scenarios carry no tag at all and
  // so are invisible to this gate: `sdks/typescript/specs/cli/daemon.feature`,
  // for one, has 35 scenarios of which 2 are enforced and none are
  // @unimplemented. `LEGACY_INERT` below catches a file where that count falls
  // to zero; it does NOT catch a partially-tagged file like that one. Tagging
  // the remainder is still outstanding.
  //
  // The consolidated Langy/home corpus landed while feature parity was already
  // enforce-all, but its tests predate @scenario bindings. Keep the debt
  // explicit and file-scoped while #3338 drives this list back to empty; new
  // feature files remain enforced by default.
  "specs/home/home-views.feature",
  "specs/langy/langy-api-key-provisioning.feature",
  "specs/langy/langy-capability-cards.feature",
  "specs/langy/langy-cli-tool-envelope.feature",
  "specs/langy/langy-context-system.feature",
  "specs/langy/langy-dual-stream.feature",
  "specs/langy/langy-feedback.feature",
  "specs/langy/langy-followup-suggestions.feature",
  "specs/langy/langy-frontend-realtime.feature",
  "specs/langy/langy-github-prs.feature",
  "specs/langy/langy-projection-independent-reactions.feature",
];

/**
 * Feature files that contain scenarios but yield ZERO enforced ones, because nothing in them is
 * tagged `@unit` / `@integration` / `@e2e` / `@regression`. This is the gate's oldest blind
 * spot.
 */
const LEGACY_INERT: string[] = [
  // 2026-09-30 port of #7532: design-only specs for ADRs 161-163, every
  // scenario @unimplemented until the ADR is accepted and built.
  "modules/authz/specs/access-reviews.feature",
  "modules/authz/specs/agent-principals.feature",
  "modules/authz/specs/authz-passports.feature",
  // 2026-09-06 core-logic audit: these five ship ahead of the tests that
  // would bind them (packages/architecture-enforcer's unspecced-core report),
  // every scenario @unimplemented on purpose. Remove each entry with its
  // first real binding.
  "specs/agents/create-workflow-agent.feature",
  "specs/agents/workflow-agent-editor.feature",
  "specs/ai-gateway/budgets-principal-cascade.feature",
  "specs/ai-gateway/cache-control-rules.feature",
  "specs/ai-gateway/caching-passthrough.feature",
  "specs/ai-gateway/cli-integrations.feature",
  "specs/ai-gateway/cli-virtualkeys.feature",
  "specs/ai-gateway/epic.feature",
  "specs/ai-gateway/governance/activity-monitor.feature",
  "specs/ai-gateway/governance/anomaly-detection.feature",
  "specs/ai-gateway/governance/architecture-invariants.feature",
  "specs/ai-gateway/governance/birds-eye-dashboard-v2.feature",
  "specs/ai-gateway/governance/c3-alert-dispatch.feature",
  "specs/ai-gateway/governance/cli-deep-links.feature",
  "specs/ai-gateway/governance/cli-ingest-debug.feature",
  "specs/ai-gateway/governance/cli-tool-mode-policy.feature",
  "specs/ai-gateway/governance/compliance-baseline.feature",
  "specs/ai-gateway/governance/event-log-durability.feature",
  "specs/ai-gateway/governance/feature-flag-gating.feature",
  "specs/ai-gateway/governance/folds.feature",
  "specs/ai-gateway/governance/governance-api-cli-mcp-coverage.feature",
  "specs/ai-gateway/governance/guardrails-project-scope.feature",
  "specs/ai-gateway/governance/ingestion-attribution.feature",
  "specs/ai-gateway/governance/my-settings.feature",
  "specs/ai-gateway/governance/no-spy-mode.feature",
  "specs/ai-gateway/governance/personal-keys.feature",
  "specs/ai-gateway/governance/personal-project-ingest-via-template.feature",
  "specs/ai-gateway/governance/personal-workspace-features.feature",
  "specs/ai-gateway/governance/receiver-auth-rate-limit.feature",
  "specs/ai-gateway/governance/receiver-shapes.feature",
  "specs/ai-gateway/governance/routing-policy-aliases-and-rules.feature",
  "specs/ai-gateway/governance/routing-policy-scope-cascade.feature",
  "specs/ai-gateway/governance/self-hosted-setup.feature",
  "specs/ai-gateway/governance/template-cross-bind-guard.feature",
  "specs/ai-gateway/governance/template-ottl-principal-guard.feature",
  "specs/ai-gateway/governance/vk-config-bundle.feature",
  "specs/ai-gateway/governance/vk-personal-scope.feature",
  "specs/ai-gateway/governance/vk-scope-inheritance.feature",
  "specs/ai-gateway/health-checks.feature",
  "specs/ai-gateway/license-gate-governance.feature",
  "specs/ai-gateway/prometheus-metrics.feature",
  "specs/ai-gateway/rate-limits.feature",
  "specs/ai-gateway/rbac-legacy-admin-fallback.feature",
  "specs/ai-gateway/self-hosting/gateway-finds-its-control-plane.feature",
  "specs/ai-gateway/self-hosting/personal-keys-deployment.feature",
  "specs/ai-gateway/semantic-caching.feature",
  "specs/ai-gateway/trace-propagation.feature",
  "specs/ai-gateway/wrapper-e2e/claude.feature",
  "specs/ai-gateway/wrapper-e2e/codex.feature",
  "specs/ai-gateway/wrapper-e2e/cursor.feature",
  "specs/ai-gateway/wrapper-e2e/gemini.feature",
  "specs/ai-gateway/wrapper-e2e/opencode.feature",
  "specs/ai-governance/cli-wrappers/request-increase.feature",
  "specs/ai-governance/dogfood-seed/scope-runner.feature",
  "specs/ai-governance/ingestion-sources/claude-code-otlp.feature",
  "specs/ai-governance/ingestion-sources/native-receiver-lift.feature",
  "specs/ai-governance/no-spy-mode/no-spy-mode.feature",
  "specs/ai-governance/personal-portal/coding-assistant-tile.feature",
  "specs/ai-governance/personal-portal/external-tool-tile.feature",
  "specs/ai-governance/personal-portal/model-provider-tile.feature",
  "specs/ai-governance/personal-portal/portal-grid.feature",
  "specs/ai-governance/personal-portal/tool-catalog-scoping.feature",
  "specs/ai-governance/personal-portal/tool-catalog-vk-bridge.feature",
  "specs/ai-governance/puller-framework/copilot-studio-reference.feature",
  "specs/ai-governance/puller-framework/event-sourced-process-scheduling.feature",
  "specs/ai-governance/puller-framework/http-custom-byo-admin-ui.feature",
  "specs/ai-governance/puller-framework/http-polling.feature",
  "specs/ai-governance/puller-framework/puller-adapter-contract.feature",
  "specs/ai-governance/sessions/admin-max-ttl.feature",
  "specs/ai-governance/sessions/personal-sessions.feature",
  "specs/ai-governance/sessions/sessions-inventory.feature",
  "specs/analytics/posthog-cost-control.feature",
  "specs/auth/auth-signin-flows.feature",
  "specs/automations/dispatch-timing.feature",
  "specs/automations/spam-prevention.feature",
  "specs/batch-evaluation-results/experiment-cost-folding.feature",
  "specs/batch-evaluation-results/run-comparison.feature",
  "specs/batch-evaluation-results/target-metadata-api.feature",
  "specs/ci/no-docker-integration-tests.feature",
  "specs/ci/pr-impact-map.feature",
  "specs/claude/drive-pr.feature",
  "specs/claude/telemetry-turn-bounding.feature",
  "specs/coding-agent/personal-usage.feature",
  "specs/components/code-block-editor.feature",
  "specs/data-retention/data-size-metering.feature",
  "specs/data-retention/monitoring.feature",
  "specs/data-retention/trace-pinning.feature",
  "specs/data-retention/ttl-activation.feature",
  "specs/data-retention/visibility-window-teaser-redaction.feature",
  "specs/dependencies/supply-chain-age-gates.feature",
  "specs/evaluations/experiments-online-evaluations-separation.feature",
  "specs/evaluators/create-workflow-evaluator.feature",
  "specs/evaluators/evaluator-error-propagation.feature",
  "specs/evaluators/satisfaction-score-migration.feature",
  "specs/evaluators/thread-eval-skips-without-thread-id.feature",
  "specs/evaluators/workflow-evaluator-editor.feature",
  "packages/eventing/specs/deduplication-strategy.feature",
  "packages/eventing/specs/fold-projection.feature",
  "packages/eventing/specs/pipeline-model.feature",
  "packages/eventing/specs/process-roles.feature",
  "packages/eventing/specs/redis-fold-cache.feature",
  "packages/group-queue/specs/payload-envelope.feature",
  "specs/automations/dispatch-error-contract.feature",
  "specs/billing/global-projections.feature",
  "specs/experiments-v3/autosave-status.feature",
  "specs/experiments-v3/dataset-inline-editing.feature",
  "specs/experiments-v3/evaluation-creation-entrypoints.feature",
  "specs/experiments-v3/evaluator-configuration.feature",
  "specs/experiments-v3/evaluator-mappings.feature",
  "specs/experiments-v3/execution-controls.feature",
  "specs/experiments-v3/http-agent-support.feature",
  "specs/experiments-v3/per-dataset-mappings.feature",
  "specs/experiments-v3/runner-configuration.feature",
  "specs/experiments-v3/table-display.feature",
  "specs/experiments-v3/undo-redo.feature",
  "specs/features/agent-cli.feature",
  "specs/features/annotation-cli.feature",
  "specs/features/analytics-report-cli.feature",
  "specs/features/dataset-python-sdk.feature",
  "specs/features/devtools/issue-creation-skill.feature",
  "specs/features/devtools/orchestrator-bug-fix-workflow.feature",
  "specs/features/devtools/worktree-creation.feature",
  "specs/features/evaluation-cli.feature",
  "specs/features/graph-cli.feature",
  "specs/features/onboarding/primary-use-setting.feature",
  "specs/features/prompt-versions-cli.feature",
  "specs/features/secret-cli.feature",
  "specs/features/suites/footer-to-header-migration.feature",
  "specs/features/suites/inline-add-target-and-scenario-buttons.feature",
  "specs/features/suites/sidebar-summary-status.feature",
  "specs/features/suites/simulation-run-status-consistency.feature",
  "specs/features/suites/suite-run-confirmation-modal.feature",
  "specs/features/suites/suite-sidebar-status-summary.feature",
  "specs/features/suites/suite-url-nesting.feature",
  "specs/features/suites/suite-url-routing.feature",
  "specs/features/suites/trace-role-cost-accumulation.feature",
  "specs/features/suites/unified-run-view-layout.feature",
  "specs/features/suites/unified-sidebar-list-items.feature",
  "specs/features/tag-management.feature",
  "specs/features/trace-cli.feature",
  "specs/features/trigger-cli.feature",
  "specs/features/workflow-cli.feature",
  "specs/home/onboarding-progress-ui.feature",
  // Wave 3's specs, every scenario @unimplemented on purpose: each deliverable's
  // specs ship ahead of the code, and the PR that builds each surface binds its
  // file as it lands. Remove each entry with its first binding.

  // PLANNED, NOT YET BUILT (ADR-135). Every scenario is @unimplemented because
  // the dispatch-and-read write path does not exist yet — tagging them now
  // would report bindings that are not there. Each scenario names the tag it
  // becomes; the implementation swaps them and DELETES THIS ENTRY. If this
  // line is still here when the change is called done, the change is not done.
  "specs/identity/one-decision-per-write.feature",
  "specs/identity/org-admin-identity-surface.feature",
  "specs/langy/langy-agent-service-conventions.feature",
  "specs/langy/langy-baseline.feature",
  "specs/langy/langy-command-bar-activation.feature",
  "specs/langy/langy-context-awareness.feature",
  "specs/langy/langy-empty-state-suggestions.feature",
  "specs/langy/langy-panel-fold-motion.feature",
  "specs/langy/langy-selfhost-install.feature",
  "specs/langy/langy-shutdown-handoff.feature",
  "specs/langy/langy-workbench-sidebar.feature",
  "specs/langy/langy-worker-isolation.feature",
  // Team Langy (ADR-232, ADR-233, insight ADR-006): team-feed.feature ships ahead of the code,
  // every scenario @unimplemented. Remove the entry with its first binding.
  "specs/langy/team-feed.feature",
  "specs/licensing/dual-pricing-model.feature",
  "specs/licensing/enforcement-hono-api.feature",
  "specs/licensing/license-lifecycle-e2e.feature",
  "specs/licensing/license-status-ui.feature",
  "specs/licensing/usage-page-navigation.feature",
  "specs/mcp-server/analytics-tool.feature",
  "specs/mcp-server/api-key-tools.feature",
  "specs/mcp-server/experiment-results-tool.feature",
  "specs/mcp-server/project-api-key-tools.feature",
  "specs/mcp-server/project-tools.feature",
  "specs/mcp-server/scenario-tool-formatters.feature",
  "specs/model-config/anthropic-empty-content.feature",
  "specs/model-config/litellm-reasoning-params.feature",
  "specs/model-config/model-parameter-display.feature",
  "specs/model-config/unified-reasoning-ui.feature",
  "specs/model-providers/custom-model-max-tokens.feature",
  "specs/model-providers/default-provider.feature",
  "specs/monitors/evaluation-trigger-skips-derived-and-stale-traces.feature",
  "specs/monitors/guardrails-api-compatibility.feature",
  "specs/monitors/monitor-execution-backend.feature",
  "specs/monitors/monitor-trace-mappings.feature",
  "specs/monitors/new-evaluation-menu.feature",
  "specs/monitors/replicate-monitor-to-project.feature",
  "specs/monitors/workflow-evaluator-checktype.feature",
  "specs/monitors/workflow-evaluator-mappings.feature",
  "specs/nlp-go/dataset-block.feature",
  "specs/nlp-go/proxy.feature",
  "specs/nlp-go/python-removal.feature",
  "specs/nlp-go/remove-execute-evaluation.feature",
  "specs/nlp-go/tracing-parity.feature",
  "specs/npx-installer/01-bootstrap.feature",
  "specs/npx-installer/02-predeps.feature",
  "specs/npx-installer/04-validation.feature",
  "specs/npx-installer/05-publish.feature",
  "specs/npx-installer/06-langy.feature",
  "specs/observability/browser-rum-trace-correlation.feature",
  "specs/ops/dashboard-latency.feature",
  "specs/ops/dejaview-impersonation-access.feature",
  "specs/ops/local-observability-stack.feature",
  "specs/ops/production-bundle-integrity.feature",
  "specs/otlp/canonical-log-ingestion.feature",
  "specs/projects/project-list-refresh.feature",
  "specs/prompts/custom-prompt-tags.feature",
  "specs/prompts/liquid-template-support.feature",
  "specs/prompts/open-existing-prompt-from-trace.feature",
  "specs/prompts/open-trace-in-playground.feature",
  "specs/prompts/prompt-selection-drawer.feature",
  "specs/prompts/structured-outputs-streaming.feature",
  "specs/prompts/unified-defaults.feature",
  "specs/python-sdk/async-experiment-parallelism.feature",
  "specs/python-sdk/experiment-print-summary.feature",
  "specs/scenarios/ai-create-modal.feature",
  "specs/scenarios/internal-scenario-namespace.feature",
  "specs/scenarios/internal-set-namespace.feature",
  "specs/scenarios/provider-setup-link-from-warnings.feature",
  "specs/scenarios/scenario-bulk-actions.feature",
  "specs/scenarios/scenario-deferred-persistence.feature",
  "specs/scenarios/scenario-deletion.feature",
  "specs/scenarios/scenario-drawer-close-on-save.feature",
  "specs/scenarios/scenario-editor-new-agent-flow.feature",
  "specs/scenarios/scenario-library.feature",
  // Helm chart behaviour, verified by charts/langwatch/tests/e2e-overlays.sh.
  // The checker now scans that directory (DEFAULT_SHELL_TEST_ROOTS), so these
  // are bindable: annotate the suite's test functions with `# @scenario` and
  // drop the file from this list. Until someone does, the scenarios are all
  // @e2e @unimplemented and the file yields nothing to enforce.
  "specs/security/helm-strict-admission.feature",
  "specs/security/ingress-internal-path-block.feature",
  "specs/security/org-level-tenancy-enforcement.feature",
  "specs/security/tenant-aware-egress-isolation.feature",
  "specs/server/metrics-collection.feature",
  "specs/settings/decompose-model-provider-form-hook.feature",
  "specs/settings/settings-table-responsiveness.feature",
  // The voice epic's two contract journeys (#7978). Both describe the whole
  // user journey end to end and neither is built yet, so both scenarios are
  // @unimplemented and the files are inert by design. They leave this list
  // when the journeys have e2e tests bound to them.
  "specs/simulation-testing/voice-agents/testing-elevenlabs-convai.feature",
  "specs/simulation-testing/voice-agents/testing-phone-agents.feature",
  "specs/setup/docker-dev-worktree-isolation.feature",
  "specs/setup/simplified-setup.feature",
  "specs/skills/agent-insight-skills.feature",
  "specs/skills/docs-skills-directory.feature",
  "specs/skills/onboarding-skills-architecture.feature",
  "specs/skills/platform-integration.feature",
  "specs/skills/prompt-compiler.feature",
  "specs/studio/nlpgo-true-root-span-without-traceparent.feature",
  "specs/suites/simulations-performance.feature",
  "specs/trace-drawer/attribute-table.feature",
  "specs/trace-drawer/eval-chips-in-header.feature",
  "specs/trace-drawer/playground-affordance.feature",
  "specs/traces-v2/accessibility.feature",
  "specs/traces-v2/attribute-value-readability.feature",
  "specs/traces-v2/column-configuration.feature",
  "specs/traces-v2/conditional-formatting.feature",
  "specs/traces-v2/conversation-context-turn-counts.feature",
  "specs/traces-v2/conversation-message-expand.feature",
  "specs/traces-v2/editable-trace-name-alignment.feature",
  "specs/traces-v2/facet-perspectives.feature",
  "modules/trace/specs/flame-graph.feature",
  "specs/traces-v2/io-pretty-markdown.feature",
  "specs/traces-v2/lens-preset-groups.feature",
  "specs/traces-v2/light-mode-contrast.feature",
  "specs/traces-v2/live-tail.feature",
  "specs/traces-v2/metadata-facet.feature",
  "specs/traces-v2/model-chip-interactive-card.feature",
  "specs/traces-v2/multiplayer-presence.feature",
  "specs/traces-v2/prompt-facets.feature",
  "specs/traces-v2/prompt-integration.feature",
  "specs/traces-v2/skill-invocation-highlight.feature",
  "specs/traces-v2/span-list.feature",
  "specs/traces-v2/span-reference-jump-to-trace.feature",
  "specs/traces-v2/span-view.feature",
  "specs/traces-v2/tour-visibility-and-persistence.feature",
  "specs/traces-v2/trace-drawer-panes.feature",
  "specs/traces-v2/trace-header-full-content-resolution.feature",
  "specs/traces-v2/trace-peek.feature",
  "specs/traces-v2/trace-view.feature",
  "specs/traces-v2/view-analytics.feature",
  "specs/traces-v2/view-system.feature",
  "specs/traces-v2/visualizations.feature",
  "specs/traces/evaluation-history-grouping.feature",
  "specs/traces/openinference-token-ingest.feature",
  "specs/traces/pagination-controls.feature",
  "specs/traces/rag-contexts-read-deserialization.feature",
  "specs/traces/rest-collector-span-dedup.feature",
  "specs/traces/span-attribute-unicode-sanitisation.feature",
  "specs/traces/trace-export.feature",
  "specs/traces/trace-io-extraction.feature",
  "modules/trace/specs/vertex-adk-canonicalisation.feature",
  "specs/triggers/event-sourced-graph-triggers.feature",
  "specs/typescript-sdk/cli-docs.feature",
  "specs/typescript-sdk/cli-projects-api-keys.feature",
  "specs/typescript-sdk/prompt-tags.feature",
  "specs/variables-ui/prompt-editor-drawer-mappings.feature",
  "specs/workflows/studio-drawer-migration.feature",
  "specs/workflows/studio-evaluator-node-drawer.feature",
  "specs/workflows/studio-evaluator-sidebar.feature",
  "specs/workflows/studio-llm-node-drawer.feature",
  "specs/workflows/studio-local-state.feature",
  "specs/workflows/studio-usage-limits.feature",
];

/** Feature files with mixed tagged/untagged scenarios (legacy tolerance; new files fail) */
const LEGACY_PARTIAL: string[] = [
  // Reason: left LEGACY_INERT when the list gained the Updated column and the
  // organization scope, and the organization write scenarios were bound. The
  // older list and set scenarios stay untagged.
  "specs/features/model-provider-cli.feature",
  // Reason: left LEGACY_INERT when the not-found scenarios were bound: a tool
  // that cannot start exits 127 with a docs link and no setup written. The
  // login, env and routing scenarios stay untagged.
  "specs/ai-governance/cli-wrappers/wrap-login-routing.feature",
  // Reason: left LEGACY_INERT when evaluator get gained name resolution; its
  // scenarios are enforced. The other CLI scenarios stay untagged.
  "specs/evaluators/evaluator-cli.feature",
  // Reason: left LEGACY_INERT when monitor get gained name resolution; its
  // scenarios are enforced. The other CLI scenarios stay untagged.
  "specs/features/monitor-cli.feature",
  // Reason: left LEGACY_INERT when the launcher's place beside an open drawer
  // was bound (#8588). The peek scenarios are still planned and stay untagged.
  "specs/langy/langy-peek-dock.feature",
  // Reason: left LEGACY_INERT when the grouping relabel scenario was bound.
  // The other grouping scenarios describe the engine and stay untagged.
  "specs/traces-v2/grouping-engine.feature",
  // Reason: left LEGACY_INERT when sub-cent costs stopped reading as zero;
  // the "Cost formatting" rule is enforced. The pills, duration, token and
  // span tab rules are described here and stay untagged.
  "specs/traces-v2/metrics.feature",
  // Reason: left LEGACY_INERT when the blank-key refusal and the worker age
  // cap were bound to Go tests. The older mint and revoke scenarios describe
  // control-plane behaviour and stay untagged.
  "specs/langy/langy-session-key-lifecycle.feature",
  // Reason: left LEGACY_INERT when the CLI gained the traces.count alias
  // and the unknown-metric refusal, which its three new scenarios enforce.
  // The six older scenarios describe the query presets and stay untagged.
  "specs/features/analytics-cli.feature",
  // Reason: left LEGACY_INERT when deep links started carrying the partition
  // hint; the "Deep links carry the partition hint" rule is enforced. The
  // rest of the drawer shell is described here and tested elsewhere, untagged.
  "specs/traces-v2/trace-drawer-shell.feature",
  "sdks/typescript/specs/cli/daemon.feature",
  // Reason: the gateway half of this file is still unwritten and stays
  // @unimplemented. It left LEGACY_INERT because the trail now enforces one
  // real scenario - that a signed-in caller cannot fill it with refusals -
  // and a file enforcing something is no longer inert.
  "specs/audit-log/audit-log.feature",
  // Reason: arrived from main already partially tagged (#7778 self-mapped
  // Azure deployments on the dispatch path). Its six untagged scenarios
  // describe gateway endpoint derivation, which this branch does not own.
  "specs/ai-gateway/azure-endpoint-from-api-base.feature",
  "specs/ai-gateway/budgets.feature",
  "specs/ai-gateway/cli-token-revoke-on-deactivation.feature",
  "specs/ai-gateway/custom-provider-base-url.feature",
  "specs/ai-gateway/gateway-service.feature",
  "specs/ai-gateway/governance/admin-routing-policies.feature",
  "specs/ai-gateway/governance/admin-trace-access.feature",
  // Reason: W-11 tagged and bound the webhook_endpoint destination scenarios
  // and retired its LEGACY_INERT entry. The fifteen untagged scenarios
  // describe the existing rule surface and were not audited by that lane.
  "specs/ai-gateway/governance/anomaly-rules.feature",
  "specs/ai-gateway/governance/budget-exceeded.feature",
  "specs/ai-gateway/governance/cli-login.feature",
  "specs/ai-gateway/governance/departments.feature",
  "specs/ai-gateway/governance/ingest-api-key-lifecycle.feature",
  "specs/ai-gateway/governance/ingestion-sources.feature",
  "specs/ai-gateway/governance/ingestion-templates-catalog.feature",
  "specs/ai-gateway/governance/my-usage-dashboard.feature",
  // Reason: #7960 tagged and bound the four scenarios the devices tab now
  // answers, and retired its LEGACY_INERT entry. The eight untagged ones
  // describe the org-wide max-session-duration policy and the admin sessions
  // widget, neither of which is built, and the bulk revoke of every
  // credential class at once, which is.
  "specs/ai-gateway/governance/sessions-and-devices.feature",
  // Reason: #8041 tagged and bound two scenarios (opaque id placement on
  // export, and the drop of an opaque email beside a user id) and retired
  // its LEGACY_INERT entry. The eleven untagged scenarios describe the wider
  // SIEM export surface and were not audited by that issue.
  "specs/ai-gateway/governance/siem-export.feature",
  "specs/ai-gateway/governance/ui-contract.feature",
  "specs/ai-gateway/model-provider-scoping.feature",
  "specs/ai-gateway/openai-param-compat.feature",
  "specs/ai-gateway/payload-capture.feature",
  "specs/ai-gateway/policy-rules.feature",
  "specs/ai-gateway/span-shape.feature",
  "specs/ai-gateway/virtual-keys.feature",
  "specs/ai-governance/cli-onboarding/login-unified.feature",
  "specs/ai-governance/cli-wrappers/cli-mints-ingest-key.feature",
  "specs/ai-governance/cli-wrappers/latest-login-wins.feature",
  // Reason: #7960 tagged and bound the scenario for logout retiring the
  // ingest keys its session minted, and retired the file's LEGACY_INERT
  // entry. The twenty-one untagged ones describe the rest of what logout
  // unwires locally, settings.json, the plugin, the codex blocks and the
  // shell rc, which that change did not touch.
  "specs/ai-governance/cli-wrappers/logout.feature",
  "specs/ai-governance/cli-wrappers/shell-rc-persistence.feature",
  "specs/ai-governance/personal-portal/admin-catalog-editor.feature",
  "specs/ai-governance/personal-portal/tool-catalog-rbac.feature",
  "specs/ai-governance/puller-framework/s3-polling.feature",
  "specs/analytics/dashboard-rest-api.feature",
  "specs/analytics/event-sourced-analytics-materialization.feature",
  "specs/automations/authoring-drawer.feature",
  "specs/automations/process-manager-dispatch.feature",
  "specs/ci/path-filters.feature",
  // Reason: reached this branch from main already partially tagged, and its
  // eight untagged scenarios describe the CI comment bot, which this branch
  // does not own. Tagging them @unimplemented would claim the behaviour is
  // unbuilt when it ships today; the honest statement is that it is untagged
  // and unmeasured. For the CI owners to bind or park.
  "specs/ci/pr-token-usage.feature",
  "specs/clickhouse/windowed-read-fallback.feature",
  "specs/coding-agent/cache-write-ttl-pricing.feature",
  "specs/coding-agent/terminal-view.feature",
  // Reason: left LEGACY_INERT before this branch's scenario binding. Its own
  // four are now tagged and bound; six predate it and describe retention
  // stamping it doesn't own — two need pipeline assertions, one needs a
  // ClickHouse MATERIALIZED-column test, one is an absence invariant, and the
  // trace-pipeline pair is proven only for event_log. Each needs a test, not a tag.
  "specs/data-retention/ingestion-stamping.feature",
  // Left LEGACY_INERT once this branch tagged the three event-log-category
  // scenarios (selection, rate limiting, parallel mutations) to
  // `retroactiveUpdate.unit.test.ts`. The seven untagged predate this
  // branch: the UI/progress-card side (dialog, progress, kill-mutation) and
  // the immediate-vs-retroactive stamping contract, which this branch does not own.
  "specs/data-retention/retroactive-update.feature",
  "specs/datasets/add-to-dataset-span-mapping.feature",
  "specs/dependencies/zod-first-schema-source-of-truth.feature",
  "packages/group-queue/specs/payload-cost.feature",
  "packages/group-queue/specs/payload-store-content-addressed.feature",
  "packages/group-queue/specs/poison-group-park-guard.feature",
  "packages/eventing/specs/projection-replay.feature",
  "packages/group-queue/specs/work-conserving-fair-dispatch.feature",
  "specs/experiments-v3/mapping-auto-inference.feature",
  "specs/experiments-v3/mapping-validation.feature",
  "specs/experiments/comparison.feature",
  "specs/features/dataset-cli.feature",
  "specs/features/scenario-cli.feature",
  "specs/features/simulation-runs-cli.feature",
  "specs/langevals-staging/staged-payload.feature",
  // Reason: arrived from main already partially tagged (#7879). Its seven
  // untagged scenarios describe langy card taxonomy, not owned here.
  "specs/langy/langy-card-taxonomy.feature",
  "specs/langy/langy-choice-questions.feature",
  "specs/langy/langy-composer-feedback-and-cards.feature",
  // Reason: arrived from main already partially tagged (#7879). Its ten
  // untagged scenarios describe langy conversation titling, not owned here.
  "specs/langy/langy-conversation-title.feature",
  "specs/langy/langy-deploy-hardening.feature",
  "specs/langy/langy-derived-cards.feature",
  "specs/langy/langy-dogfood-scenarios.feature",
  "specs/langy/langy-panel-layout.feature",
  "specs/langy/langy-projection-independent-reactions.feature",
  "specs/langy/langy-prompt-optimization-entrypoints.feature",
  "specs/langy/langy-session-key.feature",
  "specs/licensing/oss-experimentation-uncapped.feature",
  "specs/model-providers/codex-account-provider.feature",
  "specs/model-providers/credential-validation.feature",
  "specs/model-providers/onboarding-flow.feature",
  "specs/model-providers/provider-configuration.feature",
  "specs/model-providers/provider-deletion.feature",
  // Reason: left LEGACY_INERT when the providers table's page width was bound
  // (langwatch/tasks#963). The @visual and @unimplemented scenarios stay as they were.
  "specs/model-providers/provider-list.feature",
  "specs/model-providers/scope-and-multi-instance.feature",
  "specs/monitors/online-evaluator-loop-prevention.feature",
  "specs/navigation/shared-section-navigation-layout.feature",
  // Reason: left LEGACY_INERT when npx ran api and worker as one apps/backend
  // process and nlpgo with the ai-gateway as one Go process (Alex, 2026-10-10);
  // those four scenarios are enforced. The older orchestration ones stay untagged.
  "specs/npx-installer/03-services.feature",
  "specs/npx-installer/07-lean-install.feature",
  // Reason: arrived partially tagged when #7932 added three @unit metric
  // scenarios and retired its LEGACY_INERT entry. The eight untagged ones
  // describe alert rules, their delivery and dashboards, which ADR-054 keeps
  // in a separate infrastructure repository, so their status cannot be
  // established here. Per-scenario audit tracked by #8024.
  "specs/observability/process-substrate-alerting.feature",
  "specs/ops/internal-feature-flags.feature",
  "specs/optimization-studio/component-execution.feature",
  "specs/otlp/canonical-metric-ingestion.feature",
  "specs/prompts/editing-modes.feature",
  "specs/prompts/locked-input-variable.feature",
  "specs/queue-pausing/queue-pausing.feature",
  "specs/rbac/scoped-role-bindings.feature",
  // Reason: arrived from main already partially tagged (#3698 structured
  // error surfacing for the serialized code-agent adapter). Its one
  // untagged scenario belongs to the scenarios tree, not owned here.
  "specs/scenarios/scenario-infra-error-surfacing.feature",
  // Reason: same as specs/ci/pr-token-usage.feature — arrived from main
  // already partially tagged. Its two untagged scenarios describe the skill
  // testing harness, which this branch does not own.
  "specs/skills/skills-testing.feature",
  "specs/suites/suite-model-selection.feature",
  "modules/topic/specs/event-sourced-scheduling.feature",
  // Reason: the first-trace poll scenario is the one the Trace Explorer
  // binds; the other scenarios describe the onboarding journey, which no
  // test on this branch is tagged against.
  "specs/traces-v2/onboarding-empty-state.feature",
  "specs/traces-v2/annotations.feature",
  "specs/traces-v2/bulk-actions.feature",
  "specs/traces-v2/code-block-language-fallback.feature",
  "specs/traces-v2/conversation-turn-ledger.feature",
  "specs/traces-v2/data-layer.feature",
  "specs/traces-v2/evaluations.feature",
  "specs/traces-v2/evaluator-filter-label.feature",
  "specs/traces-v2/filter-bar-interactions.feature",
  "specs/traces-v2/message-translation.feature",
  "specs/traces-v2/numeric-facet-modes.feature",
  "specs/traces-v2/search.feature",
  "specs/traces/saved-views.feature",
];

const TEST_FILE_RE = /\.(?:test|spec)\.(?:tsx?|mjs)$/;
const BATS_FILE_RE = /\.bats$/;
const SHELL_TEST_FILE_RE = /\.sh$/;
const GO_TEST_FILE_RE = /_test\.go$/;
const PYTHON_TEST_FILE_RE = /^test_.+\.py$/;
const FEATURE_FILE_RE = /\.feature$/;
const SKIP_DIR = new Set(["node_modules", ".next", "dist", "build"]);

const BOUND_TAGS = new Set(["@unit", "@integration", "@e2e", "@regression"]);

/**
 * Scenarios tagged `@unimplemented` have no expected test and are filtered
 * out of bound/unbound counting — they represent tracked gaps, not binding
 * failures. See dev/docs/TESTING_PHILOSOPHY.md.
 */
const UNIMPLEMENTED_TAG = "@unimplemented";

interface Scenario {
  title: string;
  tags: string[];
  line: number;
}

interface BindingRef {
  file: string;
  line: number;
}

interface AnnotatedScenario extends Scenario {
  bindings: BindingRef[];
}

interface Report {
  feature: string;
  scenarios: AnnotatedScenario[];
  unbound: Scenario[];
  /** Every scenario the file declares, tagged or not. */
  totalScenarios: number;
  /** Of those, how many are explicitly parked as `@unimplemented`. */
  unimplementedScenarios: number;
  /**
   * Neither a lane tag nor `@unimplemented` — unmeasured and invisible to
   * the bound count. A file with these next to enforced scenarios reads
   * `N/N bound` while saying nothing about them; see `isPartiallyTagged`.
   */
  untaggedScenarios: number;
}

/** A feature file that declares scenarios but no ENFORCED ones. */
interface InertReport {
  feature: string;
  totalScenarios: number;
  /** Of those, how many are explicitly parked as `@unimplemented`. */
  unimplemented: number;
}

/** A feature file that enforces some scenarios while others carry no tag. */
interface PartialReport {
  feature: string;
  totalScenarios: number;
  enforced: number;
  untagged: number;
}

interface LegacyReport {
  feature: string;
  bound: number;
  unbound: number;
  total: number;
  unboundTitles: string[];
}

interface UnknownAnnotation {
  title: string;
  ref: BindingRef;
}

export interface CollectedBinding {
  title: string;
  ref: BindingRef;
}

const GHERKIN_BODY_PREFIXES = ["Given", "When", "Then", "And", "But", "|"] as const;

function parseFeature(absPath: string): Scenario[] {
  const raw = readFileSync(absPath, "utf8");
  const lines = raw.split("\n");
  const scenarios: Scenario[] = [];
  // Tags preceding the `Feature:` line apply to every scenario in the file
  // per Gherkin semantics (feature-level tagging).
  let featureTags: string[] = [];
  let featureSeen = false;
  let pendingTags: string[] = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    const trimmed = line.trim();

    if (trimmed.startsWith("#") || trimmed === "") continue;

    if (trimmed.startsWith("@")) {
      const lineTags = trimmed.split(/\s+/).filter((t) => t.startsWith("@"));
      pendingTags = pendingTags.concat(lineTags);
      continue;
    }

    if (!featureSeen && trimmed.startsWith("Feature:")) {
      featureTags = pendingTags;
      pendingTags = [];
      featureSeen = true;
      continue;
    }

    const scenarioMatch = trimmed.match(/^Scenario(?:\s+Outline)?:\s*(.+)$/);

    if (scenarioMatch) {
      scenarios.push({
        title: scenarioMatch[1]!.trim(),
        tags: [...featureTags, ...pendingTags],
        line: i + 1,
      });

      pendingTags = [];
      continue;
    }

    // A step or table row keeps the pending tags; anything else drops them.
    if (!GHERKIN_BODY_PREFIXES.some((prefix) => trimmed.startsWith(prefix))) pendingTags = [];
  }

  return scenarios;
}

function walkFiles(root: string, predicate: (name: string) => boolean): string[] {
  const out: string[] = [];
  let entries: string[];

  try {
    entries = readdirSync(root);
  } catch {
    return out;
  }

  for (const entry of entries) {
    if (SKIP_DIR.has(entry)) continue;

    if (entry.startsWith(".")) continue;

    const full = join(root, entry);
    let s;

    try {
      s = statSync(full);
    } catch {
      continue;
    }

    if (s.isDirectory()) {
      out.push(...walkFiles(full, predicate));
    } else if (predicate(entry)) {
      out.push(full);
    }
  }

  return out;
}

/**
 * A configured root that is missing is a CONFIGURATION failure, not an empty tree. Skipping it
 * silently is how a renamed or moved spec directory reports every scenario in it as bound: the
 * files simply stop being discovered, and the check goes green having measured nothing.
 */
export function discoverFeatureFiles(roots: readonly string[] = SPECS_ROOTS): string[] {
  const files = roots.flatMap((root) => {
    if (!existsSync(root)) {
      throw new Error(
        `Configured specs root does not exist: ${root}. ` +
          `Fix SPECS_ROOTS in scripts/check-feature-parity.ts, or restore the tree — ` +
          `a missing root would silently report every scenario under it as bound.`,
      );
    }

    const rootStat = statSync(root);

    if (!rootStat.isDirectory()) {
      throw new Error(
        `Configured specs root is not a directory: ${root}. ` +
          `Fix SPECS_ROOTS in scripts/check-feature-parity.ts.`,
      );
    }

    return walkFiles(root, (n) => FEATURE_FILE_RE.test(n));
  });

  return files.map((f) => relative(REPO_ROOT, f)).toSorted();
}

// Non-backtracking: find `@scenario <title>` tokens, then verify proximity
// to an `it(` / `test(` call with a linear forward scan (see
// `isFollowedByTestCall`). Doing it all in the regex invites ReDoS.
//
// The token has to open its comment, or, when it opens no comment of its own,
// be inside one already: `markerlessBindingSpans` below decides that case. The
// unquoted alternative accepts a bare title; without anchor, any sentence containing the
// word binds to whatever follows it. The prefix allows markers actually used in repo.
//
// Each marker there is a fixed two characters or one, never `/*+`. A variable
// repeat inside the alternation makes `/**` splittable both as one `/*+` and
// as `/*` then `*`, which gives a line of `/**/**/...` exponentially many
// parses: measured at 6.8s for thirty repetitions, against every source file
// in the repo on every run. Spelled this way each marker is consumed exactly
// once, so there is nothing to backtrack over, and the accepted set is the
// same because `/**` is just `/*` followed by one more iteration.
const ANNOTATION_RE =
  /^[ \t]*(?:(?:\/\/|\/\*|\*|#)[ \t]*)*@scenario[ \t]+(?:"([^"\n]+)"|'([^'\n]+)'|([^\n*]+?))[ \t]*(?:\*\/|$)/gm;

/**
 * The spans of `src` that a MARKER-LESS annotation is allowed to live in: block comments, and
 * the triple-quoted strings Python writes its docstrings as. WHY THIS EXISTS.
 */
/** The offset just past `close` after `from`, or the end of `src`. */
function spanEnd(src: string, from: number, close: string): number {
  const at = src.indexOf(close, from);

  return at === -1 ? src.length : at + close.length;
}

/** The end of the block comment opening at `i`, or null if none opens there. */
function blockCommentAt(src: string, i: number): number | null {
  return src[i] === "/" && src[i + 1] === "*" ? spanEnd(src, i + 2, "*/") : null;
}

/** The end of the triple-quoted string opening at `i`, or null if none does. */
function tripleQuoteAt(src: string, i: number): number | null {
  const ch = src[i];
  if (ch !== '"' && ch !== "'") return null;

  const quote = ch.repeat(3);

  return src.startsWith(quote, i) ? spanEnd(src, i + 3, quote) : null;
}

function markerlessBindingSpans(src: string): { start: number; end: number }[] {
  const spans: { start: number; end: number }[] = [];

  for (let i = 0; i < src.length;) {
    const end = blockCommentAt(src, i) ?? tripleQuoteAt(src, i);

    if (end === null) {
      i++;
      continue;
    }

    spans.push({ start: i, end });
    i = end;
  }

  return spans;
}

/** Whether the annotation opened its own comment, which needs no further proof. */
const MARKED_ANNOTATION = /^[ \t]*(?:\/\/|\/\*|\*|#)/;

/**
 * Every `@scenario` annotation in `src`, with the offset just past each match so
 * callers can run their own proximity check.
 *
 * Exported because this is where the "the token has to open its comment" rule
 * lives, and that rule is easy to get wrong in both directions: too loose and
 * prose binds, too tight and the hash-comment form used by Python tests stops
 * binding. Three collectors shared this loop verbatim before; they now share it
 * for real, so the rule cannot drift between languages.
 */
export function findScenarioAnnotations(
  src: string,
): { title: string; index: number; end: number }[] {
  const found: { title: string; index: number; end: number }[] = [];
  let spans: { start: number; end: number }[] | null = null;

  ANNOTATION_RE.lastIndex = 0;

  for (let m = ANNOTATION_RE.exec(src); m !== null; m = ANNOTATION_RE.exec(src)) {
    const title = (m[1] ?? m[2] ?? m[3] ?? "").trim();
    if (!title) continue;

    if (!MARKED_ANNOTATION.test(m[0])) {
      // Computed on first need: most files have no marker-less annotation at
      // all, and this walks the whole source.
      spans ??= markerlessBindingSpans(src);
      // The match starts at the line's indentation, so the token's own offset
      // is what has to be inside the span.
      const at = m.index + m[0].indexOf("@scenario");
      if (!spans.some((span) => at >= span.start && at < span.end)) continue;
    }

    found.push({ title, index: m.index, end: m.index + m[0].length });
  }

  return found;
}

/**
 * The index past the comment text at `at`: a fresh comment, or the rest of a
 * JSDoc block the annotation sat inside (` *` lines and the ` *\/` closer).
 * `at` itself when no comment is there, -1 when one never ends.
 */
function pastTsComment({ src, at }: { src: string; at: number }): number {
  const ch = src[at];
  const next = src[at + 1];
  if (ch === "*" && next === "/") return at + 2;
  if (ch === "*" || (ch === "/" && next === "/")) {
    const nl = src.indexOf("\n", at);
    return nl === -1 ? -1 : nl + 1;
  }
  if (ch === "/" && next === "*") {
    const close = src.indexOf("*/", at + 2);
    return close === -1 ? -1 : close + 2;
  }
  return at;
}

/**
 * Whether a test call follows `start` — the proximity half of a binding. Oxlint's `RuleTester`
 * (`tests/*.test.mjs`) registers its cases through `tester.run(name, rule, { valid, invalid
 * })`, with `RuleTester.it = it` underneath, so that call is the test call for a fixture suite.
 */
export function isFollowedByTestCall(src: string, start: number): boolean {
  const len = src.length;
  let i = start;

  while (i < len) {
    const ch = src[i];

    if (SOURCE_WHITESPACE.has(ch ?? "")) {
      i++;
      continue;
    }

    const next = pastTsComment({ src, at: i });
    if (next === -1) return false;
    if (next !== i) {
      i = next;
      continue;
    }

    const rest = src.slice(i);
    // Vitest's typed table form is still a test call: `it.each<T>([...])`. Keep the type argument
    // narrow and line-local so proximity remains a lexical check rather than attempting to parse
    // arbitrary TypeScript. `void it(...)` is the same call, and is how every `node --test` suite
    // writes it; without the prefix all 34 `.github/scripts` scenarios bound nothing while reading
    // as bound.

    const m = rest.match(
      /^(?:(?:void|await)\s+)?(?:it|test|tester\.run)(?:\.[a-zA-Z]+)?(?:<[^>\n]+>)?\s*\(/,
    );

    return m !== null;
  }

  return false;
}

function collectAllBindings(testRoots: string[]): CollectedBinding[] {
  const bindings: CollectedBinding[] = [];
  const files: string[] = [];

  for (const r of testRoots) {
    files.push(...walkFiles(resolve(REPO_ROOT, r), (n) => TEST_FILE_RE.test(n)));
  }

  for (const file of files) {
    const src = readFileSync(file, "utf8");

    for (const a of findScenarioAnnotations(src)) {
      if (!isFollowedByTestCall(src, a.end)) continue;

      const line = src.slice(0, a.index).split("\n").length;

      bindings.push({
        title: a.title,
        ref: { file: relative(REPO_ROOT, file), line },
      });
    }
  }

  return bindings;
}

/**
 * Bats binding form (line-oriented, comment-prefixed):
 *
 *   # @scenario "all-local overrides only DATABASE_URL, REDIS_URL, CLICKHOUSE_URL"
 *   @test "all-local rewrites DATABASE_URL, REDIS_URL, CLICKHOUSE_URL only" {
 *     ...
 *   }
 *
 * Title may be wrapped in `"..."` or `'...'`. The next non-blank,
 * non-comment line must begin with `@test ` (case-insensitive on `@test`
 * to mirror bats' own tolerance). Bare-word titles aren't supported here
 * because bash line-comments make it ambiguous where the title ends.
 */
// CRLF tolerance: `\r` is included in the trailing-whitespace class so files
// committed with Windows line endings still match. The capture groups also
// exclude `\r` so the title doesn't pick up a trailing CR.
const BATS_ANNOTATION_RE = /^[ \t]*#[ \t]*@scenario[ \t]+(?:"([^"\r\n]+)"|'([^'\r\n]+)')[ \t\r]*$/;

function isNextLineBatsTest(lines: string[], startLineIdx: number): boolean {
  for (let i = startLineIdx; i < lines.length; i++) {
    const line = lines[i] ?? "";
    const trimmed = line.trim();
    if (trimmed === "") continue;

    if (trimmed.startsWith("#")) continue;

    return /^@test\b/.test(trimmed);
  }

  return false;
}

/**
 * Shell binding form. Mirrors the bats rule, with a shell function standing in
 * for `@test`, so an annotation still has to introduce the thing that runs —
 * the next line that is neither blank nor a comment must be the function:
 *
 *   # @scenario "A fractional allowance rounds up to a whole worker"
 *   test_fractional_allowance_rounds_up() {
 *
 * The `test_` prefix is required: it keeps a stray annotation above a helper
 * from counting as a binding.
 */
function isNextLineShellTest(lines: string[], startLineIdx: number): boolean {
  for (let i = startLineIdx; i < lines.length; i++) {
    const line = lines[i] ?? "";
    const trimmed = line.trim();
    if (trimmed === "") continue;

    if (trimmed.startsWith("#")) continue;

    return /^test_[A-Za-z0-9_]*[ \t]*\([ \t]*\)[ \t]*\{/.test(trimmed);
  }

  return false;
}

/**
 * Go binding form (block-comment, matches the TS form byte-for-byte):
 *
 *   /\*\* @scenario "PromptApiService.get sibling carries the combined handle:version id" *\/
 *   func TestPromptSpansExecuteComponent_GetSiblingCarriesCombinedId(t *testing.T) {
 *     t.Skip(promptSpansPendingMsg)
 *   }
 *
 * Table-driven Go tests bind at SUBTEST granularity, which is where the
 * behaviour actually lives — a top-level `func TestX` that hosts a dozen
 * `t.Run` cases would otherwise force every scenario in the group onto one
 * annotation. So a `t.Run("...", func(t *testing.T) {` line is an equally
 * valid binding site:
 *
 *   // @scenario "Every span of a turn names the model the same way"
 *   t.Run("substitutes the manager-held model id on model-call spans", func(t *testing.T) {
 *
 * Same ANNOTATION_RE that handles TS — only the proximity check differs:
 * we require the next non-blank, non-comment token to be `func Test...` or
 * a `t.Run(...)` subtest declaration.
 */
const GO_TEST_FUNC_RE =
  /^func\s+Test[A-Za-z0-9_]*\s*\(\s*[A-Za-z_][A-Za-z0-9_]*\s+\*testing\.T\s*\)/;

/** Opening of a subtest call: `t.Run(` / `subT.Run(` / … */
const GO_SUBTEST_HEAD_RE = /^[A-Za-z_][A-Za-z0-9_]*\.Run\(/;

/** What makes a `.Run(...)` call a SUBTEST: the `func(t *testing.T) {` closure. */
const GO_SUBTEST_CLOSURE_RE = /^func\s*\(\s*[A-Za-z_][A-Za-z0-9_]*\s+\*testing\.T\s*\)\s*\{/;

/**
 * Longest prefix of a `.Run(` call the scan will read before giving up. The first argument plus
 * its comma is a few dozen characters even when the call is spread over several lines; the cap
 * exists only so a truncated or malformed file cannot turn the scan into a walk to EOF.
 */
const GO_SUBTEST_SCAN_BUDGET = 4096;

/**
 * Advance past Go whitespace and comments, returning the index of the next
 * significant character, or `-1` if `limit` is reached first. Linear: every
 * character is visited at most once, no backtracking.
 */
function skipGoSpaceAndComments(src: string, start: number, limit: number): number {
  let i = start;
  while (i < limit) {
    if (SOURCE_WHITESPACE.has(src[i] ?? "")) {
      i++;
      continue;
    }
    const next = pastGoComment({ src, at: i, limit });
    if (next === i || next === -1) return next;
    i = next;
  }
  return -1;
}

/** Past a Go comment at `at`; `at` when none starts there, -1 when it runs past `limit`. */
function pastGoComment({ src, at, limit }: { src: string; at: number; limit: number }): number {
  if (src[at] !== "/") return at;
  if (src[at + 1] === "*") {
    const close = src.indexOf("*/", at + 2);
    return close === -1 || close + 2 > limit ? -1 : close + 2;
  }
  if (src[at + 1] === "/") {
    const nl = src.indexOf("\n", at);
    return nl === -1 || nl + 1 > limit ? -1 : nl + 1;
  }
  return at;
}

const SOURCE_WHITESPACE: ReadonlySet<string> = new Set([" ", "\t", "\n", "\r"]);

/**
 * The index just past an interpreted string or rune literal starting at
 * `start`, or -1 when it never closes: backslash escapes, never spans a line.
 */
function pastGoQuotedLiteral({
  rest,
  start,
  limit,
}: {
  rest: string;
  start: number;
  limit: number;
}): number {
  const quote = rest[start];
  let i = start + 1;
  while (i < limit) {
    const c = rest[i];
    if (c === "\\") {
      i += 2;
      continue;
    }
    if (c === "\n") return -1;
    i++;
    if (c === quote) return i;
  }
  return -1;
}

/**
 * Is `rest` the start of a `t.Run("name", func(t *testing.T) { … }` subtest declaration?
 */
function isGoSubtestDeclaration(rest: string): boolean {
  const head = rest.match(GO_SUBTEST_HEAD_RE);
  if (!head) return false;

  const headLength = head[0]!.length;
  const limit = Math.min(rest.length, headLength + GO_SUBTEST_SCAN_BUDGET);
  const commaAt = topLevelCommaAt({ rest, start: headLength, limit });
  if (commaAt === -1) return false;

  const closureAt = skipGoSpaceAndComments(rest, commaAt + 1, limit);
  if (closureAt === -1) return false;

  return GO_SUBTEST_CLOSURE_RE.test(rest.slice(closureAt));
}

/**
 * Past a Go string, rune, raw string or comment at `i`: `i` when none starts
 * there, -1 when it is unterminated inside `limit`.
 */
function pastGoOpaque({ rest, i, limit }: { rest: string; i: number; limit: number }): number {
  const ch = rest[i];
  if (ch === '"' || ch === "'") return pastGoQuotedLiteral({ rest, start: i, limit });
  if (ch === "`") {
    // Raw string literal: no escapes, may span lines.
    const close = rest.indexOf("`", i + 1);
    return close === -1 || close >= limit ? -1 : close + 1;
  }
  if (ch === "/" && (rest[i + 1] === "/" || rest[i + 1] === "*")) {
    return skipGoSpaceAndComments(rest, i, limit);
  }
  return i;
}

/** The first comma outside any bracket, or -1 when the call closes first or the budget runs out. */
function topLevelCommaAt({
  rest,
  start,
  limit,
}: {
  rest: string;
  start: number;
  limit: number;
}): number {
  let depth = 0;
  let i = start;
  while (i < limit) {
    const next = pastGoOpaque({ rest, i, limit });
    if (next === -1) return -1;
    if (next !== i) {
      i = next;
      continue;
    }
    const ch = rest[i] ?? "";
    if ("([{".includes(ch)) depth++;
    if (")]}".includes(ch)) {
      // The call closed before any top-level comma: `t.Run(name)` is not a subtest.
      if (depth === 0) return -1;
      depth--;
    }
    if (ch === "," && depth === 0) return i;
    i++;
  }
  return -1;
}

function isFollowedByGoTestFunc(src: string, start: number): boolean {
  const i = skipGoSpaceAndComments(src, start, src.length);
  if (i === -1) return false;

  const rest = src.slice(i);

  return GO_TEST_FUNC_RE.test(rest) || isGoSubtestDeclaration(rest);
}

export function collectGoBindings(testRoots: string[]): CollectedBinding[] {
  const bindings: CollectedBinding[] = [];
  const files: string[] = [];

  for (const r of testRoots) {
    files.push(...walkFiles(resolve(REPO_ROOT, r), (n) => GO_TEST_FILE_RE.test(n)));
  }

  for (const file of files) {
    const src = readFileSync(file, "utf8");

    for (const a of findScenarioAnnotations(src)) {
      if (!isFollowedByGoTestFunc(src, a.end)) continue;

      const line = src.slice(0, a.index).split("\n").length;

      bindings.push({
        title: a.title,
        ref: { file: relative(REPO_ROOT, file), line },
      });
    }
  }

  return bindings;
}

/** The offset just past the `(`-balanced group opening at `open`. */
function pastBalancedParens(src: string, open: number): number {
  const len = src.length;
  let depth = 1;
  let j = open + 1;

  while (j < len && depth > 0) {
    const c = src[j];

    if (c === "(") depth++;
    else if (c === ")") depth--;

    j++;
  }

  return j;
}

/**
 * The offset just past a Python decorator at `at`, including parenthesised
 * multi-line forms like @pytest.mark.parametrize("a,b", [...]).
 */
function pastPythonDecorator(src: string, at: number): number {
  const len = src.length;
  let j = at + 1;
  while (j < len && src[j] !== "\n" && src[j] !== "(") j++;

  if (j < len && src[j] === "(") j = pastBalancedParens(src, j);

  while (j < len && src[j] !== "\n") j++;

  return j + 1;
}

/**
 * Python binding form (block-comment matching the TS form, OR a hash
 * comment matching the Bats form — either is valid):
 *
 *   # @scenario "Boolean values match their numeric and string equivalents"
 *   def test_langeval_exact_match_js_loose_equality_match(...):
 *       ...
 *
 * The block-comment ANNOTATION_RE picks up `# @scenario <title>` because
 * the regex isn't comment-syntax aware — it matches the token wherever
 * it appears. Proximity check then requires the next non-blank,
 * non-comment line to begin with `def test_`.
 */
function isFollowedByPythonTestFunc(src: string, start: number): boolean {
  const len = src.length;
  let i = start;

  while (i < len) {
    const ch = src[i];

    if (SOURCE_WHITESPACE.has(ch ?? "")) {
      i++;
      continue;
    }

    if (ch === "#") {
      const nl = src.indexOf("\n", i);
      if (nl === -1) return false;

      i = nl + 1;
      continue;
    }

    if (ch === "@") {
      i = pastPythonDecorator(src, i);
      continue;
    }

    const rest = src.slice(i);

    return /^(?:async\s+)?def\s+test_[A-Za-z0-9_]*\s*\(/.test(rest);
  }

  return false;
}

const PYTHON_HASH_ANNOTATION_RE =
  /^[ \t]*#[ \t]*@scenario[ \t]+(?:"([^"\r\n]+)"|'([^'\r\n]+)')[ \t\r]*$/;

/** The `# @scenario "..."` bindings in one Python file (mirrors Bats). */
function pythonHashBindings({ file, src }: { file: string; src: string }): CollectedBinding[] {
  const bindings: CollectedBinding[] = [];
  const lines = src.split("\n");

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    const hm = line.match(PYTHON_HASH_ANNOTATION_RE);
    if (!hm) continue;

    const title = (hm[1] ?? hm[2] ?? "").trim();
    if (!title) continue;

    // Use the same proximity check as the block form. Walk from the
    // start of the next line.
    const lineStartOffset = lines.slice(0, i + 1).reduce((acc, l) => acc + l.length + 1, 0);
    if (!isFollowedByPythonTestFunc(src, lineStartOffset)) continue;

    bindings.push({
      title,
      ref: { file: relative(REPO_ROOT, file), line: i + 1 },
    });
  }
  return bindings;
}

function collectPythonBindings(testRoots: string[]): CollectedBinding[] {
  const bindings: CollectedBinding[] = [];
  const files: string[] = [];

  for (const r of testRoots) {
    files.push(...walkFiles(resolve(REPO_ROOT, r), (n) => PYTHON_TEST_FILE_RE.test(n)));
  }

  for (const file of files) {
    const src = readFileSync(file, "utf8");

    // Block-comment form (mirrors TS / Go).
    for (const a of findScenarioAnnotations(src)) {
      if (!isFollowedByPythonTestFunc(src, a.end)) continue;

      const line = src.slice(0, a.index).split("\n").length;

      bindings.push({
        title: a.title,
        ref: { file: relative(REPO_ROOT, file), line },
      });
    }

    bindings.push(...pythonHashBindings({ file, src }));
  }

  return bindings;
}

/**
 * Hash-comment binding collector, shared by the bats and shell suites: both
 * spell the annotation `# @scenario "..."` and both require the next line that
 * is neither blank nor a comment to be the thing that runs. Only "what counts
 * as a test file" and "what counts as a test line" differ.
 */
function hashCommentBindingsInFile(
  file: string,
  isTestLine: (lines: string[], startLineIdx: number) => boolean,
): CollectedBinding[] {
  const lines = readFileSync(file, "utf8").split("\n");
  const bindings: CollectedBinding[] = [];

  for (let i = 0; i < lines.length; i++) {
    const m = (lines[i] ?? "").match(BATS_ANNOTATION_RE);
    const title = (m?.[1] ?? m?.[2] ?? "").trim();
    if (!title || !isTestLine(lines, i + 1)) continue;

    bindings.push({
      title,
      ref: { file: relative(REPO_ROOT, file), line: i + 1 },
    });
  }

  return bindings;
}

function collectHashCommentBindings({
  testRoots,
  fileMatches,
  isTestLine,
}: {
  testRoots: string[];
  fileMatches: (name: string) => boolean;
  isTestLine: (lines: string[], startLineIdx: number) => boolean;
}): CollectedBinding[] {
  return testRoots
    .flatMap((r) => walkFiles(resolve(REPO_ROOT, r), fileMatches))
    .flatMap((file) => hashCommentBindingsInFile(file, isTestLine));
}

function collectBatsBindings(testRoots: string[]): CollectedBinding[] {
  return collectHashCommentBindings({
    testRoots,
    fileMatches: (n) => BATS_FILE_RE.test(n),
    isTestLine: isNextLineBatsTest,
  });
}

function collectShellBindings(testRoots: string[]): CollectedBinding[] {
  return collectHashCommentBindings({
    testRoots,
    fileMatches: (n) => SHELL_TEST_FILE_RE.test(n),
    isTestLine: isNextLineShellTest,
  });
}

function indexByTitle(bindings: CollectedBinding[]): Map<string, BindingRef[]> {
  const byTitle = new Map<string, BindingRef[]>();

  for (const b of bindings) {
    const existing = byTitle.get(b.title) ?? [];
    existing.push(b.ref);
    byTitle.set(b.title, existing);
  }

  return byTitle;
}

function buildReport(featureRelPath: string, bindingsByTitle: Map<string, BindingRef[]>): Report {
  const absFeature = resolve(REPO_ROOT, featureRelPath);
  const allScenarios = parseFeature(absFeature);

  const scenarios = allScenarios.filter(
    (s) => s.tags.some((t) => BOUND_TAGS.has(t)) && !s.tags.includes(UNIMPLEMENTED_TAG),
  );

  const unbound: Scenario[] = [];

  const annotated: AnnotatedScenario[] = scenarios.map((s) => {
    const binds = bindingsByTitle.get(s.title) ?? [];
    if (binds.length === 0) unbound.push(s);

    return { ...s, bindings: binds };
  });

  return {
    feature: featureRelPath,
    scenarios: annotated,
    unbound,
    totalScenarios: allScenarios.length,
    unimplementedScenarios: allScenarios.filter((s) => s.tags.includes(UNIMPLEMENTED_TAG)).length,
    untaggedScenarios: allScenarios.filter(
      (s) => !s.tags.some((t) => BOUND_TAGS.has(t)) && !s.tags.includes(UNIMPLEMENTED_TAG),
    ).length,
  };
}

/**
 * The floor under the `0/0 · ✓ all bound` trap: a file that declares scenarios
 * and enforces none of them. Callers decide whether a given file is tolerated
 * (`LEGACY_INERT`) or fatal.
 */
export function isInert(r: Pick<Report, "scenarios" | "totalScenarios">): boolean {
  return r.totalScenarios > 0 && r.scenarios.length === 0;
}

/**
 * File with some enforced scenarios and untagged ones (reads as N/N bound while untagged
 * invisible); disjoint from `isInert`
 */
export function isPartiallyTagged(r: Pick<Report, "scenarios" | "untaggedScenarios">): boolean {
  return r.scenarios.length > 0 && r.untaggedScenarios > 0;
}

function toPartialReport(r: Report): PartialReport {
  return {
    feature: r.feature,
    totalScenarios: r.totalScenarios,
    enforced: r.scenarios.length,
    untagged: r.untaggedScenarios,
  };
}

function toInertReport(r: Report): InertReport {
  return {
    feature: r.feature,
    totalScenarios: r.totalScenarios,
    unimplemented: r.unimplementedScenarios,
  };
}

function toLegacyReport(r: Report): LegacyReport {
  return {
    feature: r.feature,
    bound: r.scenarios.length - r.unbound.length,
    unbound: r.unbound.length,
    total: r.scenarios.length,
    unboundTitles: r.unbound.map((s) => s.title),
  };
}

function printEnforcedReport(r: Report): void {
  const total = r.scenarios.length;
  const boundCount = total - r.unbound.length;
  console.log(`\n▸ ${r.feature}`);

  // Never print `0/0 · ✓ all bound` — that is the sentence this check exists to
  // stop telling. Say what is actually true: nothing here is measured.
  if (isInert(r)) {
    console.log(`  ${describeInert(toInertReport(r))}`);

    return;
  }

  // `N/N scenarios bound` on a file with untagged scenarios alongside is the
  // partial-file variant of the inert trap: say what the count measures and
  // what it cannot see, in the same line.
  if (r.untaggedScenarios > 0) {
    console.log(
      `  ${boundCount}/${total} tagged scenario(s) bound · ${r.untaggedScenarios} scenario(s) untagged and unmeasured`,
    );
  } else {
    console.log(`  ${boundCount}/${total} scenarios bound`);
  }

  if (total === 0) {
    console.log(`  · no scenarios declared`);

    return;
  }

  if (r.unbound.length === 0) {
    console.log(`  ✓ all bound`);

    return;
  }

  console.log(`\n  Unbound scenarios:`);

  for (const s of r.unbound) {
    const tags = s.tags.join(" ");
    console.log(`    ✗ [${tags}] ${s.title}`);
    console.log(`      ${r.feature}:${s.line}`);

    console.log(
      `      Add: /** @scenario ${s.title} */ above an it(...) test, or # @scenario "${s.title}" above an @test in a .bats file`,
    );
  }
}

function printLegacySummary(reports: LegacyReport[]): void {
  if (reports.length === 0) return;

  const totalUnbound = reports.reduce((s, r) => s + r.unbound, 0);
  const totalBound = reports.reduce((s, r) => s + r.bound, 0);
  const totalScenarios = reports.reduce((s, r) => s + r.total, 0);
  console.log(`\nLegacy (tolerated — not failing CI):`);

  console.log(
    `  ${reports.length} file(s), ${totalBound}/${totalScenarios} bound, ${totalUnbound} unbound`,
  );

  for (const r of reports) {
    console.log(`  · ${r.feature}  ${r.bound}/${r.total} bound, ${r.unbound} unbound`);
  }

  console.log(
    `\n  Shrink this list by binding scenarios, flagging @unimplemented, or removing stale scenarios. See dev/docs/TESTING_PHILOSOPHY.md.`,
  );
}

/** Why a file enforces nothing — untagged, parked, or a mix of the two. */
function describeInert(r: InertReport): string {
  const head = `0 of ${r.totalScenarios} scenario(s) enforced`;

  if (r.unimplemented === 0) {
    return `${head} — none tagged @unit/@integration/@e2e/@regression`;
  }

  if (r.unimplemented === r.totalScenarios) {
    return `${head} — every scenario is @unimplemented`;
  }

  return `${head} — ${r.unimplemented} @unimplemented, the rest untagged`;
}

function printInertSummary(reports: InertReport[]): void {
  if (reports.length === 0) return;

  const invisible = reports.reduce((s, r) => s + r.totalScenarios, 0);
  const parked = reports.reduce((s, r) => s + r.unimplemented, 0);
  console.log(`\nInert (no enforced scenarios — tolerated via LEGACY_INERT):`);

  console.log(
    `  ${reports.length} file(s) hold ${invisible} scenario(s) this check cannot see` +
      (parked > 0 ? ` (${parked} of them parked as @unimplemented).` : "."),
  );

  console.log(
    `  Tag them @unit/@integration to measure them, or @unimplemented to declare the gap. See dev/docs/TESTING_PHILOSOPHY.md.`,
  );
}

function printNewInert(reports: InertReport[]): void {
  if (reports.length === 0) return;

  console.log(`\nFeature files that enforce no scenario at all:`);

  for (const r of reports) {
    console.log(`  ✗ ${r.feature}`);
    console.log(`      ${describeInert(r)}`);

    console.log(
      `      Tag the scenarios @unit / @integration / @e2e / @regression and bind them, or add this file to LEGACY_INERT with a reason.`,
    );
  }
}

/**
 * The verdict, above the per-file sections as well as below them.
 */
export function formatFailureBanner(reasons: string[]): string[] {
  if (reasons.length === 0) return [];

  return [
    `\n✗ THIS RUN FAILS: ${reasons.join(", ")}.`,
    `  A ✓ below means that feature file is fully bound, not that the run passed.`,
  ];
}

/**
 * Unknown annotations, grouped under the file they were written in. They belong to no `▸`
 * feature section, because the scenario they name is in no feature file at all, so a flat
 * trailing list leaves them unattributed and far from the change that introduced them.
 */
export function formatUnknownAnnotations(unknown: UnknownAnnotation[]): string[] {
  if (unknown.length === 0) return [];

  const lines = [
    `\nAnnotations referencing unknown scenarios (typo? renamed scenario? stale binding?):`,
  ];

  const byFile = new Map<string, UnknownAnnotation[]>();

  for (const a of unknown) {
    const list = byFile.get(a.ref.file);

    if (list) list.push(a);
    else byFile.set(a.ref.file, [a]);
  }

  for (const [file, entries] of [...byFile].toSorted(([a], [b]) => a.localeCompare(b))) {
    lines.push(`\n  ▸ ${file}`);

    for (const a of entries) {
      lines.push(`    ✗ @scenario ${a.title}`);
      lines.push(`      line ${a.ref.line}`);
    }
  }

  return lines;
}

function printUnknownAnnotations(unknown: UnknownAnnotation[]): void {
  for (const line of formatUnknownAnnotations(unknown)) console.log(line);
}

function validateExemptionList({
  name,
  entries,
  allFeatures,
}: {
  name: string;
  entries: readonly string[];
  allFeatures: string[];
}): string[] {
  const errors: string[] = [];
  const seen = new Set<string>();

  for (const entry of entries) {
    if (seen.has(entry)) {
      errors.push(`${name} contains duplicate entry: ${entry}`);
      continue;
    }

    seen.add(entry);

    if (!allFeatures.includes(entry)) {
      const abs = resolve(REPO_ROOT, entry);

      if (!existsSync(abs)) {
        errors.push(`${name} entry does not resolve to an existing .feature file: ${entry}`);
      } else {
        errors.push(`${name} entry is not discovered under the configured spec roots: ${entry}`);
      }
    }
  }

  return errors;
}

/**
 * Everything the check has worked out, before any of it is printed or judged.
 * The report, the verdict and the JSON payload are three views of this one
 * value, so none of them can disagree with the others about what was found.
 */
interface ParityAnalysis {
  enforced: Report[];
  legacy: LegacyReport[];
  /** Inert files, whether excused or not — a count worth printing on its own. */
  inert: InertReport[];
  /** Inert files LEGACY_INERT excuses, and so still tolerated. */
  exemptInert: InertReport[];
  /** Inert files nobody has excused. Fatal. */
  newInert: InertReport[];
  /** Partially-tagged files, whether excused or not. */
  partial: PartialReport[];
  /** Partially-tagged files LEGACY_PARTIAL excuses, and so still tolerated. */
  exemptPartial: PartialReport[];
  /** Partially-tagged files nobody has excused. Fatal. */
  newPartial: PartialReport[];
  /** Entries that no longer belong on their list, and must leave it. Fatal. */
  staleLegacy: LegacyReport[];
  staleInert: string[];
  stalePartial: string[];
  unknownAnnotations: UnknownAnnotation[];
  listErrors: string[];
}

/**
 * `LEGACY_INERT` means NO enforced scenario; `LEGACY_UNBOUND`/`LEGACY_PARTIAL`
 * mean some do. A file on the inert list and either other is always a
 * mistake two branches can each make without conflicting — this catches it before main does.
 */
function validateNoCrossListEntries(): string[] {
  const inert = new Set(LEGACY_INERT);

  return [
    { name: "LEGACY_UNBOUND", entries: LEGACY_UNBOUND },
    { name: "LEGACY_PARTIAL", entries: LEGACY_PARTIAL },
  ].flatMap(({ name, entries }) =>
    entries
      .filter((entry) => inert.has(entry))
      .map(
        (entry) =>
          `${entry} is listed in LEGACY_INERT and ${name} — the first says the file enforces nothing, the second says it enforces something, keep the one that matches the file and delete the other`,
      ),
  );
}

function validateAllExemptionLists(allFeatures: string[]): string[] {
  return [
    ...validateNoCrossListEntries(),
    ...validateExemptionList({
      name: "LEGACY_UNBOUND",
      entries: LEGACY_UNBOUND,
      allFeatures,
    }),
    ...validateExemptionList({
      name: "LEGACY_INERT",
      entries: LEGACY_INERT,
      allFeatures,
    }),
    ...validateExemptionList({
      name: "LEGACY_PARTIAL",
      entries: LEGACY_PARTIAL,
      allFeatures,
    }),
  ];
}

function analyzeParity(): ParityAnalysis {
  const allFeatures = discoverFeatureFiles();
  const listErrors = validateAllExemptionLists(allFeatures);

  const bindings = [
    ...collectAllBindings(DEFAULT_TEST_ROOTS),
    ...collectBatsBindings(DEFAULT_BATS_TEST_ROOTS),
    ...collectShellBindings(DEFAULT_SHELL_TEST_ROOTS),
    ...collectGoBindings(DEFAULT_GO_TEST_ROOTS),
    ...collectPythonBindings(DEFAULT_PYTHON_TEST_ROOTS),
  ];

  const bindingsByTitle = indexByTitle(bindings);

  const allKnownTitles = new Set<string>();

  for (const f of allFeatures) {
    for (const s of parseFeature(resolve(REPO_ROOT, f))) {
      allKnownTitles.add(s.title);
    }
  }

  const unknownAnnotations: UnknownAnnotation[] = bindings
    .filter((b) => !allKnownTitles.has(b.title))
    .map((b) => ({ title: b.title, ref: b.ref }));

  const legacySet = new Set(LEGACY_UNBOUND);
  const allReports: Report[] = [];
  const enforced: Report[] = [];
  const legacy: LegacyReport[] = [];

  for (const f of allFeatures) {
    const report = buildReport(f, bindingsByTitle);
    allReports.push(report);

    if (legacySet.has(f)) {
      legacy.push(toLegacyReport(report));
    } else {
      enforced.push(report);
    }
  }

  // Inert floor. A file that declares scenarios and enforces none of them is a
  // failure unless it was already in that state when the floor was introduced.
  const inertSet = new Set(LEGACY_INERT);
  const inert = enforced.filter(isInert).map(toInertReport);
  const inertFeatures = new Set(inert.map((r) => r.feature));

  // Partial floor, same shape: a file that enforces some scenarios and leaves
  // others untagged is a failure unless it was already in that state when the
  // floor was introduced. Runs against ALL reports (not just enforced) so that
  // legacy-unbound files cannot silently gain untagged scenarios — the same
  // hidden-scenario hole this floor exists to close.
  const partialSet = new Set(LEGACY_PARTIAL);
  const partial = allReports.filter(isPartiallyTagged).map(toPartialReport);
  const partialFeatures = new Set(partial.map((r) => r.feature));

  return {
    enforced,
    legacy,
    inert,
    exemptInert: inert.filter((r) => inertSet.has(r.feature)),
    newInert: inert.filter((r) => !inertSet.has(r.feature)),
    partial,
    exemptPartial: partial.filter((r) => partialSet.has(r.feature)),
    newPartial: partial.filter((r) => !partialSet.has(r.feature)),
    // Legacy-list hygiene: every entry must still have at least one unbound
    // scenario. If a file is fully bound, it must be removed from the list.
    staleLegacy: legacy.filter((r) => r.unbound === 0),
    // Ratchet hygiene: an entry that is no longer inert has been fixed, and
    // must leave the list so it can never silently regress.
    staleInert: LEGACY_INERT.filter((f) => allFeatures.includes(f) && !inertFeatures.has(f)),
    stalePartial: LEGACY_PARTIAL.filter((f) => allFeatures.includes(f) && !partialFeatures.has(f)),
    unknownAnnotations,
    listErrors,
  };
}

function printParityReport(a: ParityAnalysis): void {
  console.log("Feature-file parity check");
  console.log("=========================");

  console.log(
    `Enforced: ${a.enforced.length} file(s) · Legacy: ${a.legacy.length} file(s) · Inert: ${a.inert.length} file(s)`,
  );

  // The verdict goes above the per-file sections as well as below them. Every `✓ all bound`
  // under a `▸` heading is scoped to that one feature file, and a run can fail on something
  // that belongs to no heading at all, so reading the tick next to your own change and stopping
  // there is the obvious mistake. The reasons come from the same function the exit code does,
  // so this banner and the trailing FAIL line cannot disagree.
  for (const line of formatFailureBanner(fatalReasons(a))) console.log(line);

  for (const r of a.enforced) printEnforcedReport(r);

  printLegacySummary(a.legacy);
  printInertSummary(a.exemptInert);
  printNewInert(a.newInert);
  printUnknownAnnotations(a.unknownAnnotations);
}

/**
 * Why the check fails, in the words the failure is reported with. Empty means
 * it passes: the verdict and the message come from the same list, so the check
 * cannot exit non-zero without saying what for.
 */
function fatalReasons(a: ParityAnalysis): string[] {
  const reasons: string[] = [];
  const enforcedUnbound = a.enforced.reduce((s, r) => s + r.unbound.length, 0);

  if (enforcedUnbound > 0) {
    reasons.push(`${enforcedUnbound} unbound scenario(s) in enforced files`);
  }

  if (a.unknownAnnotations.length > 0) {
    reasons.push(`${a.unknownAnnotations.length} unknown annotation(s)`);
  }

  if (a.staleLegacy.length > 0) {
    reasons.push(
      `${a.staleLegacy.length} fully-bound file(s) still in LEGACY_UNBOUND — remove them from the list: ${a.staleLegacy
        .map((r) => r.feature)
        .join(", ")}`,
    );
  }

  if (a.newInert.length > 0) {
    reasons.push(
      `${a.newInert.length} file(s) enforce no scenario at all (nothing in them is tagged @unit/@integration/@e2e/@regression)`,
    );
  }

  if (a.staleInert.length > 0) {
    reasons.push(
      `${a.staleInert.length} file(s) in LEGACY_INERT now enforce scenarios — remove them from the list: ${a.staleInert.join(
        ", ",
      )}`,
    );
  }

  if (a.newPartial.length > 0) {
    reasons.push(
      `${a.newPartial.length} file(s) mix enforced scenarios with untagged ones — tag the untagged scenarios (@unit/@integration/@e2e/@regression, or @unimplemented for a tracked gap), delete them, or add the file to LEGACY_PARTIAL with a reason: ${a.newPartial
        .map((r) => `${r.feature} (${r.untagged} untagged)`)
        .join(", ")}`,
    );
  }

  if (a.stalePartial.length > 0) {
    reasons.push(
      `${a.stalePartial.length} file(s) in LEGACY_PARTIAL are now fully tagged — remove them from the list: ${a.stalePartial.join(
        ", ",
      )}`,
    );
  }

  if (a.listErrors.length > 0) {
    reasons.push(`${a.listErrors.length} exemption-list error(s)`);
  }

  return reasons;
}

function printOkSummary(a: ParityAnalysis): void {
  const enforcedTotal = a.enforced.reduce((s, r) => s + r.scenarios.length, 0);
  const legacyUnbound = a.legacy.reduce((s, r) => s + r.unbound, 0);

  console.log(
    `\nOK: ${enforcedTotal} enforced scenario(s) bound across ${a.enforced.length} file(s).`,
  );

  if (a.legacy.length > 0) {
    console.log(
      `    ${legacyUnbound} unbound scenario(s) tolerated in ${a.legacy.length} legacy file(s).`,
    );
  }

  if (a.exemptInert.length > 0) {
    const invisible = a.exemptInert.reduce((s, r) => s + r.totalScenarios, 0);

    console.log(
      `    ${a.exemptInert.length} file(s) exempted via LEGACY_INERT enforce nothing at all — ${invisible} scenario(s) are invisible to this check.`,
    );
  }

  if (a.exemptPartial.length > 0) {
    const untagged = a.exemptPartial.reduce((s, r) => s + r.untagged, 0);

    console.log(
      `    ${a.exemptPartial.length} partially-tagged file(s) exempted via LEGACY_PARTIAL — ${untagged} scenario(s) untagged and unmeasured beside their enforced ones.`,
    );
  }
}

function main(): void {
  const asJson = process.argv.slice(2).includes("--json");
  const analysis = analyzeParity();

  if (asJson) {
    console.log(
      JSON.stringify(
        {
          enforced: analysis.enforced,
          legacy: analysis.legacy,
          unknownAnnotations: analysis.unknownAnnotations,
          listErrors: analysis.listErrors,
          staleLegacy: analysis.staleLegacy.map((r) => r.feature),
          inert: analysis.exemptInert,
          newInert: analysis.newInert,
          staleInert: analysis.staleInert,
          partial: analysis.exemptPartial,
          newPartial: analysis.newPartial,
          stalePartial: analysis.stalePartial,
        },
        null,
        2,
      ),
    );
  } else {
    printParityReport(analysis);
  }

  const reasons = fatalReasons(analysis);

  if (reasons.length > 0) {
    if (!asJson) {
      // The list name is already inside each message.
      for (const err of analysis.listErrors) {
        console.error(`Exemption list: ${err}`);
      }

      console.error(
        `FAIL: ${reasons.join(
          ", ",
        )}. See spec-binding convention in dev/docs/TESTING_PHILOSOPHY.md.`,
      );
    }

    process.exit(1);
  }

  if (!asJson) printOkSummary(analysis);
}

/**
 * Is this module the one node was asked to run?
 */
export function isEntryModule({
  invokedPath,
  modulePath,
}: {
  invokedPath: string | undefined;
  modulePath: string;
}): boolean {
  if (invokedPath === undefined) return false;

  return realPathOrResolved(invokedPath) === realPathOrResolved(modulePath);
}

function realPathOrResolved(p: string): string {
  const abs = resolve(p);

  try {
    return realpathSync(abs);
  } catch {
    return abs;
  }
}

// Run only when invoked as a script (`tsx scripts/check-feature-parity.ts`),
// so the collectors above can be imported and exercised by unit tests without
// the whole repo scan — and its `process.exit(1)` — running on import.
if (isEntryModule({ invokedPath: process.argv[1], modulePath: __filename })) {
  main();
}
