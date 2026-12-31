/**
 * Matching for custom attribute rules: `*` matches any run of characters
 * (including dots), else literal. Compiles to anchored regexes from
 * escaped literals and `.*` only, so it cannot backtrack catastrophically.
 */

function escapeRegExp(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function compileAttributePattern(pattern: string): RegExp {
  const source = pattern.split("*").map(escapeRegExp).join(".*");
  return new RegExp(`^${source}$`);
}

export interface CompiledAttributeMatcher {
  pattern: string;
  regex: RegExp;
}

export function compileAttributePatterns(patterns: string[]): CompiledAttributeMatcher[] {
  return patterns.map((pattern) => ({
    pattern,
    regex: compileAttributePattern(pattern),
  }));
}

/** Whether any pattern matches an attribute, or a record the attribute is nested in. */
export function createAttributeNameMatcher(patterns: readonly string[]): (name: string) => boolean {
  const matchers = compileAttributePatterns([...patterns]);
  if (matchers.length === 0) return () => false;
  return (name) => {
    const parts = name.split(".");
    return parts.some((_, index) =>
      matchesAnyAttributePattern(parts.slice(0, index + 1).join("."), matchers),
    );
  };
}

/** Whether a pattern can match a key inside the JSON object an attribute holds. */
export function patternReachesInside({
  pattern,
  attribute,
}: {
  pattern: string;
  attribute: string;
}): boolean {
  const [head = ""] = pattern.split("*");
  const record = `${attribute}.`;
  return head.startsWith(record) || (pattern.includes("*") && record.startsWith(head));
}

export function matchesAnyAttributePattern(
  key: string,
  matchers: CompiledAttributeMatcher[],
): boolean {
  return matchers.some((m) => m.regex.test(key));
}
