/**
 * @vitest-environment node
 * An unattended monitor run skips an organization with no confirmed member (ADR-220, worker
 * half). @see modules/evaluation/specs/unconfirmed-organization-skip.feature
 */
import type { EvaluationProcessingEvent } from "@langwatch/evaluation-contract";
import type { NotificationService } from "@langwatch/notification-contract";
import type { OrganizationApi } from "@langwatch/organization-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import {
  EvaluationConfirmedOrganizationService,
  UNCONFIRMED_ORGANIZATION_SKIP_DETAILS,
} from "../features/execution/services/evaluation-confirmed-organization.service.ts";
import { EvaluationExecutionIntentService } from "../features/execution/services/evaluation-execution-intent.service.ts";
import {
  buildExecuteCommand,
  buildExecutionDeps,
  buildMonitor,
} from "./support/evaluation-execution.fixtures.ts";

const PROJECT = "proj-unconfirmed-1";
const ORGANIZATION = "org-unconfirmed-1";

function run({
  sendsEmail,
  holdsConfirmedMember,
}: {
  sendsEmail: boolean;
  holdsConfirmedMember: boolean;
}) {
  const deps = buildExecutionDeps({
    monitor: buildMonitor({
      id: "mon_unconfirmed",
      projectId: PROJECT,
      checkType: "presidio/pii_detection",
    }),
  });
  const intent = EvaluationExecutionIntentService.create({
    ...deps,
    confirmedOrganization: EvaluationConfirmedOrganizationService.create({
      projects: createApiFixture<Pick<ProjectApi, "findOrganizationId">>({
        findOrganizationId: async (projectId) => (projectId === PROJECT ? ORGANIZATION : undefined),
      }),
      organizations: createApiFixture<Pick<OrganizationApi, "holdsConfirmedMember">>({
        holdsConfirmedMember: async ({ organizationId }) =>
          organizationId === ORGANIZATION && holdsConfirmedMember,
      }),
      mail: createApiFixture<Pick<NotificationService, "getMailDelivery">>({
        getMailDelivery: async () => ({
          provider: sendsEmail ? "smtp" : undefined,
          smtpConfigured: sendsEmail,
          smtpSendsCredentials: false,
          misconfigured: false,
        }),
      }),
    }),
  });
  const handled = intent.handle(
    buildExecuteCommand({
      tenantId: PROJECT,
      evaluationId: "eval_unconfirmed",
      evaluatorId: "mon_unconfirmed",
      evaluatorType: "presidio/pii_detection",
      evaluatorName: "Moderation",
      traceId: "trace_unconfirmed",
      isGuardrail: false,
    }),
  );
  return { handled, evaluations: deps.evaluations };
}

function reported(events: EvaluationProcessingEvent[]) {
  const [event] = events;
  if (!event || event.type !== "lw.evaluation.reported") throw new Error("expected a report");
  return { status: event.data.status, details: event.data.details };
}

describe("an unattended monitor run on an ingested trace", () => {
  describe("given an installation that sends email", () => {
    describe("when nobody in the project's organization has confirmed their address", () => {
      /** @scenario "A monitor on an organization with no confirmed member records a named skip and spends nothing" */
      it("records a skip naming the reason and calls no evaluator", async () => {
        const { handled, evaluations } = run({ sendsEmail: true, holdsConfirmedMember: false });

        expect(reported(await handled)).toEqual({
          status: "skipped",
          details: UNCONFIRMED_ORGANIZATION_SKIP_DETAILS,
        });
        expect(evaluations.executeForTrace).not.toHaveBeenCalled();
      });
    });

    describe("when one member of the project's organization has confirmed their address", () => {
      /** @scenario "A monitor on an organization with a confirmed member runs as before" */
      it("calls the evaluator", async () => {
        const { handled, evaluations } = run({ sendsEmail: true, holdsConfirmedMember: true });

        await handled;

        expect(evaluations.executeForTrace).toHaveBeenCalledOnce();
      });
    });
  });

  describe("given an installation with no email configured", () => {
    describe("when nobody in the project's organization has confirmed their address", () => {
      /** @scenario "An installation that sends no email runs every monitor" */
      it("calls the evaluator", async () => {
        const { handled, evaluations } = run({ sendsEmail: false, holdsConfirmedMember: false });

        await handled;

        expect(evaluations.executeForTrace).toHaveBeenCalledOnce();
      });
    });
  });
});
