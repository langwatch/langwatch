import { resolvePoolSize, type PoolSizingDecision, type PoolSizingInput } from "./pool.ts";

export interface ClickHouseSharedConfiguration {
  /** The shared endpoint. Omit it only when this process has no ClickHouse work. */
  url: string;
  /** A credential-free name used by telemetry and operator messages. */
  cluster: string;
}

export interface ClickHousePrivateRouteConfiguration {
  organizationId: string;
  url: string;
  /** A credential-free operator label for this private endpoint. */
  cluster: string;
}

export interface ClickHouseConfigurationInput {
  shared?: ClickHouseSharedConfiguration | undefined;
  privateRoutes?: readonly ClickHousePrivateRouteConfiguration[] | undefined;
  /** Organizations whose route variable is present but unusable: refused, never shared. */
  malformedPrivateRoutes?: readonly ClickHouseMalformedRouteConfiguration[] | undefined;
  /** Organizations moved back to shared from the server their retired route names. */
  retiredPrivateRoutes?: readonly ClickHouseRetiredRouteConfiguration[] | undefined;
  /** Organizations routed privately for the other identity only: refused, never shared. */
  missingPrivateRoutes?: readonly ClickHouseMalformedRouteConfiguration[] | undefined;
  poolSizing?: PoolSizingInput | undefined;
}

export interface ClickHouseRetiredRouteConfiguration {
  organizationId: string;
  /** The label of the route it moved back from, which must match the recorded one. */
  label: string;
}

export interface ClickHouseMalformedRouteConfiguration {
  organizationId: string;
  /** The variable's name, never its value. */
  variable: string;
}

export interface ClickHouseConfiguration {
  shared: ClickHouseSharedConfiguration | undefined;
  privateRoutes: ReadonlyMap<string, ClickHousePrivateRouteConfiguration>;
  /** organizationId -> the variable naming its unusable route. */
  malformedPrivateRoutes?: ReadonlyMap<string, string>;
  /** organizationId -> the label of its retired route; never one with a live or broken route. */
  retiredPrivateRoutes?: ReadonlyMap<string, string>;
  /** organizationId -> the variable naming the route this identity lacks. */
  missingPrivateRoutes?: ReadonlyMap<string, string>;
  poolSizing: PoolSizingDecision;
}

export class DuplicatePrivateClickHouseRouteError extends Error {
  constructor(organizationId: string) {
    super(`Two ClickHouse routes are configured for organisation "${organizationId}".`);
    this.name = "DuplicatePrivateClickHouseRouteError";
  }
}

export class InvalidClickHouseConfigurationError extends Error {
  constructor(field: string) {
    super(`ClickHouse configuration field "${field}" must not be empty.`);
    this.name = "InvalidClickHouseConfigurationError";
  }
}

/** Resolves already-validated process configuration without reading ambient state. */
export class ClickHouseConfigService {
  private constructor() {}

  static create(): ClickHouseConfigService {
    return new ClickHouseConfigService();
  }

  resolve(input: ClickHouseConfigurationInput): ClickHouseConfiguration {
    const shared = input.shared;
    if (shared !== undefined) {
      this.assertNonEmpty("shared.url", shared.url);
      this.assertNonEmpty("shared.cluster", shared.cluster);
    }

    const privateRoutes = new Map<string, ClickHousePrivateRouteConfiguration>();
    for (const route of input.privateRoutes ?? []) {
      this.assertNonEmpty("privateRoutes.organizationId", route.organizationId);
      this.assertNonEmpty("privateRoutes.url", route.url);
      this.assertNonEmpty("privateRoutes.cluster", route.cluster);
      if (privateRoutes.has(route.organizationId)) {
        throw new DuplicatePrivateClickHouseRouteError(route.organizationId);
      }
      privateRoutes.set(route.organizationId, { ...route });
    }

    const malformedPrivateRoutes = new Map<string, string>();
    for (const { organizationId, variable } of input.malformedPrivateRoutes ?? []) {
      if (!privateRoutes.has(organizationId)) malformedPrivateRoutes.set(organizationId, variable);
    }
    const routed = (organizationId: string) =>
      privateRoutes.has(organizationId) || malformedPrivateRoutes.has(organizationId);
    const missingPrivateRoutes = unroutedOf({
      entries: (input.missingPrivateRoutes ?? []).map((each) => [
        each.organizationId,
        each.variable,
      ]),
      routed,
    });
    const retiredPrivateRoutes = unroutedOf({
      entries: (input.retiredPrivateRoutes ?? []).map((each) => [each.organizationId, each.label]),
      routed,
    });

    return {
      shared: shared === undefined ? undefined : { ...shared },
      privateRoutes,
      malformedPrivateRoutes,
      retiredPrivateRoutes,
      missingPrivateRoutes,
      poolSizing: resolvePoolSize(input.poolSizing),
    };
  }

  private assertNonEmpty(field: string, value: string): void {
    if (value.trim() === "") throw new InvalidClickHouseConfigurationError(field);
  }
}

/** organizationId -> value for each entry whose organisation has no live or broken route. */
function unroutedOf({
  entries,
  routed,
}: {
  entries: readonly (readonly [string, string])[];
  routed: (organizationId: string) => boolean;
}): Map<string, string> {
  return new Map(entries.filter(([organizationId]) => !routed(organizationId)));
}
