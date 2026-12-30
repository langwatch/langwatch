/**
 * The private probe: the empty capability must show the organisation's reader no row, and only a
 * server that cannot serve LangWatchQL at all answers "not provisioned"; any other failure is
 * undecided and surfaces for the gate to refuse.
 * @see specs/lwql/isolation.feature
 */
import {
  ClickHouseUnavailableError,
  LangWatchQLProvisioningIncompleteError,
  LangWatchQLUnavailableError,
} from "@langwatch/analytics-contract";
import type { ProjectLwqlKey } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import {
  type LangWatchQLExecutionRequest,
  type LangWatchQLExecutionResult,
  LangWatchQLExecutorRepository,
  type LangWatchQLRouter,
} from "../../repositories/langwatch-ql-executor.repository.ts";
import type { LwqlKeyMapModeResult } from "../../rules/lwql-private-key-map-mode.rules.ts";
import { LangWatchQLCapabilityService } from "../langwatch-ql-capability.service.ts";
import {
  LangWatchQLPrivateAccessModelProbeService,
  type PrivateProbeDeps,
} from "../langwatch-ql-private-access-model-probe.service.ts";

class StubExecutor extends LangWatchQLExecutorRepository {
  readonly requests: LangWatchQLExecutionRequest[] = [];

  constructor(
    private readonly outcome: (
      request: LangWatchQLExecutionRequest,
    ) => Promise<LangWatchQLExecutionResult>,
  ) {
    super();
  }

  execute(request: LangWatchQLExecutionRequest): Promise<LangWatchQLExecutionResult> {
    this.requests.push(request);
    return this.outcome(request);
  }
}

const resultOf = (rows: Record<string, unknown>[]): LangWatchQLExecutionResult => ({
  columns: [],
  rows,
  statistics: { elapsedMs: 1, rowsRead: rows.length, bytesRead: 0, rowsReturned: rows.length },
});

const ORGANIZATION = "org-a";
const POSTGRES_MODE: LwqlKeyMapModeResult = { kind: "mode", mode: "postgres" };
const PUSHED_MODE: LwqlKeyMapModeResult = { kind: "mode", mode: "pushed" };

function probeOver({
  outcome,
  mode = PUSHED_MODE,
  keys = [],
}: {
  outcome: (request: LangWatchQLExecutionRequest) => Promise<LangWatchQLExecutionResult>;
  mode?: LwqlKeyMapModeResult;
  keys?: ProjectLwqlKey[];
}) {
  const executor = new StubExecutor(outcome);
  const router: LangWatchQLRouter = {
    resolveRoute: () => Promise.resolve({ executor }),
    close: () => Promise.resolve(),
  };
  return {
    executor,
    probe: LangWatchQLPrivateAccessModelProbeService.create({
      router,
      keyMapModeOf: () => mode,
      projects: createApiFixture<PrivateProbeDeps["projects"]>({
        findLwqlKeysByOrganization: async () => keys,
        findOrganizationIds: async ({ projectIds }) =>
          projectIds.map((id) => ({ id, organizationId: ORGANIZATION })),
      }),
    }),
  };
}

describe("given a private server probed as the organisation's reader", () => {
  /** @scenario "A routed organisation whose server is provisioned is answered on its own server" */
  it("is provisioned when the empty capability shows no row, and sends exactly that capability", async () => {
    const { executor, probe } = probeOver({ outcome: async () => resultOf([]) });

    expect(await probe.probe({ projectIds: ["project-a"], organizationId: ORGANIZATION })).toBe(
      "provisioned",
    );
    expect(executor.requests).toHaveLength(1);
    expect(executor.requests[0]).toMatchObject({ tenantCapability: "", projectIds: [] });
  });

  /** @scenario "An organisation routed to a private ClickHouse that is not provisioned is refused before any SQL runs" */
  it("is not provisioned when the empty capability shows a row", async () => {
    const { probe } = probeOver({ outcome: async () => resultOf([{ visible: 1 }]) });

    expect(await probe.probe({ projectIds: ["project-a"], organizationId: ORGANIZATION })).toBe(
      "not_provisioned",
    );
  });

  /** @scenario "An organisation routed to a private ClickHouse that is not provisioned is refused before any SQL runs" */
  it.each([
    ["the reader cannot log in or see traces", () => new LangWatchQLUnavailableError()],
    ["a dataset cannot be read", () => new LangWatchQLProvisioningIncompleteError()],
  ])("is not provisioned when %s", async (_name, failure) => {
    const { probe } = probeOver({ outcome: () => Promise.reject(failure()) });

    expect(await probe.probe({ projectIds: ["project-a"], organizationId: ORGANIZATION })).toBe(
      "not_provisioned",
    );
  });

  /** @scenario "A private ClickHouse whose rendered reader is not loaded yet stays refused as not provisioned" */
  it("is not provisioned while the server does not know the reader, though its views exist", async () => {
    const unknownReader = new LangWatchQLUnavailableError({
      message: "LangWatchQL is not set up on this organization's ClickHouse yet.",
    });
    const { probe } = probeOver({ outcome: () => Promise.reject(unknownReader) });

    expect(await probe.probe({ projectIds: ["project-a"], organizationId: ORGANIZATION })).toBe(
      "not_provisioned",
    );
  });

  /** @scenario "A private server that cannot be probed refuses rather than falling back" */
  it("rethrows any other failure, so the gate refuses as undecided", async () => {
    const { probe } = probeOver({ outcome: () => Promise.reject(new Error("socket hang up")) });

    await expect(
      probe.probe({ projectIds: ["project-a"], organizationId: ORGANIZATION }),
    ).rejects.toThrow("socket hang up");
  });

  /** @scenario "A run while the link is down is refused unavailable" */
  it("rethrows a pushed server that does not answer, never recording it as not provisioned", async () => {
    const unreachable = new LangWatchQLUnavailableError({
      reasons: [new ClickHouseUnavailableError()],
    });
    const { probe } = probeOver({ outcome: () => Promise.reject(unreachable) });

    await expect(
      probe.probe({ projectIds: ["project-a"], organizationId: ORGANIZATION }),
    ).rejects.toBe(unreachable);
  });

  /** @scenario "A private server that cannot be probed refuses rather than falling back" */
  it("rethrows a route that cannot be resolved, never answering for the shared server", async () => {
    const router: LangWatchQLRouter = {
      resolveRoute: () => Promise.reject(new Error("no route")),
      close: () => Promise.resolve(),
    };
    const probe = LangWatchQLPrivateAccessModelProbeService.create({
      router,
      keyMapModeOf: () => PUSHED_MODE,
      projects: createApiFixture<PrivateProbeDeps["projects"]>({}),
    });

    await expect(
      probe.probe({ projectIds: ["project-a"], organizationId: ORGANIZATION }),
    ).rejects.toThrow("no route");
  });
});

describe("given a postgres-mode private organisation probed for its key row", () => {
  const KEY = { id: "project-a", lwqlKey: "lwql-a" };
  const plainHash = LangWatchQLCapabilityService.create().tenantCapability({ secret: KEY.lwqlKey });

  it("when its reader sees exactly one row under a live project's plain hash, then it is provisioned", async () => {
    const { executor, probe } = probeOver({
      mode: POSTGRES_MODE,
      keys: [{ id: "aggregate", lwqlKey: "" }, KEY],
      outcome: async (request) =>
        resultOf(request.sql.includes("lwql_project_keys") ? [{ KeyHash: plainHash }] : []),
    });

    expect(await probe.probe({ projectIds: ["project-a"], organizationId: ORGANIZATION })).toBe(
      "provisioned",
    );
    expect(executor.requests[1]).toMatchObject({
      tenantCapability: plainHash,
      projectIds: [KEY.id],
    });
  });

  it("when its reader sees no row, as on a customer-run server holding only pushed rows, then it is not provisioned", async () => {
    const { probe } = probeOver({
      mode: POSTGRES_MODE,
      keys: [KEY],
      outcome: async () => resultOf([]),
    });

    expect(await probe.probe({ projectIds: ["project-a"], organizationId: ORGANIZATION })).toBe(
      "not_provisioned",
    );
  });

  /** @scenario "A postgres-mode organisation with no live project is answered as today" */
  it("when it has no live project with a key, then the key-row read is skipped and it is provisioned", async () => {
    const { executor, probe } = probeOver({
      mode: POSTGRES_MODE,
      keys: [{ id: "aggregate", lwqlKey: "" }],
      outcome: async () => resultOf([]),
    });

    expect(await probe.probe({ projectIds: ["project-a"], organizationId: ORGANIZATION })).toBe(
      "provisioned",
    );
    expect(executor.requests.map((request) => request.sql)).toEqual([
      "SELECT 1 AS visible FROM traces LIMIT 1",
    ]);
  });

  it("when the organisation is pushed, then no key row is read at all", async () => {
    const { executor, probe } = probeOver({
      mode: PUSHED_MODE,
      keys: [KEY],
      outcome: async () => resultOf([]),
    });

    await probe.probe({ projectIds: ["project-a"], organizationId: ORGANIZATION });

    expect(executor.requests).toHaveLength(1);
  });
});

describe("given a placement probed for its key row in postgres mode", () => {
  /** @scenario "A placement is judged by the key of an organisation on it" */
  it.each([
    ["is provisioned when the reader sees that key's row", true, "provisioned"],
    ["is not provisioned when it sees none", false, "not_provisioned"],
  ])("%s, reading the keys of the run's own organisation", async (_name, isSeen, answer) => {
    const askedFor: string[] = [];
    const executor = new StubExecutor(async (request) =>
      resultOf(isSeen && request.sql.includes("lwql_project_keys") ? [{ KeyHash: "seen" }] : []),
    );
    const probe = LangWatchQLPrivateAccessModelProbeService.create({
      router: { resolveRoute: async () => ({ executor }), close: async () => undefined },
      keyMapModeOf: () => POSTGRES_MODE,
      projects: createApiFixture<PrivateProbeDeps["projects"]>({
        findOrganizationIds: async ({ projectIds }) =>
          projectIds.map((id) => ({ id, organizationId: "org-on-placement" })),
        findLwqlKeysByOrganization: async ({ organizationId }) => {
          askedFor.push(organizationId);
          const isOwner = organizationId === "org-on-placement";
          return isOwner ? [{ id: "project-a", lwqlKey: "lwql-a" }] : [];
        },
      }),
    });

    expect(
      await probe.probe({ projectIds: ["project-a"], organizationId: "placement_probe" }),
    ).toBe(answer);
    expect(askedFor).toEqual(["placement_probe", "org-on-placement"]);
  });
});
