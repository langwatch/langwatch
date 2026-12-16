/**
 * The topic ops function end to end through the module: request, passkey approval, redeem, call.
 * Topic is a stand-in (support/staff-access-topic-peers.ts).
 * @see modules/staff-access/specs/staff-access-functions-topics.feature
 */
import { describe, expect, it } from "vitest";

import { MemoryStaffAccessRepositories } from "../../repositories/memory/memory.staff-access.repositories.ts";
import { ACME, redeemedSession, staffAccessWorld } from "./support/staff-access-world.ts";

const WEEK = 7 * 24 * 60 * 60 * 1000;
const WINDOW_START = Date.parse("2026-09-14T10:00:00Z");
const WINDOW_END = Date.parse("2026-11-02T10:00:00Z");
const RUN_AT = Date.parse("2026-11-02T09:00:00Z");
const MONDAY = Date.parse("2026-10-26T00:00:00Z");

const health = {
  topics: 12,
  subtopics: 40,
  windowStartMs: WINDOW_START,
  windowEndMs: WINDOW_END,
  labels: { resolved: 400, dangling: 2000, empty: 3, unlabelled: 50 },
  weeks: [
    { weekStartMs: MONDAY, resolved: 100, dangling: 900, empty: 1, unlabelled: 20 },
    { weekStartMs: MONDAY + WEEK, resolved: 300, dangling: 1100, empty: 2, unlabelled: 30 },
  ],
  lastRunAt: RUN_AT,
  lastRunOutcome: "completed",
  lastRunMode: "incremental",
  lastRunErrorCode: null,
  isRunInProgress: false,
};

async function worldWith({
  projects,
}: { projects?: readonly { id: string; slug: string }[] } = {}) {
  const w = staffAccessWorld({
    repositories: MemoryStaffAccessRepositories.create(),
    ...(projects ? { pageProjects: new Map([[ACME.id, projects]]) } : {}),
  });
  const session = await redeemedSession({
    world: w,
    scopes: ["org:metadata"],
    functions: ["org.topic_health"],
  });
  const call = (input: unknown) => w.app.callFunction({ session, name: "org.topic_health", input });
  return { w, call };
}

describe("org.topic_health", () => {
  describe("given a project with resolved, dangling and empty labels", () => {
    /** @scenario "org.topic_health answers stored topics and how each project's labels resolve" */
    it("answers its counts, the label split and the last run, and no name or text", async () => {
      const { w, call } = await worldWith();
      const projectId = `${ACME.id}_project`;
      w.state.topics.health.set(projectId, health);

      const answered = await call({});

      expect(answered.output).toEqual({
        items: [
          {
            projectId,
            topics: 12,
            subtopics: 40,
            windowStart: "2026-09-14T10:00:00.000Z",
            windowEnd: "2026-11-02T10:00:00.000Z",
            resolved: 400,
            dangling: 2000,
            empty: 3,
            unlabelled: 50,
            weeks: null,
            lastRunAt: "2026-11-02T09:00:00.000Z",
            lastRunOutcome: "completed",
            lastRunMode: "incremental",
            lastRunErrorCode: null,
            runInProgress: false,
          },
        ],
        total: 1,
        truncated: false,
        nextCursor: null,
      });
      expect(w.state.topics.asks).toEqual([[projectId]]);
    });
  });

  describe("when the agent asks for weekly buckets", () => {
    /** @scenario "org.topic_health splits the labels per week when asked" */
    it("answers one bucket per week with its own counts, and none without asking", async () => {
      const { w, call } = await worldWith();
      w.state.topics.health.set(`${ACME.id}_project`, health);

      const weekly = await call({ weekly: true });
      const plain = await call({ weekly: false });

      const [row] = (weekly.output as { items: { weeks: unknown }[] }).items;
      expect(row?.weeks).toEqual({
        items: [
          {
            weekStart: "2026-10-26T00:00:00.000Z",
            resolved: 100,
            dangling: 900,
            empty: 1,
            unlabelled: 20,
          },
          {
            weekStart: "2026-11-02T00:00:00.000Z",
            resolved: 300,
            dangling: 1100,
            empty: 2,
            unlabelled: 30,
          },
        ],
        total: 2,
        truncated: false,
        nextCursor: null,
      });
      const [plainRow] = (plain.output as { items: { weeks: unknown }[] }).items;
      expect(plainRow?.weeks).toBeNull();
    });
  });

  describe("given an organization with three projects", () => {
    /** @scenario "org.topic_health reads only the page's projects of the approved organization" */
    it("asks topic about the page's projects only and reads on with the cursor", async () => {
      const { w, call } = await worldWith({
        projects: [
          { id: "project_a", slug: "a" },
          { id: "project_b", slug: "b" },
          { id: "project_c", slug: "c" },
        ],
      });

      const first = await call({ limit: 2 });
      const firstPage = first.output as { items: { projectId: string }[]; nextCursor: string };
      const second = await call({ limit: 2, cursor: firstPage.nextCursor });
      const secondPage = second.output as { items: { projectId: string }[]; nextCursor: null };

      expect(firstPage.items.map((item) => item.projectId)).toEqual(["project_a", "project_b"]);
      expect(secondPage.items.map((item) => item.projectId)).toEqual(["project_c"]);
      expect(secondPage.nextCursor).toBeNull();
      expect(w.state.topics.asks).toEqual([["project_a", "project_b"], ["project_c"]]);
    });
  });
});
