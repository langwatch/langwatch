// The Agent Testing paths the platform hands out.

import { isOnPlatformSet } from "@langwatch/scenario-contract";

import type { SuiteKind } from "./suite.ts";

/** The results list of Agent Testing, where the run plans and the run sets are. */
const AGENT_TESTING_RESULTS = "/agent-testing/results";

/**
 * How Agent Testing names the run set a code run writes into, in its address.
 * The same prefix `toExternalPlanSlug` writes on the client.
 */
const EXTERNAL_SET_PREFIX = "external:";

/** The path a suite opens at, without the project prefix. */
export function suitePath({ slug, kind }: { slug: string; kind: SuiteKind }): string {
  return kind === "test_suite"
    ? `/agent-testing/suites/${slug}`
    : `${AGENT_TESTING_RESULTS}/${slug}`;
}

/**
 * The path of a run set, without the project prefix. The scenario library
 * appends the batch run id to name a run, so this must be one Agent Testing
 * reads a batch under: a code-run set is its own plan; platform sets open the results list.
 */
export function scenarioSetPath({ scenarioSetId }: { scenarioSetId: string }): string {
  if (isOnPlatformSet(scenarioSetId)) return AGENT_TESTING_RESULTS;
  return `${AGENT_TESTING_RESULTS}/${EXTERNAL_SET_PREFIX}${encodeURIComponent(scenarioSetId)}`;
}

/** The path of one batch run of a set, without the project prefix. */
export function batchRunPath({
  scenarioSetId,
  batchRunId,
}: {
  scenarioSetId: string;
  batchRunId: string;
}): string {
  const set = scenarioSetPath({ scenarioSetId });
  // The platform's own sets open the results list, which reads no batch.
  if (set === AGENT_TESTING_RESULTS) return set;
  return `${set}/${encodeURIComponent(batchRunId)}`;
}

/**
 * The path of one scenario run, without the project prefix: the results with
 * the run detail drawer open, the same address the app's own UI produces via
 * `openDrawer("scenarioRunDetail", { scenarioRunId })`.
 */
export function scenarioRunPath({ scenarioRunId }: { scenarioRunId: string }): string {
  return `${AGENT_TESTING_RESULTS}?drawer.open=scenarioRunDetail&drawer.scenarioRunId=${encodeURIComponent(
    scenarioRunId,
  )}`;
}

/**
 * The path of one scenario, without the project prefix: the scenarios with
 * the case editor drawer for that scenario open.
 */
export function scenarioEditorPath({ scenarioId }: { scenarioId: string }): string {
  return `/agent-testing?drawer.open=agentTestingCaseEditor&drawer.scenarioId=${encodeURIComponent(
    scenarioId,
  )}`;
}
