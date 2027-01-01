/**
 * Which function a project runs on and the network it sits in. A function's network follows
 * from its name alone. @see specs/nlp-go/studio-lambda-private-endpoint-network.feature
 */
import { createHash } from "node:crypto";

import type { PrivateEndpointScope } from "@langwatch/model-provider-contract";
import { z } from "zod";

import { NLP_LAMBDA_NAME_PREFIX, nlpLambdaFunctionName } from "./nlp-lambda-config.rules.ts";

/** Lambda's hard limit on a function name. */
const LAMBDA_FUNCTION_NAME_MAX_LENGTH = 64;

/** Hex characters of the organization id's SHA-256 a private endpoint function name carries. */
const ORGANIZATION_SUFFIX_HEX_LENGTH = 10;

const PRIVATE_ENDPOINT_NAME_MARK = "-pe";

/** AWS gives a security group 8 or 17 hex characters, never another length. */
const securityGroupIdSchema = z.string().regex(/^sg-(?:[0-9a-f]{8}|[0-9a-f]{17})$/);

/** Lambda takes at most five security groups on a function (VpcConfig.SecurityGroupIds). */
const LAMBDA_SECURITY_GROUP_MAX = 5;
const organizationNetworkSchema = z.array(securityGroupIdSchema).min(1);

/** One named organization's network, filed under its name suffix. */
export type OrganizationNetwork = Readonly<{
  organizationId: string;
  securityGroupIds: readonly string[];
}>;

export type OrganizationNetworks = ReadonlyMap<string, OrganizationNetwork>;

/** An entry of the map that gives its organization no network, and why. */
export type OrganizationNetworkProblem = Readonly<{
  organizationId: string;
  reason: "malformed_map" | "malformed_entry" | "suffix_collision";
}>;

export type NlpLambdaPlacement = Readonly<{
  functionName: string;
  securityGroupIds: readonly string[];
  /** The project's other functions, whose stop a new one carries (ADR-209). */
  siblingFunctionNames?: readonly string[] | undefined;
  /** Groups the map gives an organization and this function must not keep. */
  foreignSecurityGroupIds?: readonly string[] | undefined;
}>;

export function organizationNameSuffix(organizationId: string): string {
  return createHash("sha256")
    .update(organizationId)
    .digest("hex")
    .slice(0, ORGANIZATION_SUFFIX_HEX_LENGTH);
}

/**
 * The organization networks a fleet configuration names. A bad entry, or two organizations
 * with one suffix, gives those organizations none; every other entry is kept.
 */
export function readOrganizationNetworks(
  raw: unknown,
  options: { suffixOf?: (organizationId: string) => string } = {},
): { networks: OrganizationNetworks; problems: readonly OrganizationNetworkProblem[] } {
  if (raw === undefined || raw === null) return { networks: new Map(), problems: [] };
  if (typeof raw !== "object" || Array.isArray(raw)) {
    return { networks: new Map(), problems: [{ organizationId: "", reason: "malformed_map" }] };
  }

  const suffixOf = options.suffixOf ?? organizationNameSuffix;
  const problems: OrganizationNetworkProblem[] = [];
  const bySuffix = new Map<string, OrganizationNetwork[]>();
  for (const [organizationId, value] of Object.entries(raw)) {
    const parsed = organizationNetworkSchema.safeParse(value);
    if (organizationId.trim() === "" || !parsed.success) {
      problems.push({ organizationId, reason: "malformed_entry" });
      continue;
    }

    const suffix = suffixOf(organizationId);
    bySuffix.set(suffix, [
      ...(bySuffix.get(suffix) ?? []),
      { organizationId, securityGroupIds: parsed.data },
    ]);
  }

  const networks = new Map<string, OrganizationNetwork>();
  for (const [suffix, named] of bySuffix) {
    const [only, ...others] = named;
    if (only && others.length === 0) {
      networks.set(suffix, only);
      continue;
    }

    for (const network of named) {
      problems.push({ organizationId: network.organizationId, reason: "suffix_collision" });
    }
  }

  return { networks, problems };
}

/** The function a project runs on and its network: its organization's when named and bound. */
export function placeNlpLambda(input: {
  projectId: string;
  scope: PrivateEndpointScope;
  networks: OrganizationNetworks;
  sharedSecurityGroupIds: readonly string[];
}): {
  placement: NlpLambdaPlacement;
  problem?: "function_name_too_long" | "too_many_security_groups";
} {
  const withSurroundings = surroundingsFor(input);
  const shared = withSurroundings({
    functionName: nlpLambdaFunctionName({ projectId: input.projectId }),
    securityGroupIds: input.sharedSecurityGroupIds,
  });
  if (input.scope.kind !== "bound") return { placement: shared };

  const suffix = organizationNameSuffix(input.scope.organizationId);
  const network = input.networks.get(suffix);
  if (network?.organizationId !== input.scope.organizationId) return { placement: shared };

  const functionName = `${shared.functionName}${PRIVATE_ENDPOINT_NAME_MARK}${suffix}`;
  if (functionName.length > LAMBDA_FUNCTION_NAME_MAX_LENGTH) {
    return { placement: shared, problem: "function_name_too_long" };
  }

  const securityGroupIds = [
    ...new Set([...input.sharedSecurityGroupIds, ...network.securityGroupIds]),
  ];
  if (securityGroupIds.length > LAMBDA_SECURITY_GROUP_MAX) {
    return { placement: shared, problem: "too_many_security_groups" };
  }

  return { placement: withSurroundings({ functionName, securityGroupIds }) };
}

/**
 * Adds the project's other functions, its plain one and its own organization's when the map names
 * it, and the organization groups the placement leaves out. Outside the map: no other function.
 */
function surroundingsFor(input: {
  projectId: string;
  scope: PrivateEndpointScope;
  networks: OrganizationNetworks;
}): (
  placement: Pick<NlpLambdaPlacement, "functionName" | "securityGroupIds">,
) => NlpLambdaPlacement {
  const plain = nlpLambdaFunctionName({ projectId: input.projectId });
  const { organizationId } = input.scope;
  const suffix = organizationId === undefined ? undefined : organizationNameSuffix(organizationId);
  const named =
    suffix !== undefined && input.networks.get(suffix)?.organizationId === organizationId;
  const own = [plain, ...(named ? [`${plain}${PRIVATE_ENDPOINT_NAME_MARK}${suffix}`] : [])];
  const organizationGroups = [...input.networks.values()].flatMap((n) => n.securityGroupIds);

  return (placement) => ({
    ...placement,
    siblingFunctionNames: own.filter(
      (name) => name !== placement.functionName && name.length <= LAMBDA_FUNCTION_NAME_MAX_LENGTH,
    ),
    foreignSecurityGroupIds: [
      ...new Set(organizationGroups.filter((g) => !placement.securityGroupIds.includes(g))),
    ],
  });
}

/** Every function a project may run on: the plain one and one per named organization. */
export function nlpLambdaCandidateNames(input: {
  projectId: string;
  networks: OrganizationNetworks;
}): string[] {
  const plain = nlpLambdaFunctionName({ projectId: input.projectId });
  const named = [...input.networks.keys()].map(
    (suffix) => `${plain}${PRIVATE_ENDPOINT_NAME_MARK}${suffix}`,
  );

  return [plain, ...named].filter((name) => name.length <= LAMBDA_FUNCTION_NAME_MAX_LENGTH);
}

/** The cache slot of a function: its name without the fleet prefix, as before placement. */
export function nlpLambdaCacheSlot(functionName: string): string {
  return functionName.startsWith(NLP_LAMBDA_NAME_PREFIX)
    ? functionName.slice(NLP_LAMBDA_NAME_PREFIX.length)
    : functionName;
}
