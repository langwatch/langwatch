/**
 * @vitest-environment node
 * @see modules/evaluation/specs/online-evaluation-review.feature
 */
import type { TrpcAccess, TrpcProcedureFactory } from "@langwatch/api/trpc";
import { describe, expect, it } from "vitest";

import { evaluationReviewTrpcTransport } from "../evaluation-review.trpc.ts";

/** What each procedure asks of its caller, by its wire name, read without running one. */
function asked(): ReadonlyMap<string, TrpcAccess> {
  const accesses = new Map<string, TrpcAccess>();
  const capture: TrpcProcedureFactory<object> = {
    procedure: ({ procedure, access }) => accesses.set(procedure, access),
    router: (record) => record,
  };
  evaluationReviewTrpcTransport.router(capture, () => {
    throw new Error("no procedure runs while its declaration is read");
  });

  return accesses;
}

describe("given the procedures that answer or copy a correction", () => {
  /** @scenario Reading a result under review, or making an example, asks to read annotations */
  it.each(["getResult", "addExample", "getCorrections"])(
    "asks for annotations:view on %s",
    (name) => {
      expect(asked().get(`evaluationReviews.${name}`)).toMatchObject({
        permissions: expect.arrayContaining(["annotations:view"]),
      });
    },
  );
});
