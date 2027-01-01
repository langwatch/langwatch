import { ORGANIZATION_ID_PAGE_LIMIT } from "@langwatch/organization-contract";
import { STAFF_ACCESS_FUNCTIONS } from "@langwatch/staff-access-contract";
import { Temporal } from "@langwatch/time";
import { describe, expect, it } from "vitest";

import { functionFitsScopes, pageOf, rangeOf, scanPageOf } from "../staff-access-function.rules.ts";

const at = Temporal.Instant.from("2026-11-02T10:00:00Z");

describe("functionFitsScopes", () => {
  it("lets ops:read reach lookups and an org scope reach org functions, never across", () => {
    expect(functionFitsScopes({ name: "orgs.find", scopes: ["ops:read"] })).toBe(true);
    expect(functionFitsScopes({ name: "orgs.find", scopes: ["org:metadata"] })).toBe(false);
    expect(functionFitsScopes({ name: "org.snapshot", scopes: ["org:metadata"] })).toBe(true);
    expect(functionFitsScopes({ name: "org.snapshot", scopes: ["ops:read"] })).toBe(false);
  });

  it("never lets a copy side reach an org function", () => {
    expect(functionFitsScopes({ name: "org.api_keys", scopes: ["copy:source"] })).toBe(false);
    expect(functionFitsScopes({ name: "org.api_keys", scopes: ["copy:target"] })).toBe(false);
    expect(functionFitsScopes({ name: "org.api_keys", scopes: ["org:metadata"] })).toBe(true);
  });

  /** @scenario "A lease request names only the functions a lease reaches" */
  it("lets a lease reach the sign-up reads and nothing else", () => {
    for (const name of ["signups.recent", "signup.banned_domains", "users.find"] as const) {
      expect(functionFitsScopes({ name, scopes: ["ops:lease"] }), name).toBe(true);
    }
    expect(functionFitsScopes({ name: "signups.recent", scopes: ["ops:read"] })).toBe(true);
    for (const name of ["org.snapshot", "billing.subscriptions", "orgs.find"] as const) {
      expect(functionFitsScopes({ name, scopes: ["ops:lease"] }), name).toBe(false);
    }
  });

  /** @scenario "A write function is reached only by an org:support approval" */
  it("lets only org:support reach a write function", () => {
    for (const name of [
      "digest.send_test",
      "privacy.set_pii_model_scope",
      "privacy.set_pii_model_kept_free",
      "privacy.set_pii_check_terms",
      "instant_eval.set_monthly_maximum",
    ] as const) {
      expect(functionFitsScopes({ name, scopes: ["org:support"] }), name).toBe(true);
      for (const scopes of [
        ["org:metadata"],
        ["org:content"],
        ["ops:read"],
        ["ops:lease"],
      ] as const) {
        expect(functionFitsScopes({ name, scopes: [...scopes] }), `${name} ${scopes[0]}`).toBe(
          false,
        );
      }
    }
  });
});

describe("rangeOf", () => {
  it("defaults the end to now and accepts 31 days", () => {
    const range = rangeOf({ since: "2026-10-02T10:00:00Z", at });
    expect(range.until.toString()).toBe(at.toString());
  });

  it("refuses 32 days and a range that ends before it starts", () => {
    const code = (run: () => unknown) => {
      try {
        run();
        return undefined;
      } catch (error) {
        return (error as { code?: string }).code;
      }
    };
    expect(code(() => rangeOf({ since: "2026-10-01T09:00:00Z", at }))).toBe(
      "staff_function_bad_input",
    );
    expect(
      code(() => rangeOf({ since: "2026-11-02T10:00:00Z", until: "2026-11-01T10:00:00Z", at })),
    ).toBe("staff_function_bad_input");
  });
});

describe("pageOf", () => {
  const rows = ["c", "a", "b"].map((id) => ({ id }));

  it("pages in key order with a cursor that reads on and never repeats a row", () => {
    const first = pageOf({ rows, keyOf: (row) => row.id, limit: 2, name: "fn" });
    expect(first).toMatchObject({ total: 3, truncated: true, items: [{ id: "a" }, { id: "b" }] });

    const rest = pageOf({
      rows: [...rows, { id: "0" }],
      keyOf: (row) => row.id,
      limit: 2,
      cursor: first.nextCursor ?? "",
      name: "fn",
    });
    expect(rest).toMatchObject({ truncated: false, nextCursor: null, items: [{ id: "c" }] });
  });

  it("refuses a cursor another function handed out", () => {
    const first = pageOf({ rows, keyOf: (row) => row.id, limit: 1, name: "fn" });
    expect(() =>
      pageOf({ rows, keyOf: (row) => row.id, cursor: first.nextCursor ?? "", name: "other" }),
    ).toThrow(expect.objectContaining({ code: "staff_function_bad_cursor" }));
  });
});

describe("scanPageOf", () => {
  const listed = (ids: string[]) => async () => ({ ids, next: null });

  it("answers a finished scan on an install with no organization", async () => {
    const page = await scanPageOf({
      listIds: listed([]),
      check: async () => "row",
      name: "orgs.seat_overage",
    });

    expect(page).toEqual({ items: [], total: 0, truncated: false, nextCursor: null });
  });

  it("hands out no cursor when the page fills on the last organization there is", async () => {
    const page = await scanPageOf({
      listIds: listed(["a", "b"]),
      check: async (id) => (id === "b" ? id : null),
      limit: 1,
      name: "orgs.seat_overage",
    });

    expect(page).toEqual({ items: ["b"], total: 1, truncated: false, nextCursor: null });
  });

  it("reads on from a full page's last row, so a match later in its batch is not skipped", async () => {
    const read = (cursor?: string) =>
      scanPageOf({
        listIds: async ({ after }) => ({
          ids: ["a", "b", "c"].filter((id) => after === undefined || id > after),
          next: null,
        }),
        check: async (id) => (id === "c" ? null : id),
        limit: 1,
        name: "orgs.seat_overage",
        ...(cursor === undefined ? {} : { cursor }),
      });

    const first = await read();
    const second = await read(first.nextCursor ?? undefined);

    expect(first).toMatchObject({ items: ["a"], truncated: true });
    expect(second).toMatchObject({ items: ["b"], truncated: true });
  });
});

describe("scanPageOf with a crafted cursor", () => {
  it("refuses a key the store cannot compare as a bad cursor", async () => {
    const cursor = Buffer.from(
      JSON.stringify({ f: "orgs.seat_overage:scan", k: "org\u0000" }),
    ).toString("base64url");

    await expect(
      scanPageOf({
        listIds: async () => ({ ids: [], next: null }),
        check: async () => null,
        cursor,
        name: "orgs.seat_overage",
      }),
    ).rejects.toMatchObject({ code: "staff_function_bad_cursor" });
  });
});

describe("the fleet scan's description", () => {
  it.each(["orgs.seat_overage", "scenarios.runs_by_org"] as const)(
    "names the number of organizations one call of %s checks",
    (name) => {
      expect(STAFF_ACCESS_FUNCTIONS[name].answers).toContain(
        `up to ${ORGANIZATION_ID_PAGE_LIMIT} organizations`,
      );
    },
  );
});
