/**
 * The keys every scope a new config takes over sets to the same model, that the new config
 * leaves unset and may still hold that model (`allowed`): saving keeps them, the preview shows
 * them. `held` is each scope's current config, null for a scope with none (which keeps nothing).
 */
export function keptOnTakeover({
  held,
  config,
  allowed,
}: {
  held: readonly (Readonly<Record<string, string>> | null)[];
  config: Readonly<Record<string, string>>;
  allowed: (input: { key: string; model: string }) => boolean;
}): Record<string, string> {
  const [first, ...rest] = held;
  if (!first || rest.some((other) => other === null)) return {};
  return Object.fromEntries(
    Object.entries(first).filter(
      ([key, model]) =>
        config[key] === undefined &&
        rest.every((other) => other?.[key] === model) &&
        allowed({ key, model }),
    ),
  );
}
