import type {
  CumulativeMetricIncrease,
  CumulativeMetricIncreasesInput,
  MetricDataPointPreparation,
  MetricPiiRedactionLevel,
} from "@langwatch/metric-contract";

import type { MetricCumulativeIncreaseRepository } from "../repositories/metric-cumulative-increase.repository.ts";

export type MetricPreparationInput = {
  tenantId: string;
  organizationId: string;
  request: unknown;
  piiRedactionLevel: MetricPiiRedactionLevel;
  acceptedAt?: number;
};

export interface MetricPreparation {
  prepare(input: MetricPreparationInput): Promise<MetricDataPointPreparation>;
}

/** Canonical preparation for one OTLP metric export request, and reads over stored points. */
export class MetricService {
  private constructor(
    private readonly preparation: MetricPreparation,
    private readonly cumulativeIncreases: MetricCumulativeIncreaseRepository,
  ) {}

  static create(options: {
    preparation: MetricPreparation;
    cumulativeIncreases: MetricCumulativeIncreaseRepository;
  }): MetricService {
    return new MetricService(options.preparation, options.cumulativeIncreases);
  }

  findCumulativeIncreases(
    input: CumulativeMetricIncreasesInput,
  ): Promise<CumulativeMetricIncrease[]> {
    return this.cumulativeIncreases.findIncreases(input);
  }

  prepareMetricDataPoints(input: {
    tenantId: string;
    organizationId: string;
    request: unknown;
    piiRedactionLevel: MetricPiiRedactionLevel;
    acceptedAt?: number;
  }): Promise<MetricDataPointPreparation> {
    return this.preparation.prepare(input);
  }
}
