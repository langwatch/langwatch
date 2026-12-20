/**
 * @vitest-environment node
 * @see modules/evaluation/specs/evaluator-error-taxonomy.feature
 */
import { createClient, type ClickHouseClient } from "@clickhouse/client";
import {
  evaluatorErrorTextOf,
  evaluatorFailureCauseSchema,
  evaluatorFailureHintOf,
} from "@langwatch/evaluation-contract";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { evaluatorErrorCodeOf, evaluatorErrorCodeSql } from "../evaluator-error-code.rules.ts";

const clickHouseUrl =
  process.env.LANGWATCH_TEST_CLICKHOUSE_URL ??
  process.env.TEST_CLICKHOUSE_URL ??
  process.env.CI_CLICKHOUSE_URL;

const MESSAGES = [
  ...evaluatorFailureCauseSchema.options.map((cause) =>
    evaluatorErrorTextOf(evaluatorFailureHintOf(cause)),
  ),
  "Incorrect API key provided: sk-bogus******7890",
  "The model `gpt-5-nano` has been deprecated",
  "You exceeded your current quota, please check your plan and billing details.",
  "The evaluator failed: ValueError: boom",
  "timeout",
  "",
];

describe.skipIf(!clickHouseUrl)("the error code in ClickHouse", () => {
  let clickHouse: ClickHouseClient;

  beforeAll(() => {
    clickHouse = createClient({ url: clickHouseUrl });
  });

  afterAll(async () => {
    await clickHouse.close();
  });

  /** @scenario "The error code of a stored message is its cause" */
  it("reads each stored message as the same code as in memory", async () => {
    const { sql, params } = evaluatorErrorCodeSql({ column: "Error" });
    const result = await clickHouse.query({
      query: `SELECT ${sql} AS Code FROM (SELECT arrayJoin({messages:Array(String)}) AS Error)`,
      query_params: { ...params, messages: MESSAGES },
      format: "JSONEachRow",
    });
    const rows = await result.json<{ Code: string }>();

    expect(rows.map((row) => row.Code)).toEqual(
      MESSAGES.map((message) => evaluatorErrorCodeOf(message)),
    );
  });
});
