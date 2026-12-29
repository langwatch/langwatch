/**
 * Which processes read the record of moving organizations.
 * Spec: specs/private-dataplane/clickhouse-placement-moves.feature
 */
import { describe, expect, it } from "vitest";

import { canFollowMoves } from "../clickhouse-member.ts";

const routeOf = (organizationId: string) => ({
  organizationId,
  label: "free1",
  url: "https://u:p@managed.invalid:8443/langwatch",
});
const url = "https://u:p@shared.invalid:8443/langwatch";

describe("given the ClickHouse routes a process starts with", () => {
  /** @scenario "A process whose only movable route is a placement reads the record of moves" */
  it.each([
    ["the route of a placement alone", { privateRoutes: [routeOf("placement_free1")] }, true],
    ["a staged route alone", { stagedRoutes: [routeOf("org_1")] }, true],
    [
      "a placement beside a customer's own server",
      { privateRoutes: [routeOf("org_1"), routeOf("placement_free1")] },
      true,
    ],
    ["a customer's own server alone", { privateRoutes: [routeOf("org_1")] }, false],
    ["the shared server alone", {}, false],
  ])("with %s it can follow a move, or not", (_routes, config, expected) => {
    expect(canFollowMoves({ url, ...config })).toBe(expected);
  });
});
