/**
 * Which function a project runs on, and in which network.
 *
 * @see specs/nlp-go/studio-lambda-private-endpoint-network.feature
 */
import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";

import {
  nlpLambdaCandidateNames,
  organizationNameSuffix,
  placeNlpLambda,
  readOrganizationNetworks,
} from "../nlp-lambda-placement.rules.ts";

const SHARED = ["sg-shared"];
const ACME = "org_acme";

function suffixOf(organizationId: string): string {
  return createHash("sha256").update(organizationId).digest("hex").slice(0, 10);
}

function networksNaming(raw: unknown) {
  return readOrganizationNetworks(raw);
}

describe("placeNlpLambda", () => {
  const { networks } = networksNaming({ [ACME]: ["sg-0ac0e001"] });

  it("names the project's other functions and the organization groups each must not keep", () => {
    const two = networksNaming({ [ACME]: ["sg-0ac0e001"], org_rival: ["sg-0bbbe002"] }).networks;
    const plain = "langwatch_nlp-project_a";
    const acme = `${plain}-pe${suffixOf(ACME)}`;
    const rival = `${plain}-pe${suffixOf("org_rival")}`;

    const bound = placeNlpLambda({
      projectId: "project_a",
      scope: { kind: "bound", organizationId: ACME },
      networks: two,
      sharedSecurityGroupIds: SHARED,
    }).placement;
    const unbound = placeNlpLambda({
      projectId: "project_a",
      scope: { kind: "unbound" },
      networks: two,
      sharedSecurityGroupIds: SHARED,
    }).placement;

    const listedUnbound = placeNlpLambda({
      projectId: "project_a",
      scope: { kind: "unbound", organizationId: ACME },
      networks: two,
      sharedSecurityGroupIds: SHARED,
    }).placement;

    expect(bound.siblingFunctionNames).toEqual([plain]);
    expect(bound.foreignSecurityGroupIds).toEqual(["sg-0bbbe002"]);
    expect(listedUnbound.siblingFunctionNames).toEqual([acme]);
    expect(unbound.siblingFunctionNames).toEqual([]);
    expect(unbound.foreignSecurityGroupIds).toEqual(["sg-0ac0e001", "sg-0bbbe002"]);
    expect(rival).not.toBe(acme);
  });

  /** @scenario "A project in an organization with a bound private endpoint runs on its organization's function" */
  it("puts a project of a named organization with a bound endpoint on its organization's function", () => {
    const placed = placeNlpLambda({
      projectId: "project_a",
      scope: { kind: "bound", organizationId: ACME },
      networks,
      sharedSecurityGroupIds: SHARED,
    });

    expect(placed.placement).toMatchObject({
      functionName: `langwatch_nlp-project_a-pe${suffixOf(ACME)}`,
      securityGroupIds: ["sg-shared", "sg-0ac0e001"],
    });
    expect(placed.problem).toBeUndefined();
  });

  /** @scenario "A project without a bound private endpoint keeps the shared function" */
  it("keeps a project of a named organization without a bound endpoint on the shared function", () => {
    const placed = placeNlpLambda({
      projectId: "project_a",
      scope: { kind: "unbound" },
      networks,
      sharedSecurityGroupIds: SHARED,
    });

    expect(placed.placement).toMatchObject({
      functionName: "langwatch_nlp-project_a",
      securityGroupIds: ["sg-shared"],
    });
  });

  /** @scenario "An organization the deployment does not name keeps the shared function" */
  it("keeps a project of an organization the deployment does not name on the shared function", () => {
    const placed = placeNlpLambda({
      projectId: "project_b",
      scope: { kind: "bound", organizationId: "org_other" },
      networks,
      sharedSecurityGroupIds: SHARED,
    });

    expect(placed.placement).toMatchObject({
      functionName: "langwatch_nlp-project_b",
      securityGroupIds: ["sg-shared"],
    });
  });

  /** @scenario "The longest project id still fits Lambda's 64 character limit" */
  it("fits the longest project id in 64 characters", () => {
    const projectId = `project_${"x".repeat(29)}`;
    const placed = placeNlpLambda({
      projectId,
      scope: { kind: "bound", organizationId: ACME },
      networks,
      sharedSecurityGroupIds: SHARED,
    });

    expect(placed.placement.functionName).toBe(`langwatch_nlp-${projectId}-pe${suffixOf(ACME)}`);
    expect(placed.placement.functionName.length).toBeLessThanOrEqual(64);
    expect(placed.placement.securityGroupIds).toEqual(["sg-shared", "sg-0ac0e001"]);
  });

  it("keeps a project whose organization's name would pass 64 characters on the shared function", () => {
    const projectId = `project_${"x".repeat(30)}`;
    const placed = placeNlpLambda({
      projectId,
      scope: { kind: "bound", organizationId: ACME },
      networks,
      sharedSecurityGroupIds: SHARED,
    });

    expect(placed.placement).toMatchObject({
      functionName: `langwatch_nlp-${projectId}`,
      securityGroupIds: ["sg-shared"],
    });
    expect(placed.problem).toBe("function_name_too_long");
  });

  /** @scenario "A network over Lambda's five groups keeps the shared function" */
  it("keeps a project on the shared function when its network would pass Lambda's five groups", () => {
    const wide = networksNaming({
      [ACME]: ["sg-0aaa0001", "sg-0aaa0002", "sg-0aaa0003", "sg-0aaa0004", "sg-0aaa0005"],
    }).networks;
    const placed = placeNlpLambda({
      projectId: "project_a",
      scope: { kind: "bound", organizationId: ACME },
      networks: wide,
      sharedSecurityGroupIds: SHARED,
    });

    expect(placed.placement).toMatchObject({
      functionName: "langwatch_nlp-project_a",
      securityGroupIds: ["sg-shared"],
    });
    expect(placed.problem).toBe("too_many_security_groups");
  });
});

describe("readOrganizationNetworks", () => {
  /** @scenario "A malformed entry is dropped and the rest of the map is kept" */
  it("drops a malformed entry and keeps the others", () => {
    const read = readOrganizationNetworks({
      [ACME]: ["sg-0ac0e001"],
      org_bad: ["not-a-group"],
      org_empty: [],
      org_shape: "sg-0aaa0001",
      "": ["sg-0bbb0001"],
    });

    expect([...read.networks.values()]).toEqual([
      { organizationId: ACME, securityGroupIds: ["sg-0ac0e001"] },
    ]);
    expect(read.problems.map((problem) => problem.organizationId).toSorted()).toEqual([
      "",
      "org_bad",
      "org_empty",
      "org_shape",
    ]);
  });

  /** @scenario "A group id of a length AWS never gives is dropped" */
  it("drops a group id of a length AWS never gives", () => {
    const read = readOrganizationNetworks({
      [ACME]: ["sg-0ac0e001"],
      org_nine: ["sg-123456789"],
      org_long: ["sg-0123456789abcdef0"],
    });

    expect([...read.networks.values()].map((network) => network.organizationId).toSorted()).toEqual(
      [ACME, "org_long"].toSorted(),
    );
    expect(read.problems.map((problem) => problem.organizationId)).toEqual(["org_nine"]);
  });

  it("reads an absent map as no organization networks", () => {
    expect(readOrganizationNetworks(undefined)).toEqual({ networks: new Map(), problems: [] });
  });

  it("reads a map that is not an object as no organization networks, with a problem", () => {
    const read = readOrganizationNetworks(["sg-0ac0e001"]);

    expect(read.networks.size).toBe(0);
    expect(read.problems).toHaveLength(1);
  });

  /** @scenario "Two organizations with the same suffix both get the shared network" */
  it("gives neither of two organizations with the same suffix an extra network", () => {
    const read = readOrganizationNetworks(
      { org_one: ["sg-0aaa0001"], org_two: ["sg-0bbb0001"], [ACME]: ["sg-0ac0e001"] },
      { suffixOf: (organizationId) => (organizationId === ACME ? "acmeacme00" : "same000000") },
    );

    expect([...read.networks.values()].map((network) => network.organizationId)).toEqual([ACME]);
    expect(read.problems.map((problem) => problem.reason)).toEqual([
      "suffix_collision",
      "suffix_collision",
    ]);
  });

  it("places a colliding organization's project on the shared function", () => {
    const read = readOrganizationNetworks(
      { org_one: ["sg-0aaa0001"], org_two: ["sg-0bbb0001"] },
      { suffixOf: () => "same000000" },
    );
    const placed = placeNlpLambda({
      projectId: "project_a",
      scope: { kind: "bound", organizationId: "org_one" },
      networks: read.networks,
      sharedSecurityGroupIds: SHARED,
    });

    expect(placed.placement).toMatchObject({
      functionName: "langwatch_nlp-project_a",
      securityGroupIds: ["sg-shared"],
    });
  });
});

describe("organizationNameSuffix", () => {
  it("is the first 10 hex characters of the organization id's SHA-256", () => {
    expect(organizationNameSuffix(ACME)).toBe(suffixOf(ACME));
    expect(organizationNameSuffix(ACME)).toMatch(/^[0-9a-f]{10}$/);
  });
});

describe("nlpLambdaCandidateNames", () => {
  it("lists the shared function and one function per named organization", () => {
    const { networks } = readOrganizationNetworks({
      [ACME]: ["sg-0ac0e001"],
      org_other: ["sg-0bee0001"],
    });

    expect(nlpLambdaCandidateNames({ projectId: "project_a", networks }).toSorted()).toEqual(
      [
        "langwatch_nlp-project_a",
        `langwatch_nlp-project_a-pe${suffixOf(ACME)}`,
        `langwatch_nlp-project_a-pe${suffixOf("org_other")}`,
      ].toSorted(),
    );
  });
});
