/**
 * @vitest-environment jsdom
 * What the Insights page gives the owner's own agent, over the real tRPC hooks: a card's menu
 * copies directions and the insight id, and the page offers one For your agent entry.
 * @see modules/insight/specs/insight-feed-card-actions.feature
 */

import type { AgentActionsMenuProps } from "@langwatch/trace-client";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";

import { insightAgentDirections } from "../../../model/insight-agent-directions.ts";
import { renderWithInsightHost } from "../../../testing.tsx";
import InsightsScreen from "../insights.screen.tsx";
import { actionsOn, CARD, card, project, TRACE_LENDS } from "./insight-feed-card.fixture.tsx";

describe("given a card in the owner's Inbox", () => {
  describe('when they choose "Copy directions for your agent" and then "Copy insight ID"', () => {
    /** @scenario "The card menu copies directions and the insight id" */
    it("copies directions naming the REST call and the MCP tool for that insight, then its id", async () => {
      const { host } = renderWithInsightHost({
        element: <InsightsScreen />,
        host: actionsOn(),
        answer: project({ entries: [CARD] }).answer,
      });
      const menu = (await card()).getByRole("button", { name: `More for "${CARD.title}"` });

      await userEvent.click(menu);
      await userEvent.click(
        await screen.findByRole("menuitem", { name: "Copy directions for your agent" }),
      );
      await waitFor(() => expect(host.clipboard).toHaveLength(1));
      await userEvent.click(menu);
      await userEvent.click(await screen.findByRole("menuitem", { name: "Copy insight ID" }));
      await waitFor(() => expect(host.clipboard).toHaveLength(2));

      expect(host.clipboard).toEqual([
        insightAgentDirections({
          endpoint: window.location.origin,
          projectId: "project-1",
          insightId: "insight-1",
        }),
        "insight-1",
      ]);
      expect(host.clipboard[0]).toContain("/api/insights/insight-1");
      expect(host.clipboard[0]).toContain('"project-1" in the X-Project-Id header');
      expect(host.clipboard[0]).toContain("platform_get_insight");
      expect(host.successes.map((notice) => notice.title)).toEqual([
        "Directions copied. Paste them to your agent.",
        "Insight ID copied.",
      ]);
    });
  });
});

describe("given the owner opens their insights", () => {
  describe("when the page draws", () => {
    /** @scenario "The page offers one For your agent entry" */
    it("hands trace's agent menu one For your agent entry that copies directions for all their insights", async () => {
      renderWithInsightHost({
        element: <InsightsScreen />,
        host: actionsOn(),
        answer: project({ entries: [CARD] }).answer,
        lends: TRACE_LENDS,
      });

      const menus = await screen.findAllByTestId("agent-menu");
      expect(menus).toHaveLength(1);
      const props = JSON.parse(menus[0]?.textContent ?? "{}") as AgentActionsMenuProps;
      expect(props.triggerLabel).toBe("For your agent");
      expect(props.langy).toBeNull();
      expect(props.copy.prompt).toBe(
        insightAgentDirections({ endpoint: window.location.origin, projectId: "project-1" }),
      );
      expect(props.copy.prompt).toContain('"project-1" in the X-Project-Id header');
      expect(props.copy.prompt).toContain("platform_list_insights");
    });
  });
});
