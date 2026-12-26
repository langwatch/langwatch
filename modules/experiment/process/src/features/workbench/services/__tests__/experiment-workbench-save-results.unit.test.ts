/** Saves over a stored board, through the real service and an in-memory repository. */
import { describe, expect, it } from "vitest";

import {
  actor,
  agentOf,
  board,
  boardOf,
  outputs,
  PLACEHOLDER,
  storedBoard,
} from "./experiment-workbench-save.fixture.ts";

const STALE = {
  code: "experiment_stale_workbench_state",
  message: expect.stringMatching(/Reload the page.*read the board again/),
};

describe("given a stored board with results", () => {
  /** @scenario "An incomplete copy of a stored cell keeps the stored cell" */
  it("keeps the stored output and saves the setup beside it", async () => {
    const { save, stored } = await storedBoard();

    await save({ ...boardOf(outputs(PLACEHOLDER, "Second")), name: "Renamed" });

    expect((await stored())?.name).toBe("Renamed");
    expect(agentOf(await stored())).toEqual(["First", "Second"]);
  });

  /** @scenario "A cleared cell is saved as cleared" */
  it("stores no results when none are sent", async () => {
    const { save, stored } = await storedBoard();

    await save(boardOf());

    expect(await stored()).not.toHaveProperty("results");
  });

  /** @scenario "A placeholder that could be one of several rows refuses the save" */
  it.each([{ expectedVersion: 2 }, { expectedVersion: undefined }])(
    "changes nothing and says to reload with expected version $expectedVersion",
    async ({ expectedVersion }) => {
      const { save, stored } = await storedBoard();
      await save(boardOf(outputs("First", "Second")));
      const before = await stored();

      const refused = save({ ...boardOf(outputs(PLACEHOLDER)), name: "Renamed" }, expectedVersion);

      await expect(refused).rejects.toMatchObject({ ...STALE, meta: { currentVersion: 2 } });
      expect(await stored()).toEqual(before);
    },
  );

  /** @scenario "A placeholder that may stand for another result refuses the save" */
  it("changes nothing and says to reload when a placeholder is no copy of its cell", async () => {
    const { save, stored } = await storedBoard();
    const before = await stored();

    const refused = save({ ...boardOf(outputs("First", PLACEHOLDER)), name: "Renamed" });

    await expect(refused).rejects.toMatchObject(STALE);
    expect(await stored()).toEqual(before);
  });

  /** @scenario "A new board stores no placeholder" */
  it("stores a placeholder empty over a board that holds no results", async () => {
    const { save, stored } = await storedBoard();
    await save(boardOf());

    await save(boardOf(outputs(PLACEHOLDER, "Real")));

    expect(agentOf(await stored())).toEqual([null, "Real"]);
  });

  /** @scenario "An output that reads as a placeholder is kept" */
  it("records a run's output whole and keeps it on the next save", async () => {
    const { service, save, stored } = await storedBoard();

    await service.recordWorkbenchRunResults({
      ...board,
      results: outputs(PLACEHOLDER),
      expectedVersion: 1,
      actor,
      commitMessage: "Results from run run-1",
    });
    await save(boardOf(outputs(PLACEHOLDER)));

    expect(agentOf(await stored())).toEqual([PLACEHOLDER]);
  });

  /** @scenario "A save made over an older version says to reload" */
  it("refuses an older version", async () => {
    const { save, stored } = await storedBoard();
    await save({ ...boardOf(outputs("Second")), name: "Newer" }, 1);
    const newer = await stored();

    await expect(save(boardOf(outputs("Late")), 1)).rejects.toMatchObject({
      ...STALE,
      meta: { currentVersion: 2 },
    });
    expect(await stored()).toEqual(newer);
  });
});

describe("given a cell run again that answers with a placeholder", () => {
  /** @scenario "A run that answers with a placeholder ends with its own result" */
  it("keeps the earlier output until the run writes the placeholder it answered", async () => {
    const { service, save, stored } = await storedBoard();
    const answered = {
      ...outputs(PLACEHOLDER),
      runId: "run-2",
      targetMetadata: { agent: [{ cost: 0.02, duration: 5, traceId: "trace-2" }] },
    };

    await save({ ...boardOf(answered), name: "Renamed" }, 1);

    expect((await stored())?.name).toBe("Renamed");
    expect(agentOf(await stored())).toEqual(["First"]);

    await service.recordWorkbenchRunResults({
      ...board,
      results: answered,
      expectedVersion: 2,
      actor,
      commitMessage: "Results from run run-2",
    });
    expect((await stored())?.results).toMatchObject(answered);

    await save(boardOf(answered), 3);
    expect((await stored())?.results).toMatchObject(answered);
  });
});

describe("given a board another writer keeps saving", () => {
  /** @scenario "A save over a board that moved reads the stored results again" */
  it("keeps the newest stored results", async () => {
    const { save, stored, movedAfterEachRead } = await storedBoard();
    movedAfterEachRead(2);

    await save({ ...boardOf(outputs(PLACEHOLDER)), name: "Renamed" });

    expect((await stored())?.name).toBe("Renamed");
    expect(agentOf(await stored())).toEqual(["Moved 2"]);
  });

  /** @scenario "A save over a board that moved reads the stored results again" */
  it.each([
    { copy: "complete", metadata: { cost: 0.02, duration: 5, traceId: "trace-1" } },
    { copy: "costless", metadata: { duration: 5, traceId: "trace-1" } },
  ])("keeps them over a $copy copy of what was read first", async ({ metadata }) => {
    const { save, stored, movedAfterEachRead } = await storedBoard();
    const read = { cost: 0.02, duration: 5, traceId: "trace-1" };
    await save(boardOf({ ...outputs("First"), targetMetadata: { agent: [read] } }));
    movedAfterEachRead(2);

    const copied = { ...outputs("First", "Second"), targetMetadata: { agent: [metadata] } };
    await save({ ...boardOf(copied), name: "Renamed" });

    expect((await stored())?.name).toBe("Renamed");
    expect(agentOf(await stored())).toEqual(["Moved 2", "Second"]);
  });

  /** @scenario "A save over a board that moved reads the stored results again" */
  it("saves a result that the save itself changed", async () => {
    const { save, stored, movedAfterEachRead } = await storedBoard();
    movedAfterEachRead(1);

    await save(boardOf(outputs("Changed")));

    expect(agentOf(await stored())).toEqual(["Changed"]);
  });

  /** @scenario "A save gives up when the board keeps moving" */
  it("is refused after five attempts", async () => {
    const { save, stored, movedAfterEachRead } = await storedBoard();
    const moves = movedAfterEachRead(100);

    await expect(save({ ...boardOf(outputs(PLACEHOLDER)), name: "Renamed" })).rejects.toMatchObject(
      STALE,
    );

    expect(moves()).toBe(5);
    expect((await stored())?.name).toBe("Support");
  });
});

describe("given no saved board", () => {
  /** @scenario "A new board stores no placeholder" */
  it.each(["created", "saved under a new id"])("stores the cell empty when %s", async (how) => {
    const { service } = await storedBoard();
    const command = {
      projectId: board.projectId,
      id: "experiment_2",
      state: boardOf(outputs(PLACEHOLDER, "Real")),
      actor,
    };

    await (how === "created"
      ? service.createEvaluationsV3(command)
      : service.saveWorkbenchState(command));

    const { state } = await service.getWorkbenchState({
      projectId: board.projectId,
      id: "experiment_2",
    });
    expect(agentOf(state)).toEqual([null, "Real"]);
  });
});
