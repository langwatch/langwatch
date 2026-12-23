/**
 * @vitest-environment node
 * @see specs/auth/sign-up-screening.feature
 * Founding an organization spends nothing, so an account under sign-up review may do it; what
 * spends inside it carries its own mark on its own door (ADR-223 decision 3).
 */
import type { TrpcProcedureFactory, TrpcProcedureRequest } from "@langwatch/api/trpc";
import { describe, expect, it } from "vitest";

import { organizationTrpcTransport } from "../organization.trpc.ts";

type RouterRead = (capture: TrpcProcedureFactory<object>, refuse: () => never) => unknown;

/** Each procedure's declared request, by member name, read without running one. */
function declared(read: RouterRead): ReadonlyMap<string, TrpcProcedureRequest<object>> {
  const requests = new Map<string, TrpcProcedureRequest<object>>();
  const capture: TrpcProcedureFactory<object> = {
    procedure: (request) =>
      requests.set(request.procedure.slice(request.procedure.lastIndexOf(".") + 1), request),
    router: (record) => record,
  };
  read(capture, () => {
    throw new Error("no procedure runs while its declaration is read");
  });
  return requests;
}

describe("organization review hold marks", () => {
  /** @scenario "Creating an organization or a project spends nothing, so an account under review may do both" */
  it("leaves the organization create unmarked, so the door asks nothing about review", () => {
    const create = declared((capture, refuse) =>
      organizationTrpcTransport.router(capture, refuse),
    ).get("createAndAssign");

    expect(create).toBeDefined();
    expect({
      spends: create?.spends,
      mintsCredential: create?.mintsCredential,
      sendsToUrl: create?.sendsToUrl,
    }).toEqual({ spends: undefined, mintsCredential: undefined, sendsToUrl: undefined });
  });
});
