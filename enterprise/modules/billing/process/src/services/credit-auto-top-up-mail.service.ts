// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
import type { AuthzApi } from "@langwatch/authz-contract";
import { createLogger } from "@langwatch/observability";

import type { CreditsAutoTopUpEmailChannel } from "../channels/credits-auto-top-up-email.channel.ts";
import type { BillingAccountFactsRepository } from "../repositories/billing-account-facts.repository.ts";
import type { AutoTopUpMail } from "./credit-auto-top-up-notice.service.ts";

const logger = createLogger("langwatch:billing:creditAutoTopUpMail");

type CreditAutoTopUpMailOptions = Readonly<{
  organizations: Pick<BillingAccountFactsRepository, "findWithAdministrators" | "findMemberEmails">;
  billingMembers?: Pick<AuthzApi, "listBillingMembers">;
  emails: CreditsAutoTopUpEmailChannel;
}>;

/**
 * Sends an auto top-up email to everyone who manages the organisation's billing: its admins and
 * Billing members on an enabled membership, each once (ADR-253 decision 13). One refused address
 * never stops the rest; none delivered throws, so the caller keeps it to send again.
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
    // Admins too pass the enabled-membership read: a disabled admin keeps the role, not the mail.
    const admins = (organization?.administrators ?? []).map((admin) => admin.userId);
    const members = await organizations.findMemberEmails({
      organizationId,
      userIds: [...new Set([...admins, ...holders.map((holder) => holder.userId)])],
    });
    const organizationName = organization?.name ?? "Your organization";
    const recipients = new Set(members.map((member) => member.email));
    let delivered = 0;
    for (const to of recipients) {
      try {
        await emails.send({ to, email: { ...email, organizationName } });
        delivered++;
      } catch (error) {
        logger.error({ error, organizationId }, "auto top-up email refused for one recipient");
      }
    }
    if (recipients.size > 0 && delivered === 0) {
      throw new Error("Auto top-up email reached no recipient");
    }
  }
}
