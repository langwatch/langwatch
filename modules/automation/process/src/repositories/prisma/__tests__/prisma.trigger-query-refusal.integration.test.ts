/**
 * @vitest-environment node
 * A refused query's count and pause against Postgres (`LANGWATCH_TEST_DATABASE_URL`).
 * Spec: modules/automation/specs/trigger-query-microbatch.feature.
 */
import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";

import type { CreateTriggerCommand } from "@langwatch/automation-contract";
import { createLogger } from "@langwatch/observability";
import {
  PrismaConfigService,
  PrismaConnectionService,
  PrismaTenancyGuardService,
} from "@langwatch/prisma-client";
import type { PrismaClient } from "@langwatch/prisma-client/generated";
import { frozenAt } from "@langwatch/test-harness";
import { cleanupTestRows } from "@langwatch/test-harness/prisma";
import { nowInstant } from "@langwatch/time";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { PrismaTriggerQueryRefusalRepository } from "../prisma.trigger-query-refusal.repository.ts";
import { PrismaTriggerRepository } from "../prisma.trigger.repository.ts";

const databaseUrl = process.env.LANGWATCH_TEST_DATABASE_URL;
const connection = databaseUrl
  ? PrismaConnectionService.create({
      guard: PrismaTenancyGuardService.create(),
      logger: createLogger("automation-test"),
    }).connect(PrismaConfigService.create().resolve({ databaseUrl, log: ["error"] }))
  : null;

function database(): PrismaClient {
  if (connection === null) throw new Error("LANGWATCH_TEST_DATABASE_URL is required here");
  return connection.client;
}

const unused = () => {
  throw new Error("unused");
};

const QUERY = "SELECT TraceId FROM traces WHERE CapturedOutput != ''";
const OTHER_QUERY = "SELECT TraceId FROM traces WHERE TotalCost > 1";
const FIRST_AT = Date.UTC(2026, 11, 24, 9, 1, 0, 123);
const MINUTE = 60_000;

describe.skipIf(!databaseUrl)("given an automation whose query the privacy settings refuse", () => {
  const namespace = `automation-query-refusal-${randomUUID()}`;
  const now = nowInstant();
  let organizationId = "";
  let projectId = "";

  const triggers = () =>
    PrismaTriggerRepository.create(database(), frozenAt(now), {
      encrypt: unused,
      decrypt: unused,
    });
  const refusals = () => PrismaTriggerQueryRefusalRepository.create(database(), frozenAt(now));

  /** An automation whose query was first refused at `FIRST_AT`. */
  async function refusedOnce(columns: Partial<CreateTriggerCommand> = {}) {
    const { id } = await triggers().create({
      projectId,
      name: "Refund promises",
      action: "SEND_EMAIL",
      actionParams: { members: ["ada@example.com"] },
      filters: {},
      query: QUERY,
      ...columns,
    });
    const refused = { projectId, triggerId: id, query: QUERY };
    const readAt = nowInstant().epochMilliseconds;
    expect(await refusals().keepFirst({ ...refused, at: FIRST_AT, readAt })).toEqual({
      kind: "kept",
      firstAt: FIRST_AT,
    });
    const pause = (overrides: { query?: string; firstAt?: number } = {}) =>
      refusals().pause({
        ...refused,
        firstAt: FIRST_AT,
        reason: "query_refused:output",
        stoppedAt: FIRST_AT - MINUTE,
        ...overrides,
      });
    const next = (query = QUERY, readAt = nowInstant().epochMilliseconds) =>
      refusals().keepFirst({ ...refused, query, at: FIRST_AT + MINUTE, readAt });
    const read = () => triggers().findById({ projectId, triggerId: id });
    return { id, refused, pause, next, read };
  }

  beforeAll(async () => {
    const organization = await database().organization.create({
      data: { name: namespace, slug: namespace },
    });
    organizationId = organization.id;
    const team = await database().team.create({
      data: { name: namespace, slug: namespace, organizationId },
    });
    const project = await database().project.create({
      data: {
        name: namespace,
        slug: namespace,
        apiKey: namespace,
        teamId: team.id,
        language: "typescript",
        framework: "other",
      },
    });
    projectId = project.id;
  });

  afterAll(async () => {
    await cleanupTestRows(database(), [
      ["trigger", { projectId }],
      ["project", { id: projectId }],
      ["team", { organizationId }],
      ["organization", { id: organizationId }],
    ]);
  });

  /** @scenario "The stored refusal pauses only the query and the refusal it was counted for" */
  it("keeps the first refusal, and pauses once at that refusal", async () => {
    const { id, next, pause, read } = await refusedOnce();

    expect(await next()).toEqual({ kind: "kept", firstAt: FIRST_AT });
    expect(await pause()).toMatchObject({ kind: "paused", trigger: { id, active: false } });
    expect(await read()).toMatchObject({
      active: false,
      pausedReason: "query_refused:output",
      pausedAt: new Date(FIRST_AT - MINUTE),
      updatedAt: new Date(now.epochMilliseconds),
    });
    expect(await pause()).toEqual({ kind: "overtaken" });
    expect(await next()).toEqual({ kind: "stopped" });
  });

  /** @scenario "The stored refusal pauses only the query and the refusal it was counted for" */
  it("writes no pause for another query, another refusal or an automation switched off", async () => {
    const { id, next, pause, read } = await refusedOnce();

    expect(await pause({ query: OTHER_QUERY })).toEqual({ kind: "overtaken" });
    expect(await pause({ firstAt: FIRST_AT + 1 })).toEqual({ kind: "overtaken" });
    expect(await next(OTHER_QUERY)).toEqual({ kind: "edited" });
    expect(await read()).toMatchObject({ active: true, pausedReason: null });

    await triggers().update({ id, projectId, active: false });
    expect(await pause()).toEqual({ kind: "overtaken" });
    expect(await read()).toMatchObject({ active: false, pausedReason: null });
  });

  /** @scenario "The stored refusal pauses only the query and the refusal it was counted for" */
  it.each([
    ["the query was read", ({ refused }: Refused) => refusals().clear(refused)],
    ["the query was saved", ({ id }: Refused) => save({ id, query: QUERY })],
    ["it was switched on", ({ id }: Refused) => save({ id, active: true })],
  ])("starts the count over once %s", async (_what, write) => {
    const refused = await refusedOnce();

    await write(refused);

    expect(await refused.pause()).toEqual({ kind: "overtaken" });
    expect(await refused.next()).toEqual({ kind: "kept", firstAt: FIRST_AT + MINUTE });
  });

  /** @scenario "The stored refusal pauses only the query and the refusal it was counted for" */
  it("does not count a run that began before the last save", async () => {
    const { id, next } = await refusedOnce();
    const began = nowInstant().epochMilliseconds;
    await sleep(5);
    await save({ id, active: true });

    expect(await next(QUERY, began)).toEqual({ kind: "edited" });
    expect(await next()).toEqual({ kind: "kept", firstAt: FIRST_AT + MINUTE });
  });

  /** @scenario "The stored refusal pauses only the query and the refusal it was counted for" */
  it("counts a run during which another run's time was noted", async () => {
    const { id, next, read } = await refusedOnce();
    const began = nowInstant().epochMilliseconds;
    await sleep(5);
    await triggers().updateLastRunAt({ projectId, triggerId: id });

    expect(await next(QUERY, began)).toEqual({ kind: "kept", firstAt: FIRST_AT });
    expect(await read()).toMatchObject({ lastRunAt: new Date(now.epochMilliseconds) });
    await expect(
      triggers().updateLastRunAt({ projectId, triggerId: "unknown" }),
    ).rejects.toMatchObject({ code: "trigger_not_found" });
  });

  /** @scenario "A pause written while a new query is being saved is cleared with it" */
  it("clears the pause that is committed while a new query waits to be saved", async () => {
    const { id, read } = await refusedOnce();
    let saved: Promise<void> | undefined;

    await database().$transaction(async (transaction) => {
      await transaction.trigger.update({
        where: { id, projectId },
        data: { active: false, pausedReason: "query_refused:output", pausedAt: new Date(FIRST_AT) },
      });
      saved = save({ id, query: OTHER_QUERY });
      await sleep(200);
    });
    await saved;

    expect(await read()).toMatchObject({
      query: OTHER_QUERY,
      active: false,
      pausedReason: null,
      pausedAt: null,
    });
  });

  /** @scenario "A query that changes while its automation is switched on is not switched on unchecked" */
  it("refuses to switch on over another query than the one checked", async () => {
    const { id, read } = await refusedOnce();
    await save({ id, active: false });
    const switchOn = (query: string) =>
      triggers().update({ id, projectId, active: true }, { query });

    await expect(switchOn(OTHER_QUERY)).rejects.toMatchObject({ code: "trigger_query_changed" });
    expect(await read()).toMatchObject({ active: false });
    await expect(switchOn(QUERY)).resolves.toMatchObject({ active: true });
  });

  it("keeps the count over a save of anything else, and over a read of another query", async () => {
    const { id, refused, next } = await refusedOnce();

    await save({ id, name: "Renamed" });
    await refusals().clear({ ...refused, query: OTHER_QUERY });

    expect(await next()).toEqual({ kind: "kept", firstAt: FIRST_AT });
  });

  type Refused = Awaited<ReturnType<typeof refusedOnce>>;
  const save = async (command: { id: string; name?: string; query?: string; active?: boolean }) => {
    await triggers().update({ projectId, ...command });
  };
});
