import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { Temporal } from "@langwatch/time";
import { describe, expect, it, vi } from "vitest";

import type {
  IngestionPullLifecycleChannel,
  IngestionPullTenantResolver,
} from "../../features/ingestion-pull/services/ingestion-pull-lifecycle.service.ts";
import { IngestionPullLifecycleService } from "../../features/ingestion-pull/services/ingestion-pull-lifecycle.service.ts";
import {
  IngestionPullLifecycleRepository,
  type IngestionPullLifecycleSource,
} from "../../repositories/ingestion-pull-lifecycle.repository.ts";
import type { GovernanceDiagnosticsSink } from "../governance-policy.service.ts";

const source = (
  overrides: Partial<IngestionPullLifecycleSource> = {},
): IngestionPullLifecycleSource => ({
  id: "source-1",
  organizationId: "org-1",
  status: "active",
  pullSchedule: "*/5 * * * *",
  pollerCursor: { page: 2 },
  updatedAt: Temporal.Instant.fromEpochMilliseconds(1_000),
  archivedAt: null,
  ...overrides,
});

class MemoryLifecycleRepository extends IngestionPullLifecycleRepository {
  constructor(private readonly sources: IngestionPullLifecycleSource[]) {
    super();
  }

  readonly askedFor: string[][] = [];

  async findForReconciliation({
    processKeys,
  }: {
    processKeys: string[];
  }): Promise<IngestionPullLifecycleSource[]> {
    this.askedFor.push(processKeys);
    return this.sources;
  }
}

const projects = createApiFixture<ProjectApi>({
  findInternalIds: async () => ["gov-1"],
});

class FixedTenant implements IngestionPullTenantResolver {
  async resolveTenantId(organizationId: string): Promise<string> {
    return `project:${organizationId}`;
  }
}

class RecordingCommand implements IngestionPullLifecycleChannel {
  readonly configure = vi.fn();
  readonly disable = vi.fn();
}

class RecordingDiagnostics implements GovernanceDiagnosticsSink {
  readonly warn = vi.fn();
}

describe("IngestionPullLifecycleService", () => {
  it("configures an active source with a stable version and serialised cursor", async () => {
    const commands = new RecordingCommand();
    const service = IngestionPullLifecycleService.create({
      repository: new MemoryLifecycleRepository([]),
      projects,
      tenant: new FixedTenant(),
      commands,
      now: () => 2_000,
    });

    await service.sync(source());

    expect(commands.configure).toHaveBeenCalledWith({
      tenantId: "project:org-1",
      occurredAt: 2_000,
      sourceId: "source-1",
      cron: "*/5 * * * *",
      configVersion: "1000:active:*/5 * * * *:live",
      cursor: '{"page":2}',
    });
    expect(commands.disable).not.toHaveBeenCalled();
  });

  it("disables an archived source", async () => {
    const commands = new RecordingCommand();
    const service = IngestionPullLifecycleService.create({
      repository: new MemoryLifecycleRepository([]),
      projects,
      tenant: new FixedTenant(),
      commands,
      now: () => 2_000,
    });

    await service.sync(source({ archivedAt: Temporal.Instant.fromEpochMilliseconds(1_500) }));

    expect(commands.disable).toHaveBeenCalledWith({
      tenantId: "project:org-1",
      occurredAt: 2_000,
      sourceId: "source-1",
      configVersion: "1000:active:*/5 * * * *:1500",
    });
    expect(commands.configure).not.toHaveBeenCalled();
  });

  it("continues reconciliation and reports each failed source", async () => {
    const commands = new RecordingCommand();
    commands.configure.mockRejectedValueOnce(new Error("pipeline unavailable"));
    const diagnostics = new RecordingDiagnostics();
    const service = IngestionPullLifecycleService.create({
      repository: new MemoryLifecycleRepository([
        source({ id: "source-failed" }),
        source({ id: "source-ok" }),
      ]),
      projects,
      tenant: new FixedTenant(),
      commands,
      diagnostics,
    });

    await expect(service.reconcile({ findPullProcessKeys: async () => [] })).resolves.toEqual({
      reconciled: 1,
      failed: 1,
    });
    expect(diagnostics.warn).toHaveBeenCalledWith(expect.stringContaining("next boot retries"), {
      sourceId: "source-failed",
      error: new Error("pipeline unavailable"),
    });
  });

  it("reads processes only under the live Governance projects the project module names", async () => {
    const repository = new MemoryLifecycleRepository([]);
    const service = IngestionPullLifecycleService.create({
      repository,
      projects,
      tenant: new FixedTenant(),
      commands: new RecordingCommand(),
    });
    const findPullProcessKeys = vi.fn(async () => ["source-with-removed-schedule"]);

    await service.reconcile({ findPullProcessKeys });

    expect(findPullProcessKeys).toHaveBeenCalledWith({ projectIds: ["gov-1"] });
    expect(repository.askedFor).toEqual([["source-with-removed-schedule"]]);
  });

  it("asks for no process keys when no Governance project exists", async () => {
    const repository = new MemoryLifecycleRepository([]);
    const service = IngestionPullLifecycleService.create({
      repository,
      projects: createApiFixture<ProjectApi>({ findInternalIds: async () => [] }),
      tenant: new FixedTenant(),
      commands: new RecordingCommand(),
    });
    const findPullProcessKeys = vi.fn(async () => []);

    await service.reconcile({ findPullProcessKeys });

    expect(findPullProcessKeys).not.toHaveBeenCalled();
    expect(repository.askedFor).toEqual([[]]);
  });
});
