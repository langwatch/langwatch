/**
 * The private probe: the empty capability must show the organisation's reader no row, and only a
 * server that cannot serve LangWatchQL at all answers "not provisioned"; any other failure is
 * undecided and surfaces for the gate to refuse.
 * @see specs/lwql/isolation.feature
 */
import {
  LangWatchQLProvisioningIncompleteError,
  LangWatchQLUnavailableError,
} from "@langwatch/analytics-contract";
import type * as Observability from "@langwatch/observability";
import { beforeEach, describe, expect, it, vi } from "vitest";

const logged = vi.hoisted(() => ({
  lines: [] as { fields: Record<string, unknown>; message: string }[],
}));

vi.mock("@langwatch/observability", async (importActual) => {
  const actual = await importActual<typeof Observability>();
  return {
    ...actual,
    createLogger: () => ({
      info: () => void 0,
      debug: () => void 0,
      error: () => void 0,
      warn: (fields: Record<string, unknown>, message: string) =>
        logged.lines.push({ fields, message }),
    }),
  };
});

import {
  type LangWatchQLExecutionRequest,
  type LangWatchQLExecutionResult,
  LangWatchQLExecutorRepository,
  type LangWatchQLRouter,
} from "../../repositories/langwatch-ql-executor.repository.ts";
import { LangWatchQLPrivateAccessModelProbeService } from "../langwatch-ql-private-access-model-probe.service.ts";

class StubExecutor extends LangWatchQLExecutorRepository {
  readonly requests: LangWatchQLExecutionRequest[] = [];

  constructor(private readonly outcome: () => Promise<LangWatchQLExecutionResult>) {
    super();
  }

  execute(request: LangWatchQLExecutionRequest): Promise<LangWatchQLExecutionResult> {
    this.requests.push(request);
    return this.outcome();
  }
}

const resultOf = (rows: Record<string, unknown>[]): LangWatchQLExecutionResult => ({
  columns: [],
  rows,
  statistics: { elapsedMs: 1, rowsRead: rows.length, bytesRead: 0, rowsReturned: rows.length },
});

function probeOver({ outcome }: { outcome: () => Promise<LangWatchQLExecutionResult> }) {
  const executor = new StubExecutor(outcome);
  const router: LangWatchQLRouter = {
    resolveRoute: () => Promise.resolve({ executor }),
    close: () => Promise.resolve(),
  };
  return { executor, probe: LangWatchQLPrivateAccessModelProbeService.create({ router }) };
}

describe("given a private server probed as the organisation's reader", () => {
  beforeEach(() => {
    logged.lines.length = 0;
  });

  /** @scenario "A routed organisation whose server is provisioned is answered on its own server" */
  it("is provisioned when the empty capability shows no row, and sends exactly that capability", async () => {
    const { executor, probe } = probeOver({ outcome: async () => resultOf([]) });

    expect(await probe.probe({ projectIds: ["project-a"] })).toBe("provisioned");
    expect(executor.requests).toHaveLength(1);
    expect(executor.requests[0]).toMatchObject({ tenantCapability: "", projectIds: [] });
  });

  /** @scenario "An organisation routed to a private ClickHouse that is not provisioned is refused before any SQL runs" */
  it("is not provisioned when the empty capability shows a row", async () => {
    const { probe } = probeOver({ outcome: async () => resultOf([{ visible: 1 }]) });

    expect(await probe.probe({ projectIds: ["project-a"] })).toBe("not_provisioned");
  });

  /** @scenario "An organisation routed to a private ClickHouse that is not provisioned is refused before any SQL runs" */
  it.each([
    ["the reader cannot log in or see traces", () => new LangWatchQLUnavailableError()],
    ["a dataset cannot be read", () => new LangWatchQLProvisioningIncompleteError()],
  ])("is not provisioned when %s", async (_name, failure) => {
    const { probe } = probeOver({ outcome: () => Promise.reject(failure()) });

    expect(await probe.probe({ projectIds: ["project-a"] })).toBe("not_provisioned");
  });

  /** @scenario "A private ClickHouse whose rendered reader is not loaded yet stays refused as not provisioned" */
  it("is not provisioned while the server does not know the reader, though its views exist", async () => {
    const unknownReader = new LangWatchQLUnavailableError({
      message: "LangWatchQL is not set up on this organization's ClickHouse yet.",
    });
    const { probe } = probeOver({ outcome: () => Promise.reject(unknownReader) });

    expect(await probe.probe({ projectIds: ["project-a"] })).toBe("not_provisioned");
  });

  /** @scenario "A private server that cannot be probed refuses rather than falling back" */
  it("rethrows any other failure, so the gate refuses as undecided", async () => {
    const { probe } = probeOver({ outcome: () => Promise.reject(new Error("socket hang up")) });

    await expect(probe.probe({ projectIds: ["project-a"] })).rejects.toThrow("socket hang up");
  });

  /** @scenario "A private server that cannot be probed refuses rather than falling back" */
  it("rethrows a route that cannot be resolved, never answering for the shared server", async () => {
    const router: LangWatchQLRouter = {
      resolveRoute: () => Promise.reject(new Error("no route")),
      close: () => Promise.resolve(),
    };
    const probe = LangWatchQLPrivateAccessModelProbeService.create({ router });

    await expect(probe.probe({ projectIds: ["project-a"] })).rejects.toThrow("no route");
  });

  /** @scenario "Each refusal names its reason in the log" */
  it("logs probe_saw_rows with the pod that answered", async () => {
    const { probe } = probeOver({
      outcome: async () => ({ ...resultOf([{ visible: 1 }]), server: "chi-pod-0" }),
    });

    expect(await probe.probe({ projectIds: ["project-a"] })).toBe("not_provisioned");
    expect(logged.lines[0]?.fields).toMatchObject({
      reason: "probe_saw_rows",
      server: "chi-pod-0",
      projectIds: ["project-a"],
    });
  });

  /** @scenario "Each refusal names its reason in the log" */
  it("logs probe_error_swallowed with the swallowed error and its reasons", async () => {
    const driver = Object.assign(new Error("Authentication failed"), { code: "516" });
    const { probe } = probeOver({
      outcome: () => Promise.reject(new LangWatchQLUnavailableError({ reasons: [driver] })),
    });

    expect(await probe.probe({ projectIds: ["project-a"] })).toBe("not_provisioned");
    expect(logged.lines[0]?.fields).toMatchObject({
      reason: "probe_error_swallowed",
      errorClass: "LangWatchQLUnavailableError",
      reasons: ["Authentication failed"],
      clickhouseCode: "516",
    });
  });

  it("logs nothing where the probe finds the server provisioned or fails otherwise", async () => {
    await probeOver({ outcome: async () => resultOf([]) }).probe.probe({ projectIds: ["a"] });
    await probeOver({ outcome: () => Promise.reject(new Error("socket hang up")) })
      .probe.probe({ projectIds: ["a"] })
      .catch(() => undefined);

    expect(logged.lines).toEqual([]);
  });
});
