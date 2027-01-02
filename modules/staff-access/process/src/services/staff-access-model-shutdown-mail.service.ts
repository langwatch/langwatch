/**
 * models.shutdown_mail_recipients (ADR-202): who the email about a model shutdown day would go to,
 * by the rules the daily run sends by, with nothing sent.
 * Spec: modules/staff-access/specs/staff-access-functions-platform.feature
 */
import type { EntitlementApi } from "@langwatch/entitlement-contract";
import { pMapLimited } from "@langwatch/eventing";
import { createLogger } from "@langwatch/observability";
import type { OpsApi, OrganizationModelShutdownMail } from "@langwatch/ops-contract";
import type {
  StaffAccessFunctionInput,
  StaffAccessFunctionOutput,
} from "@langwatch/staff-access-contract";

import {
  pageInputOf,
  pageOf,
  PROJECT_READS_IN_FLIGHT,
} from "../rules/staff-access-function.rules.ts";

type ModelShutdownMailDeps = Readonly<{
  ops: Pick<OpsApi, "findModelShutdownOrganizations" | "findModelShutdownMailRecipients">;
  entitlements: Pick<EntitlementApi, "getActivePlan">;
}>;
type Output = StaffAccessFunctionOutput<"models.shutdown_mail_recipients">;
type OrganizationRow = Output["organizations"]["items"][number];

const logger = createLogger("langwatch:staff-access:model-shutdown-mail");

export class StaffAccessModelShutdownMailService {
  private constructor(private readonly deps: ModelShutdownMailDeps) {}

  static create(deps: ModelShutdownMailDeps): StaffAccessModelShutdownMailService {
    return new StaffAccessModelShutdownMailService(deps);
  }

  async recipients({
    input,
  }: {
    input: StaffAccessFunctionInput<"models.shutdown_mail_recipients">;
  }): Promise<Output> {
    const { shutdownDate } = input;
    const { models, organizationIds } = await this.deps.ops.findModelShutdownOrganizations({
      shutdownDate,
    });
    const page = pageOf({
      rows: organizationIds,
      keyOf: (organizationId) => organizationId,
      name: "models.shutdown_mail_recipients",
      ...pageInputOf(input),
    });
    const { organizations, unread } = await this.deps.ops.findModelShutdownMailRecipients({
      shutdownDate,
      organizationIds: page.items,
    });
    const items: OrganizationRow[] = [];
    const organizationsUnread = [...unread];
    await pMapLimited({
      items: [...organizations],
      concurrency: PROJECT_READS_IN_FLIGHT,
      fn: async (organization) => {
        const { organizationId } = organization;
        try {
          items.push(await this.rowOf(organization));
        } catch (error) {
          logger.warn({ error, organizationId }, "Could not read an organization's plan");
          organizationsUnread.push(organizationId);
        }
      },
    });
    return {
      models: [...models],
      organizationsUnread: organizationsUnread.toSorted(),
      organizations: {
        ...page,
        items: items.toSorted((a, b) => (a.organizationId < b.organizationId ? -1 : 1)),
        total: items.length,
      },
    };
  }

  private async rowOf({
    isReleased,
    sentStages,
    workflows,
    prompts,
    ...mail
  }: OrganizationModelShutdownMail): Promise<OrganizationRow> {
    const { organizationId } = mail;
    const plan = await this.deps.entitlements.getActivePlan({ organizationId });
    return {
      ...mail,
      plan: plan.type,
      paid: !plan.free,
      isFlagOn: isReleased,
      sentStages: [...sentStages],
      publishedWorkflows: workflows,
      llmConfigs: prompts,
    };
  }
}
