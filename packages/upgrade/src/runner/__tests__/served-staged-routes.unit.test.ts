/** @see specs/private-dataplane/clickhouse-live-switch.feature */
import pg from "pg";
import { describe, expect, it, vi } from "vitest";

import { clickhouseTargets, isHeldEarly } from "../image-upgrade.ts";
import { withServedStagedRoutes } from "../served-staged-routes.ts";

const STAGED = {
  CLICKHOUSE_URL: "http://shared:8123/langwatch",
  CLICKHOUSE_STAGED_URL__acme__org_1: "https://app:pw@managed:443/langwatch",
  CLICKHOUSE_ADMIN_URL__acme__org_1: "https://admin:pw@managed:443/langwatch",
  CLICKHOUSE_SERVER_KIND__acme__org_1: "managed",
};

/** Postgres with the labels recorded for organizations. */
const recorded = (...rows: { id: string; label: string }[]) => ({
  query: vi.fn().mockResolvedValue({ rows }),
});

/** Postgres refusing the read with a server error code. */
const failing = (code: string) => ({
  query: vi
    .fn()
    .mockRejectedValue(Object.assign(new pg.DatabaseError("refused", 1, "error"), { code })),
});

const targetsOf = (environment: Readonly<Record<string, string | undefined>>) =>
  clickhouseTargets({ environment }).targets.map((target) => [
    target.name,
    target.url,
    isHeldEarly(target),
  ]);

const shared = ["shared", "http://shared:8123/langwatch", false];

describe("withServedStagedRoutes()", () => {
  /** @scenario "A failed migration on a staged server in use stops the deploy" */
  it("migrates the staged server its organization is recorded under as a live one", async () => {
    const postgres = recorded({ id: "org_1", label: "acme" });
    const environment = await withServedStagedRoutes({ environment: STAGED, postgres });

    // Not held early: the upgrade waits for it and fails on it.
    expect(targetsOf(environment)).toEqual([
      shared,
      ["private:org_1", STAGED.CLICKHOUSE_ADMIN_URL__acme__org_1, false],
    ]);
    expect(environment).not.toHaveProperty("CLICKHOUSE_STAGED_URL__acme__org_1");
  });

  it.each([
    { recordedLabel: "nothing", rows: [] },
    { recordedLabel: "another label", rows: [{ id: "org_1", label: "other" }] },
  ])("leaves a staged server alone with $recordedLabel recorded", async ({ rows }) => {
    const environment = await withServedStagedRoutes({
      environment: STAGED,
      postgres: recorded(...rows),
    });

    expect(targetsOf(environment)).toEqual([shared]);
  });

  it("asks Postgres nothing without a staged route, or where a live one serves already", async () => {
    const postgres = recorded();
    const live = { ...STAGED, CLICKHOUSE_URL__acme__org_1: "https://app:pw@managed:443/langwatch" };
    const none = { CLICKHOUSE_URL: STAGED.CLICKHOUSE_URL };

    expect(await withServedStagedRoutes({ environment: live, postgres })).toBe(live);
    expect(await withServedStagedRoutes({ environment: none, postgres })).toBe(none);
    expect(postgres.query).not.toHaveBeenCalled();
  });

  it("goes on with a Postgres that has no organization yet, and fails on any other error", async () => {
    const onFirstInstall = await withServedStagedRoutes({
      environment: STAGED,
      postgres: failing("42P01"),
    });

    expect(targetsOf(onFirstInstall)).toEqual([shared]);
    await expect(
      withServedStagedRoutes({ environment: STAGED, postgres: failing("57014") }),
    ).rejects.toMatchObject({ code: "57014" });
  });
});
