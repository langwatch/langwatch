/**
 * @vitest-environment node
 * @see modules/account-suspension/specs/account-suspension.feature
 * The worker wholly live over Postgres, Redis and ClickHouse: a suspension through its own Api,
 * then the real wake worker and outbox over the person's armed daily topic clustering (ADR-209).
 */
import { AccountSuspensionApi } from "@langwatch/account-suspension-contract";
import { generate } from "@langwatch/ksuid";
import { OrganizationApi } from "@langwatch/organization-contract";
import { PrismaDriverAdapterService } from "@langwatch/prisma-client";
import { PrismaClient } from "@langwatch/prisma-client/generated";
import { ProjectApi } from "@langwatch/project-contract";
import { TopicApi } from "@langwatch/topic-contract";
import { UserApi } from "@langwatch/user-contract";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import {
  bootIsolatedLiveWorker,
  liveStoresConfigured,
  type IsolatedLiveWorker,
} from "./worker-live.fixture.ts";

/** Its own Redis database keeps this worker's jobs from every other test process. */
const REDIS_DB_INDEX = "14";
const PROCESS_NAME = "topicClustering";
const POLL = { timeout: 30_000, interval: 200 };

type Person = Readonly<{ userId: string; projectId: string }>;

describe.skipIf(!liveStoresConfigured)(
  "given projects whose daily topic clustering is armed",
  () => {
    let worker: IsolatedLiveWorker;
    let prisma: PrismaClient;
    let operatorUserId: string;

    const topics = () => worker.application.service(TopicApi);
    const suspensions = () => worker.application.service(AccountSuspensionApi);

    async function createUser(name: string): Promise<string> {
      const email = `${name.toLowerCase()}-${generate("test").toString()}@acme.test`;
      return (await worker.application.service(UserApi).create({ name, email })).id;
    }

    /** A person who is the only member of an organization with one project, its schedule armed. */
    async function personWithSchedule(name: string): Promise<Person> {
      const userId = await createUser(name);
      const { organization, team } = await worker.application
        .service(OrganizationApi)
        .createAndAssign({ orgName: `ACME ${name}` }, { id: userId });
      const project = await worker.application.service(ProjectApi).create(
        {
          organizationId: organization.id,
          teamId: team.id,
          name: "ACME project",
          language: "python",
          framework: "openai",
        },
        { id: userId },
      );
      const projectId = project.id;
      await topics().requestClustering({ projectId, trigger: "bootstrap", occurredAt: Date.now() });
      await vi.waitFor(async () => {
        const armed = await prisma.processManagerInstance.findFirst({
          where: { processName: PROCESS_NAME, projectId },
        });
        expect(armed?.nextWakeAt).toBeInstanceOf(Date);
      }, POLL);
      return { userId, projectId };
    }

    /** Moves each project's schedule a day on, in order, so its next daily wake is due now. */
    async function passOneDay(...people: Person[]): Promise<void> {
      for (const { projectId } of people) {
        await prisma.$executeRaw`
        UPDATE "ProcessManagerInstance"
           SET "nextWakeAt" = now(),
               "state" = CASE
                 WHEN jsonb_typeof("state"->'currentRun') = 'object' THEN jsonb_set(
                   "state", '{currentRun,startedAtMs}',
                   to_jsonb(("state"#>>'{currentRun,startedAtMs}')::numeric - 86400000))
                 ELSE "state" END
         WHERE "processName" = ${PROCESS_NAME} AND "projectId" = ${projectId}`;
      }
    }

    const SUSPENDED = "organization_suspended";
    const historyOf = ({ projectId }: Person) => topics().getClusteringRunHistory({ projectId });
    /** The runs that were let through, leaving out the ones ended as skipped for a suspension. */
    const runIdsOf = async (person: Person): Promise<string[]> =>
      (await historyOf(person))
        .filter((run) => run.skippedReason !== SUSPENDED)
        .map((run) => run.runId);

    /** Waits for the project's nth run intent to leave the outbox: its wake was handled. */
    async function wakeHandled({ projectId }: Person, nth: number): Promise<void> {
      await vi.waitFor(async () => {
        const intents = await prisma.processManagerOutbox.findMany({
          where: { processName: PROCESS_NAME, projectId },
        });
        expect(intents.map(({ status }) => status)).toEqual(Array(nth).fill("dispatched"));
      }, POLL);
    }

    async function suspend({ userId }: Person): Promise<void> {
      const { outcomes } = await suspensions().suspend({
        userIds: [userId],
        reason: "abuse report",
        actor: { kind: "operator", operatorUserId },
      });
      expect(outcomes).toMatchObject([
        { outcome: "suspended", result: { suspension: { status: "active", failedSteps: [] } } },
      ]);
    }

    beforeAll(async () => {
      worker = await bootIsolatedLiveWorker({ redisDbIndex: REDIS_DB_INDEX });
      prisma = new PrismaClient({
        adapter: PrismaDriverAdapterService.create().create(worker.databaseUrl).adapter,
      });
      // The install's first user is recorded as its platform operator, so it is never the subject.
      operatorUserId = await createUser("Olivia");
    }, 600_000);

    afterAll(async () => {
      await prisma?.$disconnect();
      await worker?.close();
    });

    describe("when the only member of one organization is suspended and a day passes", () => {
      /** @scenario "No scheduled topic clustering runs after the only member is suspended" */
      it("runs the other organization's clustering and none for the suspended one", async () => {
        const sam = await personWithSchedule("Sam");
        const ravi = await personWithSchedule("Ravi");
        await suspend(sam);

        await passOneDay(sam, ravi);
        await wakeHandled(sam, 1);
        await wakeHandled(ravi, 1);
        await vi.waitFor(async () => expect(await runIdsOf(ravi)).toHaveLength(1), POLL);

        await vi.waitFor(
          async () =>
            expect((await historyOf(sam)).map((run) => run.skippedReason)).toEqual([SUSPENDED]),
          POLL,
        );
        expect(await runIdsOf(sam)).toEqual([]);
      });
    });

    describe("when the suspension is lifted and the next day passes", () => {
      /** @scenario "Scheduled topic clustering resumes after the suspension is lifted" */
      it("runs clustering again from the schedule that was kept", async () => {
        const sam = await personWithSchedule("Sam");
        await suspend(sam);
        await passOneDay(sam);
        await wakeHandled(sam, 1);
        // The skipped run's own event must be handled first, or it would move the next wake back.
        await vi.waitFor(async () => {
          const instance = await prisma.processManagerInstance.findFirstOrThrow({
            where: { processName: PROCESS_NAME, projectId: sam.projectId },
          });
          expect((instance.state as { currentRun?: unknown }).currentRun ?? null).toBeNull();
          expect(await historyOf(sam)).toHaveLength(1);
        }, POLL);
        const { suspension } = await suspensions().unsuspend({
          userId: sam.userId,
          reason: "cleared",
          operatorUserId,
        });
        expect(suspension.status).toBe("lifted");

        await passOneDay(sam);
        await wakeHandled(sam, 2);

        const latest = await prisma.processManagerOutbox.findFirstOrThrow({
          where: { processName: PROCESS_NAME, projectId: sam.projectId },
          orderBy: { createdAt: "desc" },
        });
        const { runId } = latest.payload as { runId: string };
        await vi.waitFor(async () => expect(await runIdsOf(sam)).toEqual([runId]), POLL);
      });
    });
  },
);
