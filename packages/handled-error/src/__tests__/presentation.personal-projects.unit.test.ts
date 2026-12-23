/**
 * What a refusal about looking inside personal projects tells a person to do.
 * Spec: specs/ai-gateway/governance/personal-project-privacy.feature
 */
import { describe, expect, it } from "vitest";

import { explainHandledError, supplementalTips } from "../presentation.ts";
import type { HandledErrorShape } from "../read-handled-error.ts";
import { remediationFor } from "../remediation.ts";

const RIGHT = "personalProjects:view";

function refusal(code: string, meta: Record<string, unknown>): HandledErrorShape {
  return {
    code,
    meta,
    httpStatus: 403,
    fault: "customer",
    retryable: false,
    tips: remediationFor(code).tips ?? [],
    docsUrl: undefined,
    traceId: undefined,
    reasons: [],
  };
}

describe("given a role refused because overseer access is off", () => {
  describe.each(["role_exceeds_caller_permissions", "grant_exceeds_caller_permissions"])(
    "when %s names nothing else",
    (code) => {
      /** @scenario PP28i Someone refused the right is told what to do */
      it("says an admin can request overseer access in Settings, and names no permission", () => {
        const { title, description } = explainHandledError(
          refusal(code, { missingPermissions: [RIGHT] }),
        );

        expect(description).toContain("overseer access");
        expect(description).toContain("request");
        expect(description).toContain("in Settings");
        expect(`${title} ${description}`).not.toContain(RIGHT);
        expect(title).not.toContain("more access than you have");
      });
    },
  );

  describe.each(["role_exceeds_caller_permissions", "grant_exceeds_caller_permissions"])(
    "when %s names another permission too",
    (code) => {
      /** @scenario PP28i Someone refused the right is told what to do */
      it("names the one they lack, and says the rest in words", () => {
        const { title, description } = explainHandledError(
          refusal(code, { missingPermissions: ["traces:view", RIGHT] }),
        );

        expect(title).toContain("more access than you have");
        expect(description).toContain("traces:view");
        expect(description).toContain("overseer access");
        expect(description).toContain("request");
        expect(description).toContain("in Settings");
        expect(description).not.toContain(RIGHT);
      });
    },
  );
});

describe("given someone refused inside another person's personal project", () => {
  /** @scenario PP24d An admin refused inside a personal project is told what they can do */
  it.each(["project_permission_denied", "permission_denied"])(
    "says it is private and that an admin can request overseer access, for %s",
    (code) => {
      const { description } = explainHandledError(
        refusal(code, { denialReason: "personal-project-private", permission: "traces:view" }),
      );

      expect(description).toContain("private");
      expect(description).toContain("request overseer access in Settings");
      expect(description).not.toContain("traces:view");
    },
  );
});

describe("given a role that is in use", () => {
  const explain = (meta: Record<string, unknown>) => {
    const error = refusal("custom_role_in_use", meta);
    const { description } = explainHandledError(error);
    return { description, tips: supplementalTips({ tips: error.tips, description }) };
  };

  /** @scenario PP28i Someone refused the right is told what to do */
  it.each([
    [{ userCount: 0, bindingCount: 1 }, "It has 1 role assignment."],
    [{ userCount: 2, bindingCount: 3, attempted: "edit" }, "It has 3 role assignments."],
    [{}, "Somebody still has it."],
  ])("says how many hold it for %o, with no tip meant for API callers", (meta, count) => {
    const { description, tips } = explain(meta);

    expect(description.startsWith(count)).toBe(true);
    expect(description).toContain("Take it away from everyone");
    expect(tips).toEqual([]);
  });
});
