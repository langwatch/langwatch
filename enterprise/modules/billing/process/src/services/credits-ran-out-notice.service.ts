// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
import type { AuthzApi } from "@langwatch/authz-contract";
import { createLogger } from "@langwatch/observability";
import { type Instant, nowInstant } from "@langwatch/time";

import type { CreditsRanOutEmailChannel } from "../channels/credits-ran-out-email.channel.ts";
import type { BillingAccountFactsRepository } from "../repositories/billing-account-facts.repository.ts";
import type { CreditPurchaseRepository } from "../repositories/credit-purchase.repository.ts";
import { creditPageUrlOf } from "../rules/credit-checkout.rules.ts";

const logger = createLogger("langwatch:billing:creditsRanOut");

type CreditsRanOutNoticeOptions = Readonly<{
  purchases: Pick<CreditPurchaseRepository, "findByOrganization" | "markDepletionNoticeSent">;
  organizations: Pick<BillingAccountFactsRepository, "findWithAdministrators" | "findMemberEmails">;
  billingMembers?: Pick<AuthzApi, "listBillingMembers">;
  emails: CreditsRanOutEmailChannel;
  released: (input: { organizationId: string }) => Promise<boolean>;
  /** Auto top-up is on or paused (ADR-253): the email must not say nothing is charged. */
  autoTopUpOn?: (input: { organizationId: string }) => Promise<boolean>;
  publicBaseUrl: string;
  now?: () => Instant;
}>;

/**
 * The one "credits ran out" email per newest purchase (ADR-250): billing calls it when nobody
 * pays for an organisation's Strict checks. The stamp is claimed before sending, so a second
 * read sends nothing; a failed send is logged and not retried.
 */
export class CreditsRanOutNoticeService {
  private constructor(private readonly options: CreditsRanOutNoticeOptions) {}

  static create(options: CreditsRanOutNoticeOptions): CreditsRanOutNoticeService {
    return new CreditsRanOutNoticeService(options);
  }

  async noticeIfDue({ organizationId }: { organizationId: string }): Promise<void> {
    const { purchases, released, now = nowInstant } = this.options;
    const newest = (await purchases.findByOrganization({ organizationId })).at(-1);
    if (!newest || newest.depletionNoticeSentAt !== null) return;
    if (!(await released({ organizationId }))) return;
    // Read before the claim: a failed read stamps nothing, so the next refusal sends it.
    const autoTopUpOn = (await this.options.autoTopUpOn?.({ organizationId })) ?? false;
    const claimed = await purchases.markDepletionNoticeSent({
      organizationId,
      id: newest.id,
      at: now(),
    });
    if (!claimed) return;
    const { organizationName, recipients } = await this.#recipientsOf({ organizationId });
    const actionUrl = creditPageUrlOf({
      publicBaseUrl: this.options.publicBaseUrl,
      returnTo: "billing",
    });
    const email = { organizationName, actionUrl, ...(autoTopUpOn ? { autoTopUpOn } : {}) };
    for (const to of recipients) {
      try {
        await this.options.emails.send({ to, email });
      } catch (error) {
        logger.error({ error, organizationId }, "credits ran out email refused for one recipient");
      }
    }
  }

  /** Admins and Billing members with an address, each once. */
  async #recipientsOf({ organizationId }: { organizationId: string }) {
    const { organizations, billingMembers } = this.options;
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
    return {
      organizationName: organization?.name ?? "Your organization",
      recipients: [...new Set([...admins, ...billing.map((member) => member.email)])],
    };
  }
}
