/**
 * @vitest-environment node
 * The Ops page's procedures ask their platform permission at the door and keep the generic audit.
 * @see ../../../../specs/banned-email-domains.feature
 */
import type { TrpcProcedureFactory } from "@langwatch/api/trpc";
import { describe, expect, it } from "vitest";

import { bannedEmailDomainsTrpcTransport } from "../banned-email-domains.trpc.ts";

type Declared = { access: unknown; auditExempt: unknown };

function declarationsOf(): Record<string, Declared> {
  const declared: Record<string, Declared> = {};
  const runtime: TrpcProcedureFactory<object> = {
    procedure: ({ procedure, access, auditExempt }) => {
      declared[procedure.slice(procedure.indexOf(".") + 1)] = { access, auditExempt };
      return {};
    },
    router: (record) => record,
  };
  bannedEmailDomainsTrpcTransport.router(runtime, () => {
    throw new Error("the wire table never resolves an application");
  });
  return declared;
}

describe("the banned email domain procedures", () => {
  /** @scenario "The banned domain procedures declare their platform permission" */
  it("ask ops:view to list and ops:manage to ban or unban, at the platform, audited", () => {
    const declared = declarationsOf();

    expect(Object.keys(declared).toSorted()).toEqual(["ban", "find", "unban"]);
    expect(JSON.stringify(declared.find?.access)).toContain('"ops:view"');
    for (const name of ["ban", "unban"]) {
      const access = JSON.stringify(declared[name]?.access);
      expect(access).toContain('"ops:manage"');
      expect(access).toContain('"permission-platform"');
      expect(declared[name]?.auditExempt).toBeUndefined();
    }
    expect(JSON.stringify(declared.find?.access)).toContain('"permission-platform"');
  });
});
