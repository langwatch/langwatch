/**
 * The scenarios of a project, and the rules that filter and summarise them.
 * @see specs/features/agent-testing/cases-table.feature
 * @see specs/scenarios/scenario-test-suite-assignment.feature
 */

import type { EvaluatorAttachment, SuiteFieldDefinition } from "@langwatch/scenario-contract";
import type { Instant } from "@langwatch/time";

/** A scenario as the table reads it. */
export type TestCase = {
  id: string;
  name: string;
  labels: string[];
  testSuiteId: string | null;
  createdAt: Instant;
  /** The person who last saved the scenario, when the project knows their name. */
  lastUpdatedById: string | null;
  /** The stored version of the scenario; each save moves it up by one. */
  version?: number;
  /** The models it uses in place of the project's own. */
  models?: string[];
};

/** A test suite as the rail and the table read it. */
export type TestSuiteEntry = {
  id: string;
  name: string;
  slug: string;
  caseCount: number;
  /** The fields every scenario of the suite carries. */
  fields: SuiteFieldDefinition[];
  /** The evaluators every run of the suite gets. */
  evaluators: EvaluatorAttachment[];
};

/** A set that a code run writes into. It is read-only in the platform. */
export type ExternalSetEntry = {
  setId: string;
  lastRunTimestamp: number | null;
};

/**
 * The name the Default suite carries, kept in step with the `DEFAULT_SUITE_NAME`
 * the suite server writes. The name is read and never written here, so this
 * module stays free of the Prisma the server module needs.
 */
export const DEFAULT_SUITE_NAME = "Default";

/**
 * The suites of the rail, with Default at the front.
 */
export function orderSuitesDefaultFirst(suites: TestSuiteEntry[]): TestSuiteEntry[] {
  const isDefault = (suite: TestSuiteEntry) => suite.name === DEFAULT_SUITE_NAME;
  return [...suites.filter(isDefault), ...suites.filter((s) => !isDefault(s))];
}

/** The scenarios that carry at least one of the chosen labels. */
export function filterCasesByLabels(cases: TestCase[], activeLabels: string[]): TestCase[] {
  if (activeLabels.length === 0) return cases;
  return cases.filter((testCase) => activeLabels.some((label) => testCase.labels.includes(label)));
}

/** Every label used by any of the scenarios, in reading order. */
export function collectLabels(cases: TestCase[]): string[] {
  const labels = new Set<string>();
  for (const testCase of cases) {
    for (const label of testCase.labels) labels.add(label);
  }
  return Array.from(labels).toSorted();
}

/** The scenarios the rail can reach: those filed in one of the suites it lists. */
export function countCasesInSuites({
  cases,
  suiteIds,
}: {
  cases: { testSuiteId: string | null }[];
  suiteIds: string[];
}): number {
  const reachable = new Set(suiteIds);
  return cases.filter((testCase) => testCase.testSuiteId && reachable.has(testCase.testSuiteId))
    .length;
}
