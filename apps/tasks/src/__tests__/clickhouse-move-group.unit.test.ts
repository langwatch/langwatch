/**
 * The flags of the task that moves groups to a placement.
 * Spec: specs/private-dataplane/clickhouse-placement-moves.feature
 */
import { describe, expect, it } from "vitest";

import { parseMoveGroupArguments } from "../clickhouse-move-group.arguments.ts";

const parse = (...given: string[]) =>
  parseMoveGroupArguments(["--placement", "placement_free1", ...given]);

describe("given the flags of an operator", () => {
  /** @scenario "The group task runs only what its flags say" */
  it("plans one group out of the shared server unless told otherwise", () => {
    expect(parse()).toMatchObject({
      placementId: "placement_free1",
      direction: "out",
      action: "plan",
      organizationIds: [],
      groupSize: 200,
      groups: 1,
      mostFailures: 5,
    });
    expect(parse("--dry-run=false", "--to=shared", "--orgs=org_1, org_2,org_1")).toMatchObject({
      direction: "back",
      action: "run",
      organizationIds: ["org_1", "org_2"],
    });
    expect(parse("--undo").action).toBe("undo");
    expect(parse("--prepare").action).toBe("prepare");
    expect(parse("--check").action).toBe("check");
  });

  /** @scenario "The group task runs only what its flags say" */
  it.each([
    ["no placement", () => parseMoveGroupArguments([]), /^Usage/],
    ["another server", () => parse("--to=elsewhere"), /^Usage/],
    ["too large a group", () => parse("--group-size=501"), /500 organizations or fewer/],
    ["no size", () => parse("--group-size=0"), /--group-size takes 1 or more/],
    ["an empty list", () => parse("--orgs=,"), /--orgs names no organization/],
    ["an undo that is dry", () => parse("--undo", "--dry-run=true"), /--undo has no dry run/],
    ["a preparation that is dry", () => parse("--prepare", "--dry-run=true"), /no dry run/],
    ["a check that is dry", () => parse("--check", "--dry-run=true"), /--check has no dry run/],
    ["a check of one way", () => parse("--check", "--to=shared"), /--check knows which way/],
    ["two runs in one", () => parse("--prepare", "--undo"), /are two runs/],
    ["an unknown answer", () => parse("--dry-run=no"), /--dry-run takes true or false/],
  ])("refuses %s", (_case, read, reason) => {
    expect(read).toThrow(reason);
  });
});
