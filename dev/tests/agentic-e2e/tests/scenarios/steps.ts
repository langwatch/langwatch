/**
 * Step definitions for the Agent Testing feature tests (see
 * specs/features/agent-testing/*.feature). Steps that need an agent, suite
 * or scenario create one when missing, so the test runs on an empty project.
 */
import type { Page } from "@playwright/test";
import { expect } from "@playwright/test";

import { getProjectSlug } from "../helpers";

const E2E_AGENT_NAME = "E2E HTTP Agent";
const E2E_SUITE_NAME = "E2E Suite";

// =============================================================================
// Background Steps
// =============================================================================

/**
 * Background: Given I am logged into project "my-project"
 */
export async function givenIAmLoggedIntoProject(page: Page) {
  await page.goto("/");
  await expect(page).not.toHaveURL(/\/auth\//);
}

// =============================================================================
// Navigation Steps
// =============================================================================

/**
 * Given I am on the scenarios page
 * The Scenarios tab of Agent Testing.
 */
export async function givenIAmOnTheScenariosPage(page: Page) {
  const projectSlug = await getProjectSlug(page);
  await page.goto(`/${projectSlug}/agent-testing`);
  await expect
    .poll(() => new URL(page.url()).pathname, { timeout: 10000 })
    .toBe(`/${projectSlug}/agent-testing`);
}

/**
 * Given I am on the results page
 * The Results tab of Agent Testing.
 */
export async function givenIAmOnTheResultsPage(page: Page) {
  const projectSlug = await getProjectSlug(page);
  await page.goto(`/${projectSlug}/agent-testing/results`);
  await expect
    .poll(() => new URL(page.url()).pathname, { timeout: 10000 })
    .toBe(`/${projectSlug}/agent-testing/results`);
}

/**
 * When I open a saved simulations address
 * The address an older SDK or a bookmark still names.
 */
export async function whenIOpenTheSimulationsScenariosAddress(page: Page) {
  const projectSlug = await getProjectSlug(page);
  await page.goto(`/${projectSlug}/simulations/scenarios`);
}

/**
 * Then I see the Agent Testing page
 * The title names the open suite or tab (page-structure.feature); the tabs are links.
 */
export async function thenISeeTheAgentTestingPage(page: Page) {
  await expect(page).toHaveURL(/\/agent-testing/);
  await expect(page.getByTestId("agent-testing-title")).toBeVisible();
  const tabs = page.getByRole("navigation", { name: "Agent testing pages" });
  await expect(tabs.getByRole("link", { name: /scenarios/i })).toBeVisible();
  await expect(tabs.getByRole("link", { name: /results/i })).toBeVisible();
}

/**
 * Then I see the results tab
 */
export async function thenISeeTheResultsTab(page: Page) {
  await expect(page.getByTestId("agent-testing-results-tab")).toBeVisible({
    timeout: 15000,
  });
  const noRuns = page.getByText("No runs yet");
  const plans = page.getByTestId("agent-testing-run-plans");
  await noRuns.or(plans).first().waitFor({ state: "visible", timeout: 15000 });
}

// =============================================================================
// Day zero: agent and test suite
// =============================================================================

/**
 * Waits past the loading skeleton: a probe run against it finds no empty
 * state, reads that as "already set up", and skips the setup it needed.
 */
export async function givenTheScenariosPanelHasSettled(page: Page) {
  await page.getByTestId("agent-testing-cases-panel").waitFor({ state: "visible", timeout: 30000 });
  await page
    .getByTestId("agent-testing-cases-skeleton")
    .waitFor({ state: "detached", timeout: 30000 });
}

/**
 * Creates an HTTP agent through the same drawer a person uses, if the
 * project has none yet. The address need not answer — a failed run is
 * still a result.
 */
export async function givenTheProjectHasAnAgent(page: Page) {
  await givenTheScenariosPanelHasSettled(page);
  const connectEmpty = page.getByTestId("agent-testing-connect-agent-empty");
  const needsAgent = await connectEmpty
    .waitFor({ state: "visible", timeout: 5000 })
    .then(() => true)
    .catch(() => false);
  if (!needsAgent) return;

  await connectEmpty.getByRole("button", { name: /set ?up agent/i }).click();
  await page.getByTestId("agent-type-http").click();

  const nameInput = page.getByTestId("agent-name-input");
  await expect(nameInput).toBeVisible({ timeout: 10000 });
  await nameInput.fill(E2E_AGENT_NAME);
  await page.getByTestId("url-input").fill("http://127.0.0.1:9/e2e-agent");
  await page.getByTestId("save-agent-button").click();

  await expect(nameInput).not.toBeVisible({ timeout: 15000 });
  await expect(connectEmpty).not.toBeVisible({ timeout: 15000 });
}

/**
 * Given the project has a test suite
 * Every scenario sits in a suite, so a project with none names one first.
 */
export async function givenTheProjectHasATestSuite(page: Page) {
  await givenTheScenariosPanelHasSettled(page);
  const suiteEmpty = page.getByTestId("agent-testing-first-suite-empty");
  const needsSuite = await suiteEmpty
    .waitFor({ state: "visible", timeout: 5000 })
    .then(() => true)
    .catch(() => false);
  if (!needsSuite) return;

  await suiteEmpty.getByRole("button", { name: /new test suite/i }).click();
  const dialog = page.getByTestId("agent-testing-suite-name-dialog");
  await expect(dialog).toBeVisible();
  await dialog.getByLabel("Test suite name").fill(E2E_SUITE_NAME);
  await dialog.getByTestId("suite-name-confirm").click();

  await expect(dialog).not.toBeVisible({ timeout: 10000 });
  await expect(suiteEmpty).not.toBeVisible({ timeout: 15000 });
}

/**
 * Given I can write a scenario
 * The agent and the suite a scenario needs, in the order the page asks.
 */
export async function givenICanWriteAScenario(page: Page) {
  await givenTheProjectHasAnAgent(page);
  await givenTheProjectHasATestSuite(page);
}

// =============================================================================
// Scenario Editor - Create Steps
// =============================================================================

/**
 * Then I see a "New scenario" button
 */
export async function thenISeeNewScenarioButton(page: Page) {
  await expect(page.getByRole("button", { name: /new scenario/i }).first()).toBeVisible();
}

/**
 * When I click "New scenario"
 * The button sits in the panel header over a suite, or in the empty state of
 * a project that holds no scenario yet.
 */
export async function whenIClickNewScenario(page: Page) {
  await givenICanWriteAScenario(page);
  await page
    .getByRole("button", { name: /new scenario/i })
    .first()
    .click();
}

/** The Title field of the scenario editor drawer. */
function titleField(page: Page) {
  return page.getByLabel("Title").last();
}

/**
 * Then I see the scenario editor
 * Then I see an empty scenario form
 */
export async function thenISeeTheScenarioEditor(page: Page) {
  await expect(page.getByRole("heading", { name: /^new scenario$/i }).last()).toBeVisible();
  await expect(titleField(page)).toHaveValue("");
}

/**
 * Then I see the scenario form fields (Title, Situation, Criteria)
 */
export async function thenISeeScenarioFormFields(page: Page) {
  await expect(titleField(page)).toBeVisible();
  await expect(page.getByLabel("Situation").last()).toBeVisible();
  await expect(page.getByLabel("Criteria").last()).toBeVisible();
}

/**
 * When I fill in "Title" with "<title>"
 */
export async function whenIFillInTitleWith(page: Page, title: string) {
  await titleField(page).fill(title);
}

/**
 * When I fill in "Situation" with "<situation>"
 */
export async function whenIFillInSituationWith(page: Page, situation: string) {
  await page.getByLabel("Situation").last().fill(situation);
}

/**
 * When I write the criteria, one per line
 */
export async function whenIWriteCriteria(page: Page, criteria: string[]) {
  await page.getByLabel("Criteria").last().fill(criteria.join("\n"));
}

/**
 * Then the criteria field holds every line
 */
export async function thenCriteriaFieldHolds(page: Page, criteria: string[]) {
  await expect(page.getByLabel("Criteria").last()).toHaveValue(criteria.join("\n"));
}

/**
 * When I click "Save"
 * The drawer closes itself after the success toast.
 */
export async function whenIClickSave(page: Page) {
  await page.getByTestId("case-modal-save").last().click();

  // An earlier save's toast can still be up; the newest is listed first.
  await expect(page.getByText(/scenario (created|updated)/i).first()).toBeVisible({
    timeout: 10000,
  });
  await expect(titleField(page)).not.toBeVisible({ timeout: 10000 });
}

/**
 * When I click "Save & Run"
 * Saves the scenario and opens the run dialog for it.
 */
export async function whenIClickSaveAndRun(page: Page) {
  await page.getByTestId("case-modal-save-and-run").last().click();

  // An earlier save's toast can still be up; the newest is listed first.
  await expect(page.getByText(/scenario (created|updated)/i).first()).toBeVisible({
    timeout: 10000,
  });
  await expect(page.getByTestId("run-case-dialog")).toBeVisible({
    timeout: 15000,
  });
}

// =============================================================================
// Scenario Editor - Edit Steps
// =============================================================================

/**
 * When I click on "<title>" in the list
 * A row click opens the scenario in the editor.
 */
export async function whenIClickOnScenarioInList(page: Page, title: string) {
  await page.getByTestId(`case-row-${title}`).first().click();
  await expect(page.getByRole("heading", { name: /^edit scenario$/i }).last()).toBeVisible();
}

/**
 * Then the form is populated with the existing data
 */
export async function thenFormIsPopulatedWithTitle(page: Page, title: string) {
  await expect(titleField(page)).toHaveValue(title);
}

/**
 * When I change the title to "<title>"
 */
export async function whenIChangeTitleTo(page: Page, title: string) {
  const field = titleField(page);
  await field.clear();
  await field.fill(title);
}

// =============================================================================
// Scenarios table
// =============================================================================

/**
 * Then "<title>" appears in the list
 */
export async function thenScenarioAppearsInList(page: Page, title: string) {
  await expect(page.getByTestId(`case-row-${title}`).first()).toBeVisible({
    timeout: 10000,
  });
}

/**
 * Then I see the scenarios panel
 * One of: the day zero empty states, an empty suite, or the table of scenarios.
 */
export async function thenISeeTheScenariosPanel(page: Page) {
  const states = [
    "agent-testing-connect-agent-empty",
    "agent-testing-first-suite-empty",
    "agent-testing-first-case-empty",
    "agent-testing-empty-suite",
  ].map((testId) => page.getByTestId(testId));
  const anyState = states.reduce((all, one) => all.or(one));
  const rows = page.locator('[data-testid^="case-row-"]');
  await anyState.or(rows).first().waitFor({ state: "visible", timeout: 15000 });
}

// =============================================================================
// Run dialog and run drawer
// =============================================================================

/**
 * When I pick the first agent and start the run
 */
export async function whenIStartTheRun(page: Page) {
  const dialog = page.getByTestId("run-case-dialog");
  const agentCard = dialog.locator('[data-testid^="run-dialog-agent-"]').first();
  await expect(agentCard).toBeVisible({ timeout: 10000 });
  if ((await agentCard.getAttribute("aria-pressed")) !== "true") {
    await agentCard.click();
  }
  const run = dialog.getByTestId("run-dialog-run");
  await expect(run).toBeEnabled({ timeout: 10000 });
  await run.click();
}

/**
 * Accepts either outcome: a run drawer showing any state (queued, waiting,
 * judged, failed to start) or the no-model-provider notice — that's what
 * CI is, since the platform refuses a run with no provider configured.
 */
export async function thenTheRunIsQueuedOrNeedsAProvider(page: Page) {
  const drawer = page.getByTestId("agent-testing-run-drawer");
  const notice = page.getByTestId("run-dialog-missing-provider");
  await drawer.or(notice).first().waitFor({ state: "visible", timeout: 30000 });

  if (await notice.isVisible()) {
    await expect(notice).toContainText("No model provider is set up");
    return;
  }

  const states = [
    "wide-drawer-queued",
    "run-verdict-pending",
    "run-verdict-panel",
    "run-verdict-error",
  ].map((testId) => page.getByTestId(testId));
  await states
    .reduce((all, one) => all.or(one))
    .first()
    .waitFor({ state: "visible", timeout: 60000 });
}
