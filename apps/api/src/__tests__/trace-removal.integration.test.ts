/**
 * Archive and Delete forever (GDPR) over the served api and worker: traces arrive through the
 * collector, people act through `traceRemoval.*`, and every owner erases its own rows.
 * @vitest-environment node
 * @see modules/trace/specs/trace-removal.feature
 */
import { generate } from "@langwatch/ksuid";
import { giveClockBack, waitPastDelay } from "@langwatch/test-harness/test-clock";
import type {
  ErasureRequestDetail,
  ErasureRequestList,
  TraceArchiveResult,
  TraceErasureFiled,
  TraceRemovalStateAnswer,
  TraceRestoreResult,
  TracesByUser,
} from "@langwatch/trace-contract";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import {
  bootLiveApi,
  callTrpc,
  type LiveApi,
  type LiveSession,
  liveStoresConfigured,
  openLivePrisma,
  removeSeededTraces,
  removeSignedUpRows,
  seedProject,
  signUpSession,
} from "./api-live.fixture.ts";
import { startMigratedClickHouseEndpoint } from "./monitor-performance.fixture.ts";

type Answers = {
  archive: TraceArchiveResult;
  restore: TraceRestoreResult;
  requestErasure: TraceErasureFiled;
  requestUserErasure: TraceErasureFiled;
  listTracesByUser: TracesByUser;
  listErasureRequests: ErasureRequestList;
  getErasureRequest: ErasureRequestDetail;
  removalState: TraceRemovalStateAnswer;
};
type SeededProject = Awaited<ReturnType<typeof seedProject>>;

const QUERIES: readonly (keyof Answers)[] = [
  "listTracesByUser",
  "listErasureRequests",
  "getErasureRequest",
  "removalState",
];
const DAY_MS = 24 * 60 * 60 * 1000;
/** Longer than trace holds an erasure back, `TRACE_ERASURE_FIRST_RUN_MS`, private to it. */
const ERASURE_HELD_MS = 100_000;
const RETENTION_DAYS = 91;
const TRACE_CONTENT = "Find the order for jane@acme.com";

vi.setConfig({ testTimeout: 360_000 });

const database = liveStoresConfigured ? openLivePrisma({ label: "trace-removal" }) : null;
const prisma = database?.prisma as NonNullable<typeof database>["prisma"];

describe.skipIf(!liveStoresConfigured)("removing traces on the served api", () => {
  const userIds: string[] = [];
  const organizationIds: string[] = [];
  const projectIds: string[] = [];
  let api: LiveApi;
  /** Ana administers ACME; Ben is a Member of it; Dana administers only support-agent's team. */
  let ana: LiveSession;
  let ben: LiveSession;
  let dana: LiveSession;
  let acmeId: string;
  let supportAgent: SeededProject;
  let triage: SeededProject;
  let content: SeededProject;
  let outsider: SeededProject;

  async function signUp(label: string): Promise<LiveSession> {
    const session = await signUpSession({ api, label });
    userIds.push(session.userId);
    return session;
  }

  async function ask<Answer>({
    session,
    path,
    kind,
    input,
  }: {
    session: LiveSession;
    path: string;
    kind: "query" | "mutation";
    input: unknown;
  }): Promise<Answer> {
    const answer = await callTrpc({ api, path, kind, input, session });
    if (answer.status !== 200) throw new Error(`${path} answered ${answer.status}: ${answer.body}`);
    return answer.data as Answer;
  }

  const removal = <Name extends keyof Answers>({
    session = ana,
    name,
    input,
  }: {
    session?: LiveSession;
    name: Name;
    input: unknown;
  }) =>
    ask<Answers[Name]>({
      session,
      path: `traceRemoval.${name}`,
      kind: QUERIES.includes(name) ? "query" : "mutation",
      input,
    });

  /** The refusal's tRPC code, or undefined when the call was answered. */
  const refusalOf = async ({
    session,
    name,
    input,
  }: {
    session: LiveSession;
    name: keyof Answers;
    input: unknown;
  }) =>
    (
      await callTrpc({
        api,
        path: `traceRemoval.${name}`,
        kind: QUERIES.includes(name) ? "query" : "mutation",
        input,
        session,
      })
    ).code;

  async function foundOrganization({ session, name }: { session: LiveSession; name: string }) {
    const founded = await ask<{ organization: { id: string }; team: { id: string } }>({
      session,
      path: "organization.createAndAssign",
      kind: "mutation",
      input: { orgName: name },
    });
    organizationIds.push(founded.organization.id);
    return { organizationId: founded.organization.id, teamId: founded.team.id };
  }

  async function project({ teamId, label }: { teamId: string; label: string }) {
    const seeded = await seedProject({ prisma, teamId, label });
    projectIds.push(seeded.id);
    return seeded;
  }

  async function join({
    person,
    teams,
  }: {
    person: LiveSession;
    teams: { teamId: string; role: "ADMIN" | "MEMBER" }[];
  }) {
    const [issued] = await ask<{ invite: { inviteCode: string } }[]>({
      session: ana,
      path: "invite.createInvites",
      kind: "mutation",
      input: { organizationId: acmeId, invites: [{ email: person.email, role: "MEMBER", teams }] },
    });
    await ask({
      session: person,
      path: "invite.acceptInvite",
      kind: "mutation",
      input: { inviteCode: issued?.invite.inviteCode },
    });
  }

  /** Traces the project's SDK sends, waited for until the worker folded each of them. */
  async function ingest({
    into,
    count = 1,
    userId = `cust_${generate("test").toString().slice(-8)}`,
  }: {
    into: SeededProject;
    count?: number;
    userId?: string;
  }): Promise<string[]> {
    const traceIds = Array.from({ length: count }, () => generate("trace").toString());
    const startedAt = Date.now() - 60_000;
    for (const traceId of traceIds) {
      const sent = await api.fetch("/api/collector", {
        method: "POST",
        headers: { "X-Auth-Token": into.apiKey, "content-type": "application/json" },
        body: JSON.stringify({
          trace_id: traceId,
          metadata: { user_id: userId },
          spans: [
            {
              type: "span",
              span_id: `span-${traceId}`,
              name: "answer",
              input: { type: "text", value: TRACE_CONTENT },
              output: { type: "text", value: "It ships today." },
              timestamps: { started_at: startedAt, finished_at: startedAt + 900 },
            },
          ],
        }),
      });
      if (!sent.ok) throw new Error(`collector answered ${sent.status}: ${await sent.text()}`);
    }
    await vi.waitFor(
      async () => expect(await listed({ projectId: into.id, traceIds })).toEqual(traceIds),
      { timeout: 60_000, interval: 500 },
    );
    return traceIds;
  }

  /** Which of the named traces the traces table lists for Ana, in the order named. */
  async function listed({
    projectId,
    traceIds,
  }: {
    projectId: string;
    traceIds: readonly string[];
  }): Promise<string[]> {
    const page = await ask<{ items: { traceId: string }[] }>({
      session: ana,
      path: "traces.list",
      kind: "query",
      input: {
        projectId,
        timeRange: { from: Date.now() - DAY_MS, to: Date.now() + DAY_MS },
        sort: { columnId: "time", direction: "desc" },
        pageSize: 200,
      },
    });
    const shown = new Set(page.items.map((item) => item.traceId));
    return traceIds.filter((traceId) => shown.has(traceId));
  }

  const stateOf = ({ projectId, traceId }: { projectId: string; traceId: string }) =>
    removal({ session: ben, name: "removalState", input: { projectId, traceId } });

  const requestsOf = async (session = ana) =>
    (await removal({ session, name: "listErasureRequests", input: { organizationId: acmeId } }))
      .requests;

  /** Rows left for the traces in each table the collector's traces are stored in. */
  async function storedRows({
    projectId,
    traceIds,
  }: {
    projectId: string;
    traceIds: readonly string[];
  }) {
    const { client } = await startMigratedClickHouseEndpoint();
    const countIn = async (table: string, named: string) => {
      const answer = await client.query({
        query: `SELECT count() AS n FROM ${table} WHERE TenantId = {projectId:String} AND ${named}`,
        query_params: { projectId, traceIds },
        format: "JSONEachRow",
      });
      const [row] = await answer.json<{ n: string }>();
      return Number(row?.n);
    };
    const byTrace = "TraceId IN {traceIds:Array(String)}";
    return {
      summaries: await countIn("trace_summaries", byTrace),
      spans: await countIn("stored_spans", byTrace),
      events: await countIn("event_log", "AggregateId IN {traceIds:Array(String)}"),
    };
  }

  beforeAll(async () => {
    api = await bootLiveApi({ withWorker: true });
    ana = await signUp("ana");
    ben = await signUp("ben");
    dana = await signUp("dana");
    const kim = await signUp("kim");
    const acme = await foundOrganization({ session: ana, name: "ACME" });
    acmeId = acme.organizationId;
    const operations = await prisma.team.create({
      data: {
        name: "Operations",
        slug: `--test-team-${generate("test").toString().toLowerCase()}`,
        organizationId: acmeId,
      },
    });
    supportAgent = await project({ teamId: acme.teamId, label: "support-agent" });
    await prisma.retentionPolicy.create({
      data: {
        organizationId: acmeId,
        scopeType: "PROJECT",
        scopeId: supportAgent.id,
        category: "traces",
        retentionDays: RETENTION_DAYS,
      },
    });
    triage = await project({ teamId: operations.id, label: "triage" });
    content = await project({ teamId: operations.id, label: "content" });
    const other = await foundOrganization({ session: kim, name: "Other Co" });
    outsider = await project({ teamId: other.teamId, label: "outsider" });
    const onOperations = { teamId: operations.id, role: "MEMBER" } as const;
    await join({ person: ben, teams: [{ teamId: acme.teamId, role: "MEMBER" }, onOperations] });
    await join({ person: dana, teams: [{ teamId: acme.teamId, role: "ADMIN" }, onOperations] });
    await vi.waitFor(() => stateOf({ projectId: triage.id, traceId: "none" }), {
      timeout: 30_000,
      interval: 500,
    });
  }, 600_000);

  afterAll(async () => {
    giveClockBack();
    await api?.close();
    await removeSeededTraces({ tenantIds: projectIds });
    for (const organizationId of organizationIds) {
      await prisma.traceErasureRequest.deleteMany({ where: { organizationId } });
      await prisma.retentionPolicy.deleteMany({ where: { organizationId } });
    }
    for (const projectId of projectIds) {
      await prisma.auditLog.deleteMany({ where: { projectId } });
    }
    await removeSignedUpRows({ prisma, userIds, organizationIds });
    await database?.close();
  }, 120_000);

  describe("given Ben, a Member of every project", () => {
    describe("when Ben asks to archive a trace", () => {
      /** @scenario A member cannot archive a trace */
      it("is refused as forbidden and the trace stays visible", async () => {
        const traceIds = await ingest({ into: supportAgent });

        const input = { projectId: supportAgent.id, traceIds };
        expect(await refusalOf({ session: ben, name: "archive", input })).toBe("FORBIDDEN");

        expect(await listed(input)).toEqual(traceIds);
        expect(
          await stateOf({ projectId: supportAgent.id, traceId: traceIds[0] ?? "" }),
        ).toMatchObject({ state: "visible" });
      });
    });

    describe("when Ben asks to delete a trace or a person's data forever (GDPR)", () => {
      /** @scenario A member cannot file an erasure request */
      /** @scenario A requester who can remove traces in no project is refused */
      it("is refused as forbidden and records no request", async () => {
        const userId = `cust_${generate("test").toString().slice(-8)}`;
        const traceIds = await ingest({ into: supportAgent, userId });
        const before = (await requestsOf()).map(({ id }) => id);
        const person = { organizationId: acmeId, userId };

        expect(
          await refusalOf({
            session: ben,
            name: "requestErasure",
            input: { projectId: supportAgent.id, traceIds, source: "drawer" },
          }),
        ).toBe("FORBIDDEN");
        expect(await refusalOf({ session: ben, name: "listTracesByUser", input: person })).toBe(
          "FORBIDDEN",
        );
        expect(await refusalOf({ session: ben, name: "requestUserErasure", input: person })).toBe(
          "FORBIDDEN",
        );

        expect((await requestsOf()).map(({ id }) => id)).toEqual(before);
        expect(await listed({ projectId: supportAgent.id, traceIds })).toEqual(traceIds);
      });
    });

    describe("when Ben asks for the request history", () => {
      /** @scenario A member does not see the request history */
      it("is refused as forbidden", async () => {
        expect(
          await refusalOf({
            session: ben,
            name: "listErasureRequests",
            input: { organizationId: acmeId },
          }),
        ).toBe("FORBIDDEN");
      });
    });
  });

  describe("given a project whose traces are kept for 91 days", () => {
    describe("when Ana archives a trace and someone opens a link to it", () => {
      /** @scenario An archived trace is answered with when it will be erased */
      /** @scenario A link to an archived trace says when it will be erased */
      it("answers who archived it, when, and the erase date 91 days after it arrived", async () => {
        const askedFrom = Date.now();
        const [traceId = ""] = await ingest({ into: supportAgent });
        const selection = { projectId: supportAgent.id, traceIds: [traceId] };

        const archived = await removal({ name: "archive", input: selection });

        expect(archived.archived).toBe(1);
        const arrived = (archived.eraseAt ?? 0) - RETENTION_DAYS * DAY_MS;
        expect(arrived).toBeGreaterThan(askedFrom - 120_000);
        expect(arrived).toBeLessThanOrEqual(Date.now());
        await vi.waitFor(async () => expect(await listed(selection)).toEqual([]), {
          timeout: 30_000,
          interval: 250,
        });
        const state = await stateOf({ projectId: supportAgent.id, traceId });
        expect(state).toMatchObject({
          state: "archived",
          removedBy: { id: ana.userId },
          eraseAt: archived.eraseAt,
          requestId: null,
        });
        expect(state.removedAt).toBeGreaterThanOrEqual(askedFrom);
      });
    });
  });

  describe("given Ana archives a trace and restores it", () => {
    /** @scenario Archiving and restoring are recorded in the audit log */
    it("leaves one audit entry for each, naming Ana and the project", async () => {
      const traceIds = await ingest({ into: supportAgent });
      const selection = { projectId: supportAgent.id, traceIds };

      await removal({ name: "archive", input: selection });
      await removal({ name: "restore", input: selection });

      await vi.waitFor(
        async () => {
          const entries = await prisma.auditLog.findMany({
            where: {
              userId: ana.userId,
              projectId: supportAgent.id,
              action: { in: ["traceRemoval.archive", "traceRemoval.restore"] },
            },
            orderBy: { createdAt: "asc" },
          });
          expect(
            entries
              .filter((entry) => JSON.stringify(entry.args).includes(traceIds[0] ?? "none"))
              .map(({ action, organizationId, error }) => ({ action, organizationId, error })),
          ).toEqual([
            { action: "traceRemoval.archive", organizationId: acmeId, error: null },
            { action: "traceRemoval.restore", organizationId: acmeId, error: null },
          ]);
        },
        { timeout: 20_000, interval: 250 },
      );
      await vi.waitFor(async () => expect(await listed(selection)).toEqual(traceIds), {
        timeout: 30_000,
        interval: 250,
      });
    });
  });

  describe("given a user ID no trace carries, or none at all", () => {
    /** @scenario An empty user ID cannot be searched */
    it.each(["", "   "])("refuses to find traces by the user ID %j as invalid", async (userId) => {
      expect(
        await refusalOf({
          session: ana,
          name: "listTracesByUser",
          input: { organizationId: acmeId, userId },
        }),
      ).toBe("BAD_REQUEST");
    });

    /** @scenario A person with no traces files nothing */
    it("refuses the deletion and records no request", async () => {
      const before = (await requestsOf()).map(({ id }) => id);

      const refused = await callTrpc({
        api,
        path: "traceRemoval.requestUserErasure",
        kind: "mutation",
        input: { organizationId: acmeId, userId: "cust_0000" },
        session: ana,
      });

      expect(refused.status).not.toBe(200);
      expect(refused.body).toContain("no_matching_traces");
      expect((await requestsOf()).map(({ id }) => id)).toEqual(before);
    });
  });

  describe("given a person with traces in support-agent and triage, and in another organization", () => {
    async function seedPerson() {
      const userId = `cust_${generate("test").toString().slice(-8)}`;
      const support = await ingest({ into: supportAgent, count: 3, userId });
      const inTriage = await ingest({ into: triage, count: 2, userId });
      const bystander = await ingest({ into: supportAgent });
      return { userId, support, inTriage, bystander };
    }

    describe("when Ana finds the person's traces and deletes them forever (GDPR)", () => {
      /** @scenario Finding a person's traces counts them per project before anything happens */
      /** @scenario Erasing a person covers every project in the organization by default */
      /** @scenario A link to a trace deleted forever shows only that it is gone */
      it("counts them per project, erases every one and finishes the request", async () => {
        const { userId, support, inTriage, bystander } = await seedPerson();
        const person = { organizationId: acmeId, userId };

        const found = await removal({ name: "listTracesByUser", input: person });
        expect(found.total).toBe(5);
        expect(
          Object.fromEntries(found.projects.map(({ projectId, count }) => [projectId, count])),
        ).toEqual({ [supportAgent.id]: 3, [triage.id]: 2, [content.id]: 0 });
        expect(await listed({ projectId: supportAgent.id, traceIds: support })).toEqual(support);

        const filed = await removal({
          name: "requestUserErasure",
          input: { ...person, reference: "DSR-2291" },
        });
        expect(filed.traceCount).toBe(5);
        const requestInput = { organizationId: acmeId, requestId: filed.requestId };
        const record = await waitPastDelay({
          check: async () => {
            const detail = await removal({ name: "getErasureRequest", input: requestInput });
            expect(detail.status).toBe("done");
            return detail;
          },
          delayMs: ERASURE_HELD_MS,
          timeoutMs: 240_000,
        });

        expect(record).toMatchObject({
          reference: "DSR-2291",
          traceCount: 5,
          filedTraceCount: 5,
          erasedTraceCount: 5,
          progressPercent: 100,
          subject: { kind: "user_id", userId, source: "settings" },
          requestedBy: { id: ana.userId },
        });
        expect(record.projects.map(({ id }) => id).toSorted()).toEqual(
          [supportAgent.id, triage.id].toSorted(),
        );
        expect(record.timeline.map(({ kind }) => kind)).toEqual([
          "requested",
          "marked",
          "erasing_started",
          "project_erased",
          "project_erased",
          "done",
        ]);
        expect(JSON.stringify(record)).not.toContain(TRACE_CONTENT);
        const nothing = { summaries: 0, spans: 0, events: 0 };
        expect(await storedRows({ projectId: supportAgent.id, traceIds: support })).toEqual(
          nothing,
        );
        expect(await storedRows({ projectId: triage.id, traceIds: inTriage })).toEqual(nothing);
        expect(await listed({ projectId: supportAgent.id, traceIds: bystander })).toEqual(
          bystander,
        );
        expect(
          await stateOf({ projectId: supportAgent.id, traceId: support[0] ?? "" }),
        ).toMatchObject({ state: "deleted", eraseAt: null, requestId: filed.requestId });
      });
    });

    describe("when the other organization holds traces with the same user ID", () => {
      /** @scenario Erasing a person covers every project in the organization by default */
      it("neither counts nor erases them, even when their project is named", async () => {
        const userId = `cust_${generate("test").toString().slice(-8)}`;
        const theirs = await ingestUnseen({ into: outsider, userId });
        await ingest({ into: supportAgent, userId });

        const found = await removal({
          name: "listTracesByUser",
          input: { organizationId: acmeId, userId },
        });
        expect(found.total).toBe(1);
        const filed = await removal({
          name: "requestUserErasure",
          input: {
            organizationId: acmeId,
            userId,
            projectIds: [supportAgent.id, outsider.id],
          },
        });
        expect(filed.traceCount).toBe(1);
        await waitPastDelay({
          check: async () => {
            const detail = await removal({
              name: "getErasureRequest",
              input: { organizationId: acmeId, requestId: filed.requestId },
            });
            expect(detail.status).toBe("done");
          },
          delayMs: ERASURE_HELD_MS,
          timeoutMs: 240_000,
        });

        expect(await storedRows({ projectId: outsider.id, traceIds: theirs })).toMatchObject({
          spans: 1,
        });
      });
    });

    describe("when Dana, an Admin of support-agent and a Member of triage, deletes them", () => {
      /** @scenario Projects the requester cannot remove traces from are left out */
      it("hides only the traces in support-agent", async () => {
        const { userId, support, inTriage } = await seedPerson();

        const filed = await removal({
          session: dana,
          name: "requestUserErasure",
          input: { organizationId: acmeId, userId },
        });

        expect(filed.traceCount).toBe(3);
        await vi.waitFor(
          async () =>
            expect(await listed({ projectId: supportAgent.id, traceIds: support })).toEqual([]),
          { timeout: 30_000, interval: 250 },
        );
        expect(await listed({ projectId: triage.id, traceIds: inTriage })).toEqual(inTriage);
      });
    });
  });

  describe("given two erasure requests and one archive", () => {
    /** @scenario The request history lists only GDPR erasure requests, newest first */
    it("lists the two requests, newest first", async () => {
      const [first = "", second = "", archived = ""] = await ingest({
        into: supportAgent,
        count: 3,
      });
      const before = new Set((await requestsOf()).map(({ id }) => id));
      const erase = (traceId: string) =>
        removal({
          name: "requestErasure",
          input: { projectId: supportAgent.id, traceIds: [traceId], source: "drawer" },
        });

      const older = await erase(first);
      const newer = await erase(second);
      await removal({
        name: "archive",
        input: { projectId: supportAgent.id, traceIds: [archived] },
      });

      await vi.waitFor(
        async () =>
          expect((await requestsOf()).map(({ id }) => id).filter((id) => !before.has(id))).toEqual([
            newer.requestId,
            older.requestId,
          ]),
        { timeout: 30_000, interval: 250 },
      );
    });
  });

  /** One trace sent to a project Ana cannot read, waited for in storage instead of her table. */
  async function ingestUnseen({ into, userId }: { into: SeededProject; userId: string }) {
    const traceId = generate("trace").toString();
    const startedAt = Date.now() - 60_000;
    const sent = await api.fetch("/api/collector", {
      method: "POST",
      headers: { "X-Auth-Token": into.apiKey, "content-type": "application/json" },
      body: JSON.stringify({
        trace_id: traceId,
        metadata: { user_id: userId },
        spans: [
          {
            type: "span",
            span_id: `span-${traceId}`,
            name: "answer",
            timestamps: { started_at: startedAt, finished_at: startedAt + 900 },
          },
        ],
      }),
    });
    expect(sent.status).toBe(200);
    await vi.waitFor(
      async () =>
        expect(
          (await storedRows({ projectId: into.id, traceIds: [traceId] })).summaries,
        ).toBeGreaterThan(0),
      { timeout: 60_000, interval: 500 },
    );
    return [traceId];
  }
});
