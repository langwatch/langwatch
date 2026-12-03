/**
 * @vitest-environment node
 * Spec: packages/eventing/specs/own-event-store.feature
 */
import { describe, expect, it, vi } from "vitest";

import { createTenantId } from "../../domain/tenantId.ts";
import type { Event } from "../../domain/types.ts";
import type { FoldProjectionDefinition } from "../foldProjection.types.ts";
import { FoldProjectionExecutor } from "../foldProjectionExecutor.ts";

const COUNTED = "lw.test.counted";
const context = { aggregateId: "run-1", tenantId: createTenantId("project-1") };

function counted(id: string, occurredAt: number): Event {
  return {
    id,
    aggregateId: "run-1",
    aggregateType: "run",
    tenantId: createTenantId("project-1"),
    type: COUNTED,
    version: "2026-12-02",
    createdAt: occurredAt,
    occurredAt,
    data: {},
  };
}

function counter({
  history,
  canDelete,
}: {
  history: Event[];
  canDelete: boolean;
}): FoldProjectionDefinition<{ count: number }> & {
  store: { store: ReturnType<typeof vi.fn>; delete?: ReturnType<typeof vi.fn> };
} {
  return {
    name: "counter",
    version: "2026-12-02",
    LastEventOccurredAtKey: "lastEventOccurredAt",
    eventTypes: [COUNTED],
    init: () => ({ count: 0 }),
    apply: (state) => ({ count: state.count + 1 }),
    eventLoader: async () => history,
    store: {
      store: vi.fn(async () => undefined),
      get: async () => ({ kind: "empty" }),
      ...(canDelete ? { delete: vi.fn(async () => undefined) } : {}),
    },
  };
}

describe("FoldProjectionExecutor.refoldRemaining", () => {
  describe("given events left after an erase", () => {
    it("deletes the old state, then stores one folded from init with only their ids", async () => {
      const fold = counter({ history: [counted("e1", 1), counted("e3", 3)], canDelete: true });

      const result = await new FoldProjectionExecutor().refoldRemaining(fold, context);

      expect(result).toEqual({ refolded: 2 });
      expect(fold.store.store).toHaveBeenCalledWith(
        { count: 2 },
        expect.objectContaining({ appliedEventIds: ["e1", "e3"] }),
      );
      expect(fold.store.delete).toHaveBeenCalledWith("run-1", context);
      expect(fold.store.delete?.mock.invocationCallOrder[0]).toBeLessThan(
        fold.store.store.mock.invocationCallOrder[0] ?? 0,
      );
    });
  });

  describe("given no events left", () => {
    it("deletes the folded state", async () => {
      const fold = counter({ history: [], canDelete: true });

      const result = await new FoldProjectionExecutor().refoldRemaining(fold, context);

      expect(result).toEqual({ refolded: 0 });
      expect(fold.store.delete).toHaveBeenCalledWith("run-1", context);
      expect(fold.store.store).not.toHaveBeenCalled();
    });

    /** @scenario "A rebuild with no events left over a store that cannot delete is refused by name" */
    it("refuses by name when the store cannot delete", async () => {
      const fold = counter({ history: [], canDelete: false });

      await expect(
        new FoldProjectionExecutor().refoldRemaining(fold, context),
      ).rejects.toMatchObject({ name: "ConfigurationError", message: /counter/ });
      expect(fold.store.store).not.toHaveBeenCalled();
    });
  });
});
