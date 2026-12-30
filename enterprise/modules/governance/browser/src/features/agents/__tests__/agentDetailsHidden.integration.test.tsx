/**
 * @vitest-environment jsdom
 * What the Agents page shows of an agent in somebody else's personal project.
 * @see specs/ai-gateway/governance/personal-project-readers.feature
 */
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import type { GovernanceAgentRow } from "@langwatch/enterprise-governance-contract";
import { cleanup, screen, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, it } from "vitest";

import { AgentCard } from "../agent-card";
import { AgentsTable } from "../agents-table";

const SHOPS: GovernanceAgentRow = {
  id: "registered:agent-shop",
  name: "shop-helper",
  environment: "production",
  owner: "Mia",
  models: ["gpt-5-mini"],
  source: "custom",
  costUsd30d: null,
  requests30d: null,
  lastActiveMinutesAgo: 4,
  health: null,
  registeredDaysAgo: 3,
  posture: "governed",
  platform: null,
};
const OLIVES: GovernanceAgentRow = {
  ...SHOPS,
  id: "registered:agent-olive",
  name: "heron-watcher",
  owner: "Olive",
  models: [],
  detailsHidden: true,
};
const HIDDEN =
  "Details hidden. This agent is in a personal project. Only its owner can see its details.";

afterEach(cleanup);

describe("an agent whose details are hidden from the reader", () => {
  /** @scenario "PP09b The Agents page says that details are hidden" */
  it("keeps its name and owner in the list and says its details are hidden", () => {
    renderWithDesignSystem(<AgentsTable agents={[OLIVES, SHOPS]} />);
    const [olives, shops] = screen.getAllByTestId("governance-agent-row").map((row) => within(row));

    expect(olives?.getByText("heron-watcher")).toBeVisible();
    expect(olives?.getByText("Olive")).toBeVisible();
    expect(olives?.getByLabelText(HIDDEN)).toBeVisible();
    expect(olives?.queryByLabelText(/^Models not measured/)).toBeNull();
    expect(shops?.getByText("gpt-5-mini")).toBeVisible();
    expect(shops?.queryByLabelText(HIDDEN)).toBeNull();
  });

  /** @scenario "PP09b The Agents page says that details are hidden" */
  it("says the same on its card", () => {
    renderWithDesignSystem(<AgentCard agent={OLIVES} />);

    expect(screen.getByText("heron-watcher")).toBeVisible();
    expect(screen.getByLabelText(HIDDEN)).toBeVisible();
  });
});
