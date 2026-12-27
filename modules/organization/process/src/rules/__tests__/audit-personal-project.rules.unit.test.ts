/** Spec: specs/ai-gateway/governance/personal-project-privacy.feature */
import { describe, expect, it } from "vitest";

import {
  auditLookProjects,
  extractAuditRightReceiverId,
  pickAuditTargetName,
} from "../audit-personal-project.rules.ts";

const NAMES = new Map([["p-olive", "Olive"]]);
const findName = (id: string) => NAMES.get(id);
const look = {
  action: "personal_project.view",
  projectId: null,
  metadata: { because: "admin", projectIds: ["p-olive", "p-gone"] },
};

describe("given a look over several personal projects", () => {
  /** @scenario PP30c The audit log names whose right it was, and every project of a look */
  it("answers each project's id and name, and nothing else the row holds", () => {
    expect(auditLookProjects({ row: look, findName })).toEqual({
      projects: [
        { id: "p-olive", name: "Olive" },
        { id: "p-gone", name: null },
      ],
    });
  });

  it("adds no field to any other row, nor to a look at the one project it names", () => {
    expect(auditLookProjects({ row: { ...look, action: "project.create" }, findName })).toEqual({});
    expect(auditLookProjects({ row: { ...look, projectId: "p-olive" }, findName })).toEqual({});
    expect(auditLookProjects({ row: { ...look, metadata: null }, findName })).toEqual({});
  });
});

describe("given a right given or taken away", () => {
  /** @scenario PP30c The audit log names whose right it was, and every project of a look */
  it("resolves its receiver, and no other row's target", () => {
    const row = { action: "personal_project.right_given", targetId: "vera" };
    expect(extractAuditRightReceiverId(row)).toBe("vera");
    expect(extractAuditRightReceiverId({ ...row, action: "personal_project.right_taken" })).toBe(
      "vera",
    );
    expect(extractAuditRightReceiverId({ ...row, action: "admin/impersonate" })).toBeNull();
  });

  /** @scenario PP30c The audit log names whose right it was, and every project of a look */
  it("names them by name, then email, then not at all", () => {
    const metadata = { roleName: "Overseer" };
    const vera = { name: "Vera", email: "vera@acme.test" };
    expect(pickAuditTargetName({ metadata, receiver: vera })).toBe("Vera");
    expect(pickAuditTargetName({ metadata, receiver: { ...vera, name: null } })).toBe(
      "vera@acme.test",
    );
    expect(pickAuditTargetName({ metadata, receiver: undefined })).toBeNull();
  });
});
