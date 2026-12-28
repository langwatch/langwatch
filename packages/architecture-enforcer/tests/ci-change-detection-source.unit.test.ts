/**
 * @vitest-environment node
 * Guards where CI path gates read a pull request's changed paths: git, never
 * the files API, which stops at 3,000 files (specs/ci/path-filters.feature).
 */

import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { load } from "js-yaml";
import { describe, expect, it } from "vitest";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "../../..");
const WORKFLOWS = path.join(REPO_ROOT, ".github/workflows");
const DETECTOR = path.join(REPO_ROOT, ".github/actions/detect-changes/action.yml");

interface Step {
  id?: string;
  if?: string;
  uses?: string;
  run?: string;
  env?: Record<string, string>;
  with?: Record<string, unknown>;
}
interface Workflow {
  on?: unknown;
  jobs?: Record<string, { steps?: Step[] }>;
}

const DORNY = "dorny/paths-filter@";
/**
 * v4.0.3, read for `base`: with an empty token its src/main.ts diffs
 * `base || pull_request.base.sha` on a pull request. A bump fails until re-read.
 */
const DORNY_READ_FOR_BASE = "dorny/paths-filter@ceb8a2b8f2d89434be7ff52d3de7ec3738c5cc9d";
/** A step `if` that pins one event other than a pull request. */
const NON_PR_EVENT_ONLY =
  /^github\.event_name\s*==\s*'(push|merge_group|schedule|workflow_dispatch)'$/;

function triggers({ workflow }: { workflow: Workflow }): string[] {
  const on = workflow.on;
  if (typeof on === "string") return [on];
  if (Array.isArray(on)) return on.map(String);
  return on && typeof on === "object" ? Object.keys(on) : [];
}

const directUses = readdirSync(WORKFLOWS)
  .filter((file) => /\.ya?ml$/.test(file))
  .flatMap((file) => {
    const workflow = load(readFileSync(path.join(WORKFLOWS, file), "utf8")) as Workflow;
    const onPullRequest = triggers({ workflow }).includes("pull_request");
    return Object.entries(workflow.jobs ?? {}).flatMap(([job, { steps = [] }]) =>
      steps
        .filter((step) => step.uses?.startsWith(DORNY))
        .map((step) => ({
          where: `${file} job ${job}`,
          step,
          earlier: steps.slice(0, steps.indexOf(step)),
          runsOnPullRequest: onPullRequest && !NON_PR_EVENT_ONLY.test((step.if ?? "").trim()),
        })),
    );
  });

describe("where CI path gates read a pull request's changed paths", () => {
  describe("given a workflow that calls dorny/paths-filter directly", () => {
    /** @scenario "A workflow that calls dorny/paths-filter directly reads pull requests with git" */
    it("passes an empty token whenever the step can run on a pull request", () => {
      const onPullRequest = directUses.filter((use) => use.runsOnPullRequest);
      expect(onPullRequest.length).toBeGreaterThan(0);
      for (const { where, step } of onPullRequest) {
        expect(step.with?.token, `${where} would read the files API`).toBe("");
      }
    });

    /** @scenario "A workflow that calls dorny/paths-filter directly reads pull requests with git" */
    it("diffs a pull request from the main its merge commit is built on", () => {
      for (const { where, step, earlier } of directUses.filter((use) => use.runsOnPullRequest)) {
        expect(step.with?.base, `${where} would diff from the event's base commit`).toBe(
          "${{ steps.diff-base.outputs.sha }}",
        );
        const base = earlier.find((s) => s.id === "diff-base");
        expect(base?.run, `${where} computes no diff base`).toContain(
          ".github/scripts/pull-request-diff-base.sh",
        );
        expect(base?.if).toBe("github.event_name == 'pull_request'");
        expect(step.uses, `${where} runs a dorny nobody checked honours \`base\``).toBe(
          DORNY_READ_FOR_BASE,
        );
      }
    });
  });

  describe("given app CI's own narrowing steps", () => {
    const { jobs } = load(
      readFileSync(path.join(WORKFLOWS, "langwatch-app-ci.yml"), "utf8"),
    ) as Workflow;
    const pick = jobs?.affected?.steps?.find((s) => s.id === "pick")?.run ?? "";
    const lintScope = jobs?.checks?.steps?.find((s) => s.id === "lint-scope");

    /** @scenario "App CI narrows its suites and lint from the main the merge commit is built on" */
    it("diffs from the merge commit's first parent, running everything without one", () => {
      expect(pick).toContain("BASE=$(bash .github/scripts/pull-request-diff-base.sh)");
      expect(pick).toContain('if [ -z "$BASE" ]');
      expect(pick).not.toContain("pull_request.base.sha");
    });

    /** @scenario "App CI narrows its suites and lint from the main the merge commit is built on" */
    it("scopes lint from the same parent, on pull requests only", () => {
      expect(lintScope?.run).toContain('if [ "$GITHUB_EVENT_NAME" = pull_request ]');
      expect(lintScope?.run).toContain("BASE=$(bash .github/scripts/pull-request-diff-base.sh)");
      expect(lintScope?.env).toBeUndefined();
    });
  });

  describe("given the shared change detector", () => {
    const detector = load(readFileSync(DETECTOR, "utf8")) as { runs: { steps: Step[] } };
    const step = (id: string): Step => detector.runs.steps.find((s) => s.id === id)!;

    it("never hands dorny a token, so no source reads the files API", () => {
      expect(step("source").run).toContain("scripts/detect-changes-source.sh");
      expect(step("filter").uses).toContain(DORNY);
      expect(step("filter").if).toBe("steps.source.outputs.source == 'git'");
      expect(step("filter").with?.token).toBe("");
    });

    /** @scenario "A pull_request_target run diffs the head commit by SHA with git" */
    it("diffs a pull_request_target head by SHA, passing every untrusted value through env", () => {
      const sha = step("sha");
      expect(sha.if).toBe("steps.source.outputs.source == 'git-sha'");
      expect(sha.uses).toBeUndefined();
      expect(sha.run).toContain("scripts/detect-changes-by-sha.sh");
      expect(sha.run).not.toContain("${{");
      expect(sha.env).toEqual({
        BASE_SHA: "${{ github.event.pull_request.base.sha }}",
        HEAD_SHA: "${{ github.event.pull_request.head.sha }}",
        FILTERS: "${{ inputs.filters }}",
      });
    });

    /** @scenario "A pull_request_target run that cannot diff by SHA runs everything" */
    it("forces every filter when the by-SHA diff fails", () => {
      expect(step("force").if).toBe(
        "steps.source.outputs.source == 'force' || steps.sha.outputs.sha-diff-failed == 'true'",
      );
    });
  });
});
