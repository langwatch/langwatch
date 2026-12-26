/**
 * Keeps an organization's model cost under its daily limit: reserved before a call, settled after.
 * Spec: modules/data-privacy/specs/pii-read-around-patterns.feature
 */
import { createLogger } from "@langwatch/observability";
import { nowInstant } from "@langwatch/time";

import type { PiiDailySpendRepository } from "../repositories/pii-daily-spend.repository.ts";
import {
  PII_DAILY_LIMIT_NANO_USD,
  piiCallReservationNanoUsd,
  utcDayOf,
} from "../rules/pii-daily-spend.rules.ts";

const logger = createLogger("langwatch:data-privacy:pii-daily-spend");

/** A call may be made and must be settled, or may not: the limit is reached, or not known. */
export type PiiSpendReservation =
  | Readonly<{ kind: "reserved"; organizationId: string; day: string; reservedNanoUsd: number }>
  | Readonly<{ kind: "over_limit" | "unavailable" }>;

type SpendLogger = { warn(fields: Record<string, unknown>, message: string): void };

export class PiiDailySpendService {
  static create(input: {
    spend: PiiDailySpendRepository;
    log?: SpendLogger;
    now?: () => number;
  }): PiiDailySpendService {
    return new PiiDailySpendService(
      input.spend,
      input.log ?? logger,
      input.now ?? (() => nowInstant().epochMilliseconds),
    );
  }

  private constructor(
    private readonly spend: PiiDailySpendRepository,
    private readonly log: SpendLogger,
    private readonly now: () => number,
  ) {}

  async reserve({
    organizationId,
    characters,
  }: {
    organizationId: string;
    characters: number;
  }): Promise<PiiSpendReservation> {
    const day = utcDayOf(this.now());
    const reservedNanoUsd = piiCallReservationNanoUsd({ characters });
    try {
      const isTaken = await this.spend.reserve({
        organizationId,
        day,
        amountNanoUsd: reservedNanoUsd,
        limitNanoUsd: PII_DAILY_LIMIT_NANO_USD,
      });
      return isTaken
        ? { kind: "reserved", organizationId, day, reservedNanoUsd }
        : { kind: "over_limit" };
    } catch (error) {
      this.log.warn({ organizationId, error }, "PII daily spend could not be reserved");
      return { kind: "unavailable" };
    }
  }

  /** Never throws: a cost that cannot be settled leaves its reservation, which is the higher. */
  async settle({
    reservation,
    costNanoUsd,
  }: {
    reservation: Extract<PiiSpendReservation, { kind: "reserved" }>;
    costNanoUsd: number;
  }): Promise<void> {
    const { organizationId, day, reservedNanoUsd } = reservation;
    try {
      await this.spend.settle({ organizationId, day, reservedNanoUsd, costNanoUsd });
    } catch (error) {
      this.log.warn({ organizationId, error }, "PII daily spend could not be settled");
    }
  }
}
