/**
 * The write ops function `digest.send_test` (ADR-202, amendment 2026-12-10): test weekly digests
 * mailed to one member of the approved organization, through the digest module's `*Api` (§3).
 * Spec: modules/staff-access/specs/staff-access-functions-digest.feature
 */
import type { DigestApi } from "@langwatch/enterprise-digest-contract";
import type {
  STAFF_ACCESS_DIGEST_FUNCTIONS,
  StaffAccessFunctionInput,
  StaffAccessFunctionOutput,
} from "@langwatch/staff-access-contract";

import type {
  StaffAccessCalledFunctionRuns,
  StaffAccessFunctionCall,
} from "../rules/staff-access-function.rules.ts";

type DigestFunctionDeps = Readonly<{ digest: Pick<DigestApi, "sendMemberTests"> }>;

/** Runs the digest write function; the digest module refuses anyone who is not a member. */
export class StaffAccessDigestFunctionService {
  readonly reads: StaffAccessCalledFunctionRuns<keyof typeof STAFF_ACCESS_DIGEST_FUNCTIONS>;

  private constructor(private readonly deps: DigestFunctionDeps) {
    this.reads = { "digest.send_test": (call) => this.sendTest(call) };
  }

  static create(deps: DigestFunctionDeps): StaffAccessDigestFunctionService {
    return new StaffAccessDigestFunctionService(deps);
  }

  private async sendTest({
    input,
    organizationId,
    call,
  }: {
    input: StaffAccessFunctionInput<"digest.send_test">;
    organizationId: string;
    call: StaffAccessFunctionCall;
  }): Promise<StaffAccessFunctionOutput<"digest.send_test">> {
    const answer = await this.deps.digest.sendMemberTests({
      organizationId,
      member: input.member.includes("@")
        ? { email: input.member.toLowerCase() }
        : { userId: input.member },
      templates: input.templates ?? ["auto"],
      approverUserId: call.approverUserId,
    });
    const tests = answer.tests.map((test) => ({
      template: test.template,
      outcome: test.outcome,
      templateId: test.outcome === "sent" ? test.templateId : null,
      reason: test.outcome === "skipped" ? test.reason : null,
    }));
    // At most three tests, one per template: the whole list is one page.
    return {
      userId: answer.userId,
      tests: { items: tests, total: tests.length, truncated: false, nextCursor: null },
    };
  }
}
