/** Spec: modules/data-privacy/specs/pii-local-names.feature */
import { describe, expect, it } from "vitest";

import { NAME_SLICE } from "../../rules/pii-local-check.rules.ts";
import { PiiLocalCheckService } from "../pii-local-check.service.ts";

const options = { piiRedactionLevel: "STRICT", effectivePiiLevel: "strict" } as const;
const itemOf = (text: string) => ({ text, isNameExempt: false });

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

/** Past its first check, which prepares the lists in turns of its own. */
async function preparedService(): Promise<PiiLocalCheckService> {
  const service = PiiLocalCheckService.create();
  await service.clear({ items: [itemOf("Julia Brandt")], options });
  return service;
}

describe("given the check of a batch in this process", () => {
  /** @scenario "A batch of many texts leaves the event loop its turns" */
  it("gives the event loop a turn every 50,000 characters of short texts", async () => {
    const line = "The order arrived late and the box was open. ";
    const items = Array.from({ length: Math.ceil((4 * NAME_SLICE) / line.length) }, () =>
      itemOf(line),
    );

    const service = await preparedService();

    const turns = await turnsDuring(() => service.clear({ items, options }));

    expect(turns).toBeGreaterThanOrEqual(3);
  });

  /** @scenario "A batch of many texts leaves the event loop its turns" */
  it("gives a turn between two texts just under 50,000 characters", async () => {
    const items = [1, 2].map(() => itemOf("a ".repeat(NAME_SLICE / 2 - 1)));

    const service = await preparedService();

    const turns = await turnsDuring(() => service.clear({ items, options }));

    expect(turns).toBeGreaterThanOrEqual(1);
  });

  /** @scenario "A name at the end of a slice of a long text is found whole" */
  it.each([100, 200, 201, 202, 203, 204, 205, 206, 400])(
    "finds a name %i characters before the limit with no space to cut at",
    async (left) => {
      const before = "a".repeat(NAME_SLICE - left);
      const items = [itemOf(`${before}我叫王小明。${"a".repeat(1_000)}`)];

      const { texts } = await PiiLocalCheckService.create().clear({ items, options });

      expect(texts).toEqual([`${before}我叫[PERSON]。${"a".repeat(1_000)}`]);
    },
  );

  /** @scenario "A name at the end of a slice of a long text is found whole" */
  it("cuts a long text between sentences, never inside a name", async () => {
    const sentence = "The order was late. ";
    const start = "My name is Julia";
    const before = sentence.repeat(Math.floor((NAME_SLICE - start.length) / sentence.length));
    const text = `${before}My name is Julia Brandt and I live in Rotterdam.`;

    const { texts } = await PiiLocalCheckService.create().clear({ items: [itemOf(text)], options });

    expect(before.length + start.length).toBeLessThanOrEqual(NAME_SLICE);
    expect(before.length + start.length + " Brandt".length).toBeGreaterThan(NAME_SLICE);
    expect(texts).toEqual([`${before}My name is [PERSON] and I live in [LOCATION].`]);
  });
});
