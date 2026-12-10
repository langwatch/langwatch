// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
import {
  type DigestMemberTest,
  type DigestMemberTests,
  type DigestMemberTestsInput,
  DigestMemberNotFoundError,
  DigestMemberTestsRateLimitedError,
  DigestPublicBaseUrlMissingError,
  type DigestTestTemplate,
} from "@langwatch/enterprise-digest-contract";
import { createLogger } from "@langwatch/observability";
import type { OrganizationApi } from "@langwatch/organization-contract";
import type { UserApi } from "@langwatch/user-contract";

import type { DigestCallCounterRepository } from "../repositories/digest-call-counter.repository.ts";
import { classifyDigestTestRefusal } from "../rules/digest-test.rules.ts";
import type { DigestSendService } from "./digest-send.service.ts";

const logger = createLogger("langwatch:digest");

/** A staff session's cap: five calls in a fixed hour per organization. */
export const MEMBER_TESTS_WINDOW_SECONDS = 60 * 60;
export const MEMBER_TESTS_LIMIT = 5;

type Deps = Readonly<{
  limits: DigestCallCounterRepository;
  users: Pick<UserApi, "findById" | "findByEmail">;
  organizations: Pick<OrganizationApi, "organizationIdsForMember">;
  sends: Pick<DigestSendService, "sendTest">;
}>;

/**
 * A staff session's tests of one member's week, mailed to that member alone (staff access
 * ADR-202, `digest.send_test`). The member must be an active member of the session's
 * organization; the address is always their own account's, never one the caller typed.
 */
export class DigestMemberTestsService {
  static create(deps: Deps): DigestMemberTestsService {
    return new DigestMemberTestsService(deps);
  }

  private constructor(private readonly deps: Deps) {}

  /** Counts the call before anything is read; a counter that fails fails the call. */
  async send({
    organizationId,
    member,
    templates,
    approverUserId,
  }: DigestMemberTestsInput): Promise<DigestMemberTests> {
    const { allowed } = await this.deps.limits.count({
      key: `digest-member-tests:${organizationId}`,
      windowSeconds: MEMBER_TESTS_WINDOW_SECONDS,
      max: MEMBER_TESTS_LIMIT,
    });
    if (!allowed) throw new DigestMemberTestsRateLimitedError();
    const userId = await this.#memberId({ organizationId, member });
    const tests: DigestMemberTest[] = [];
    for (const template of new Set(templates)) {
      tests.push(await this.#test({ organizationId, userId, template, approverUserId }));
    }
    return { userId, tests };
  }

  /** The member's user id once they are an active member of the organization, else refused. */
  async #memberId({
    organizationId,
    member,
  }: Pick<DigestMemberTestsInput, "organizationId" | "member">): Promise<string> {
    const user =
      "userId" in member
        ? await this.deps.users.findById({ id: member.userId })
        : await this.deps.users.findByEmail({ email: member.email });
    const asked = "userId" in member ? member.userId : "by-email";
    if (!user) throw new DigestMemberNotFoundError(asked);
    const organizationIds = await this.deps.organizations.organizationIdsForMember({
      userId: user.id,
    });
    if (!organizationIds.includes(organizationId)) throw new DigestMemberNotFoundError(user.id);
    return user.id;
  }

  async #test({
    organizationId,
    userId,
    template,
    approverUserId,
  }: {
    organizationId: string;
    userId: string;
    template: DigestTestTemplate;
    approverUserId: string;
  }): Promise<DigestMemberTest> {
    try {
      const templateId = await this.deps.sends.sendTest({
        organizationId,
        userId,
        operatorId: approverUserId,
        template,
        deliverTo: "person",
      });
      return { template, outcome: "sent", templateId };
    } catch (error) {
      const reason = classifyDigestTestRefusal(error);
      if (reason === "nothing_to_send" && template !== "auto") {
        return { template, outcome: "skipped", reason: "no_data_for_template" };
      }
      if (reason) return { template, outcome: "skipped", reason };
      if (error instanceof DigestPublicBaseUrlMissingError) throw error;
      logger.error(
        { error, organizationId, userId, approverUserId, template },
        "the digest could not send a staff member test",
      );
      return { template, outcome: "failed" };
    }
  }
}
