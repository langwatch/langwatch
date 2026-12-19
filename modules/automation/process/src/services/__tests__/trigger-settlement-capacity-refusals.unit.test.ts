import { DispatchError } from "@langwatch/eventing";
import { HandledError } from "@langwatch/handled-error";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  createSettlementFixture,
  settlementContext,
  settlementTrigger,
} from "../../__tests__/fixtures/settlement.fixtures.ts";

const loggerError = vi.hoisted(() => vi.fn());

vi.mock("@langwatch/observability", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: loggerError }),
}));

/** Shaped as process-stores' refusal for a statement no slot freed for in time. */
class Overloaded extends HandledError {
  constructor() {
    super("clickhouse_overloaded", "Too many queries in flight", {
      httpStatus: 503,
      fault: "platform",
      retryable: true,
    });
  }
}

async function refusalOf(write: Promise<unknown>): Promise<unknown> {
  return write.then(
    () => undefined,
    (error: unknown) => error,
  );
}

describe("settlement refused for want of capacity", () => {
  afterEach(() => loggerError.mockClear());

  describe("given a persist page refused for want of a ClickHouse statement slot", () => {
    describe("when the page settles", () => {
      /** @scenario "A settlement refused for want of a ClickHouse statement slot is waited out unreported" */
      it("hands the refusal back to the outbox and reports no error", async () => {
        const fixture = createSettlementFixture(
          settlementTrigger("ADD_TO_DATASET", {
            actionParams: {
              datasetId: "dataset-1",
              datasetMapping: { mapping: {}, expansions: [] },
            },
          }),
        );
        const overloaded = new Overloaded();
        fixture.writer.errors.set("trace-1", overloaded);

        const thrown = await refusalOf(
          fixture.service.persistMatch(
            { triggerId: "trigger-1", traceIds: ["trace-1"] },
            settlementContext("persist:page-1"),
          ),
        );

        expect(thrown).toMatchObject({ code: "clickhouse_overloaded" });
        expect(fixture.observability.captures).toEqual([]);
        expect(loggerError).not.toHaveBeenCalled();
      });
    });
  });

  describe("given a Slack notification Slack rate-limits", () => {
    describe("when the digest settles", () => {
      /** @scenario "A rate-limited notification is waited out unreported" */
      it("hands the refusal back to the outbox and reports no error", async () => {
        const fixture = createSettlementFixture(
          settlementTrigger("SEND_SLACK_MESSAGE", {
            actionParams: { slackWebhook: "https://hooks.slack.com/services/T1/B1/secret" },
          }),
        );
        const limited = new DispatchError({
          message: "HTTP 429",
          retryable: true,
          rateLimited: true,
        });
        vi.spyOn(fixture.delivery, "sendLegacySlackWebhook").mockRejectedValue(limited);
        vi.spyOn(fixture.delivery, "sendSlackWebhook").mockRejectedValue(limited);

        const thrown = await refusalOf(
          fixture.service.notifyDigest(
            { triggerId: "trigger-1", traceIds: ["trace-1"], boundary: 1_000 },
            settlementContext(),
          ),
        );

        expect(thrown).toMatchObject({ rateLimited: true });
        expect(fixture.observability.captures).toEqual([]);
        expect(loggerError).not.toHaveBeenCalled();
      });
    });
  });

  describe("given a persist page with a capacity refusal and an ordinary failure", () => {
    describe("when the page settles", () => {
      /** @scenario "A persist page with an ordinary failure beside a capacity refusal spends its attempt" */
      it("rethrows the ordinary failure", async () => {
        const fixture = createSettlementFixture(
          settlementTrigger("ADD_TO_DATASET", {
            actionParams: {
              datasetId: "dataset-1",
              datasetMapping: { mapping: {}, expansions: [] },
            },
          }),
        );
        const outage = new Error("connection reset");
        fixture.writer.errors.set("trace-1", new Overloaded());
        fixture.writer.errors.set("trace-2", outage);

        const thrown = await refusalOf(
          fixture.service.persistMatch(
            { triggerId: "trigger-1", traceIds: ["trace-1", "trace-2"] },
            settlementContext("persist:page-1"),
          ),
        );

        expect(thrown).toBe(outage);
      });
    });
  });
});
