/**
 * The inbox an address reaches (ADR-221): lowercased, the name cut at the first `+`. Gmail also
 * ignores dots in the name and serves googlemail.com as gmail.com; elsewhere a dot is the name's.
 * Spec: specs/auth/sign-up-one-account-per-inbox.feature
 */
const GMAIL_DOMAINS: ReadonlySet<string> = new Set(["gmail.com", "googlemail.com"]);

/** One address's inbox, or that the text is no address. */
export type Inbox =
  | Readonly<{ kind: "inbox"; inbox: string; name: string; domain: string; gmail: boolean }>
  | Readonly<{ kind: "no_inbox" }>;

export function inboxOf({ email }: { email: string }): Inbox {
  const address = email.trim().toLowerCase();
  const at = address.lastIndexOf("@");
  if (at <= 0 || at === address.length - 1) return { kind: "no_inbox" };
  const local = address.slice(0, at);
  const typed = address.slice(at + 1);
  const plus = local.indexOf("+");
  const untagged = plus === -1 ? local : local.slice(0, plus);
  const gmail = GMAIL_DOMAINS.has(typed);
  const name = gmail ? untagged.replaceAll(".", "") : untagged;
  if (name === "") return { kind: "no_inbox" };
  const domain = gmail ? "gmail.com" : typed;
  return { kind: "inbox", inbox: `${name}@${domain}`, name, domain, gmail };
}
