/** Spec: specs/ai-gateway/governance/personal-project-privacy.feature */
import { describe, expect, it } from "vitest";

import { auditProjects, auditProjectsText } from "../audit-log-projects.ts";
import {
  auditEntryPhrase,
  auditTargetLine,
  auditTargetName,
  groupAuditRuns,
} from "../audit-log-rows.ts";

/** The page lists Olive's project alone; for any other it answers the id, as the screen does. */
const projectLabel = (id: string) => (id === "p-olive" ? "Olive's workspace" : id);
const covered = [
  { id: "p-olive", name: "Olive" },
  { id: "p-archived", name: "Old notes" },
  { id: "p-gone", name: null },
];

describe("given a look over several personal projects", () => {
  /** @scenario PP30c The audit log names whose right it was, and every project of a look */
  it("counts them in the row and names each, the page's own name first", () => {
    const projects = auditProjects({ log: { projectId: null, projects: covered }, projectLabel });

    expect(auditProjectsText(projects)).toBe("3 projects");
    expect(projects.map(({ name }) => name)).toEqual([
      "Olive's workspace",
      "Old notes",
      "A project no longer here",
    ]);
  });

  /** @scenario PP30c The audit log names whose right it was, and every project of a look */
  it("is worded for one project or for several", () => {
    const look = { action: "personal_project.view", targetKind: null };
    expect(auditEntryPhrase({ ...look, projectCount: 1 })).toBe("Looked inside a personal project");
    expect(auditEntryPhrase({ ...look, projectCount: 3 })).toBe("Looked inside personal projects");
  });

  it("stays apart from the look before it at other projects", () => {
    const look = (id: string, projects: typeof covered) => ({
      id,
      userId: "ada",
      actorUserId: null,
      action: "personal_project.view",
      targetKind: null,
      targetId: null,
      targetName: null,
      projectId: null,
      projects,
      error: null,
      source: "platform" as const,
    });

    const runs = groupAuditRuns([look("a", covered), look("b", covered.slice(0, 2))]);

    expect(runs).toHaveLength(2);
  });
});

describe("given a row about one project, or none", () => {
  it("reads as that project's name, or as nothing", () => {
    const one = auditProjects({ log: { projectId: "p-olive" }, projectLabel });
    expect(auditProjectsText(one)).toBe("Olive's workspace");
    expect(auditProjectsText(auditProjects({ log: { projectId: null }, projectLabel }))).toBeNull();
  });
});

describe("given a right whose receiver has no name any more", () => {
  /** @scenario PP30c The audit log names whose right it was, and every project of a look */
  it.each(["personal_project.right_given", "personal_project.right_taken"])(
    "says so under %s, never the raw id",
    (action) => {
      const row = { action, targetKind: "user", targetId: "u-gone", targetName: null };
      expect(auditTargetLine({ ...row, projectName: null })).toEqual({
        kind: "words",
        text: "Someone no longer here",
      });
    },
  );

  it("leaves every other row's unnamed target to its id", () => {
    expect(auditTargetName({ action: "authz.grants.attach", targetName: null })).toBeNull();
  });
});
