/**
 * platform.logs and org.logs end to end through the module, over the real HTTP channel against a
 * local stand-in for the log reader.
 * @see modules/staff-access/specs/staff-access-functions-logs.feature
 */
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import type { ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { HttpLogReaderChannel } from "../../channels/http/http.log-reader.channel.ts";
import { HttpStaffAccessChannels } from "../../channels/http/http.staff-access.channels.ts";
import type { StaffAccessChannels } from "../../channels/staff-access.channels.ts";
import { MemoryStaffAccessRepositories } from "../../repositories/memory/memory.staff-access.repositories.ts";
import { type FakeStore, json, startFakeStore } from "./support/fake-observability.ts";
import {
  ACME,
  codeOf,
  GLOBEX,
  redeemedSession,
  staffAccessWorld,
} from "./support/staff-access-world.ts";

/** The world's clock is 2026-11-02T10:00:00Z. */
const hour = (n: number) => Date.parse("2026-11-02T00:00:00Z") / 1000 + n * 3_600;
const SINCE = { since: "2026-11-02T07:30:00Z", until: "2026-11-02T09:30:00Z" };
const REDRIVE = { log: "handoff_kept_for_redrive", ...SINCE };
const PROJECTS = new Map([
  [ACME.id, [{ id: "project_a", slug: "a" }]],
  [GLOBEX.id, [{ id: "project_g", slug: "g" }]],
]);

type Group = { by: Record<string, string>; points: [number, number][] };
const counted = (...groups: Group[]) => json({ message: "x", start: 1, end: 2, step: 3, groups });

let reader: FakeStore;
let elsewhere: FakeStore;
let directory: string;
let tokenFile: string;

beforeEach(async () => {
  [reader, elsewhere] = await Promise.all([startFakeStore(), startFakeStore()]);
  directory = await mkdtemp(join(tmpdir(), "log-reader-"));
  tokenFile = join(directory, "token");
  await writeFile(tokenFile, "first-token\n");
  reader.answerWith(counted());
});

afterEach(async () => {
  await Promise.all([reader.close(), elsewhere.close(), rm(directory, { recursive: true })]);
});

/** The live channels as the container builds them from configuration. */
function liveChannels(
  settings: { logReaderEndpoint?: string | undefined; logReaderTokenFile?: string | undefined } = {
    logReaderEndpoint: reader.origin,
    logReaderTokenFile: tokenFile,
  },
): StaffAccessChannels {
  return HttpStaffAccessChannels.create({
    config: {
      publicBaseUrl: "https://app.langwatch.test",
      prometheusQueryEndpoint: undefined,
      tempoQueryEndpoint: undefined,
      logReaderEndpoint: settings.logReaderEndpoint,
      logReaderTokenFile: settings.logReaderTokenFile,
    },
  });
}

type Projects = ReadonlyMap<string, readonly { id: string; slug: string }[]>;

function worldOf({
  channels = liveChannels(),
  projects = PROJECTS,
  repositories = MemoryStaffAccessRepositories.create(),
}: {
  channels?: StaffAccessChannels;
  projects?: Projects;
  repositories?: ReturnType<typeof MemoryStaffAccessRepositories.create>;
} = {}) {
  return staffAccessWorld({ repositories, channels, pageProjects: projects });
}

const platformSession = (world: ReturnType<typeof worldOf>) =>
  redeemedSession({ world, scopes: ["ops:read"], functions: ["platform.logs"] });

async function platformLogs(input: unknown, settings: Parameters<typeof worldOf>[0] = {}) {
  const world = worldOf(settings);
  const session = await platformSession(world);
  return world.app.callFunction({ session, name: "platform.logs", input });
}

async function organizationLogs(input: unknown, settings: Parameters<typeof worldOf>[0] = {}) {
  const world = worldOf(settings);
  const session = await redeemedSession({
    world,
    scopes: ["org:metadata"],
    organization: ACME.id,
    functions: ["org.logs"],
  });
  return world.app.callFunction({ session, name: "org.logs", input });
}

const refusalOf = (call: Promise<unknown>) => call.catch((caught: unknown) => caught);

describe("platform.logs", () => {
  /** @scenario "platform.logs answers when and for which project a message was logged" */
  it("asks for the message by id and answers each project's buckets, most first", async () => {
    reader.answerWith(
      counted(
        { by: { tenant: "project_a", reason: "tenant_backlog_full" }, points: [[hour(8), 1]] },
        {
          by: { tenant: "project_g", reason: "queue_drained" },
          points: [
            [hour(7), 4],
            [hour(9), 2],
          ],
        },
      ),
    );

    const answered = await platformLogs({
      ...REDRIVE,
      service: "worker",
      level: "warn",
      groupBy: ["tenant", "reason"],
    });

    expect(reader.requests).toHaveLength(1);
    const [asked] = reader.requests;
    expect(asked?.path).toBe("/v1/log-counts");
    expect(asked?.authorization).toBe("Bearer first-token");
    expect(Object.fromEntries(asked?.query ?? [])).toEqual({
      message: "handoff_kept_for_redrive",
      start: String(hour(7)),
      end: String(hour(10)),
      step: "3600",
      by: "tenant,reason",
      service: "worker",
      level: "warn",
    });
    expect(answered.output).toEqual({
      log: "handoff_kept_for_redrive",
      from: "2026-11-02T07:00:00.000Z",
      until: "2026-11-02T10:00:00.000Z",
      stepSeconds: 3_600,
      records: 7,
      groups: {
        items: [
          {
            by: { tenant: "project_g", reason: "queue_drained" },
            records: 6,
            firstBucketAt: "2026-11-02T07:00:00.000Z",
            lastBucketAt: "2026-11-02T09:00:00.000Z",
            times: ["2026-11-02T07:00:00.000Z", "2026-11-02T09:00:00.000Z"],
            counts: [4, 2],
          },
          {
            by: { tenant: "project_a", reason: "tenant_backlog_full" },
            records: 1,
            firstBucketAt: "2026-11-02T08:00:00.000Z",
            lastBucketAt: "2026-11-02T08:00:00.000Z",
            times: ["2026-11-02T08:00:00.000Z"],
            counts: [1],
          },
        ],
        total: 2,
        truncated: false,
        nextCursor: null,
      },
    });
  });

  /** @scenario "A project the platform does not hold is not named" */
  it("names no unknown project and no sentence", async () => {
    reader.answerWith(
      counted(
        { by: { tenant: "project_gone", projection: "spans" }, points: [[hour(8), 2]] },
        { by: { tenant: "project_a", projection: "Olivia of ACME" }, points: [[hour(8), 1]] },
      ),
    );

    const answered = await platformLogs({ ...REDRIVE, groupBy: ["tenant", "projection"] });

    expect(answered.output).toMatchObject({
      groups: {
        items: [
          { by: { tenant: "unknown", projection: "spans" } },
          { by: { tenant: "project_a", projection: "other" } },
        ],
      },
    });
  });

  it("reads a tenant that is no id as other and does not look it up", async () => {
    reader.answerWith(
      counted(
        { by: { tenant: "" }, points: [[hour(8), 2]] },
        { by: { tenant: "Olivia of ACME" }, points: [[hour(8), 1]] },
      ),
    );

    const answered = await platformLogs(REDRIVE);

    expect(answered.output).toMatchObject({
      groups: { items: [{ by: { tenant: "other" }, records: 3 }] },
    });
  });

  /** @scenario "A project the platform does not hold is not named" */
  it("adds up unknown projects before it ranks and limits the groups", async () => {
    reader.answerWith(
      counted(
        { by: { tenant: "project_a" }, points: [[hour(8), 10]] },
        { by: { tenant: "project_gone" }, points: [[hour(8), 6]] },
        { by: { tenant: "project_left" }, points: [[hour(9), 6]] },
      ),
    );

    const answered = await platformLogs({ ...REDRIVE, limit: 1 });

    expect(answered.output).toMatchObject({
      records: 22,
      groups: {
        items: [{ by: { tenant: "unknown" }, records: 12, counts: [6, 6] }],
        total: 2,
        truncated: true,
        nextCursor: null,
      },
    });
  });

  /** @scenario "The log functions take nothing outside their lists" */
  it.each([
    { log: "Rebuilt the aggregate" },
    { groupBy: ["step"] },
    { groupBy: ["tenant", "tenant"] },
    { groupBy: [] },
    { groupBy: ["tenant", "reason", "projection", "subscriber"] },
    { service: "gateway" },
    { service: "loki" },
    { level: "verbose" },
    { stepSeconds: 60 },
    { query: '{service_name="app"}' },
    { limit: 501 },
    { cursor: "eyJ9" },
    { since: undefined },
    { since: "2026-10-20T00:00:00Z" },
  ])("refuses %j", async (change) => {
    expect(await codeOf(platformLogs({ ...REDRIVE, ...change }))).toBe("staff_function_bad_input");
    expect(reader.requests).toEqual([]);
  });

  /** @scenario "The log functions answer not configured without a log reader" */
  it.each([
    { logReaderEndpoint: undefined, logReaderTokenFile: "/token" },
    { logReaderEndpoint: "http://127.0.0.1:9", logReaderTokenFile: undefined },
  ])("refuses with %j", async (settings) => {
    const error = await refusalOf(platformLogs(REDRIVE, { channels: liveChannels(settings) }));

    expect(error).toMatchObject({
      code: "staff_observability_not_configured",
      meta: { store: "logs" },
    });
  });

  /** @scenario "The log reader's token is read again for every call" */
  it("takes the token as it is at each call", async () => {
    const world = worldOf();
    const session = await platformSession(world);
    const call = () => world.app.callFunction({ session, name: "platform.logs", input: REDRIVE });
    await call();
    await writeFile(tokenFile, "second-token");
    await call();
    await rm(tokenFile);

    expect(await refusalOf(call())).toMatchObject({
      code: "staff_observability_store_unavailable",
      meta: { store: "logs", reason: "unauthenticated" },
    });
    expect(reader.requests.map(({ authorization }) => authorization)).toEqual([
      "Bearer first-token",
      "Bearer second-token",
    ]);
  });

  /**
   * @scenario "A log reader without the route answers unsupported"
   * @scenario "The log reader's redirects and words go nowhere"
   */
  it.each([
    ["unsupported", json({ error: "reader-words" }, 404)],
    ["unauthenticated", json({ error: "reader-words" }, 401)],
    ["refused", json({ error: "reader-words" }, 400)],
    ["failed", json({ error: "reader-words" }, 502)],
    ["unreadable", json({ groups: [{ by: { line: 1 }, points: "reader-words" }] })],
    [
      "redirected",
      (_request: unknown, response: ServerResponse) => {
        response.writeHead(302, { location: `${elsewhere.origin}/v1/log-counts` });
        response.end("reader-words");
      },
    ],
  ] as const)("answers %s", async (reason, answer) => {
    reader.answerWith(answer);

    const error = await refusalOf(platformLogs(REDRIVE));

    expect(error).toMatchObject({
      code: "staff_observability_store_unavailable",
      meta: { store: "logs", reason },
    });
    expect(`${JSON.stringify(error)} ${String(error)}`).not.toContain("reader-words");
    expect(elsewhere.requests).toEqual([]);
  });

  /** @scenario "The log reader's redirects and words go nowhere" */
  it.each([
    ["timeout", () => undefined],
    ["too_large", json({ groups: [], padding: "x".repeat(2_000) })],
  ] as const)("stops a read that ran past its limit: %s", async (reason, answer) => {
    reader.answerWith(answer);
    const channel = HttpLogReaderChannel.create({
      endpoint: reader.origin,
      tokenFile,
      timeoutMs: 500,
      maxBytes: 1_000,
    });
    const logs = { configured: true as const, channel };

    const call = platformLogs(REDRIVE, { channels: { ...liveChannels(), logs } });

    expect(await refusalOf(call)).toMatchObject({ meta: { store: "logs", reason } });
  });

  it("answers busy when the log reader is at its limit", async () => {
    reader.answerWith(json({ error: "busy" }, 429));

    expect(await refusalOf(platformLogs(REDRIVE))).toMatchObject({
      code: "staff_observability_busy",
      meta: { store: "logs", limit: "store" },
    });
  });

  /** @scenario "One log read runs at a time for a session, and a caller that leaves stops it" */
  it("refuses a session's second read and stops when the caller leaves", async () => {
    reader.answerWith(() => undefined);
    const repositories = MemoryStaffAccessRepositories.create();
    const [one, two] = [worldOf({ repositories }), worldOf({ repositories })];
    const session = await platformSession(one);
    const caller = new AbortController();
    const input = { session, name: "platform.logs", input: REDRIVE };
    const first = refusalOf(one.app.callFunction({ ...input, signal: caller.signal }));
    await vi.waitFor(() => expect(reader.requests).toHaveLength(1), { timeout: 5_000 });

    expect(await refusalOf(two.app.callFunction(input))).toMatchObject({
      code: "staff_observability_busy",
      meta: { store: "logs", limit: "session" },
    });
    caller.abort();
    expect(await first).toMatchObject({ meta: { store: "logs", reason: "cancelled" } });
  });
});

describe("org.logs", () => {
  /** @scenario "org.logs counts the approved organization's projects only" */
  it("asks with the organization's ids and leaves other projects out", async () => {
    reader.answerWith(
      counted(
        { by: { tenant: "project_a", projection: "spans" }, points: [[hour(8), 2]] },
        { by: { tenant: ACME.id, projection: "spans" }, points: [[hour(8), 1]] },
        { by: { tenant: "project_g", projection: "spans" }, points: [[hour(8), 50]] },
        { by: { projection: "spans" }, points: [[hour(8), 70]] },
      ),
    );

    const answered = await organizationLogs({ ...REDRIVE, groupBy: ["projection"] });

    const [asked] = reader.requests;
    expect(asked?.query.get("tenants")).toBe(`${ACME.id},project_a`);
    expect(asked?.query.get("by")).toBe("projection,tenant");
    expect(answered.output).toMatchObject({
      records: 3,
      groups: { items: [{ by: { projection: "spans" }, records: 3 }], total: 1 },
    });
  });

  /** @scenario "org.logs refuses a project of another organization" */
  it("refuses another organization's project", async () => {
    const call = organizationLogs({ ...REDRIVE, projectId: "project_g" });

    expect(await codeOf(call)).toBe("staff_function_not_found");
    expect(reader.requests).toEqual([]);
  });

  it("refuses a message whose records name no project", async () => {
    const call = organizationLogs({ log: "gateway_guardrail_failed_open", ...SINCE });

    expect(await codeOf(call)).toBe("staff_function_bad_input");
  });

  /** @scenario "org.logs asks for one project when the organization has over 100" */
  it("asks for a projectId past 100 projects", async () => {
    const many = Array.from({ length: 101 }, (_, at) => ({ id: `project_${at}`, slug: `p${at}` }));
    const projects = new Map([[ACME.id, many]]);

    expect(await codeOf(organizationLogs(REDRIVE, { projects }))).toBe("staff_function_bad_input");
    await organizationLogs({ ...REDRIVE, projectId: "project_7" }, { projects });
    expect(reader.requests.map(({ query }) => query.get("tenants"))).toEqual(["project_7"]);
  });
});
