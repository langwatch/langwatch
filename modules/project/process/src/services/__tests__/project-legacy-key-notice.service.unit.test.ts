/**
 * @vitest-environment node
 * The owner of a personal project is told once that its own old key was refused: the first refusal
 * is stamped, the owner alone is shown the notice, and closing it or revoking the key ends it.
 * @see modules/project/specs/legacy-key-refusal-notice.feature
 */
import type { Project, ProjectWithTeam } from "@langwatch/project-contract";
import { fromDate, toDate, type Instant } from "@langwatch/time";
import { describe, expect, it } from "vitest";

import { MemoryProjectDatabase } from "../../repositories/memory/memory.project.database.ts";
import { MemoryProjectRepository } from "../../repositories/memory/memory.project.repository.ts";
import {
  ProjectLegacyKeyNoticeService,
  type LegacyKeyNoticeDirectory,
} from "../project-legacy-key-notice.service.ts";

const ADA = "user_ada";
const BEN = "user_ben";

/** Projects as the notice reads them; refusals kept by the memory repository itself. */
class NoticeDirectory implements LegacyKeyNoticeDirectory {
  readonly #memory = MemoryProjectDatabase.create();
  readonly #refusals = MemoryProjectRepository.create({ memory: this.#memory });

  constructor(
    rows: readonly Project[],
    private readonly owners: Map<string, string>,
  ) {
    for (const row of rows) this.#memory.putProject(row);
  }

  findWithTeam: LegacyKeyNoticeDirectory["findWithTeam"] = async (id) => {
    const row = this.#memory.findProject(id);
    return row ? withTeam(row) : null;
  };

  findPersonalWorkspaceOwner: LegacyKeyNoticeDirectory["findPersonalWorkspaceOwner"] = async ({
    scopeId,
  }) => {
    const owner = this.owners.get(scopeId);
    return owner ? { ownerUserId: owner } : null;
  };

  markLegacyApiKeyRefused: LegacyKeyNoticeDirectory["markLegacyApiKeyRefused"] = (input) =>
    this.#refusals.markLegacyApiKeyRefused(input);

  closeLegacyApiKeyNotice: LegacyKeyNoticeDirectory["closeLegacyApiKeyNotice"] = (input) =>
    this.#refusals.closeLegacyApiKeyNotice(input);

  getLegacyApiKeyRefusal: LegacyKeyNoticeDirectory["getLegacyApiKeyRefusal"] = (input) =>
    this.#refusals.getLegacyApiKeyRefusal(input);

  revoke(projectId: string): void {
    const row = this.#memory.findProject(projectId);
    if (row) this.#memory.putProject({ ...row, apiKey: "lw-revoked-1" });
  }
}

const AT = new Date("2026-01-01T00:00:00.000Z");

function project(id: string, ownerUserId: string | null): Project {
  return {
    id,
    name: id,
    slug: id,
    apiKey: "sk-lw-old",
    lwqlKey: "lwql-test",
    teamId: "team-1",
    language: "python",
    framework: "test",
    kind: "application",
    firstMessage: false,
    integrated: false,
    createdAt: AT,
    updatedAt: AT,
    userLinkTemplate: null,
    traceSharingEnabled: false,
    presenceEnabled: false,
    s3Endpoint: null,
    s3AccessKeyId: null,
    s3SecretAccessKey: null,
    s3Bucket: null,
    archivedAt: null,
    isPersonal: ownerUserId !== null,
    ownerUserId,
    personalFeatures: {},
    departmentId: null,
    langyEgressAllowlist: null,
    lastCodingAgentSessionAt: null,
    lastCodingAgentPullRequestAt: null,
  };
}

function withTeam(row: Project): ProjectWithTeam {
  return {
    ...row,
    team: {
      id: "team-1",
      name: "Team",
      slug: "team",
      organizationId: "org-1",
      createdAt: AT,
      updatedAt: AT,
      archivedAt: null,
      isPersonal: false,
      ownerUserId: null,
      departmentId: null,
    },
  };
}

function world() {
  const clock = { now: fromDate(new Date("2026-12-29T08:00:00Z")) };
  const directory = new NoticeDirectory(
    [project("personal-ada", ADA), project("shared", null)],
    new Map([["personal-ada", ADA]]),
  );
  const notices = ProjectLegacyKeyNoticeService.create({
    projects: directory,
    now: (): Instant => clock.now,
  });
  const shownTo = async (projectId: string, userId: string) =>
    (await notices.getNotice({ projectId, by: { id: userId } })).due;

  return { clock, directory, notices, shownTo };
}

describe("given a personal project owned by Ada", () => {
  /** @scenario "The first refusal is remembered once" */
  it("remembers the time of the first refusal only", async () => {
    const { clock, directory, notices } = world();

    await notices.markRefused({ projectId: "personal-ada" });
    clock.now = fromDate(new Date("2026-12-30T08:00:00Z"));
    await notices.markRefused({ projectId: "personal-ada" });

    const refusal = await directory.getLegacyApiKeyRefusal({ projectId: "personal-ada" });
    expect(refusal.refusedAt && toDate(refusal.refusedAt)).toEqual(
      new Date("2026-12-29T08:00:00Z"),
    );
    expect(refusal.noticeClosedAt).toBeNull();
  });

  /** @scenario "The owner sees the notice after a refusal and not before" */
  it("shows Ada the notice after a refusal and not before", async () => {
    const { notices, shownTo } = world();

    await expect(shownTo("personal-ada", ADA)).resolves.toBe(false);
    await notices.markRefused({ projectId: "personal-ada" });
    await expect(
      notices.getNotice({ projectId: "personal-ada", by: { id: ADA } }),
    ).resolves.toEqual({ due: true });
  });

  /** @scenario "Nobody else sees the notice" */
  it("shows nobody else the notice, and a shared project shows it to nobody", async () => {
    const { notices, shownTo } = world();

    await notices.markRefused({ projectId: "personal-ada" });
    await notices.markRefused({ projectId: "shared" });

    await expect(shownTo("personal-ada", BEN)).resolves.toBe(false);
    await expect(shownTo("shared", ADA)).resolves.toBe(false);
    await expect(shownTo("shared", BEN)).resolves.toBe(false);
  });

  /** @scenario "Closing the notice ends it for good" */
  it("ends the notice for good once Ada closes it", async () => {
    const { notices, shownTo } = world();
    await notices.markRefused({ projectId: "personal-ada" });

    await notices.closeNotice({ projectId: "personal-ada", by: { id: ADA } });
    await expect(shownTo("personal-ada", ADA)).resolves.toBe(false);
    await notices.markRefused({ projectId: "personal-ada" });
    await expect(shownTo("personal-ada", ADA)).resolves.toBe(false);
  });

  /** @scenario "Closing before any refusal does not hide a later notice" */
  it("still shows Ada the notice when she closed it before any refusal", async () => {
    const { notices, shownTo } = world();

    await notices.closeNotice({ projectId: "personal-ada", by: { id: ADA } });
    await notices.markRefused({ projectId: "personal-ada" });
    await expect(shownTo("personal-ada", ADA)).resolves.toBe(true);
  });

  /** @scenario "Another member cannot close the owner's notice" */
  it("keeps the notice when another member closes it", async () => {
    const { notices, shownTo } = world();
    await notices.markRefused({ projectId: "personal-ada" });

    await notices.closeNotice({ projectId: "personal-ada", by: { id: BEN } });
    await expect(shownTo("personal-ada", ADA)).resolves.toBe(true);
  });

  /** @scenario "Revoking the old key ends the notice" */
  it("ends the notice once the old key is revoked", async () => {
    const { directory, notices, shownTo } = world();
    await notices.markRefused({ projectId: "personal-ada" });

    directory.revoke("personal-ada");
    await expect(shownTo("personal-ada", ADA)).resolves.toBe(false);
  });
});
