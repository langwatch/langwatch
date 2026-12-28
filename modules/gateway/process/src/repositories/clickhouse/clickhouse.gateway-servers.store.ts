import {
  type ClickHouseQueryClient,
  type ClickHouseServingServer,
  isPlacementId,
  placementIdsOf,
  privateServersOf,
} from "@langwatch/clickhouse-client";

import type { GatewayClickHouseInstance } from "./clickhouse.gateway-open-admissions-sweep.repository.ts";
import { ClickHouseGatewaySession } from "./clickhouse.gateway-session.store.ts";

/** How long a read over every server waits to hear which server serves its organizations. */
const SERVING_SERVERS_WAIT_MS = 15_000;

/** Rejects once that long passed: a lookup that hangs must not hold the rows that were read. */
export async function servedInTime<Result>(lookup: Promise<Result>): Promise<Result> {
  const signal = AbortSignal.timeout(SERVING_SERVERS_WAIT_MS);
  const passed = new Promise<never>((_resolve, reject) => {
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
  });
  return Promise.race([lookup, passed]);
}

/** Every ClickHouse server the process reaches, each once, and the organizations it serves. */
export class ClickHouseGatewayServers {
  static create(clickhouse: ClickHouseQueryClient): ClickHouseGatewayServers {
    return new ClickHouseGatewayServers(clickhouse);
  }

  private constructor(private readonly clickhouse: ClickHouseQueryClient) {}

  /**
   * The shared server, then each private one: two organizations on one server are read once. Read
   * per sweep, never at boot.
   */
  all(): GatewayClickHouseInstance[] {
    const { clickhouse } = this;
    // Copied: the client changes its routes in place while an organization moves.
    const routes = new Map(clickhouse.privateRoutes());
    const hasPlacement = placementIdsOf({ routes }).length > 0;
    return [
      {
        target: "shared",
        client: ClickHouseGatewaySession.create({ clickhouse, tenantId: "" }),
        served: { kind: "all_except", organizationIds: [...routes.keys()] },
        elsewhere: hasPlacement ? this.elsewhereFrom(undefined) : undefined,
      },
      ...privateServersOf({ routes }).map(({ url, routedIds }): GatewayClickHouseInstance => ({
        target: routedIds[0],
        url,
        client: ClickHouseGatewaySession.create({
          clickhouse,
          tenantId: "",
          organizationId: routedIds[0],
          serverUrl: url,
        }),
        ...(routedIds.some(isPlacementId)
          ? {
              // Many organizations are here, and the route names none of them.
              served: {
                kind: "all_except",
                organizationIds: [...routes.keys()].filter((id) => !routedIds.includes(id)),
              },
              elsewhere: this.elsewhereFrom(url),
            }
          : { served: { kind: "only", organizationIds: routedIds } }),
      })),
    ];
  }

  /** The server that serves each organization now, asked once for a whole read. */
  servingServersOf(
    organizationIds: Iterable<string>,
  ): Promise<ReadonlyMap<string, ClickHouseServingServer>> {
    return this.clickhouse.servingServersOf({ organizationIds });
  }

  private elsewhereFrom(url: string | undefined) {
    return (organizationIds: readonly string[]) =>
      servedInTime(this.clickhouse.organizationsElsewhere({ organizationIds, url }));
  }
}
