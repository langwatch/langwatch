/**
 * Every Ops suspension procedure is declared behind `ops:manage` on the platform, hidden from
 * anyone without it. Spec: modules/account-suspension/specs/account-suspension.feature
 */
import { accountSuspensionTrpc } from "@langwatch/account-suspension-contract";
import type { TrpcProcedureFactory } from "@langwatch/api/trpc";
import { expect, it } from "vitest";

import { accountSuspensionTrpcTransport } from "../account-suspension.trpc.ts";

type Access = Parameters<TrpcProcedureFactory<object>["procedure"]>[0]["access"];

/** Records the access each declared procedure asked for, building nothing. */
function accessDeclared(): Access[] {
  const declared: Access[] = [];
  const runtime: TrpcProcedureFactory<object> = {
    procedure: ({ access }) => {
      declared.push(access);
      return {};
    },
    router: (record) => record,
  };
  accountSuspensionTrpcTransport.router(runtime, () => {
    throw new Error("This test mounts but never handles a request");
  });
  return declared;
}

/** @scenario "Every Ops suspension procedure asks the platform-operator permission" */
it("declares every procedure behind ops:manage on the platform, hidden when refused", () => {
  const declared = accessDeclared();

  expect(declared).toHaveLength(Object.keys(accountSuspensionTrpc.members).length);
  for (const access of declared) {
    expect(access).toEqual({
      kind: "permission-platform",
      permission: "ops:manage",
      refusal: "hidden",
    });
  }
});
