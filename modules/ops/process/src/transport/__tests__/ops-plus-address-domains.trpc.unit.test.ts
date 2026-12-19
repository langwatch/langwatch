/**
 * Both Ops plus-address procedures are declared behind `ops:manage` on the platform, hidden from
 * anyone without it. Spec: modules/ops/specs/plus-address-domain-signing.feature
 */
import type { TrpcProcedureFactory } from "@langwatch/api/trpc";
import { opsPlusAddressDomainsTrpc } from "@langwatch/ops-contract";
import { expect, it } from "vitest";

import { opsPlusAddressDomainsTrpcTransport } from "../ops-plus-address-domains.trpc.ts";

type Access = Parameters<TrpcProcedureFactory<object>["procedure"]>[0]["access"];

/** Records the access each declared procedure asked for, by name, building nothing. */
function accessDeclared(): Record<string, Access> {
  const declared: Record<string, Access> = {};
  const runtime: TrpcProcedureFactory<object> = {
    procedure: ({ procedure, access }) => {
      declared[procedure] = access;
      return {};
    },
    router: (record) => record,
  };
  opsPlusAddressDomainsTrpcTransport.router(runtime, () => {
    throw new Error("This test mounts but never handles a request");
  });
  return declared;
}

/** @scenario "The signing procedures declare their platform permission" */
it("declares options and decide behind ops:manage on the platform, hidden when refused", () => {
  const declared = accessDeclared();

  expect(Object.keys(opsPlusAddressDomainsTrpc.members).toSorted()).toEqual(["decide", "options"]);
  expect(Object.values(declared)).toHaveLength(2);
  for (const access of Object.values(declared)) {
    expect(access).toEqual({
      kind: "permission-platform",
      permission: "ops:manage",
      refusal: "hidden",
    });
  }
});
