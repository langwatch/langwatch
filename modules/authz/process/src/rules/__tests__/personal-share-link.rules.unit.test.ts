/** @see specs/ai-gateway/governance/personal-project-privacy.feature */
import type { PersonalProject, ResourceGrant } from "@langwatch/authz-contract";
import { describe, expect, it } from "vitest";

import { honouredShareLinks } from "../personal-share-link.rules.ts";

const linkBy = (createdByUserId?: string): ResourceGrant => ({
  kind: "trace",
  id: "trace-1",
  projectId: "project-olive",
  permission: "traces:view",
  audience: { kind: "anyone" },
  ...(createdByUserId ? { createdByUserId } : {}),
});
const LINKS = [linkBy("olive"), linkBy("adam"), linkBy()];
const closed: PersonalProject = {
  ownerUserId: "olive",
  isSealed: false,
  isOpen: false,
};
const honoured = (personalProject: PersonalProject | null) =>
  honouredShareLinks({ resourceGrants: LINKS, personalProject });

describe("which public links open something", () => {
  it("are all of them in a shared project, and with overseer access on", () => {
    expect(honoured(null)).toEqual(LINKS);
    expect(honoured({ ...closed, isOpen: true })).toEqual(LINKS);
  });

  /** @scenario "PP06e Once closed, a public link opens only when the owner made it" */
  it("are the owner's own with overseer access off, and when sealed", () => {
    for (const state of [closed, { ...closed, isSealed: true }]) {
      expect(honoured(state)).toEqual([linkBy("olive")]);
    }
  });

  /** @scenario "PP06e Once closed, a public link opens only when the owner made it" */
  it("are none, with overseer access off, where no owner is clear", () => {
    expect(honoured({ ...closed, ownerUserId: null })).toEqual([]);
  });

  it("are none where there is no link", () => {
    expect(honouredShareLinks({ resourceGrants: [], personalProject: closed })).toEqual([]);
  });
});
