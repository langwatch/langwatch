// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
import type { AuthzApi } from "@langwatch/authz-contract";
import { createLogger } from "@langwatch/observability";

import type { CreditsAutoTopUpEmailChannel } from "../channels/credits-auto-top-up-email.channel.ts";
import type { BillingAccountFactsRepository } from "../repositories/billing-account-facts.repository.ts";
import type { AutoTopUpMail } from "./credit-auto-top-up.service.ts";

const logger = createLogger("langwatch:billing:creditAutoTopUpMail");

type CreditAutoTopUpMailOptions = Readonly<{
  organizations: Pick<BillingAccountFactsRepository, "findWithAdministrators" | "findMemberEmails">;
  billingMembers?: Pick<AuthzApi, "listBillingMembers">;
  emails: CreditsAutoTopUpEmailChannel;
}>;

/**
 * Sends an auto top-up email to everyone who manages the organisation's billing: its admins and
 * Billing members, each once (ADR-253 decision 13). One refused address never stops the rest.
 */
export class CreditAutoTopUpMailService {
  private constructor(private readonly options: CreditAutoTopUpMailOptions) {}

  static create(options: CreditAutoTopUpMailOptions): CreditAutoTopUpMailService {
    return new CreditAutoTopUpMailService(options);
  }

  async send({ organizationId, email }: AutoTopUpMail): Promise<void> {
    const { organizations, billingMembers, emails } = this.options;
    const organization = await organizations.findWithAdministrators(organizationId);
    const holders = billingMembers
      ? await billingMembers.listBillingMembers({ organizationId })
      : [];
    const billing = await organizations.findMemberEmails({
      organizationId,
      userIds: holders.map((holder) => holder.userId),
    });
    const admins = (organization?.administrators ?? []).flatMap((admin) =>
      admin.email ? [admin.email] : [],
    );
    const organizationName = organization?.name ?? "Your organization";
    for (const to of new Set([...admins, ...billing.map((member) => member.email)])) {
      try {
        await emails.send({ to, email: { ...email, organizationName } });
      } catch (error) {
        logger.error({ error, organizationId }, "auto top-up email refused for one recipient");
      }
    }
  }
}
