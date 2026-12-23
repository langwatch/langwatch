import type { AuditLogApi } from "@langwatch/audit-log-contract";
import type { AuthzApi } from "@langwatch/authz-contract";
import type { Project, ProjectWithTeam } from "@langwatch/project-contract";
/**
 * @vitest-environment node
 * `ProjectOperationsService`'s cross-entity half: saving the settings form
 * revokes outstanding trace shares when sharing is turned OFF. Characterized
 * here because it is the application's decision, not one door's.
 */
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it, vi } from "vitest";

import type { ProjectStorageSettingsRepository } from "../../repositories/project-storage-settings.repository.ts";
import type { ProjectCreatedNoticeService } from "../project-created-notice.service.ts";
import {
  ProjectOperationsService,
  type ProjectOperationsDirectory,
} from "../project-operations.service.ts";

/** A typed double for the two orchestration seams under characterization. */
class CharacterizationProjectDirectory implements ProjectOperationsDirectory {
  constructor(private readonly overrides: Partial<ProjectOperationsDirectory>) {}

  findWithTeam: ProjectOperationsDirectory["findWithTeam"] = (id) =>
    this.overrides.findWithTeam?.(id) ?? Promise.resolve(null);

  update: ProjectOperationsDirectory["update"] = (input) =>
    this.overrides.update?.(input) ?? this.unimplemented("update");

  create: ProjectOperationsDirectory["create"] = (input) =>
    this.overrides.create?.(input) ?? this.unimplemented("create");

  archive: ProjectOperationsDirectory["archive"] = (input) =>
    this.overrides.archive?.(input) ?? this.unimplemented("archive");

  getById: ProjectOperationsDirectory["getById"] = (id) =>
    this.overrides.getById?.(id) ?? this.unimplemented("getById");

  rotateLegacyApiKey: ProjectOperationsDirectory["rotateLegacyApiKey"] = (input) =>
    this.overrides.rotateLegacyApiKey?.(input) ?? this.unimplemented("rotateLegacyApiKey");

  findLegacyApiKeyLastUsedAt: ProjectOperationsDirectory["findLegacyApiKeyLastUsedAt"] = (input) =>
    this.overrides.findLegacyApiKeyLastUsedAt?.(input) ??
    this.unimplemented("findLegacyApiKeyLastUsedAt");

  findLiveLegacyKeys: ProjectOperationsDirectory["findLiveLegacyKeys"] = (input) =>
    this.overrides.findLiveLegacyKeys?.(input) ?? this.unimplemented("findLiveLegacyKeys");

  private unimplemented(operation: string): Promise<never> {
    return Promise.reject(
      new Error(`CharacterizationProjectDirectory does not implement ${operation}`),
    );
  }
}

function characterizationProject(traceSharingEnabled: boolean): ProjectWithTeam {
  const timestamp = new Date("2026-01-01T00:00:00.000Z");
  const project: Project = {
    id: "project_123",
    name: "Project",
    slug: "project",
    apiKey: "sk-lw-test",
    lwqlKey: "lwql-test",
    teamId: "team-1",
    language: "typescript",
    framework: "test",
    kind: "application",
    firstMessage: false,
    integrated: false,
    createdAt: timestamp,
    updatedAt: timestamp,
    userLinkTemplate: null,
    traceSharingEnabled,
    presenceEnabled: true,
    s3Endpoint: null,
    s3AccessKeyId: null,
    s3SecretAccessKey: null,
    s3Bucket: null,
    archivedAt: null,
    isPersonal: false,
    ownerUserId: null,
    personalFeatures: {},
    departmentId: null,
    langyEgressAllowlist: null,
    lastCodingAgentSessionAt: null,
    lastCodingAgentPullRequestAt: null,
  };

  return {
    ...project,
    team: {
      id: "team-1",
      name: "Team",
      slug: "team",
      organizationId: "org-1",
      createdAt: timestamp,
      updatedAt: timestamp,
      archivedAt: null,
      isPersonal: false,
      ownerUserId: null,
      departmentId: null,
    },
  };
}

const MEMBER = { id: "user_1" };

type PresenceSettingChange = Parameters<ProjectCreatedNoticeService["presenceSettingChanged"]>[0];
type TraceSharingDisabled = Parameters<ProjectCreatedNoticeService["traceSharingDisabled"]>[0];

function characterizationOperations(options: {
  projects: Partial<ProjectOperationsDirectory>;
  storageSettings?: ProjectStorageSettingsRepository["update"];
  presenceChanges?: PresenceSettingChange[];
  sharingDisabled?: TraceSharingDisabled[];
  getDecision?: AuthzApi["getDecision"];
}): ProjectOperationsService {
  return ProjectOperationsService.create({
    projects: new CharacterizationProjectDirectory(options.projects),
    storageSettings: {
      update: options.storageSettings ?? (async ({ settings }) => settings),
    },
    auditLog: createApiFixture<AuditLogApi>({
      record: async () => ({ id: "audit", occurredAt: 0 }),
    }),
    // Left out, any question put to it fails the test: a shared project's switch asks none.
    authorization: createApiFixture<AuthzApi>(
      options.getDecision ? { getDecision: options.getDecision } : {},
      "authorization",
    ),
    lifecycle: {
      legacyKeyRevoked: async () => undefined,
      presenceSettingChanged: async (change) => {
        options.presenceChanges?.push(change);
      },
      traceSharingDisabled: async (fact) => {
        options.sharingDisabled?.push(fact);
      },
    },
    logger: { error: () => undefined },
  });
}

describe("ProjectOperationsService", () => {
  describe("when the settings form turns trace sharing off", () => {
    /** @scenario Switching trace sharing off is recorded as project's fact */
    it("records trace sharing disabled for share to revoke from its side", async () => {
      const updated = characterizationProject(false);
      const update = vi.fn(async () => updated);
      const sharingDisabled: TraceSharingDisabled[] = [];
      const operations = characterizationOperations({
        projects: { findWithTeam: async () => characterizationProject(true), update },
        sharingDisabled,
      });

      await operations.updateSettings(
        { projectId: "project_123", traceSharingEnabled: false },
        MEMBER,
      );

      expect(update).toHaveBeenCalledWith(
        expect.objectContaining({ id: "project_123", organizationId: "org-1" }),
      );
      expect(sharingDisabled).toEqual([
        {
          projectId: "project_123",
          organizationId: "org-1",
          disabledByUserId: MEMBER.id,
          revokeExistingLinks: true,
        },
      ]);
    });
  });

  describe("when trace sharing is switched off through the seam", () => {
    /** @scenario "Turning sharing off and keeping the links paused leaves them in place" */
    it("records the fact with the keep-paused choice and writes only the switch", async () => {
      const update = vi.fn(async () => characterizationProject(false));
      const sharingDisabled: TraceSharingDisabled[] = [];
      const operations = characterizationOperations({
        projects: { findWithTeam: async () => characterizationProject(true), update },
        sharingDisabled,
      });

      await operations.setTraceSharing({
        projectId: "project_123",
        enabled: false,
        revokeExistingLinks: false,
        by: MEMBER,
      });

      expect(update).toHaveBeenCalledWith(
        expect.objectContaining({ data: { traceSharingEnabled: false } }),
      );
      expect(sharingDisabled).toEqual([
        expect.objectContaining({ projectId: "project_123", revokeExistingLinks: false }),
      ]);
    });

    it("records no fact when switching sharing back on", async () => {
      const sharingDisabled: TraceSharingDisabled[] = [];
      const operations = characterizationOperations({
        projects: {
          findWithTeam: async () => characterizationProject(false),
          update: async () => characterizationProject(true),
        },
        sharingDisabled,
      });

      await operations.setTraceSharing({
        projectId: "project_123",
        enabled: true,
        revokeExistingLinks: true,
        by: MEMBER,
      });

      expect(sharingDisabled).toEqual([]);
    });
  });

  describe("given a project whose trace sharing somebody switches", () => {
    const OLIVE = { id: "user_olive" };
    const ADAM = { id: "user_adam" };
    const switchedOn = {
      projectId: "project_123",
      enabled: true,
      revokeExistingLinks: true,
    };

    /** The row as the directory holds it, and an authz that lets Olive alone share from it. */
    function sharingHarness({
      isPersonal,
      traceSharingEnabled,
    }: {
      isPersonal: boolean;
      traceSharingEnabled: boolean;
    }) {
      const base = characterizationProject(traceSharingEnabled);
      const ownerUserId = isPersonal ? OLIVE.id : null;
      let row: ProjectWithTeam = {
        ...base,
        isPersonal,
        ownerUserId,
        team: { ...base.team, isPersonal, ownerUserId },
      };
      const before = row;
      const asked: Parameters<AuthzApi["getDecision"]>[0][] = [];
      const operations = characterizationOperations({
        projects: {
          findWithTeam: async () => row,
          update: async ({ data }) => {
            const sent = Object.entries(data).filter(([, value]) => value !== undefined);
            row = { ...row, ...Object.fromEntries(sent) };
            return row;
          },
        },
        getDecision: async (question) => {
          asked.push(question);
          return question.userId === OLIVE.id
            ? { permitted: true, organizationRole: null }
            : {
                permitted: false,
                organizationRole: null,
                denialReason: "personal-project-private",
              };
        },
      });

      return { operations, asked, before, row: () => row };
    }

    /** @scenario "PP62 Only the owner switches trace sharing on in a personal project" */
    it("lets the owner of a personal project switch it on", async () => {
      const { operations, asked, row } = sharingHarness({
        isPersonal: true,
        traceSharingEnabled: false,
      });

      await operations.setTraceSharing({ ...switchedOn, by: OLIVE });

      expect(row().traceSharingEnabled).toBe(true);
      expect(asked).toEqual([
        {
          userId: OLIVE.id,
          permission: "traces:share",
          scope: { tier: "project", id: "project_123" },
        },
      ]);
    });

    /** @scenario "PP62 Only the owner switches trace sharing on in a personal project" */
    it("refuses an admin who switches it on there, and leaves the row as it was", async () => {
      const { operations, before, row } = sharingHarness({
        isPersonal: true,
        traceSharingEnabled: false,
      });
      const refusal = {
        code: "permission_denied",
        httpStatus: 403,
        meta: { permission: "traces:share", denialReason: "personal-project-private" },
      };

      const switching = operations.setTraceSharing({ ...switchedOn, by: ADAM });
      await expect(switching).rejects.toMatchObject(refusal);
      await expect(
        operations.updateSettings(
          { projectId: "project_123", name: "Renamed", traceSharingEnabled: true },
          ADAM,
        ),
      ).rejects.toMatchObject(refusal);

      expect(row()).toBe(before);
    });

    /** @scenario "PP62 Only the owner switches trace sharing on in a personal project" */
    it("lets an admin switch it off there, and asks nothing more", async () => {
      const { operations, asked, row } = sharingHarness({
        isPersonal: true,
        traceSharingEnabled: true,
      });

      await operations.setTraceSharing({ ...switchedOn, enabled: false, by: ADAM });

      expect(row().traceSharingEnabled).toBe(false);
      expect(asked).toEqual([]);
    });

    /** @scenario "PP62 Only the owner switches trace sharing on in a personal project" */
    it("lets an admin save a name with the switch sent as it already is", async () => {
      const { operations, asked, row } = sharingHarness({
        isPersonal: true,
        traceSharingEnabled: true,
      });

      await operations.updateSettings(
        { projectId: "project_123", name: "Renamed", traceSharingEnabled: true },
        ADAM,
      );

      expect(row()).toMatchObject({ name: "Renamed", traceSharingEnabled: true });
      expect(asked).toEqual([]);
    });

    /** @scenario "PP62 Only the owner switches trace sharing on in a personal project" */
    it("lets an admin switch it on in a shared project, and asks nothing more", async () => {
      const { operations, asked, row } = sharingHarness({
        isPersonal: false,
        traceSharingEnabled: false,
      });

      await operations.setTraceSharing({ ...switchedOn, by: ADAM });

      expect(row().traceSharingEnabled).toBe(true);
      expect(asked).toEqual([]);
    });
  });

  describe("given trace sharing was already off", () => {
    /** @scenario Saving project settings with trace sharing already off records no sharing fact */
    it("records no trace sharing fact", async () => {
      const sharingDisabled: TraceSharingDisabled[] = [];
      const operations = characterizationOperations({
        projects: {
          findWithTeam: async () => characterizationProject(false),
          update: async () => characterizationProject(false),
        },
        sharingDisabled,
      });

      await operations.updateSettings(
        { projectId: "project_123", traceSharingEnabled: false },
        MEMBER,
      );

      expect(sharingDisabled).toEqual([]);
    });
  });

  describe("when the settings form saves an endpoint with a blank secret", () => {
    const storage = {
      projectId: "project_123",
      s3Endpoint: "https://s3.example",
      s3AccessKeyId: "AKIA",
    };

    /** @scenario A first-time storage setup with a blank secret is refused */
    it("refuses it when no secret is stored yet", async () => {
      const update = vi.fn(async () => characterizationProject(false));
      const operations = characterizationOperations({
        projects: { findWithTeam: async () => characterizationProject(false), update },
      });

      await expect(operations.updateSettings(storage, MEMBER)).rejects.toMatchObject({
        code: "validation_error",
        httpStatus: 400,
      });
      expect(update).not.toHaveBeenCalled();
    });

    /** @scenario A blank storage secret leaves the stored secret unchanged */
    it("keeps the stored secret when one is held", async () => {
      const stored = { ...characterizationProject(false), s3SecretAccessKey: "cipher(shh)" };
      const update = vi.fn(async () => stored);
      const operations = characterizationOperations({
        projects: { findWithTeam: async () => stored, update },
      });

      await operations.updateSettings(storage, MEMBER);

      expect(update).toHaveBeenCalledOnce();
    });
  });

  describe("when the settings form saves stored-object credentials", () => {
    it("writes them through the storage repository and answers what it stored", async () => {
      const update = vi.fn(async (_input: unknown) => characterizationProject(false));
      const storageSettings = vi.fn<ProjectStorageSettingsRepository["update"]>(
        async ({ settings }) => ({ ...settings, s3Endpoint: "stored(endpoint)" }),
      );
      const operations = characterizationOperations({
        projects: { findWithTeam: async () => characterizationProject(false), update },
        storageSettings,
      });

      const answer = await operations.updateSettings(
        {
          projectId: "project_123",
          s3Endpoint: "https://s3.example",
          s3AccessKeyId: "AKIA",
          s3SecretAccessKey: "shh",
          s3Bucket: "bucket",
        },
        MEMBER,
      );

      expect(storageSettings).toHaveBeenCalledWith({
        projectId: "project_123",
        organizationId: "org-1",
        settings: {
          s3Endpoint: "https://s3.example",
          s3AccessKeyId: "AKIA",
          s3SecretAccessKey: "shh",
          s3Bucket: "bucket",
        },
      });
      expect(update.mock.calls[0]?.[0]).not.toHaveProperty("data.s3Endpoint");
      expect(answer.s3Endpoint).toBe("stored(endpoint)");
    });

    it("leaves the stored secret out of the write when none was sent", async () => {
      const storageSettings = vi.fn<ProjectStorageSettingsRepository["update"]>(
        async ({ settings }) => settings,
      );
      const held = { ...characterizationProject(false), s3SecretAccessKey: "held" };
      const operations = characterizationOperations({
        projects: { findWithTeam: async () => held, update: async () => held },
        storageSettings,
      });

      await operations.updateSettings(
        { projectId: "project_123", s3Endpoint: "https://s3.example", s3AccessKeyId: "AKIA" },
        MEMBER,
      );

      expect(storageSettings.mock.calls[0]?.[0].settings).not.toHaveProperty("s3SecretAccessKey");
    });
  });

  describe("given a project whose presence setting is on", () => {
    function presenceOperations() {
      const presenceChanges: PresenceSettingChange[] = [];
      const operations = characterizationOperations({
        projects: {
          findWithTeam: async () => characterizationProject(false),
          update: async () => characterizationProject(false),
        },
        presenceChanges,
      });
      return { operations, presenceChanges };
    }

    describe("when a member saves the settings with presence off", () => {
      /** @scenario "A changed project presence setting is recorded as project's fact" */
      it("records the change with the organization and the member who made it", async () => {
        const { operations, presenceChanges } = presenceOperations();

        await operations.updateSettings(
          { projectId: "project_123", presenceEnabled: false },
          MEMBER,
        );

        expect(presenceChanges).toEqual([
          {
            projectId: "project_123",
            organizationId: "org-1",
            presenceEnabled: false,
            changedByUserId: "user_1",
          },
        ]);
      });
    });

    describe("when a member saves the settings with presence unchanged or absent", () => {
      /** @scenario "Saving project settings without changing presence records no presence fact" */
      it("records no presence fact", async () => {
        const { operations, presenceChanges } = presenceOperations();

        await operations.updateSettings(
          { projectId: "project_123", presenceEnabled: true },
          MEMBER,
        );
        await operations.updateSettings({ projectId: "project_123", name: "Renamed" }, MEMBER);

        expect(presenceChanges).toEqual([]);
      });
    });
  });

  describe("when an admin revokes a project's legacy key", () => {
    /** @scenario A revoked legacy key is refused */
    it("replaces the stored key with a value that never authenticates", async () => {
      const rotations: { projectId: string; token: string }[] = [];
      const operations = characterizationOperations({
        projects: {
          findWithTeam: async () => characterizationProject(false),
          rotateLegacyApiKey: async (input) => {
            rotations.push(input);

            return true;
          },
          getById: async () => ({
            ...characterizationProject(false),
            apiKey: rotations[0]?.token ?? "sk-lw-test",
          }),
        },
      });

      await operations.revokeLegacyProjectKey({ projectId: "project_123" }, MEMBER);

      expect(rotations).toHaveLength(1);
      expect(rotations[0]?.projectId).toBe("project_123");
      expect(rotations[0]?.token).toMatch(/^lw-revoked-/);
      await expect(operations.getLegacyKeyStatus({ projectId: "project_123" })).resolves.toEqual({
        present: false,
        lastUsedAt: null,
      });
    });
  });
});

describe("ProjectOperationsService.revokeLegacyApiKeysForSuspension", () => {
  const OPERATOR = "user_operator";

  function suspensionHarness(seeds: { id: string; apiKey: string; kind?: string }[]) {
    const rows = new Map<string, ProjectWithTeam>(
      seeds.map(({ id, apiKey, kind }) => [
        id,
        { ...characterizationProject(false), id, apiKey, kind: kind ?? "application" },
      ]),
    );
    const audited: Parameters<AuditLogApi["record"]>[0][] = [];
    const notices: unknown[] = [];
    const operations = ProjectOperationsService.create({
      projects: new CharacterizationProjectDirectory({
        findWithTeam: async (id) => rows.get(id) ?? null,
        rotateLegacyApiKey: async ({ projectId, token }) => {
          const row = rows.get(projectId);
          if (!row) return false;
          rows.set(projectId, { ...row, apiKey: token });
          return true;
        },
      }),
      storageSettings: { update: async ({ settings }) => settings },
      authorization: createApiFixture<AuthzApi>({}, "authorization"),
      auditLog: createApiFixture<AuditLogApi>({
        record: async (entry) => {
          audited.push(entry);
          return { id: "audit", occurredAt: 0 };
        },
      }),
      lifecycle: {
        legacyKeyRevoked: async (notice) => {
          notices.push(notice);
        },
        presenceSettingChanged: async () => undefined,
        traceSharingDisabled: async () => undefined,
      },
      logger: { error: () => undefined },
    });

    return { operations, rows, audited, notices };
  }

  describe("given P1 with a live legacy key and P2 with one revoked earlier", () => {
    /** @scenario "A suspension rotates only the live legacy keys and answers them" */
    it("rotates P1 only, answers its old key, audits the operator and sends no notice", async () => {
      const { operations, rows, audited, notices } = suspensionHarness([
        { id: "P1", apiKey: "sk-lw-p1" },
        { id: "P2", apiKey: "lw-revoked-earlier" },
      ]);

      const answer = await operations.revokeLegacyApiKeysForSuspension({
        projectIds: ["P1", "P2"],
        revokedByUserId: OPERATOR,
      });

      expect(answer).toEqual({ retired: [{ projectId: "P1", token: "sk-lw-p1" }] });
      expect(rows.get("P1")?.apiKey).toMatch(/^lw-revoked-/);
      expect(rows.get("P2")?.apiKey).toBe("lw-revoked-earlier");
      expect(audited).toEqual([
        expect.objectContaining({
          action: "project.apiKey.revoked",
          userId: OPERATOR,
          projectId: "P1",
        }),
      ]);
      expect(notices).toEqual([]);
    });
  });

  describe("given the organization's hidden governance project", () => {
    /** @scenario "A suspension leaves the governance project's key alone" */
    it("leaves its key and answers nothing", async () => {
      const { operations, rows } = suspensionHarness([
        { id: "G", apiKey: "sk-lw-governance", kind: "internal_governance" },
      ]);

      const answer = await operations.revokeLegacyApiKeysForSuspension({
        projectIds: ["G"],
        revokedByUserId: OPERATOR,
      });

      expect(answer).toEqual({ retired: [] });
      expect(rows.get("G")?.apiKey).toBe("sk-lw-governance");
    });
  });

  describe("given the suspension already retired P1's key", () => {
    /** @scenario "Retiring the legacy keys of a project twice answers nothing more" */
    it("rotates nothing more and answers no key", async () => {
      const { operations, rows, audited } = suspensionHarness([{ id: "P1", apiKey: "sk-lw-p1" }]);
      const input = { projectIds: ["P1"], revokedByUserId: OPERATOR };
      await operations.revokeLegacyApiKeysForSuspension(input);
      const rotated = rows.get("P1")?.apiKey;

      const again = await operations.revokeLegacyApiKeysForSuspension(input);

      expect(again).toEqual({ retired: [] });
      expect(rows.get("P1")?.apiKey).toBe(rotated);
      expect(audited).toHaveLength(1);
    });
  });
});
