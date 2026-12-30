/** @see specs/trace-processing/worker-record-span-capability-services.feature */
import type { AnalyticsApi } from "@langwatch/analytics-contract";
import { frozenAt } from "@langwatch/test-harness";
import { describe, expect, it } from "vitest";

import {
  breachingAnalytics,
  createGraphActivityPrismaDouble,
  FROZEN_NOW,
  graphTriggerRow,
  RecordingDelivery,
  SilentLogger,
  TestDispatchErrors,
} from "../../__tests__/fixtures/graph-activity.fixture.ts";
import { fixedQueryFlag } from "../../__tests__/testing.ts";
import { AutomationGraphActivityService } from "../../features/graph-alert/services/automation-graph-activity.service.ts";
import { AutomationGraphDeliveryService } from "../../features/graph-alert/services/automation-graph-delivery.service.ts";
import { AutomationEmailCapService } from "../../features/runaway/services/email-cap.service.ts";
import { SlackDestinationService } from "../../features/slack/services/slack-destination.service.ts";
import { MemoryAutomationEmailCapRepository } from "../../repositories/memory/memory.automation-email-cap.repository.ts";
import { PrismaCustomGraphRepository } from "../../repositories/prisma/prisma.custom-graph.repository.ts";
import { PrismaEmailSuppressionRepository } from "../../repositories/prisma/prisma.email-suppression.repository.ts";
import { PrismaGraphTriggerSentRepository } from "../../repositories/prisma/prisma.graph-trigger-sent.repository.ts";
import { PrismaTriggerLatestEvaluationRepository } from "../../repositories/prisma/prisma.trigger-latest-evaluation.repository.ts";
import { PrismaTriggerRepository } from "../../repositories/prisma/prisma.trigger.repository.ts";
import { AutomationWebhookSecretsService } from "../automation-webhook-secrets.service.ts";
import type { AutomationProjectDirectory } from "../automation.service.ts";
import { TriggerLatestEvaluationService } from "../trigger-latest-evaluation.service.ts";

const crypto = { encrypt: (plain: string) => plain, decrypt: (cipher: string) => cipher };

function composeOver(input: { projects: AutomationProjectDirectory; analytics: AnalyticsApi }) {
  const database = createGraphActivityPrismaDouble({ triggers: [graphTriggerRow()] });
  const delivery = new RecordingDelivery();
  const clock = frozenAt(FROZEN_NOW);
  const logger = new SilentLogger();
  const triggers = PrismaTriggerRepository.create(database.prisma, clock, crypto);
  const vertical = AutomationGraphActivityService.create({
    triggers,
    customGraphs: PrismaCustomGraphRepository.create(database.prisma),
    graphTriggerSent: PrismaGraphTriggerSentRepository.create(database.prisma),
    persistence: AutomationGraphDeliveryService.create({
      triggers,
      suppressions: PrismaEmailSuppressionRepository.create(database.prisma),
    }),
    clock,
    projects: input.projects,
    analytics: input.analytics,
    delivery,
    webhooks: AutomationWebhookSecretsService.create(triggers),
    slackDestinations: SlackDestinationService.create({
      slack: { findUsableSlackSecret: async () => [] },
      triggers,
    }),
    emailCaps: AutomationEmailCapService.create({
      store: MemoryAutomationEmailCapRepository.create(),
      fallback: MemoryAutomationEmailCapRepository.create(),
    }),
    logger,
    dispatchErrors: new TestDispatchErrors(),
    queryFlag: fixedQueryFlag(false),
    latestEvaluations: TriggerLatestEvaluationService.create({
      repository: PrismaTriggerLatestEvaluationRepository.create(database.prisma),
      logger,
    }),
    baseHost: "https://app.langwatch.test",
    emailHourlyCap: 100,
    tenantDailyCap: 10_000,
  });

  return { vertical, delivery };
}

describe("AutomationGraphActivityService", () => {
  describe("given the project reads the process composed", () => {
    describe("when the graph-alert vertical is composed over them", () => {
      /** @scenario "The graph vertical takes the project reads this process composes" */
      it("is built from the project directory and the analytics reads alone", async () => {
        const asked: string[] = [];
        const { vertical, delivery } = composeOver({
          projects: {
            findById: async (projectId) => {
              asked.push(projectId);
              return { id: projectId, name: "Acme", slug: "acme" };
            },
          },
          analytics: breachingAnalytics(),
        });

        const result = await vertical.evaluateGraphTrigger({
          triggerId: "trigger-1",
          projectId: "project-1",
          reason: "real-time",
        });

        expect(result.status).toBe("fired");
        expect(asked).toEqual(["project-1"]);
        expect(delivery.emails).toHaveLength(1);
      });
    });
  });
});
