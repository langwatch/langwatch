/**
 * Spec: modules/data-privacy/specs/pii-read-around-patterns.feature
 */
import { describe, expect, it, vi } from "vitest";

import { MemoryPiiPieceAnswerRepository } from "../../repositories/memory/memory.pii-piece-answer.repository.ts";
import { PII_LINE_ANSWER_TTL_MS } from "../../rules/pii-line-answers.rules.ts";
import { piiPieceAnswerKey } from "../../rules/pii-piece-answers.rules.ts";
import { PiiPieceAnswersService } from "../pii-piece-answers.service.ts";
import { PiiWindowAnswersService } from "../pii-window-answers.service.ts";

const WINDOW = "Kind regards 🙂 Mira Oldenkamp";
const NAME = { entity_type: "PERSON", start: 16, end: 30, score: 0.9 };
const SCOPE = { projectId: "project-1", entities: ["PERSON"] };

function setup() {
  const time = { now: 0 };
  const repository = MemoryPiiPieceAnswerRepository.create({ now: () => time.now });
  const input = {
    repository,
    key: piiPieceAnswerKey("pepper"),
    model: "model-1",
    metrics: { pieceAnswers: vi.fn() },
    now: () => time.now,
  };
  const windows = PiiWindowAnswersService.create(input);
  const lines = PiiPieceAnswersService.create(input);
  const keep = () => windows.keep({ scope: SCOPE, answers: new Map([[WINDOW, [NAME]]]) });
  const recall = (scope: Parameters<typeof windows.recall>[0]["scope"] = SCOPE) =>
    windows.recall({ scope, windows: [WINDOW] });
  return { time, repository, windows, lines, keep, recall };
}

describe("PiiWindowAnswersService", () => {
  /** @scenario "Kept stretch answers belong to one project, one set of entities and one day" */
  it("answers in the text's own offsets, for one project, its entities and a day", async () => {
    const { time, keep, recall } = setup();
    await keep();

    expect(WINDOW.slice(NAME.start, NAME.end)).toBe("Mira Oldenkamp");
    expect(await recall()).toEqual(new Map([[WINDOW, [NAME]]]));
    expect((await recall({ ...SCOPE, projectId: "project-2" })).size).toBe(0);
    expect((await recall({ ...SCOPE, entities: ["PERSON", "LOCATION"] })).size).toBe(0);
    time.now = PII_LINE_ANSWER_TTL_MS - 1;
    expect((await recall()).size).toBe(1);
    time.now = PII_LINE_ANSWER_TTL_MS;
    expect((await recall()).size).toBe(0);
  });

  /** @scenario "A line's answer never stands for a stretch" */
  it("keeps lines and stretches apart", async () => {
    const { lines, windows, keep, recall } = setup();
    const scope = { ...SCOPE, piiRedactionLevel: "STRICT" as const };
    await lines.rememberLines({ scope, lines: [{ text: WINDOW, findings: [] }], ttlMs: 1_000 });
    expect((await recall()).size).toBe(0);

    await keep();
    await windows.keep({ scope: SCOPE, answers: new Map([["Mira", []]]) });
    expect((await recall()).size).toBe(1);
    expect(await lines.recall({ scope, texts: ["Mira"] })).toEqual([undefined]);
  });

  /** @scenario "Kept stretch answers hold no text" */
  it("stores a hash, entities, places and scores", async () => {
    const { repository, keep } = setup();
    const merge = vi.spyOn(repository, "mergeValues");
    await keep();
    const { entries } = merge.mock.calls[0]![0];

    expect(entries).toEqual([
      { key: expect.stringMatching(/^[0-9a-f]{64}$/), value: `[["PERSON",15,29,0.9]]` },
    ]);
  });

  it("recalls nothing and keeps nothing without the deployment's key", async () => {
    const repository = MemoryPiiPieceAnswerRepository.create();
    const merge = vi.spyOn(repository, "mergeValues");
    const metrics = { pieceAnswers: vi.fn() };
    const windows = PiiWindowAnswersService.create({
      repository,
      key: undefined,
      model: "model-1",
      metrics,
    });
    await windows.keep({ scope: SCOPE, answers: new Map([[WINDOW, [NAME]]]) });

    expect(merge).not.toHaveBeenCalled();
    expect((await windows.recall({ scope: SCOPE, windows: [WINDOW] })).size).toBe(0);
  });
});
