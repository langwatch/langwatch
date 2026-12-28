import { readBetweenMoves } from "@langwatch/clickhouse-client";
import { createLogger } from "@langwatch/observability";

import {
  servedAmong,
  type ServedOrganizations,
} from "../../rules/gateway-served-organizations.rules.ts";
import { MAX_OPEN_ADMISSIONS_PER_SWEEP } from "../../rules/gateway-spend-settlement.rules.ts";
import {
  GatewayOpenAdmissionsRepository,
  type OpenAdmission,
  type OpenAdmissionQuery,
} from "../gateway-open-admissions.repository.ts";
import { ClickHouseGatewayOpenAdmissionsRepository } from "./clickhouse.gateway-open-admissions.repository.ts";
import type { GatewayClickHouseClient } from "./clickhouse.gateway-session.store.ts";

const logger = createLogger("langwatch:gateway-spend:settlement");

/** One entry per configured ClickHouse instance: the shared one and every private org. */
export interface GatewayClickHouseInstance {
  target: string;
  /** A private server's; the shared one has none. */
  url?: string | undefined;
  client: GatewayClickHouseClient;
  /** What the routes alone say of the organizations this server serves. */
  served: ServedOrganizations;
  /**
   * Which of these organizations another server serves. Present only where the process reaches a
   * placement: the route of one names none of the organizations on it.
   */
  elsewhere?: ((organizationIds: readonly string[]) => Promise<readonly string[]>) | undefined;
}

export type GatewayClickHouseInstanceResolver = () => Promise<GatewayClickHouseInstance[]>;

/**
 * Settled per instance, never all-or-nothing: `Promise.all` would let one
 * unreachable private ClickHouse fail the whole sweep, burning the SHARED
 * instance's admissions too. Reachable instances settle; the rest retry next sweep.
 */
export class ClickHouseGatewayOpenAdmissionsSweepRepository extends GatewayOpenAdmissionsRepository {
  static create(
    resolveInstances: GatewayClickHouseInstanceResolver,
    /** The same before and after a read that no switch fell into; see `readBetweenMoves`. */
    moveMark: () => string | null = () => "",
  ): ClickHouseGatewayOpenAdmissionsSweepRepository {
    return new ClickHouseGatewayOpenAdmissionsSweepRepository(resolveInstances, moveMark);
  }

  private constructor(
    private readonly resolveInstances: GatewayClickHouseInstanceResolver,
    private readonly moveMark: () => string | null,
  ) {
    super();
  }

  async findOpenAdmissions(params: OpenAdmissionQuery): Promise<OpenAdmission[]> {
    const read = await readBetweenMoves({
      client: { moveMark: this.moveMark },
      read: () => this.readEveryServer(params),
    });
    if (read !== undefined) return read.answer;
    logger.warn(
      "organizations moved between ClickHouse servers for as long as the settlement sweep waited; open admissions wait for the next sweep",
    );
    return [];
  }

  private async readEveryServer(params: OpenAdmissionQuery): Promise<OpenAdmission[]> {
    const instances = await this.resolveInstances();
    const results = await Promise.allSettled(
      instances.map(async (instance) => {
        const all = ClickHouseGatewayOpenAdmissionsRepository.create(instance.client);
        const served = await servedAmong({
          ...instance,
          organizationIds: () => all.findAdmittingOrganizations(params),
        });
        return ClickHouseGatewayOpenAdmissionsRepository.create(
          instance.client,
          served,
        ).findOpenAdmissions(params);
      }),
    );

    // By request: an organization that moves during the sweep can be read on both servers.
    const found = new Map<string, OpenAdmission>();
    results.forEach((result, index) => {
      if (result.status === "fulfilled") {
        for (const admission of result.value) {
          found.set(`${admission.tenantId} ${admission.gatewayRequestId}`, admission);
        }
        return;
      }
      logger.warn(
        {
          target: instances[index]?.target,
          error: result.reason,
        },
        "settlement sweep could not read one ClickHouse instance; its open admissions wait for the next sweep",
      );
    });

    // The cap bounds ONE SWEEP; each instance already applies it to its own
    // query, so re-applying it here keeps the merged total, not N times it,
    // true to the documented bound. Sorting oldest-first before the cap sheds
    // the newest rows rather than whichever instance answered last, draining
    // the longest-waiting backlog first.
    const open = [...found.values()].toSorted((a, b) => a.admittedAtMs - b.admittedAtMs);
    return open.slice(0, MAX_OPEN_ADMISSIONS_PER_SWEEP);
  }
}
