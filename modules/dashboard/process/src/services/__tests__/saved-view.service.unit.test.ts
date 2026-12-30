/**
 * A project's saved views, and who may touch them. Two rules carry weight here.
 */

import { PermissionDeniedError } from "@langwatch/authorization";
import {
  SavedViewNotFoundError,
  SavedViewReorderUnknownIdsError,
} from "@langwatch/dashboard-contract";
import { describe, expect, it } from "vitest";

import type { DashboardService } from "../dashboard.service.ts";
import { SavedViewService } from "../saved-view.service.ts";

const refusal = () =>
  new PermissionDeniedError({
    permission: "traces:view",
    scope: { type: "project", id: "project-olive" },
    denialReason: "personal-project-private",
  });

type Call = { method: string } & Record<string, unknown>;

function serviceWith(
  options: {
    existing?: { id: string; name: string; order: number; userId?: string | null }[];
    count?: number;
    byId?: { id: string; userId: string | null } | null;
    /** The ask refuses, as it does everybody but the owner of a personal project. */
    refusesChanges?: boolean;
  } = {},
) {
  const calls: Call[] = [];
  const rows = options.existing ?? [];
  const repository = {
    count: async (input: Record<string, unknown>) => {
      calls.push({ method: "count", ...input });
      return options.count ?? rows.length;
    },
    findAll: async (input: Record<string, unknown>) => {
      calls.push({ method: "findAll", ...input });
      return rows;
    },
    createMany: async (input: Record<string, unknown>) => {
      calls.push({ method: "createMany", ...input });
    },
    findById: async (input: Record<string, unknown>) => {
      calls.push({ method: "findById", ...input });
      return options.byId === undefined ? { id: "view-1", userId: null } : options.byId;
    },
    delete: async (input: Record<string, unknown>) => {
      calls.push({ method: "delete", ...input });
      return { id: "view-1" };
    },
    update: async (input: Record<string, unknown>) => {
      calls.push({ method: "update", ...input });
      return { id: "view-1" };
    },
    findByIds: async (input: Record<string, unknown>) => {
      calls.push({ method: "findByIds", ...input });
      return rows;
    },
    updateOrder: async (input: Record<string, unknown>) => {
      calls.push({ method: "updateOrder", ...input });
    },
    findLast: async () => null,
    create: async (input: Record<string, unknown>) => {
      calls.push({ method: "create", ...input });
      return { id: "view-new" };
    },
  };
  const authz = {
    authorizeContentPermission: async (input: Record<string, unknown>) => {
      calls.push({ method: "authorizeContentPermission", ...input });
      if (options.refusesChanges) throw refusal();
    },
  };

  return { calls, service: SavedViewService.create({ repository: repository as never, authz }) };
}

const seeded = (names: string[]) =>
  names.map((name, index) => ({ id: `view-${index}`, name, order: index, userId: null }));

describe("SavedViewService.getAll", () => {
  describe("given a caller that does not say whether the project takes writes", () => {
    /** @scenario "A read that seeds defaults must be told whether the project takes writes" */
    it("does not compile, for the views nor the first dashboard", () => {
      const { service } = serviceWith({ count: 0, existing: [] });
      const withoutTheFlag = [
        // @ts-expect-error acceptsWrites is required, so omitting it is a type error
        () => service.getAll({ projectId: "project-1" }),
      ];
      // @ts-expect-error acceptsWrites is required on the dashboard seed too
      const firstDashboard: Parameters<DashboardService["getOrCreateFirst"]>[0] = {
        projectId: "project-1",
      };

      expect(withoutTheFlag).toHaveLength(1);
      expect(firstDashboard.projectId).toBe("project-1");
    });
  });

  describe("given a project that takes no writes (an aggregate)", () => {
    /** @scenario "A read that seeds defaults must be told whether the project takes writes" */
    it("seeds nothing and returns what exists", async () => {
      const { service, calls } = serviceWith({ count: 0, existing: [] });

      await service.getAll({ projectId: "project-1", acceptsWrites: false });

      expect(calls.some((call) => call.method === "createMany")).toBe(false);
      expect(calls.some((call) => call.method === "count")).toBe(false);
    });
  });

  describe("given a project nobody has opened yet", () => {
    /** @scenario A project nobody has opened yet is given the default views */
    it("seeds it with the default views", async () => {
      const { service, calls } = serviceWith({ count: 0, existing: [] });

      await service.getAll({ projectId: "project-1", acceptsWrites: true });

      expect(calls.some((call) => call.method === "createMany")).toBe(true);
    });

    /** @scenario First-visit projects auto-seed and show All Traces plus 4 seed views */
    it("seeds exactly the 5 origin views, in order", async () => {
      const { service, calls } = serviceWith({ count: 0, existing: [] });

      await service.getAll({ projectId: "project-1", acceptsWrites: true });

      const created = calls.find((call) => call.method === "createMany");
      const names = (created?.views as { name: string }[] | undefined)?.map((v) => v.name);
      expect(names).toEqual(["Application", "Evaluations", "Simulations", "Playground", "Gateway"]);
    });
  });

  describe("given a project that already has views", () => {
    /** @scenario A project that already has views gains only the defaults it lacks */
    it("adds only the defaults it is missing, keeping what is there", async () => {
      // Matched by name, so a renamed view is not re-created and the
      // customer's own edits survive.
      const { service, calls } = serviceWith({ existing: seeded(["All"]) });

      await service.getAll({ projectId: "project-1", acceptsWrites: true });

      const created = calls.find((call) => call.method === "createMany");
      const names = (created?.views as { name: string }[] | undefined)?.map((v) => v.name);
      expect(names).not.toContain("All");
      expect(names?.length ?? 0).toBeGreaterThan(0);
    });

    /** @scenario A renamed default is not created again */
    it("writes nothing when it already has every default", async () => {
      const first = serviceWith({ count: 0, existing: [] });
      await first.service.getAll({ projectId: "project-1", acceptsWrites: true });
      const allSeeds = (
        first.calls.find((call) => call.method === "createMany")?.views as
          | { name: string }[]
          | undefined
      )?.map((view) => view.name);

      const { service, calls } = serviceWith({ existing: seeded(allSeeds ?? []) });
      await service.getAll({ projectId: "project-1", acceptsWrites: true });

      expect(calls.some((call) => call.method === "createMany")).toBe(false);
    });
  });

  describe("given the traces-v2 lens kind", () => {
    /** @scenario The traces-v2 lens strip is left alone */
    it("seeds nothing, because that UI brings its own defaults", async () => {
      // Seeding here would double-populate the customer's tab strip.
      const { service, calls } = serviceWith({ count: 0, existing: [] });

      await service.getAll({ projectId: "project-1", acceptsWrites: true, kind: "v2-traces-lens" });

      expect(calls.some((call) => call.method === "createMany")).toBe(false);
    });

    it("still reads that kind's own views", async () => {
      const { service, calls } = serviceWith({ existing: [] });

      await service.getAll({ projectId: "project-1", acceptsWrites: true, kind: "v2-traces-lens" });

      expect(calls.find((call) => call.method === "findAll")?.kind).toBe("v2-traces-lens");
    });
  });

  describe("given no kind at all", () => {
    it("treats it as the legacy one and seeds", async () => {
      const { service, calls } = serviceWith({ count: 0, existing: [] });

      await service.getAll({ projectId: "project-1", acceptsWrites: true });

      expect(calls.some((call) => call.method === "createMany")).toBe(true);
    });
  });
});

describe.each([
  [
    "delete",
    (service: SavedViewService, userId: string) =>
      service.delete({ projectId: "project-1", viewId: "view-1", userId }),
  ],
  [
    "rename",
    (service: SavedViewService, userId: string) =>
      service.rename({ projectId: "project-1", viewId: "view-1", name: "New", userId }),
  ],
])("SavedViewService.%s", (_name, act) => {
  describe("given a view the whole project shares", () => {
    /** @scenario A view the project shares can be changed by any member */
    it("lets any member act on it", async () => {
      const { service } = serviceWith({ byId: { id: "view-1", userId: null } });

      await expect(act(service, "user-1")).resolves.toBeDefined();
    });
  });

  describe("given somebody's personal view", () => {
    /** @scenario A personal view can be changed by its owner */
    it("lets its owner act on it", async () => {
      const { service } = serviceWith({ byId: { id: "view-1", userId: "user-1" } });

      await expect(act(service, "user-1")).resolves.toBeDefined();
    });

    /** @scenario A personal view is refused to everybody else */
    it("refuses anyone else", async () => {
      const { service } = serviceWith({ byId: { id: "view-1", userId: "user-2" } });

      await expect(act(service, "user-1")).rejects.toBeInstanceOf(SavedViewNotFoundError);
    });

    it("refuses without touching the view", async () => {
      const { service, calls } = serviceWith({ byId: { id: "view-1", userId: "user-2" } });

      await act(service, "user-1").catch(() => undefined);

      expect(calls.some((call) => call.method === "delete" || call.method === "update")).toBe(
        false,
      );
    });
  });

  describe("given an id that does not exist", () => {
    /** @scenario The refusal does not reveal that the view exists */
    it("answers exactly as it does for somebody else's view", async () => {
      // Deliberately indistinguishable: a different error here would confirm
      // that the id names a real view belonging to someone else.
      const missing = serviceWith({ byId: null });
      const notMine = serviceWith({ byId: { id: "view-1", userId: "user-2" } });

      const first = await act(missing.service, "user-1").catch((error: Error) => error);
      const second = await act(notMine.service, "user-1").catch((error: Error) => error);

      expect((first as Error).constructor).toBe((second as Error).constructor);
      expect((first as Error).message).toBe((second as Error).message);
    });
  });

  describe("given the view is looked up", () => {
    it("scopes the lookup to the project", async () => {
      const { service, calls } = serviceWith({ byId: { id: "view-1", userId: null } });

      await act(service, "user-1");

      expect(calls.find((call) => call.method === "findById")).toMatchObject({
        id: "view-1",
        projectId: "project-1",
      });
    });
  });
});

describe("SavedViewService.reorder", () => {
  describe("given every id belongs to the project", () => {
    it("writes the new order", async () => {
      const { service, calls } = serviceWith({ existing: seeded(["A", "B"]) });

      await expect(
        service.reorder({ projectId: "project-1", viewIds: ["view-0", "view-1"], userId: "me" }),
      ).resolves.toEqual({ success: true });
      expect(calls.some((call) => call.method === "updateOrder")).toBe(true);
    });
  });

  describe("given an id the project does not have", () => {
    it("refuses and names the ones it could not find", async () => {
      const { service } = serviceWith({ existing: seeded(["A"]) });

      const error = await service
        .reorder({ projectId: "project-1", viewIds: ["view-0", "view-elsewhere"], userId: "me" })
        .catch((caught: SavedViewReorderUnknownIdsError) => caught);

      expect(error).toBeInstanceOf(SavedViewReorderUnknownIdsError);
      expect((error as SavedViewReorderUnknownIdsError).missingIds).toEqual(["view-elsewhere"]);
    });

    /** @scenario Reordering with an id the project does not have changes nothing */
    it("writes no order at all, rather than a partial one", async () => {
      const { service, calls } = serviceWith({ existing: seeded(["A"]) });

      await service
        .reorder({ projectId: "project-1", viewIds: ["view-0", "view-elsewhere"], userId: "me" })
        .catch(() => undefined);

      expect(calls.some((call) => call.method === "updateOrder")).toBe(false);
    });
  });

  describe("given a personal view that belongs to another member", () => {
    /** @scenario "Reordering cannot move another member's personal view" */
    it("refuses it as one this caller does not have, and writes no order", async () => {
      const { service, calls } = serviceWith({
        existing: [
          { id: "view-0", name: "Shared", order: 0, userId: null },
          { id: "view-theirs", name: "Theirs", order: 1, userId: "someone-else" },
        ],
      });

      const error = await service
        .reorder({ projectId: "project-1", viewIds: ["view-0", "view-theirs"], userId: "me" })
        .catch((caught: SavedViewReorderUnknownIdsError) => caught);

      expect(error).toBeInstanceOf(SavedViewReorderUnknownIdsError);
      expect((error as SavedViewReorderUnknownIdsError).missingIds).toEqual(["view-theirs"]);
      expect(calls.some((call) => call.method === "updateOrder")).toBe(false);
    });
  });

  describe("given a personal view that belongs to the caller", () => {
    /** @scenario "Reordering moves my own personal view" */
    it("writes the new order", async () => {
      const { service, calls } = serviceWith({
        existing: [
          { id: "view-0", name: "Shared", order: 0, userId: null },
          { id: "view-mine", name: "Mine", order: 1, userId: "me" },
        ],
      });

      await expect(
        service.reorder({ projectId: "project-1", viewIds: ["view-0", "view-mine"], userId: "me" }),
      ).resolves.toEqual({ success: true });
      expect(calls.some((call) => call.method === "updateOrder")).toBe(true);
    });
  });
});

const WRITES = ["create", "delete", "update", "updateOrder"];

/** Each way a view is changed, by Vera, on a view of this owner (null: the project shares it). */
const changesTo = (owner: string | null) => {
  const view = { id: "view-1", name: "A", order: 0, userId: owner };
  const on = { projectId: "project-olive", userId: "vera" };
  return {
    world: { byId: view, existing: [view] },
    changes: {
      create: (service: SavedViewService) =>
        service.createView({
          projectId: on.projectId,
          actorId: on.userId,
          input: { name: "A", filters: {}, ...(owner === null ? {} : { userId: owner }) },
        }),
      delete: (service: SavedViewService) => service.delete({ ...on, viewId: view.id }),
      rename: (service: SavedViewService) => service.rename({ ...on, viewId: view.id, name: "B" }),
      reorder: (service: SavedViewService) => service.reorder({ ...on, viewIds: [view.id] }),
    },
  };
};

describe.each(["create", "delete", "rename", "reorder"] as const)(
  "SavedViewService: %s asked for by someone who may only look",
  (change) => {
    /** @scenario "PP55 The right looks inside and changes nothing" */
    /** @scenario "PP55b With overseer access on, an overseer looks and changes none of these" */
    it("changes no view the project shares", async () => {
      const { world, changes } = changesTo(null);
      const { service, calls } = serviceWith({ ...world, refusesChanges: true });

      await expect(changes[change](service)).rejects.toBeInstanceOf(PermissionDeniedError);

      expect(calls.filter(({ method }) => WRITES.includes(method))).toEqual([]);
      expect(calls).toContainEqual({
        method: "authorizeContentPermission",
        principal: { type: "user", id: "vera" },
        projectId: "project-olive",
        permission: "traces:view",
      });
    });

    /** @scenario "PP55 The right looks inside and changes nothing" */
    it("keeps her own personal view hers to change", async () => {
      const { world, changes } = changesTo("vera");
      const { service, calls } = serviceWith({ ...world, refusesChanges: true });

      await expect(changes[change](service)).resolves.toBeDefined();

      expect(calls.filter(({ method }) => WRITES.includes(method))).toHaveLength(1);
      expect(calls.some(({ method }) => method === "authorizeContentPermission")).toBe(false);
    });

    /** @scenario "PP55b With overseer access on, an overseer looks and changes none of these" */
    it("changes a shared view for the owner, whom the ask lets through", async () => {
      const { world, changes } = changesTo(null);
      const { service, calls } = serviceWith(world);

      await expect(changes[change](service)).resolves.toBeDefined();

      expect(calls.filter(({ method }) => WRITES.includes(method))).toHaveLength(1);
    });
  },
);
