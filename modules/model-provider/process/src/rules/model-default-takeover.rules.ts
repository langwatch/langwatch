/**
 * The keys every scope a new config takes over already sets to the same model and the new
 * config leaves unset. Saving keeps them and the Inherit preview shows them, from this one rule.
 * `held` is each scope's current config, null for a scope with none (which keeps nothing).
 */
export function keptOnTakeover({
  held,
  config,
}: {
  held: readonly (Readonly<Record<string, string>> | null)[];
  config: Readonly<Record<string, string>>;
}): Record<string, string> {
  const [first, ...rest] = held;
  if (!first || rest.some((other) => other === null)) return {};
  return Object.fromEntries(
    Object.entries(first).filter(
      ([key, model]) => config[key] === undefined && rest.every((other) => other?.[key] === model),
    ),
  );
}
