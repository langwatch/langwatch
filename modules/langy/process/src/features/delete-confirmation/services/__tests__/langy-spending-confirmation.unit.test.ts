/**
 * The card for a request that spends, through the real REST runtime over memory twins.
 * @vitest-environment node
 * @see specs/langy/langy-spending-confirmation.feature
 */
import { memorySessionState } from "@langwatch/process-stores";
import { beforeEach, describe, expect, it } from "vitest";

import { LangyDeleteConfirmationMemoryRepository } from "../../../../repositories/memory/memory.langy-delete-confirmation.repository.ts";
import { deleteConfirmationFixture } from "./delete-confirmation.fixture.ts";

const ANGRY = { name: "Angry customers", dailyCapUsd: 5 };

let langy: ReturnType<typeof deleteConfirmationFixture>;

beforeEach(async () => {
  const now = () => 1_760_000_000_000;
  langy = deleteConfirmationFixture({
    store: memorySessionState({ now }),
    confirmations: LangyDeleteConfirmationMemoryRepository.create({ now }),
    projectId: "proj_spending",
    now,
  });
  await langy.bindKey("turn1", "turn_1");
});

describe("given Langy asks to create something that spends", () => {
  /** @scenario "Creating an online evaluation waits for a click" */
  it("shows a card with its name and cost, and no id it does not have yet", async () => {
    const answer = await langy.createEvaluator(ANGRY);

    expect(answer).toMatchObject({ status: 409, body: { code: "langy_confirmation_required" } });
    expect(answer.body.message).toBe(
      'Creating needs a confirmation click. A confirmation card for evaluator "Angry customers" ' +
        "is now shown to the user. Wait for their answer; after they choose Yes, run the same " +
        "command again.",
    );
    expect(langy.started).toEqual([
      expect.objectContaining({
        questions: [
          expect.objectContaining({
            question: 'Create evaluator "Angry customers"? It stops at $5 a day.',
            options: [{ label: "Yes, create" }, { label: "No, don't" }],
            allowOther: false,
          }),
        ],
      }),
    ]);
    expect(langy.created).toEqual([]);
  });

  /** @scenario "A click on Yes lets the same create run once" */
  it("runs the same request once after a Yes", async () => {
    await langy.createEvaluator(ANGRY);
    await langy.answerNewest("Yes, create");

    const first = await langy.createEvaluator(ANGRY);
    const second = await langy.createEvaluator(ANGRY);

    expect([first.status, second.status]).toEqual([200, 409]);
    expect(langy.created).toEqual(["Angry customers"]);
  });

  /** @scenario "A click does not cover a create that says something else" */
  it("shows a second card when the request costs more", async () => {
    await langy.createEvaluator(ANGRY);
    await langy.answerNewest("Yes, create");

    const raised = await langy.createEvaluator({ ...ANGRY, dailyCapUsd: 500 });

    expect(raised.status).toBe(409);
    expect(langy.started).toHaveLength(2);
    expect(langy.started[1]?.questions?.[0]?.question).toContain("$500 a day");
    expect(langy.created).toEqual([]);
  });

  /** @scenario "The card shows what it costs a day when that was just estimated" */
  it("says what it is expected to cost before where it stops", async () => {
    langy.estimateAs("About $2.40 a day.");

    await langy.createEvaluator(ANGRY);

    expect(langy.started[0]?.questions?.[0]?.question).toBe(
      'Create evaluator "Angry customers"? About $2.40 a day. It stops at $5 a day.',
    );
  });

  /** @scenario "A click still counts when the price it showed is no longer known" */
  it("runs after a Yes once the price it showed is gone", async () => {
    langy.estimateAs("About $2.40 a day.");
    await langy.createEvaluator(ANGRY);
    await langy.answerNewest("Yes, create");
    langy.estimateAs(undefined);

    expect((await langy.createEvaluator(ANGRY)).status).toBe(200);
  });

  /** @scenario "Raising the cost of an online evaluation that is on waits for a click" */
  it("asks what a change does, before the name of what it changes", async () => {
    await langy.createEvaluator({ ...ANGRY, change: "raise the daily limit from $1 to $5" });

    expect(langy.started[0]?.questions?.[0]).toMatchObject({
      question:
        'Raise the daily limit from $1 to $5 for evaluator "Angry customers"? It stops at $5 a day.',
      options: [{ label: "Yes, change" }, { label: "No, don't" }],
    });
  });

  /** @scenario "A create that fails half way needs a new click" */
  it("does not give the click back when the create fails after it wrote something", async () => {
    await langy.createEvaluator(ANGRY);
    await langy.answerNewest("Yes, create");
    langy.failNextCreate();

    const failed = await langy.createEvaluator(ANGRY);
    const retried = await langy.createEvaluator(ANGRY);

    expect([failed.status, retried.status]).toEqual([500, 409]);
    expect(langy.created).toEqual(["Angry customers"]);
  });

  it("creates nothing after a No", async () => {
    await langy.createEvaluator(ANGRY);
    await langy.answerNewest("No, don't");

    expect((await langy.createEvaluator(ANGRY)).status).toBe(409);
    expect(langy.created).toEqual([]);
  });

  /** @scenario "A key that belongs to no conversation cannot switch anything on" */
  it("refuses a key with no conversation, with no card", async () => {
    const answer = await langy.createEvaluator(ANGRY, "unbound");

    expect(answer).toMatchObject({ status: 409, body: { code: "langy_confirmation_required" } });
    expect(langy.started).toEqual([]);
  });

  /** @scenario "Langy asks before spending in a team conversation too" */
  it("asks a team conversation's key, which no person owns, and runs it once after a Yes", async () => {
    await langy.bindKey("team", "turn_1");

    const refused = await langy.createEvaluator(ANGRY, "team");

    expect(refused).toMatchObject({ status: 409, body: { code: "langy_confirmation_required" } });
    expect(langy.started).toHaveLength(1);
    expect(langy.created).toEqual([]);

    await langy.answerNewest("Yes, create");

    expect((await langy.createEvaluator(ANGRY, "team")).status).toBe(200);
    expect(langy.created).toEqual(["Angry customers"]);
  });

  /** @scenario "Other keys switch things on without a click" */
  it("runs a person's own key with no card", async () => {
    expect((await langy.createEvaluator(ANGRY, "personal")).status).toBe(200);
    expect(langy.started).toEqual([]);
  });
});
