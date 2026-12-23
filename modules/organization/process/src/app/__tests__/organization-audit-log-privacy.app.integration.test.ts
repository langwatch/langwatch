/**
 * @vitest-environment node
 *
 * The audit log read, over memory repositories, by who asks and with overseer access off and on.
 * @see specs/ai-gateway/governance/personal-project-readers.feature
 */
import type { AuthzApi } from "@langwatch/authz-contract";
import type { EnrichedAuditLog } from "@langwatch/organization-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { Temporal } from "@langwatch/time";
import { describe, expect, it } from "vitest";

import {
  type MemoryAuditLogRow,
  MemoryOrganizationDatabase,
} from "../../repositories/memory/memory.organization.database.ts";
import { OrganizationModule } from "../organization.app.ts";
import { organizationModuleSetup } from "./support/organization-module-setup.ts";

const ACME = "org-acme";
const OLIVES = "project-olive";
const SHOP = "project-shop";
/** Bea's personal project, in another organization than the log's. */
const BIRCHS = "project-bea";
const SENTENCE = "the heron lands at noon";
const PAGE = { organizationId: ACME, pageOffset: 0, pageSize: 50 };

/** Overseer access. */
type State = "off" | "on";
type Asked = Parameters<AuthzApi["findClosedPersonalProjects"]>[0];

/** What authz answers (authz-personal-projects.app.unit.test.ts): another organization's personal
 *  project is always closed, and Olive's to all but her while overseer access is off. */
function closedTo({ state, asker, projectIds }: Asked & { state: State }) {
  if (asker.type !== "user") throw new Error("a page is read by a person");
  const isHersClosed = state === "off" && asker.id !== "olive";
  return new Set(projectIds.filter((id) => id === BIRCHS || (id === OLIVES && isHersClosed)));
}

function row(overrides: Partial<MemoryAuditLogRow> & { id: string }): MemoryAuditLogRow {
  return {
    createdAt: Temporal.Instant.from("2026-12-23T09:00:00Z"),
    userId: "olive",
    organizationId: ACME,
    projectId: OLIVES,
    action: "prompts.create",
    payload: { prompt: SENTENCE },
    ipAddress: "203.0.113.9",
    userAgent: "curl/8",
    error: `could not save: ${SENTENCE}`,
    args: { prompt: SENTENCE },
    targetKind: "prompt",
    targetId: "prompt-1",
    before: { prompt: SENTENCE },
    after: { prompt: SENTENCE },
    ...overrides,
  };
}

async function auditLogIn({ state, rows }: { state: State; rows: MemoryAuditLogRow[] }) {
  const memory = MemoryOrganizationDatabase.create();
  memory.auditLogs.push(...rows);
  const asked: Asked[] = [];
  const permissions = createApiFixture<AuthzApi>(
    {
      findClosedPersonalProjects: async (args) => {
        asked.push(args);
        return closedTo({ ...args, state });
      },
    },
    "AuthzApi",
  );
  const app = await OrganizationModule.create(organizationModuleSetup({ permissions, memory }));
  const readBy = async (id: string) => (await app.readAuditLogs(PAGE, { id })).auditLogs;
  return { app, asked, readBy };
}

const detailsOf = ({ payload, args, before, after, error }: EnrichedAuditLog) => [
  payload,
  args,
  before,
  after,
  error,
];
const READERS = ["adam", "fay", "vera"];
/** How the details of a row under another project may name Olive's. */
const NAMING_HERS: readonly (readonly [string, Partial<MemoryAuditLogRow>])[] = [
  ["copied", { args: { projectId: SHOP, sourceProjectId: OLIVES, text: SENTENCE } }],
  ["many", { args: { filters: { project_ids: [SHOP, OLIVES] } } }],
  ["scoped", { args: { scopes: [{ scopeType: "PROJECT", scopeId: OLIVES }] } }],
  ["targeted", { args: { grants: [{ scope: { type: "project", id: OLIVES } }] } }],
  [
    "gateway",
    {
      action: "gateway.virtual_key.updated",
      before: { traceProjectId: SHOP },
      after: { traceProjectId: OLIVES },
    },
  ],
];

describe("given Olive saved a prompt in her personal project", () => {
  const rows = [row({ id: "hers" }), row({ id: "shared", projectId: SHOP })];

  describe("when overseer access is off", () => {
    const state = "off";

    /** @scenario "PP45 The audit log shows that something happened, not what was in it" */
    it.each(READERS)("shows %s who, what, where and when, and no details", async (reader) => {
      const { readBy } = await auditLogIn({ state, rows });

      const [hers, shared] = await readBy(reader);

      expect(hers).toMatchObject({
        id: "hers",
        userId: "olive",
        action: "prompts.create",
        projectId: OLIVES,
        targetKind: "prompt",
        targetId: "prompt-1",
        ipAddress: "203.0.113.9",
        detailsHidden: true,
        hasFailed: true,
      });
      expect(hers!.createdAt.toString()).toBe("2026-12-23T09:00:00Z");
      expect(detailsOf(hers!)).toEqual([null, null, null, null, null]);
      expect(JSON.stringify(hers)).not.toContain(SENTENCE);
      expect(JSON.stringify(shared)).toContain(SENTENCE);
      expect(shared).not.toHaveProperty("detailsHidden");
    });

    /** @scenario "PP45 The audit log shows that something happened, not what was in it" */
    it("shows Olive everything", async () => {
      const { app, readBy } = await auditLogIn({ state, rows });

      expect(await readBy("olive")).toEqual((await app.getAuditLogs(PAGE)).auditLogs);
    });

    /** @scenario "PP45 The audit log shows that something happened, not what was in it" */
    it("hides the before and after of a gateway row, and a row that only targets her project", async () => {
      const { readBy } = await auditLogIn({
        state,
        rows: [
          row({ id: "gateway", action: "gateway.virtual_key.updated" }),
          row({ id: "target", projectId: null, targetKind: "project", targetId: OLIVES }),
        ],
      });

      for (const log of await readBy("adam")) {
        expect(detailsOf(log)).toEqual([null, null, null, null, null]);
      }
    });

    /** @scenario "PP45d A failed action still reads as failed" */
    it("does not call a hidden row failed where the action went well", async () => {
      const { readBy } = await auditLogIn({ state, rows: [row({ id: "fine", error: null })] });

      const [fine] = await readBy("adam");

      expect(fine).toMatchObject({ detailsHidden: true });
      expect(fine).not.toHaveProperty("hasFailed");
    });

    /** @scenario "PP45e A row that only names the project in its details is held to the same" */
    it("hides a row of another project that names hers in its details, but for her", async () => {
      const naming = NAMING_HERS.map(([id, overrides]) =>
        row({
          id,
          projectId: SHOP,
          args: null,
          payload: null,
          before: null,
          after: null,
          ...overrides,
        }),
      );
      const { app, readBy } = await auditLogIn({ state, rows: naming });

      for (const log of await readBy("adam")) {
        expect(detailsOf(log)).toEqual([null, null, null, null, null]);
      }
      expect(await readBy("olive")).toEqual((await app.getAuditLogs(PAGE)).auditLogs);
    });

    /** @scenario "PP45e A row that only names the project in its details is held to the same" */
    it.each<State>(["off", "on"])(
      "hides a row about a personal project of another organization from everyone, while %s",
      async (each) => {
        const { readBy } = await auditLogIn({
          state: each,
          rows: [row({ id: "b", projectId: BIRCHS })],
        });

        for (const reader of ["olive", ...READERS]) {
          expect(detailsOf((await readBy(reader))[0]!)).toEqual([null, null, null, null, null]);
        }
      },
    );

    /** @scenario "PP45c Who looked, and who was given the right, stays readable" */
    it.each(["view", "right_given", "right_taken"])(
      "leaves a personal_project.%s row as it is",
      async (name) => {
        const look = row({
          id: "look",
          action: `personal_project.${name}`,
          userId: "vera",
          payload: null,
          args: null,
          before: null,
          after: null,
          error: null,
        });
        const { app, readBy } = await auditLogIn({ state, rows: [look] });

        const read = await readBy("adam");

        expect(read).toEqual((await app.getAuditLogs(PAGE)).auditLogs);
        expect(read[0]).not.toHaveProperty("detailsHidden");
      },
    );
  });

  describe("when overseer access is on", () => {
    /** @scenario "PP41b With overseer access on, the audit log is whole" */
    it.each(["olive", ...READERS])("shows %s every row whole", async (reader) => {
      const naming = NAMING_HERS.map(([id, overrides]) =>
        row({ id, projectId: SHOP, ...overrides }),
      );
      const { app, readBy } = await auditLogIn({
        state: "on",
        rows: [...rows, ...naming],
      });

      const read = await readBy(reader);

      expect(read).toHaveLength(rows.length + naming.length);
      expect(read).toEqual((await app.getAuditLogs(PAGE)).auditLogs);
      for (const log of read) {
        expect(log).not.toHaveProperty("detailsHidden");
        expect(log).not.toHaveProperty("hasFailed");
      }
    });
  });

  it("asks once, however many rows a page holds", async () => {
    const many = Array.from({ length: 40 }, (_unused, index) => row({ id: `row-${index}` }));
    const { asked, readBy } = await auditLogIn({ state: "off", rows: many });

    await readBy("adam");

    expect(asked.map(({ projectIds }) => projectIds)).toEqual([[OLIVES]]);
  });
});
