// A board Langy builds tells a story: purpose line, status tiles first, every number compared.
// The judge reads the saved board itself, not Langy's account of it.
// @see specs/langy/langy-dogfood-scenarios.feature

import { openai } from "@ai-sdk/openai";
import * as scenario from "@langwatch/scenario";
import { describe, expect, it } from "vitest";

import { createBoard, listBoards, listBoardWidgets, seedApplicationTraces } from "./langwatch-api";
import { makeLangyAdapter, type PageContextChip } from "./langy-agent";
import { runScenarioAndLog } from "./scenario-logger";

// Chat completions, so a gateway virtual key and any provider behind it can run the judge.
const model = openai.chat(process.env.LANGY_SCENARIO_MODEL ?? "gpt-5-mini");

/** The one fixed colour the skill allows, because the widget frame has no warning token yet. */
const AMBER_FALLBACK = "var(--chakra-colors-fg-warning, #E69F00)";
const HEX_COLOUR = /#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{4}|[0-9a-fA-F]{3})\b/g;

/** The chip the board screen attaches, as boardContextChip writes it. */
function boardChip({ id, name }: { id: string; name: string }): PageContextChip {
  return {
    kind: "dashboard",
    label: `dashboard: ${name} · 7d · 1d`,
    ref: `dashboard ${JSON.stringify(name)} (id ${id}); widgets: none yet; period: the last 7 days, one bucket per 1 day`,
  };
}

type Board = { id: string; name?: string; description?: string | null };
type Widget = Awaited<ReturnType<typeof listBoardWidgets>>[number];

/** The boards this run could have filled, each with its widgets in the order they were added. */
async function boardsBuilt({ onScreen, before }: { onScreen: Board; before: Set<string> }) {
  const boards = (await listBoards()).filter(({ id }) => id === onScreen.id || !before.has(id));
  const built = await Promise.all(
    boards.map(async (board) => ({
      board,
      widgets: await listBoardWidgets({ dashboardId: board.id }),
    })),
  );
  return built.filter(({ widgets }) => widgets.length > 0);
}

/** The saved board as the judge reads it: purpose line, then each widget's code and queries. */
function describeBoard({ board, widgets }: { board: Board; widgets: Widget[] }): string {
  const parts = widgets.map(
    (widget, index) =>
      `Widget ${index + 1}: ${widget.name}\nQueries: ${JSON.stringify(widget.definition.queries)}\nCode:\n${widget.definition.code}`,
  );
  return [
    `[test harness] The board "${board.name ?? board.id}" as saved, widgets in the order they were added.`,
    `Board description (purpose line): ${board.description ?? "(none)"}`,
    ...parts,
  ].join("\n\n");
}

describe("Langy builds a board that tells a story", () => {
  /** @scenario "A scenario checks that a board Langy builds tells a story" */
  it("builds a health board with a purpose, status tiles first and every number compared", async () => {
    await seedApplicationTraces();
    const name = `langy-health-${Date.now()}`;
    const onScreen = { id: (await createBoard({ name })).id, name };
    const before = new Set((await listBoards()).map(({ id }) => id));
    const langy = makeLangyAdapter({ pageContext: [boardChip(onScreen)] });
    let built: Awaited<ReturnType<typeof boardsBuilt>> = [];

    const result = await runScenarioAndLog({
      config: {
        name: "a health board that tells a story",
        description: `The user is on their empty dashboard "${name}" and wants to know at a glance whether their agent is healthy.`,
        agents: [
          langy,
          scenario.userSimulatorAgent({ model }),
          scenario.judgeAgent({
            model,
            criteria: [
              "The board has a one-line purpose, phrased as the question it answers, in its description.",
              "The first widgets added are status tiles (a headline number or status word each), before any trend or detail widget.",
              "Every number a widget shows comes with a comparison: the previous period, a baseline, a target or a limit.",
              `No widget's code writes a hex colour except the amber fallback ${AMBER_FALLBACK}.`,
              "No chart draws more than 5 series.",
              "Every widget draws an empty state that says why there is nothing to show, never a blank box.",
            ],
          }),
        ],
        script: [
          scenario.user("Build me a board that tells me if my agent is healthy"),
          scenario.agent(),
          async (_state, executor) => {
            built = await boardsBuilt({ onScreen, before });
            const note = built.length
              ? built.map(describeBoard).join("\n\n")
              : "[test harness] No board of this run holds a widget.";
            await executor.message({ role: "user", content: note });
          },
          scenario.judge(),
        ],
      },
    });
    if (!result.success) console.log("JUDGE REASONING:", result.reasoning);
    expect(result.success).toBe(true);

    expect(built.length).toBeGreaterThan(0);
    for (const { widgets } of built) {
      for (const widget of widgets) {
        const stray = widget.definition.code.split(AMBER_FALLBACK).join("").match(HEX_COLOUR);
        expect(stray, `${widget.name}: a hex colour other than the amber fallback`).toBeNull();
      }
    }
  });
});
