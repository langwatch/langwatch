/**
 * What the editor remembers about leaving an experiment is not workbench content: it is
 * never in what is saved and never a step of undo.
 * @see specs/experiments-v3/experiment-replicate.feature
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { extractPersistedState } from "../../../model/experiments-v3/types/persistence.ts";
import { useEvaluationsV3Store } from "../use-evaluations-v3-store.ts";
import { useWorkbenchLeaving } from "../use-workbench-leaving.ts";

describe("the leaving state", () => {
  beforeEach(() => useEvaluationsV3Store.getState().reset());

  /** @scenario "What the editor remembers about leaving is not saved and not undoable" */
  it("changes neither the saved workbench state nor the undo history", () => {
    const store = useEvaluationsV3Store.getState();
    const savedBefore = JSON.stringify(extractPersistedState(store));
    const pastBefore = useEvaluationsV3Store.temporal.getState().pastStates.length;

    const leaving = useWorkbenchLeaving.getState();
    leaving.countLoad();
    leaving.hold(["ds-1"], true);
    leaving.registerWrites({
      refreshRecords: vi.fn(),
      updateRecord: vi.fn(),
      deleteRecords: vi.fn(),
    });

    expect(JSON.stringify(extractPersistedState(useEvaluationsV3Store.getState()))).toBe(
      savedBefore,
    );
    expect(savedBefore).not.toContain("held");
    expect(savedBefore).not.toContain("loads");
    expect(useEvaluationsV3Store.temporal.getState().pastStates).toHaveLength(pastBefore);
    expect(useWorkbenchLeaving.getState().held).toEqual({ "ds-1": 1 });
    useWorkbenchLeaving.getState().hold(["ds-1"], false);
    expect(useWorkbenchLeaving.getState().held).toEqual({});
  });
});
