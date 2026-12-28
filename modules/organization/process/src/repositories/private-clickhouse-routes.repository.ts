import type { PrivateRouteVariable } from "@langwatch/clickhouse-client";

/**
 * The private ClickHouse route variables this process parsed at boot, by name and label. The
 * placements are left out: a placement is a database many organizations share, not one of them.
 */
export abstract class PrivateClickHouseRoutesRepository {
  abstract findRouteVariables(): readonly PrivateRouteVariable[];
}
