/**
 * Spec: modules/data-privacy/specs/pii-read-around-patterns.feature
 */
import { describe, expect, it, vi } from "vitest";

import { MemoryPiiReadAroundCountRepository } from "../../repositories/memory/memory.pii-read-around-count.repository.ts";
import { matcherOf } from "../../rules/pii-read-around.rules.ts";
import { PiiReadAroundCountService } from "../pii-read-around-count.service.ts";

const FILLER = "the train leaves from the last platform and stops at each small town. ".repeat(5);
const SIGNED = "Kind regards,\nOrla Tillemans";
const LETTER = `${FILLER}\n${SIGNED}`;
const PATTERNS = [{ named: "sign_off" }] as const;

function setup() {
  const counts = MemoryPiiReadAroundCountRepository.create();
  const time = { now: Date.parse("2026-12-22T23:30:00Z") };
  const log = { warn: vi.fn() };
  const service = PiiReadAroundCountService.create({
    counts,
    compile: ({ source }) => matcherOf(new RegExp(source, "gu")),
    log,
    now: () => time.now,
  });
  const count = (texts: readonly string[]) =>
    service.count({ projectId: "project-1", texts, patterns: PATTERNS });
  return { counts, service, count, time, log };
}

describe("PiiReadAroundCountService", () => {
  /** @scenario "Count mode says what a config would read and cost per day" */
  it("adds up windows, characters and costs per UTC day", async () => {
    const { service, count, time } = setup();
    await count([LETTER, `${LETTER}\n`, FILLER]);
    await count([LETTER]);
    time.now = Date.parse("2026-12-24T01:00:00Z");
    await count([FILLER]);

    const [first, last, ...others] = await service.findEstimates({
      projectId: "project-1",
      days: 7,
    });
    expect(first).toEqual({
      day: "2026-12-22",
      wholeCharacters: 3 * LETTER.length + 1 + FILLER.length,
      windows: 3,
      characters: 3 * SIGNED.length,
      distinctCharacters: 2 * SIGNED.length,
      unsearchedCharacters: 0,
      ourCostLowNanoUsd: 2 * SIGNED.length * 730,
      ourCostHighNanoUsd: 2 * SIGNED.length * 1_100,
      customerPriceNanoUsd: 3 * SIGNED.length * 500,
    });
    expect(last).toMatchObject({ day: "2026-12-24", windows: 0, customerPriceNanoUsd: 0 });
    expect(others).toEqual([]);
  });

  /** @scenario "Count mode never stops a trace" */
  it("goes on when the counts cannot be kept", async () => {
    const { counts, count, log } = setup();
    vi.spyOn(counts, "add").mockRejectedValue(new Error("down"));

    await expect(count([LETTER])).resolves.toBeUndefined();
    expect(log.warn).toHaveBeenCalledOnce();
    expect(JSON.stringify(log.warn.mock.calls)).not.toContain("Tillemans");
  });
});
