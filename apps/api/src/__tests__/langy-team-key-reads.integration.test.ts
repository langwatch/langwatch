/**
 * A Langy team conversation's key is refused its project's traces and analytics timeseries, which
 * an ordinary service key of the same permissions reads, over the api booted live (§7).
 * @vitest-environment node
 * @see specs/langy/team-conversation.feature
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import {
  liveStoresConfigured,
  openLivePrisma,
  removeSeededTraces,
  seedTraceSummary,
} from "./api-live.fixture.ts";
import {
  hexId,
  openTeamAccessWorld,
  type TeamAccessProject,
  type TeamAccessWorld,
} from "./langy-team-conversation-access.fixture.ts";

vi.setConfig({ testTimeout: 60_000 });

const HOUR_MS = 60 * 60 * 1000;

describe.skipIf(!liveStoresConfigured)("given the key minted for a Langy team conversation", () => {
  let connection: ReturnType<typeof openLivePrisma> | undefined;
  let world: TeamAccessWorld | undefined;
  let project: TeamAccessProject;
  let traceId: string;

  const lastHour = () => ({ startDate: Date.now() - HOUR_MS, endDate: Date.now() + HOUR_MS });

  /** Every read is of the same project; only the key differs. */
  const reads: [string, () => { path: string; body?: unknown }][] = [
    ["a trace", () => ({ path: `/api/traces/${traceId}` })],
    ["a trace search", () => ({ path: "/api/traces/search", body: lastHour() })],
    [
      "an analytics timeseries",
      () => ({
        path: "/api/analytics/timeseries",
        body: {
          ...lastHour(),
          series: [{ metric: "metadata.trace_id", aggregation: "cardinality" }],
          filters: {},
          timeScale: "full",
          timeZone: "UTC",
        },
      }),
    ],
  ];

  function send({ as, read }: { as: "teamKey" | "serviceKey"; read: (typeof reads)[number][1] }) {
    if (!world) throw new Error("the live api did not boot");
    return world.send({ at: project, as, ...read() });
  }

  beforeAll(async () => {
    connection = openLivePrisma({ label: "langy-team-key-reads" });
    world = await openTeamAccessWorld({ prisma: connection.prisma });
    project = await world.project("team-key");
    traceId = hexId(world.ns).slice(0, 32);
    await seedTraceSummary({ tenantId: project.id, traceId });
  }, 280_000);

  afterAll(async () => {
    await world?.close();
    if (project) await removeSeededTraces({ tenantIds: [project.id] });
    await connection?.close();
  }, 60_000);

  describe("when a team turn reads its project", () => {
    /** @scenario "A team turn's key is refused its project's traces and timeseries" */
    it.each(reads)("is refused %s, and nothing is read", async (_name, read) => {
      const answer = await send({ as: "teamKey", read });

      expect(answer.status, answer.body).toBe(403);
      expect(answer.body).toContain(`"permission_denied"`);
      expect(answer.body).not.toContain(traceId);
    });
  });

  describe("when a service key with the same permissions asks the same", () => {
    /** @scenario "A team turn's key is refused its project's traces and timeseries" */
    it.each(reads)("is answered %s", async (_name, read) => {
      const answer = await send({ as: "serviceKey", read });

      expect(answer.status, answer.body).toBe(200);
    });
  });
});
