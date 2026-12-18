/**
 * An outside agent reads its person's own insights through the REST routes, with the
 * configured key.
 * @see modules/insight/specs/insight-feed-card-actions.feature
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { initConfig } from "../config.ts";
import { handleGetInsight } from "../tools/get-insight.ts";
import { handleListInsights } from "../tools/list-insights.ts";

const ENDPOINT = "https://test.langwatch.ai";
const API_KEY = "sk-lw-personal-test";

const INSIGHT = {
  id: "insight_1",
  title: "Checkout errors doubled",
  body: "Checkout errors doubled overnight.",
  tone: "bad",
  topic: null,
  validDays: 7,
  lwql: null,
  board: { id: "dashboard_1", name: "Checkout", widget: null },
  filedVia: "run",
  actions: [
    { id: "a_0123456789", label: "Fix it", prompt: "Roll back the deploy" },
    { id: "a_abcdefabcd", label: "Not needed", prompt: "" },
  ],
  draft: { body: "Rolling back the deploy.", header: "Message to #ops" },
  filedAt: Date.UTC(2026, 11, 18),
  renewedAt: null,
  seenAt: null,
  archivedAt: null,
  keptAt: null,
  postponedUntil: null,
};

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  initConfig({ apiKey: API_KEY, endpoint: ENDPOINT });
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function answers(body: unknown) {
  fetchMock.mockResolvedValueOnce({
    ok: true,
    status: 200,
    text: async () => JSON.stringify(body),
    json: async () => body,
  });
}

/** What each call asked for: its method, its address and the key it carried. */
function requests() {
  return fetchMock.mock.calls.map(([url, init]) => ({
    method: init.method,
    url,
    key: init.headers["X-Auth-Token"],
  }));
}

describe("given the MCP server is configured with an API key", () => {
  describe("when platform_list_insights and platform_get_insight are called", () => {
    /** @scenario "The MCP tools read your insights through the REST routes" */
    it("calls GET /api/v1/insights and GET /api/v1/insights/{insightId} with that key", async () => {
      answers([INSIGHT]);
      answers(INSIGHT);

      await handleListInsights();
      await handleGetInsight({ insightId: "insight_1" });

      expect(requests()).toEqual([
        { method: "GET", url: `${ENDPOINT}/api/v1/insights`, key: API_KEY },
        { method: "GET", url: `${ENDPOINT}/api/v1/insights/insight_1`, key: API_KEY },
      ]);
    });
  });

  describe("when an insight is read in full", () => {
    it("shows its text, each action's prompt and its draft under its header", async () => {
      answers(INSIGHT);

      const text = await handleGetInsight({ insightId: "insight_1" });

      expect(text).toContain("# Checkout errors doubled");
      expect(text).toContain("- **Fix it**: Roll back the deploy");
      expect(text).toContain("- **Not needed**: marks it done");
      expect(text).toContain("## Draft (Message to #ops)");
      expect(text).toContain("Rolling back the deploy.");
    });
  });

  describe("when the key owner has no insights", () => {
    it("says so", async () => {
      answers([]);

      expect(await handleListInsights()).toContain("You have no insights in this project.");
    });
  });
});
