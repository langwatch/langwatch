/**
 * Gmail's spellings of one mailbox (ADR-221 decision 10): Gmail ignores dots and case in the name,
 * drops a `+` tag, and serves googlemail.com as gmail.com. Every other domain keeps its dots.
 * Spec: specs/auth/sign-up-gmail-alias.feature
 */
const GMAIL_DOMAINS: ReadonlySet<string> = new Set(["gmail.com", "googlemail.com"]);

/** A Gmail address's one mailbox, or that the address has none. */
export type GmailMailbox =
  | Readonly<{ kind: "gmail"; mailbox: string }>
  | Readonly<{ kind: "not_gmail" }>;

/** The name lowercased, cut at the first `+`, with its dots removed, at gmail.com. */
export function gmailMailbox({ email }: { email: string }): GmailMailbox {
  const address = email.trim().toLowerCase();
  const at = address.lastIndexOf("@");
  if (at <= 0 || !GMAIL_DOMAINS.has(address.slice(at + 1))) return { kind: "not_gmail" };
  const local = address.slice(0, at);
  const plus = local.indexOf("+");
  const name = (plus === -1 ? local : local.slice(0, plus)).replaceAll(".", "");
  return name === "" ? { kind: "not_gmail" } : { kind: "gmail", mailbox: `${name}@gmail.com` };
}
