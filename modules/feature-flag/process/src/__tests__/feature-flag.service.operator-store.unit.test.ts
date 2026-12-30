/**
 * Resolution against the operator store: the registry default when no row
 * exists, the row as a fleet-wide kill switch, per-project rules, and the
 * store read failing.
 */
import { describe, expect, it, vi } from "vitest";

import { createFeatureFlagTestService } from "../app/__tests__/feature-flag.fixture.ts";

const BLOB_OFFLOAD = "release_trace_blob_offload";
const DEFAULT_OFF_FLAG = "release_voice_agents_enabled";
const OFF_WHEN_UNREADABLE = "release_langy_team_enabled";
const PROJECT_ID = "project-abc";
const OPTED_OUT_PROJECT_ID = "project-opted-out";

function buildGraph() {
  return createFeatureFlagTestService({ now: () => 0 });
}

async function writeOptOutRule(service: ReturnType<typeof buildGraph>["service"]): Promise<void> {
  await service.setRules({
    key: BLOB_OFFLOAD,
    rules: [{ match: { projectId: OPTED_OUT_PROJECT_ID }, enabled: false }],
    lastEditedBy: "operator-1",
  });
}

describe("given no operator row exists for the trace blob offload flag", () => {
  describe("when the ingestion edge resolves the flag for a project", () => {
    /** @scenario "Oversized span content survives ingestion wherever storage is available" */
    it("resolves to the registry default of on", async () => {
      const { service } = buildGraph();

      await expect(
        service.isEnabled(BLOB_OFFLOAD, { kind: "project", projectId: PROJECT_ID }),
      ).resolves.toBe(true);
    });
  });
});

describe("given an operator switched the trace blob offload flag off fleet-wide", () => {
  describe("when the ingestion edge resolves the flag", () => {
    it("returns false, so the row keeps working as a kill switch over the default", async () => {
      const { service } = buildGraph();
      await service.setEnabled({
        key: BLOB_OFFLOAD,
        enabled: false,
        lastEditedBy: "operator-1",
      });

      await expect(
        service.isEnabled(BLOB_OFFLOAD, { kind: "project", projectId: PROJECT_ID }),
      ).resolves.toBe(false);
    });
  });
});

describe("given an operator wrote a single per-project opt-out rule and no row existed before", () => {
  describe("when the ingestion edge resolves the flag for the targeted project", () => {
    /** @scenario "Oversized span content survives ingestion wherever storage is available" */
    it("returns false for that project", async () => {
      const { service } = buildGraph();
      await writeOptOutRule(service);

      await expect(
        service.isEnabled(BLOB_OFFLOAD, {
          kind: "project",
          projectId: OPTED_OUT_PROJECT_ID,
        }),
      ).resolves.toBe(false);
    });
  });

  describe("when the ingestion edge resolves the flag for a project the rule does not name", () => {
    /** @scenario "Oversized span content survives ingestion wherever storage is available" */
    it("stays enabled, so one project's opt-out never turns the fleet off", async () => {
      const { service } = buildGraph();
      await writeOptOutRule(service);

      await expect(
        service.isEnabled(BLOB_OFFLOAD, { kind: "project", projectId: PROJECT_ID }),
      ).resolves.toBe(true);
    });

    it("seeds the created row's fallback from the registry default rather than false", async () => {
      const { service, repository } = buildGraph();
      await writeOptOutRule(service);

      await expect(repository.findByKey(BLOB_OFFLOAD)).resolves.toMatchObject({ enabled: true });
    });
  });
});

describe("given no operator row exists for the trace media extraction flag", () => {
  describe("when the ingestion edge resolves the flag for a project", () => {
    /** @scenario "Media extraction is on by default with no configuration" */
    it("resolves to the registry default of on", async () => {
      const { service } = buildGraph();

      await expect(
        service.isEnabled("release_trace_media_extraction", {
          kind: "project",
          projectId: PROJECT_ID,
        }),
      ).resolves.toBe(true);
    });
  });
});

describe("given a rule-only write for a flag whose registry default is off", () => {
  describe("when the ingestion edge resolves the flag for an unnamed project", () => {
    it("stays off, so an org-scoped enable cannot flip the flag on fleet-wide", async () => {
      const { service } = buildGraph();
      await service.setRules({
        key: DEFAULT_OFF_FLAG,
        rules: [{ match: { organizationId: "org-early-access" }, enabled: true }],
        lastEditedBy: "operator-1",
      });

      await expect(
        service.isEnabled(DEFAULT_OFF_FLAG, { kind: "project", projectId: PROJECT_ID }),
      ).resolves.toBe(false);
    });
  });
});

describe("given the store read fails", () => {
  describe("when the ingestion edge resolves the flag", () => {
    /** @scenario "A database failure resolves the flag to its registry default" */
    it("falls back to the registry default rather than propagating the error", async () => {
      const { service, repository } = buildGraph();
      vi.spyOn(repository, "findByKey").mockRejectedValueOnce(new Error("connection terminated"));

      await expect(
        service.isEnabled(BLOB_OFFLOAD, { kind: "project", projectId: PROJECT_ID }),
      ).resolves.toBe(true);
    });
  });
});

describe("given a flag marked off when unreadable and the store read fails", () => {
  describe("when a caller resolves it", () => {
    /** @scenario "A flag marked off when unreadable resolves to off when the store cannot be read" */
    it("resolves to off, while an unmarked flag keeps its registry default", async () => {
      const { service, repository } = buildGraph();
      vi.spyOn(repository, "findByKey").mockRejectedValue(new Error("connection terminated"));
      const target = { kind: "project", projectId: PROJECT_ID } as const;

      await expect(service.isEnabled(OFF_WHEN_UNREADABLE, target)).resolves.toBe(false);
      await expect(service.isEnabled(BLOB_OFFLOAD, target)).resolves.toBe(true);
    });
  });
});

describe("given the store read fails and the caller asks for the flag's state", () => {
  /** @scenario "A caller that retries can tell an unreadable flag from an off one" */
  it("answers unreadable instead of the registry default, and on or off once it reads", async () => {
    const { service, repository } = buildGraph();
    const failed = vi
      .spyOn(repository, "findByKey")
      .mockRejectedValue(new Error("connection terminated"));
    const target = { kind: "project", projectId: PROJECT_ID } as const;

    await expect(service.resolveEnabledState(BLOB_OFFLOAD, target)).resolves.toBe("unreadable");
    await expect(service.resolveEnabledState(DEFAULT_OFF_FLAG, target)).resolves.toBe("unreadable");

    failed.mockRestore();
    const { service: healthy } = buildGraph();
    await expect(healthy.resolveEnabledState(BLOB_OFFLOAD, target)).resolves.toBe("on");
    await expect(healthy.resolveEnabledState(DEFAULT_OFF_FLAG, target)).resolves.toBe("off");
  });
});

describe("given an operator clears a flag", () => {
  describe("when the flag is resolved again", () => {
    it("returns to the registry default", async () => {
      const { service } = buildGraph();
      await service.setEnabled({
        key: BLOB_OFFLOAD,
        enabled: false,
        lastEditedBy: "operator-1",
      });
      await service.clearStoredFlag({ key: BLOB_OFFLOAD, lastEditedBy: "operator-1" });

      await expect(
        service.isEnabled(BLOB_OFFLOAD, { kind: "project", projectId: PROJECT_ID }),
      ).resolves.toBe(true);
    });
  });
});

describe("given a flag was renamed and an operator row exists only under its old stored key", () => {
  const RENAMED = "ops_pii_strict_redaction_disabled";
  const OLD_KEY = "ops_pii_strict_presidio_redaction_disabled";
  const TARGET = { kind: "project", projectId: PROJECT_ID } as const;

  describe("when the flag resolves", () => {
    it("reads the row under the old key", async () => {
      const { service, repository } = buildGraph();
      await repository.upsertEnabled({ key: OLD_KEY, enabled: true, lastEditedBy: "operator-1" });

      await expect(service.isEnabled(RENAMED, TARGET)).resolves.toBe(true);
    });
  });

  describe("when a row also exists under the new key", () => {
    it("reads the new key's row", async () => {
      const { service, repository } = buildGraph();
      await repository.upsertEnabled({ key: OLD_KEY, enabled: true, lastEditedBy: "operator-1" });
      await service.setEnabled({ key: RENAMED, enabled: false, lastEditedBy: "operator-1" });

      await expect(service.isEnabled(RENAMED, TARGET)).resolves.toBe(false);
    });
  });

  describe("when an operator lists the flags", () => {
    /** @scenario "The operator list shows a renamed flag's old row under its new key" */
    it("shows the old row's value under the new key, and no orphaned row", async () => {
      const { service, repository } = buildGraph();
      await repository.upsertEnabled({ key: OLD_KEY, enabled: true, lastEditedBy: "operator-1" });

      const { flags } = await service.listOperatorCatalogue();

      expect(flags.find(({ key }) => key === RENAMED)).toMatchObject({
        storedValue: true,
        effective: true,
      });
      expect(flags.map(({ key }) => key)).not.toContain(OLD_KEY);
    });
  });

  describe("when an operator saves a rule", () => {
    /** @scenario "A rule saved on a renamed flag keeps the old row's value for everyone else" */
    it("keeps the old row's value for a project the rule does not name", async () => {
      const { service, repository } = buildGraph();
      await repository.upsertEnabled({ key: OLD_KEY, enabled: true, lastEditedBy: "operator-1" });

      await service.setRules({
        key: RENAMED,
        rules: [{ match: { projectId: "another-project" }, enabled: false }],
        lastEditedBy: "operator-1",
      });

      await expect(service.isEnabled(RENAMED, TARGET)).resolves.toBe(true);
    });
  });

  describe("when an operator switches the flag", () => {
    /** @scenario "Switching a renamed flag keeps the rules of its old row" */
    it("keeps the old row's rule for its project", async () => {
      const { service, repository } = buildGraph();
      await repository.upsertRules({
        key: OLD_KEY,
        rules: [{ match: { projectId: PROJECT_ID }, enabled: true }],
        seedEnabled: true,
        lastEditedBy: "operator-1",
      });

      await service.setEnabled({ key: RENAMED, enabled: false, lastEditedBy: "operator-1" });

      await expect(service.isEnabled(RENAMED, TARGET)).resolves.toBe(true);
      await expect(
        service.isEnabled(RENAMED, { kind: "project", projectId: "another-project" }),
      ).resolves.toBe(false);
    });
  });

  describe("when an operator clears the flag", () => {
    /** @scenario "Clearing a renamed flag clears the row stored under its old key" */
    it("deletes the old key's row, so the flag resolves to its default", async () => {
      const { service, repository } = buildGraph();
      await repository.upsertEnabled({ key: OLD_KEY, enabled: true, lastEditedBy: "operator-1" });
      await expect(service.isEnabled(RENAMED, TARGET)).resolves.toBe(true);

      await service.clearStoredFlag({ key: RENAMED, lastEditedBy: "operator-1" });

      await expect(service.isEnabled(RENAMED, TARGET)).resolves.toBe(false);
      expect((await repository.findAll()).map(({ key }) => key)).not.toContain(OLD_KEY);
    });

    /** @scenario "Clearing a renamed flag never brings its old value back" */
    it("deletes the old row before the current one", async () => {
      const { service, repository } = buildGraph();
      await repository.upsertEnabled({ key: OLD_KEY, enabled: true, lastEditedBy: "operator-1" });
      await service.setEnabled({ key: RENAMED, enabled: false, lastEditedBy: "operator-1" });
      const deletions = vi.spyOn(repository, "deleteByKey");

      await service.clearStoredFlag({ key: RENAMED, lastEditedBy: "operator-1" });

      expect(deletions.mock.calls).toEqual([[OLD_KEY], [RENAMED]]);
    });
  });
});
