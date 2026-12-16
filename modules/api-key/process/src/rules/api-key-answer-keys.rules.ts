/** Where the resolver holds a legacy project key's answer: under the token's hash. */
export function legacyAnswerKey({ tokenHash }: { tokenHash: string }): string {
  return `legacy:${tokenHash}`;
}
