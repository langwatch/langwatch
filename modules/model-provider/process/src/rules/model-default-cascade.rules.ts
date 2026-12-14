import {
  isModelAllowedAsRoleDefault,
  isModelRole,
  unsetRoleFallbackKeys,
  type ModelDefaultConfig,
  type ModelDefaultEffective,
  type ModelDefaultScope,
} from "@langwatch/model-provider-contract";

const DEFAULT_TIERS = [
  { type: "PROJECT" as const, label: "project" as const },
  { type: "TEAM" as const, label: "team" as const },
  { type: "ORGANIZATION" as const, label: "organization" as const },
];

/** Turns a stored value into the model it names, or null when it names none. */
export type NormalizeDefaultModel = (key: string, model: string) => string | null;

type CascadeInput = {
  configs: ModelDefaultConfig[];
  chain: ModelDefaultScope[];
  key: string;
  role: string;
  normalize: NormalizeDefaultModel;
  accepts?: (model: string) => boolean;
};

/**
 * Every stored model for the key, nearest tier first: within a tier the key, then its role,
 * newest config first. The first one is the one that wins.
 */
export function findConfiguredDefaults(input: CascadeInput): ModelDefaultEffective[] {
  const keys = input.role === input.key ? [input.key] : [input.key, input.role];
  return DEFAULT_TIERS.flatMap((tier) =>
    keys.flatMap((key) => findAtTier({ ...input, key, tier })),
  );
}

/**
 * The key's own cascade first; an empty one then reads each key the role borrows
 * (`unsetRoleFallbackKeys`), each across every tier before the next. A borrowed model must pass
 * `acceptsBorrowed`, by default whether the role can run it.
 */
export function findDefaultsWithFallback(
  input: CascadeInput & { acceptsBorrowed?: (model: string) => boolean },
): ModelDefaultEffective[] {
  const own = findConfiguredDefaults(input);
  if (own.length > 0 || !isModelRole(input.role)) return own;

  for (const key of unsetRoleFallbackKeys(input.role)) {
    const borrowed = findBorrowedDefaults({
      ...input,
      role: input.role,
      key,
      accepts: input.acceptsBorrowed,
    });
    if (borrowed.length > 0) return borrowed;
  }
  return [];
}

/**
 * One key the role borrows, walked across every tier, keeping only models the role can run
 * unless `accepts` says otherwise. A borrowed model is never the feature's own override.
 */
export function findBorrowedDefaults(
  input: Omit<CascadeInput, "role"> & {
    role: Parameters<typeof isModelAllowedAsRoleDefault>[1];
  },
): ModelDefaultEffective[] {
  const { role } = input;
  return findConfiguredDefaults({
    ...input,
    role: input.key,
    accepts: input.accepts ?? ((model) => isModelAllowedAsRoleDefault(model, role)),
  }).map((found) => ({ ...found, source: "role_default" as const }));
}

function findAtTier({
  configs,
  chain,
  key,
  tier,
  normalize,
  accepts = () => true,
}: Omit<CascadeInput, "role"> & {
  tier: (typeof DEFAULT_TIERS)[number];
}): ModelDefaultEffective[] {
  const scopeIds = new Set(
    chain.filter((scope) => scope.scopeType === tier.type).map((scope) => scope.scopeId),
  );
  return configs
    .filter((config) =>
      config.scopes.some((scope) => scope.scopeType === tier.type && scopeIds.has(scope.scopeId)),
    )
    .toSorted((left, right) => right.createdAt.getTime() - left.createdAt.getTime())
    .flatMap((config) => {
      const raw = config.config[key];
      const model = raw ? normalize(key, raw) : null;
      if (!model || !accepts(model)) return [];
      return [
        {
          model,
          source: key.includes(".") ? ("feature_override" as const) : ("role_default" as const),
          scope: tier.label,
        },
      ];
    });
}
