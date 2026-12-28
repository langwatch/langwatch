/** Spec: modules/data-privacy/specs/pii-local-names.feature */
import { describe, expect, it } from "vitest";

import { PiiFirstUseService } from "../pii-first-use.service.ts";

const segmenter = new Intl.Segmenter("zh", { granularity: "word" });

/** Runs `work` and counts the turns the event loop took meanwhile. */
async function turnsDuring(work: () => Promise<unknown>): Promise<number> {
  let turns = 0;
  let isDone = false;
  const count = () => {
    if (isDone) return;
    turns += 1;
    setImmediate(count);
  };
  setImmediate(count);
  await work();
  isDone = true;
  return turns;
}

describe("PiiFirstUseService", () => {
  describe("given a process that has checked no text yet", () => {
    /** @scenario "The first check of a process gives other work its turns" */
    it("gives turns before the first names are looked for, and none later", async () => {
      const firstUse = PiiFirstUseService.create();

      const first = await turnsDuring(() => firstUse.forLocalCheck({ segmenter }));
      const later = await turnsDuring(() => firstUse.forLocalCheck({ segmenter }));

      expect(first).toBeGreaterThanOrEqual(4);
      expect(later).toBeLessThan(2);
    });

    /** @scenario "The first check of a process gives other work its turns" */
    it("gives turns before each named pattern is searched, and none later", async () => {
      const firstUse = PiiFirstUseService.create();
      const patterns = [{ named: "sign_off" }, { named: "full_name" }] as const;

      const one = await turnsDuring(() => firstUse.forPatterns({ patterns: [patterns[0]] }));
      const other = await turnsDuring(() => firstUse.forPatterns({ patterns }));
      const later = await turnsDuring(() => firstUse.forPatterns({ patterns }));

      expect(one).toBeGreaterThanOrEqual(4);
      expect(other).toBeGreaterThanOrEqual(4);
      expect(later).toBeLessThan(2);
    });

    it("needs none for a rule's own expression", async () => {
      const pattern = { pattern: "Contact:", unit: "characters", before: 0, after: 9 } as const;
      const work = () => PiiFirstUseService.create().forPatterns({ patterns: [pattern] });

      expect(await turnsDuring(work)).toBeLessThan(2);
    });
  });
});
