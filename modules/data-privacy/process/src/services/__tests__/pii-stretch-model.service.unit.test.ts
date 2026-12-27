/**
 * A read-around batch no model call was made for, from the day's reservation to the split calls.
 * Spec: modules/data-privacy/specs/pii-read-around-patterns.feature
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import type { SplittingPiiRedactionModelChannel } from "../../channels/pii-redaction-model.channel.ts";
import { MemoryPiiDailySpendRepository } from "../../repositories/memory/memory.pii-daily-spend.repository.ts";
import { PII_DAILY_LIMIT_NANO_USD, utcDayOf } from "../../rules/pii-daily-spend.rules.ts";
import { matcherOf } from "../../rules/pii-read-around.rules.ts";
import { PiiDailySpendService } from "../pii-daily-spend.service.ts";
import { PiiReadAroundService } from "../pii-read-around.service.ts";
import { PiiRedactionModelBreakersService } from "../pii-redaction-model-breakers.service.ts";
import { PiiRedactionSplitCallsService } from "../pii-redaction-split-calls.service.ts";
import { PiiStretchModelService } from "../pii-stretch-model.service.ts";
import { PiiRedactionModelCallsService } from "../pii-redaction-model-calls.service.ts";
import { metrics } from "./pii-redaction-model.split-setup.fixture.ts";

const NOW = Date.parse("2026-12-22T12:00:00Z");
const ORGANIZATION = { organizationId: "org-1", projectId: "project-1" };

describe("given a batch whose model calls the open breaker holds back", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** @scenario "A call that was never made gives its reservation back" */
  it("leaves the day's spend at nothing once the deadline passes", async () => {
    const deadline = new AbortController();
    vi.spyOn(AbortSignal, "timeout").mockReturnValue(deadline.signal);
    const detect = vi.fn<SplittingPiiRedactionModelChannel["detect"]>();
    const presidio: SplittingPiiRedactionModelChannel = { splits: true, detect };
    const breakers = PiiRedactionModelBreakersService.create({ now: () => NOW });
    breakers.open("split");
    const usage = {
      answered: vi.fn(),
      countRefused: vi.fn(),
      fellBack: vi.fn(),
      routingOf: vi.fn(),
      unsent: vi.fn(),
    };
    const repository = MemoryPiiDailySpendRepository.create();
    const reserve = vi.spyOn(repository, "reserve");
    const service = PiiReadAroundService.create({
      reader: PiiStretchModelService.create({
        usage,
        splitCalls: PiiRedactionSplitCallsService.create({
          model: PiiRedactionModelCallsService.create({
            presidio,
            metrics,
            timeoutMs: 60_000,
          }),
          breakers,
          metrics: { modelPressure: () => undefined, slotWaitStarted: () => () => undefined },
        }),
      }),
      answers: {
        recall: async () => new Map(),
        keep: async () => undefined,
      },
      spend: PiiDailySpendService.create({
        spend: repository,
        log: { warn: vi.fn() },
        now: () => NOW,
      }),
      compile: ({ source }) => matcherOf(new RegExp(source, "gu")),
    });

    const reading = service.findPersonalData({
      ...ORGANIZATION,
      texts: ["The file is open.\nKind regards,\nMira Oldenkamp"],
      patterns: [{ named: "sign_off" }],
    });
    await vi.waitFor(() => expect(reserve).toHaveBeenCalledOnce());
    await new Promise((done) => setTimeout(done, 0));
    deadline.abort();

    expect((await reading).source).toBe("failed");
    expect(detect).not.toHaveBeenCalled();
    expect(usage.fellBack).toHaveBeenCalledOnce();
    const wholeDay = await repository.reserve({
      organizationId: ORGANIZATION.organizationId,
      day: utcDayOf(NOW),
      amountNanoUsd: PII_DAILY_LIMIT_NANO_USD,
      limitNanoUsd: PII_DAILY_LIMIT_NANO_USD,
    });
    expect(wholeDay).toBe(true);
  });
});
