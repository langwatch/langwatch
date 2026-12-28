/**
 * The provider tokens an OAuth or OIDC sign-in hands better-auth. Nothing reads them back after
 * the callback, so they are never stored (modules/identity/specs/oauth-tokens-not-stored.feature).
 */
export const OAUTH_TOKEN_FIELDS = ["accessToken", "refreshToken", "idToken"] as const;

/**
 * An `account` write with every provider token it names replaced by null. A field the write does
 * not name stays absent, so an update never gains a column it did not touch. The sign-in checks
 * read the tokens from the callback before this runs, never from the stored row.
 */
export function withoutOAuthTokens<Row extends Record<string, unknown>>(row: Row): Row {
  const named = OAUTH_TOKEN_FIELDS.filter((field) => field in row);
  if (named.length === 0) return row;
  return { ...row, ...Object.fromEntries(named.map((field) => [field, null])) };
}
