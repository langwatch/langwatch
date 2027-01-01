/**
 * A short failed read of the operator store, through the real service graph with no shared cache,
 * as production runs it: the two hosted model switches the judge reads, for three organizations.
 * Spec: modules/feature-flag/specs/feature-flag.feature
 */
import { FEATURE_FLAG_REGISTRY, type FeatureFlagRules } from "@langwatch/feature-flag-contract";
import { describe, expect, it, vi } from "vitest";

import {
  resolveTestFeatureFlagConfig,
  TestOrganizations,
} from "../app/__tests__/feature-flag.fixture.ts";
import { MemoryFeatureFlagExperimentRepository } from "../repositories/memory/memory.feature-flag-experiment-setting.repository.ts";
import { MemoryFeatureFlagRepository } from "../repositories/memory/memory.feature-flag.repository.ts";
import { CachedFeatureFlagRowService } from "../services/cached-feature-flag-row.service.ts";
import { FeatureFlagService } from "../services/feature-flag.service.ts";
import { OrganizationCreatedAtCacheService } from "../services/organization-created-at-cache.service.ts";
import { UncachedFeatureFlagCacheService } from "../services/uncached-feature-flag-cache.service.ts";

const DISABLED = "instant_evals_hosted_disabled";
const CLASSIFIER_ONLY = "instant_evals_hosted_classifier_only";
const OTHER_FLAG = "release_trace_blob_offload";
const OFF_WHEN_UNREADABLE = "release_langy_team_enabled";
const JUDGE_FULL_TRACE = "release_langwatch_judge_full_trace";
const ON_WHEN_UNREADABLE = "ops_stored_retention_rewrites_held";
const ORGANIZATIONS = {
  noFlag: "org-acme-no-flag",
  switchedOff: "org-acme-switched-off",
  classifierOnly: "org-acme-classifier-only",
} as const;

function ruleFor(organizationId: string): FeatureFlagRules {
  return [{ match: { organizationId }, enabled: true }];
}

/** One process on a clock the test moves, over a repository the test can make fail. */
function buildProcess() {
  let now = 0;
  const repository = MemoryFeatureFlagRepository.create(() => now);
  const service = FeatureFlagService.create({
    repository,
    rows: CachedFeatureFlagRowService.create({
      repository,
      cache: UncachedFeatureFlagCacheService.create(),
      now: () => now,
    }),
    experiments: MemoryFeatureFlagExperimentRepository.create(),
    config: resolveTestFeatureFlagConfig({ IS_SAAS: "true" }),
    registry: FEATURE_FLAG_REGISTRY,
    organizationAges: OrganizationCreatedAtCacheService.create({
      organizations: TestOrganizations.create().api(),
    }),
  });
  const read = vi.spyOn(repository, "findByKey");
  return {
    service,
    repository,
    read,
    advanceBy: (durationMs: number) => {
      now += durationMs;
    },
    failReads: () => read.mockRejectedValue(new Error("connection terminated")),
    restoreReads: () => read.mockReset(),
  };
}

type Process = ReturnType<typeof buildProcess>;

async function seedSwitches({ repository }: Process): Promise<void> {
  const write = { seedEnabled: false, lastEditedBy: "operator-1" };
  await repository.upsertRules({
    key: DISABLED,
    rules: ruleFor(ORGANIZATIONS.switchedOff),
    ...write,
  });
  await repository.upsertRules({
    key: CLASSIFIER_ONLY,
    rules: ruleFor(ORGANIZATIONS.classifierOnly),
    ...write,
  });
}

/** Both switches' states for each organization, as the judge reads them. */
async function switchesOf({ service }: Process) {
  const entries = await Promise.all(
    Object.entries(ORGANIZATIONS).map(async ([name, organizationId]) => {
      const target = { kind: "project", projectId: `project-${name}`, organizationId } as const;
      const [disabled, classifierOnly] = await Promise.all([
        service.resolveEnabledState(DISABLED, target),
        service.resolveEnabledState(CLASSIFIER_ONLY, target),
      ]);
      return [name, `${disabled}/${classifierOnly}`] as const;
    }),
  );
  return Object.fromEntries(entries);
}

const LAST_READ = { noFlag: "off/off", switchedOff: "on/off", classifierOnly: "off/on" };
const UNREADABLE = {
  noFlag: "unreadable/unreadable",
  switchedOff: "unreadable/unreadable",
  classifierOnly: "unreadable/unreadable",
};

describe("given a process that read the hosted model switches", () => {
  /** @scenario "A failed read answers the row this process last read, for five minutes" */
  it("answers each organization's last read while the store fails and after it is back", async () => {
    const process = buildProcess();
    await seedSwitches(process);
    expect(await switchesOf(process)).toEqual(LAST_READ);

    process.advanceBy(5_001);
    process.failReads();
    expect(await switchesOf(process)).toEqual(LAST_READ);

    process.restoreReads();
    for (const step of [1_000, 3_900, 200]) {
      process.advanceBy(step);
      expect(await switchesOf(process)).toEqual(LAST_READ);
    }
  });

  /** @scenario "A failed read answers the row this process last read, for five minutes" */
  it("answers unreadable once the last read is five minutes old", async () => {
    const process = buildProcess();
    await seedSwitches(process);
    await switchesOf(process);

    process.advanceBy(5 * 60_000);
    process.failReads();

    expect(await switchesOf(process)).toEqual(UNREADABLE);
  });

  /** @scenario "A failed read answers the row this process last read, for five minutes" */
  it("answers unreadable in a process that never read the switches", async () => {
    const process = buildProcess();
    await seedSwitches(process);
    process.failReads();

    expect(await switchesOf(process)).toEqual(UNREADABLE);
  });
});

describe("given another flag's read failed a moment ago", () => {
  /** @scenario "A failed read of one flag does not stop another flag from being read" */
  it("asks the store for the switches and answers what it reads", async () => {
    const process = buildProcess();
    await seedSwitches(process);
    await switchesOf(process);
    process.advanceBy(5_001);
    process.read.mockRejectedValueOnce(new Error("connection terminated"));
    await process.service.resolveEnabledState(OTHER_FLAG, { kind: "project", projectId: "p" });
    process.read.mockClear();

    process.advanceBy(10);
    await process.repository.upsertRules({
      key: CLASSIFIER_ONLY,
      rules: ruleFor(ORGANIZATIONS.noFlag),
      seedEnabled: false,
      lastEditedBy: "operator-1",
    });

    expect(await switchesOf(process)).toEqual({
      ...LAST_READ,
      noFlag: "off/on",
      classifierOnly: "off/off",
    });
    expect(process.read.mock.calls.map(([key]) => key)).not.toContain(OTHER_FLAG);
  });
});

describe("given a flag marked off when unreadable that this process read as on", () => {
  /** @scenario "A flag marked off when unreadable resolves to off when the store cannot be read" */
  it("resolves off on a failed read rather than the row it read", async () => {
    const process = buildProcess();
    const target = { kind: "project", projectId: "p", organizationId: "org-acme" } as const;
    expect(await process.service.isEnabled(OFF_WHEN_UNREADABLE, target)).toBe(true);

    process.advanceBy(5_001);
    process.failReads();

    expect(await process.service.isEnabled(OFF_WHEN_UNREADABLE, target)).toBe(false);
  });

  /** @scenario "A flag marked off when unreadable resolves to off when the store cannot be read" */
  it("resolves the judge's full trace off after an operator had turned it on", async () => {
    const process = buildProcess();
    const target = { kind: "project", projectId: "p", organizationId: "org-acme" } as const;
    await process.repository.upsertRules({
      key: JUDGE_FULL_TRACE,
      rules: [],
      seedEnabled: true,
      lastEditedBy: "operator-1",
    });
    expect(await process.service.isEnabled(JUDGE_FULL_TRACE, target)).toBe(true);

    process.advanceBy(5_001);
    process.failReads();

    expect(await process.service.isEnabled(JUDGE_FULL_TRACE, target)).toBe(false);
  });
});

describe("given a flag marked on when unreadable that this process read as off", () => {
  /** @scenario "A flag marked on when unreadable never answers an off read before the failure" */
  it("resolves on, and unreadable to a caller that asks for the state", async () => {
    const process = buildProcess();
    await process.repository.upsertRules({
      key: ON_WHEN_UNREADABLE,
      rules: [],
      seedEnabled: false,
      lastEditedBy: "operator-1",
    });
    const system = { kind: "system" } as const;
    expect(await process.service.resolveEnabledState(ON_WHEN_UNREADABLE, system)).toBe("off");

    process.advanceBy(5_001);
    process.failReads();

    expect(await process.service.resolveEnabledState(ON_WHEN_UNREADABLE, system)).toBe(
      "unreadable",
    );
    expect(await process.service.isEnabled(ON_WHEN_UNREADABLE, system)).toBe(true);
  });
});

describe("given an operator clears a flag this process kept", () => {
  /** @scenario "An operator write is visible to the next resolution" */
  it("never answers the kept row after the write, even when the next read fails", async () => {
    const process = buildProcess();
    const target = {
      kind: "project",
      projectId: "p",
      organizationId: ORGANIZATIONS.switchedOff,
    } as const;
    await seedSwitches(process);
    expect(await process.service.resolveEnabledState(DISABLED, target)).toBe("on");

    await process.service.clearStoredFlag({ key: DISABLED, lastEditedBy: "operator-1" });
    process.failReads();

    expect(await process.service.resolveEnabledState(DISABLED, target)).toBe("unreadable");
  });
});
