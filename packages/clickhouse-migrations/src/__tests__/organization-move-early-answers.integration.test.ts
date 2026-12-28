/** @vitest-environment node */

/**
 * What a move does about inserts that the server answers before it stores their rows.
 * Spec: specs/private-dataplane/clickhouse-live-switch.feature
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { MoveStep } from "../organization-move.ts";
import {
  A_TABLE_OF_EACH_KIND,
  HAS_CLICKHOUSE,
  MoveHarness,
} from "./support/organization-move.harness.ts";

describe.skipIf(!HAS_CLICKHOUSE)("given inserts that are answered early", () => {
  let harness: MoveHarness;

  beforeEach(async () => {
    harness = await MoveHarness.open({ tables: A_TABLE_OF_EACH_KIND });
    await harness.add({ into: harness.shared, trace: "t1" });
  }, 180_000);

  afterEach(() => harness.close(), 60_000);

  /** An insert that the server answers before it stores the row. */
  const answeredEarly = ({ into, tenant }: { into: string; tenant: string }) =>
    harness.shared.insert({
      table: into,
      values: [{ TenantId: tenant, TraceId: "early", OccurredAt: 1_700_000_000_000 }],
      format: "JSONEachRow",
      clickhouse_settings: { async_insert: 1, wait_for_async_insert: 0 },
    });

  /** @scenario "A move is refused while inserts are answered before their rows are stored" */
  it("holds no writes while an insert through the move does not wait for its rows", async () => {
    const steps: MoveStep[] = [];
    const driver = await harness.driver({
      direction: "out",
      afterStep: async (step) => {
        steps.push(step);
        if (step !== "prepared") return;
        const [database] = await harness.moveDatabases();
        await answeredEarly({ into: `${database}.trace_summaries`, tenant: "project_a" });
      },
    });

    await expect(driver.run()).rejects.toThrow(
      /trace_summaries are answered before they are stored/,
    );
    expect(steps).toEqual(["copied", "prepared"]);
    expect(await harness.ledger.read()).toMatchObject({
      phase: "open",
      writeDatabase: null,
      writeRole: null,
      recordedLabel: null,
    });
    expect(await harness.moveDatabases()).toEqual([]);
  }, 180_000);

  /** @scenario "An early answer to another organization's insert does not stop a move" */
  it("moves while another organization's insert does not wait for its rows", async () => {
    await answeredEarly({ into: "trace_summaries", tenant: "project_globex" });
    const driver = await harness.driver({ direction: "out" });

    expect(await driver.run()).toMatchObject({ late: [] });
  }, 180_000);
});
