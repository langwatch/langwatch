/** Names reserved for credentials managed by LangWatch itself. */
export const LANGY_SESSION_API_KEY_NAME = "Langy session";

/**
 * Name of the ownerless key a team conversation's turns run on. The stored mark tells it from a
 * customer's key, so its removals wait for a click even when nothing else is known about it.
 */
export const LANGY_TEAM_API_KEY_NAME = "Langy team conversation";

/**
 * Name of the short-lived key put in a code agent's sandbox. The runs of one
 * project share it and it expires by itself, so the same listing rule as the
 * Langy session key applies.
 */
export const AGENT_SANDBOX_API_KEY_NAME = "Agent sandbox run";

/**
 * Name of the key minted for one workflow run's calls back into LangWatch. It acts as the user
 * who started the run and expires by itself, so the same listing rule as the Langy key applies.
 */
export const WORKFLOW_RUN_API_KEY_NAME = "Workflow run";

/**
 * Name of the ownerless key a gateway trace project's spans are exported with. It holds only
 * `traces:create`, never expires and is replaced only when the gateway rotates it.
 */
export const TRACE_EXPORT_API_KEY_NAME = "Gateway trace export";

/**
 * Name of the ownerless key one Ops checkup trace canary runs with: bound to the hidden checkup
 * project, holding only `traces:create` and `traces:view`, and expiring 5 minutes after its mint.
 */
export const CHECKUP_CANARY_API_KEY_NAME = "Checkup canary";

/**
 * Name of the short-lived key the documentation playground holds for one member in one project
 * (ADR-185). Always system-managed, so the stored mark, not the name, hides it.
 */
export const DOCS_SESSION_API_KEY_NAME = "Docs session";

/** Name of the ownerless one-hour key an approved staff agent writes with (ADR-202). */
export const STAFF_SUPPORT_KEY_NAME = "LangWatch Support";

/** Name of the ownerless one-hour key an approved staff agent reads with (ADR-202). */
export const STAFF_READ_KEY_NAME = "LangWatch Staff Read";

/** The names a staff access key is minted under; only a system-managed key under one is one. */
export const STAFF_ACCESS_KEY_NAMES: readonly string[] = [
  STAFF_SUPPORT_KEY_NAME,
  STAFF_READ_KEY_NAME,
];

/**
 * Name prefix of the key a `langwatch login` device session carries,
 * matched with the device label for re-login replacement and by the hourly
 * sweep alone. NOT hidden: a customer can name a key this way too.
 */
export const CLI_LOGIN_KEY_NAME_PREFIX = "CLI login - ";

// Names only the system ever minted under, so a row carrying one is hidden even if it predates the
// stored `isSystemManaged` mark. Never add a name a customer row could already carry.
export const HIDDEN_SYSTEM_KEY_NAMES: readonly string[] = [
  LANGY_SESSION_API_KEY_NAME,
  AGENT_SANDBOX_API_KEY_NAME,
];

/** Names a customer may not give a new key; existing customer keys under them stay theirs. */
export const RESERVED_SYSTEM_KEY_NAMES: readonly string[] = [
  ...HIDDEN_SYSTEM_KEY_NAMES,
  LANGY_TEAM_API_KEY_NAME,
  WORKFLOW_RUN_API_KEY_NAME,
  TRACE_EXPORT_API_KEY_NAME,
  CHECKUP_CANARY_API_KEY_NAME,
  DOCS_SESSION_API_KEY_NAME,
  ...STAFF_ACCESS_KEY_NAMES,
];

/** Whether a key is a staff access key: system-managed and minted under a staff key name. */
export function isStaffAccessApiKey(key: {
  name: string;
  isSystemManaged?: boolean | undefined;
}): boolean {
  return key.isSystemManaged === true && STAFF_ACCESS_KEY_NAMES.includes(key.name);
}

/** Whether a key is a team conversation's: system-managed, no person's, under the team key name. */
export function isLangyTeamApiKey(key: {
  name: string;
  userId: string | null;
  isSystemManaged?: boolean | undefined;
}): boolean {
  return (
    key.isSystemManaged === true && key.userId === null && key.name === LANGY_TEAM_API_KEY_NAME
  );
}

/** A key LangWatch minted for itself: hidden from listings and never updated or revoked by hand. */
export function isSystemApiKey(key: {
  name: string;
  isSystemManaged?: boolean | undefined;
}): boolean {
  return key.isSystemManaged === true || HIDDEN_SYSTEM_KEY_NAMES.includes(key.name);
}
