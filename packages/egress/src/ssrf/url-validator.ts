import dns from "node:dns/promises";
import { isIP } from "node:net";

import { createLogger, withholdWhere } from "@langwatch/observability";

import { classify as classifyEgressAddress, isPrivateEndpointAddress } from "./address.ts";
import {
  BLOCKED_CLOUD_DOMAINS,
  BLOCKED_METADATA_HOSTS,
  CLOUD_PROVIDER_DOMAINS,
  ON_PREMISE_SUFFIXES,
} from "./blocked-hosts.ts";
import {
  EgressDestinationRefusedError,
  EgressResolutionUnavailableError,
} from "./destination-refusal.ts";

/**
 * Which addresses a process may open a connection to, and what it must connect to once it has
 * decided.
 */

const logger = createLogger("langwatch:ssrfProtection");

/** Which addresses this validator admits. Injected, never read from the environment. */
export interface SsrfPolicy {
  /**
   * When true, refuses private/loopback/link-local addresses and hostnames resolving to them.
   * Metadata is refused either way.
   */
  blockLocal: boolean;
  /**
   * Literal hostname allowlist (case-insensitive) that bypasses the local-address block, and
   * the `.internal` / `.local` / `.localhost` block for that exact host. Never metadata or a
   * cloud provider's domain.
   */
  allowedHosts: string[];
  /**
   * When true, any host under `.amazonaws.com` skips the cloud-domain block: service, regional
   * and VPC endpoints, and EC2 public names alike. The name is not the fence; the address is
   * still resolved and judged: metadata always refused, private and loopback under `blockLocal`.
   */
  allowAwsServiceHosts?: boolean;
}

/**
 * A destination that passed the policy, and the address it was judged at.
 */
export type SsrfValidationResult =
  | SsrfResolvedResult
  | SsrfAllowlistedResult
  | SsrfUnresolvedResult
  | SsrfBoundResult;

interface SsrfResultBase {
  originalUrl: string;
  hostname: string;
  port: number;
  protocol: string;
  path: string;
  /** What log lines call the address, where the caller gave a name. */
  logName?: string;
}

export interface SsrfResolvedResult extends SsrfResultBase {
  type: "resolved";
  resolvedIp: string;
}

export interface SsrfAllowlistedResult extends SsrfResultBase {
  type: "allowlisted";
  resolvedIp?: string;
}

export interface SsrfUnresolvedResult extends SsrfResultBase {
  type: "unresolved";
  reason: "dns-failed" | "no-records";
}

/**
 * A destination whose hostname the caller bound to fixed private addresses (ADR-203). It is never
 * resolved: the connection dials one of `addresses`, and the hostname stays for SNI and `Host`.
 */
export interface SsrfBoundResult extends SsrfResultBase {
  type: "bound";
  addresses: string[];
}

/** A hostname bound to the private endpoint addresses it is dialled at, on one port. */
export interface PrivateEndpointBinding {
  hostname: string;
  addresses: readonly string[];
  port: number;
}

/** What one call adds to the policy. Absent or empty, the call is judged exactly as before. */
export interface SsrfValidationOptions {
  /** The calling organization's bindings; only model calls pass them (ADR-203). */
  privateEndpoints?: readonly PrivateEndpointBinding[];
  /** What log lines call the address, where the caller knows of a secret in its host. */
  logName?: string;
}

/** The validator a caller holds: one URL in, an admitted destination or a throw. */
export type SsrfUrlValidator = (
  url: string,
  options?: SsrfValidationOptions,
) => Promise<SsrfValidationResult>;

interface ValidationContext {
  url: string;
  /** The name the caller gave the address for log lines, if any. */
  logName: string | undefined;
  /** The URL as it may be logged: the caller's name, else its origin. */
  logUrl: string;
  /** The host as it may be logged: the caller's name, else the host. */
  logHost: string;
  parsedUrl: URL;
  /** The host as judged: lowercased, and an IPv6 literal with its brackets off. */
  hostname: string;
  /**
   * The host as it must be written back into a request line and a `Host`
   * header, which for an IPv6 literal means the brackets are still on.
   */
  requestHost: string;
  port: number;
  path: string;
}

/** A fully-qualified name's one trailing dot off: `example.com.` is `example.com`. */
function withoutTrailingDot(host: string): string {
  return host.endsWith(".") ? host.slice(0, -1) : host;
}

/** The host a URL was judged by: lowercased, unbracketed if IPv6, no trailing dot. */
function bareHostname(parsedUrl: URL): string {
  const host = parsedUrl.hostname.toLowerCase();
  if (host.startsWith("[") && host.endsWith("]")) return host.slice(1, -1);
  return withoutTrailingDot(host);
}

/** A URL as it may be logged: its origin. A webhook address keeps its secret in the path. */
export function redactUrlForLog(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return "<unparseable url>";
  }
}

function isBareLocalhostOrLocal(hostname: string): boolean {
  return hostname === "localhost" || hostname === "local";
}

/**
 * Whether the hostname matches a blocked cloud-provider domain suffix. Bare `localhost` and
 * `local` are excluded on purpose: they are the local-address policy's business, which an
 * operator may relax, not this unconditional one.
 */
export function isBlockedCloudDomain(hostname: string): boolean {
  const lowerHostname = withoutTrailingDot(hostname.toLowerCase());

  if (isBareLocalhostOrLocal(lowerHostname)) {
    return false;
  }

  return isUnderDomain({ name: lowerHostname, domains: BLOCKED_CLOUD_DOMAINS });
}

/**
 * Any name under amazonaws.com: service, regional and VPC (`vpce-*`) endpoints, but EC2 public
 * names too. Not a filter on its own: the resolved address is still judged and pinned.
 */
function isAwsServiceHost(hostname: string): boolean {
  const lower = withoutTrailingDot(hostname.toLowerCase());
  return lower.endsWith(".amazonaws.com") && isIP(lower) === 0;
}

/** Whether the cloud-domain block applies: not to an allowlisted on-premise or named AWS host. */
function isCloudDomainJudged({
  hostname,
  allowlisted,
  policy,
}: {
  hostname: string;
  allowlisted: boolean;
  policy: SsrfPolicy;
}): boolean {
  if (allowlisted && isOnPremiseDomain(hostname)) return false;
  return !(policy.allowAwsServiceHosts === true && isAwsServiceHost(hostname));
}

/** The longest name DNS resolves; a longer one is refused before its labels are walked. */
const MAX_HOSTNAME_LENGTH = 253;

const onPremiseLabels = new Set<string>(ON_PREMISE_SUFFIXES.map((suffix) => suffix.slice(1)));

/**
 * Whether the hostname is blocked only for its on-premise suffix, so the allowlist may lift it.
 * The name is judged again as each trailing on-premise label comes off, so
 * `metadata.google.internal.local.localhost` is still read as `metadata.google.internal`.
 */
function isOnPremiseDomain(hostname: string): boolean {
  if (hostname.length > MAX_HOSTNAME_LENGTH) return false;
  const labels = hostname.split(".");
  if (labels.length < 2 || labels.includes("")) return false;
  if (!onPremiseLabels.has(labels.at(-1)!)) return false;

  while (labels.length > 1 && onPremiseLabels.has(labels.at(-1)!)) {
    if (isCloudProviderName(labels.join("."))) return false;
    labels.pop();
  }
  return !isCloudProviderName(labels.join("."));
}

/** A cloud provider's own domain or metadata host, which no allowlist lifts. */
function isCloudProviderName(name: string): boolean {
  return isCloudMetadataHost(name) || isUnderDomain({ name, domains: CLOUD_PROVIDER_DOMAINS });
}

/** Whether the name is one of the dotted suffixes or sits under one. */
function isUnderDomain({ name, domains }: { name: string; domains: readonly string[] }): boolean {
  return domains.some((domain) => name === domain.slice(1) || name.endsWith(domain));
}

/**
 * Whether an IP literal is non-globally-routable. Delegates to `./address` so this package, the
 * application, the Go AI gateway, the Go Langy egress proxy and the NLP service all agree on
 * exactly which addresses are unsafe to reach.
 */
export function isPrivateOrLocalhostIP(ip: string): boolean {
  return classifyEgressAddress(ip) !== "global";
}

/**
 * Whether an IP literal is a cloud metadata endpoint, by address rather than by
 * spelling: the classifier unmaps `::ffff:169.254.169.254` first, so no
 * alternate rendering of the address escapes this.
 */
function isMetadataAddress(host: string): boolean {
  return isIP(host) !== 0 && classifyEgressAddress(host) === "metadata";
}

/** Whether a bare, lowercased host names a cloud metadata endpoint, by name or by address. */
export function isCloudMetadataHost(hostname: string): boolean {
  const byName = BLOCKED_METADATA_HOSTS.some((host) => host === hostname);
  return byName || isMetadataAddress(hostname);
}

function validateNotMetadataEndpoint(ctx: ValidationContext): void {
  if (isCloudMetadataHost(ctx.hostname)) {
    logger.error(
      { url: ctx.logUrl, hostname: ctx.logHost, reason: "metadata_endpoint" },
      "SSRF attempt blocked: cloud metadata endpoint",
    );
    throw new EgressDestinationRefusedError("metadata_endpoint");
  }
}

/**
 * The metadata refusal on the addresses a name actually resolved to.
 */
function validateAddressesNotMetadata(ctx: ValidationContext, addresses: string[]): void {
  const metadataAddresses = addresses.filter(isMetadataAddress);
  if (metadataAddresses.length > 0) {
    logger.error(
      {
        url: ctx.logUrl,
        hostname: ctx.logHost,
        resolvedAddresses: addresses,
        metadataAddresses,
        reason: "resolves_to_metadata_endpoint",
      },
      "SSRF attempt blocked: hostname resolves to a cloud metadata endpoint",
    );
    throw new EgressDestinationRefusedError("metadata_endpoint");
  }
}

function validateNotBlockedCloudDomain(ctx: ValidationContext): void {
  if (isBlockedCloudDomain(ctx.hostname)) {
    const reason = isOnPremiseDomain(ctx.hostname) ? "on_premise_domain" : "cloud_internal_domain";
    logger.error(
      { url: ctx.logUrl, hostname: ctx.logHost, reason },
      "SSRF attempt blocked: cloud provider internal domain",
    );
    throw new EgressDestinationRefusedError(reason);
  }
}

function validateNotPrivateIpLiteral(ctx: ValidationContext, blockLocal: boolean): void {
  const ipVersion = isIP(ctx.hostname);
  if (ipVersion !== 0 && blockLocal && isPrivateOrLocalhostIP(ctx.hostname)) {
    logger.warn(
      { url: ctx.logUrl, hostname: ctx.logHost, ipVersion, reason: "private_ip_literal" },
      "SSRF attempt blocked: private or localhost IP address",
    );
    throw new EgressDestinationRefusedError("private_address");
  }
}

function validateResolvedAddresses(
  ctx: ValidationContext,
  addresses: string[],
  blockLocal: boolean,
): void {
  validateAddressesNotMetadata(ctx, addresses);
  if (!blockLocal) return;

  const privateAddresses = addresses.filter(isPrivateOrLocalhostIP);
  if (privateAddresses.length > 0) {
    logger.warn(
      {
        url: ctx.logUrl,
        hostname: ctx.logHost,
        resolvedAddresses: addresses,
        privateAddresses,
        reason: "resolves_to_private_ip",
      },
      "SSRF attempt blocked: hostname resolves to private IP",
    );
    throw new EgressDestinationRefusedError("private_address");
  }
}

/** The resolver's answers that say the name has no address, as opposed to failing to answer. */
const NAME_NOT_FOUND_CODES = new Set(["ENOTFOUND", "ENODATA", "NXDOMAIN"]);

function isNameNotFound(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" && NAME_NOT_FOUND_CODES.has(code);
}

/**
 * Every address either family answered with, each judged by the caller. It throws only when no
 * address came back and the resolver failed to answer: the request is pinned to a judged address.
 */
async function resolveHostname(hostname: string): Promise<string[]> {
  const answers = await Promise.allSettled([
    dns.resolve(hostname, "A"),
    dns.resolve(hostname, "AAAA"),
  ]);
  const addresses = answers.flatMap((answer) =>
    answer.status === "fulfilled" ? answer.value : [],
  );
  const outage = answers.find(
    (answer) => answer.status === "rejected" && !isNameNotFound(answer.reason),
  );
  if (addresses.length === 0 && outage?.status === "rejected") throw outage.reason;

  return addresses;
}

function buildResultBase(ctx: ValidationContext): SsrfResultBase {
  return {
    originalUrl: ctx.url,
    // The bracketed spelling, because a caller writes this straight back into a
    // request URL and a `Host` header, where a bare IPv6 literal is invalid.
    hostname: ctx.requestHost,
    port: ctx.port,
    protocol: ctx.parsedUrl.protocol,
    path: ctx.path,
    ...(ctx.logName === undefined ? {} : { logName: ctx.logName }),
  };
}

function buildResolvedResult(ctx: ValidationContext, resolvedIp: string): SsrfResolvedResult {
  return { ...buildResultBase(ctx), type: "resolved", resolvedIp };
}

function buildAllowlistedResult(
  ctx: ValidationContext,
  resolvedIp?: string,
): SsrfAllowlistedResult {
  return { ...buildResultBase(ctx), type: "allowlisted", resolvedIp };
}

function buildUnresolvedResult(
  ctx: ValidationContext,
  reason: "dns-failed" | "no-records",
): SsrfUnresolvedResult {
  return { ...buildResultBase(ctx), type: "unresolved", reason };
}

function portFor(parsedUrl: URL): number {
  if (parsedUrl.port) return parseInt(parsedUrl.port, 10);
  if (parsedUrl.protocol === "https:") return 443;
  return 80;
}

function handleDnsFailure(
  ctx: ValidationContext,
  policy: SsrfPolicy,
  dnsError: unknown,
): SsrfUnresolvedResult {
  const { logHost: hostname, logUrl: url } = ctx;
  // A resolver's error names the host.
  const error =
    ctx.logName === undefined ? dnsError : withholdWhere({ error: dnsError, holds: () => true });
  if (!policy.blockLocal) {
    logger.debug(
      {
        url,
        hostname,
        error,
      },
      "DNS resolution failed; not blocking because the policy allows local addresses",
    );
    return buildUnresolvedResult(ctx, "dns-failed");
  }
  logger.warn(
    { url, hostname, error },
    "The resolver failed to answer during the SSRF check; failing retryably",
  );
  throw new EgressResolutionUnavailableError(ctx.hostname);
}

function isAllowlisted(ctx: ValidationContext, policy: SsrfPolicy): boolean {
  return policy.allowedHosts.some(
    (host) => withoutTrailingDot(host.trim().toLowerCase()) === ctx.hostname,
  );
}

/**
 * The allowlist relaxes the private-range refusal and, for an on-premise host, the `.internal` /
 * `.local` / `.localhost` one: the name is still resolved, refused if any address is metadata,
 * and pinned to what it resolved to.
 */
async function resolveAllowlisted(ctx: ValidationContext): Promise<SsrfAllowlistedResult> {
  logger.info({ url: ctx.logUrl, hostname: ctx.logHost }, "Allowing request to allowlisted host");
  if (isIP(ctx.hostname) !== 0) return buildAllowlistedResult(ctx, ctx.hostname);

  // A resolver outage leaves the address to the connect-time check, as before.
  const addresses = await resolveHostname(ctx.hostname).catch(() => [] as string[]);
  validateAddressesNotMetadata(ctx, addresses);
  return buildAllowlistedResult(ctx, addresses[0]);
}

/** The binding naming this exact host. An IP literal is never bound, whatever a binding says. */
function findBinding(
  ctx: ValidationContext,
  bindings: readonly PrivateEndpointBinding[] | undefined,
): PrivateEndpointBinding | undefined {
  if (!bindings || bindings.length === 0 || isIP(ctx.hostname) !== 0) return undefined;
  return bindings.find(
    (binding) => withoutTrailingDot(binding.hostname.trim().toLowerCase()) === ctx.hostname,
  );
}

/**
 * A bound host is reached over https on its endpoint's one port, at a registered address. A
 * refusal names the host and port only: the addresses are staff's, never the caller's to read.
 */
function resolveBound(ctx: ValidationContext, binding: PrivateEndpointBinding): SsrfBoundResult {
  if (ctx.parsedUrl.protocol !== "https:") {
    throw new EgressDestinationRefusedError(
      "invalid_url",
      `"${ctx.hostname}" is bound to a private endpoint and must be reached over https`,
    );
  }
  if (ctx.port !== binding.port) {
    throw new EgressDestinationRefusedError(
      "invalid_url",
      `"${ctx.hostname}" is bound to a private endpoint that accepts port ${binding.port} only, not ${ctx.port}`,
    );
  }
  // One address outside the private endpoint ranges makes the whole binding corrupt, as in Go.
  const addresses = [...binding.addresses];
  if (addresses.length === 0 || !addresses.every(isPrivateEndpointAddress)) {
    logger.error(
      { url: ctx.logUrl, hostname: ctx.logHost, reason: "private_endpoint_unusable" },
      "Private endpoint binding refused: no usable registered address",
    );
    throw new Error(`"${ctx.hostname}" is bound to a private endpoint with no usable address`);
  }
  logger.debug({ url: ctx.logUrl, hostname: ctx.logHost }, "Host bound to a private endpoint");
  return { ...buildResultBase(ctx), type: "bound", addresses };
}

/** A name with no records: admitted unresolved where local addresses are allowed, else refused. */
function handleNoRecords(ctx: ValidationContext, policy: SsrfPolicy): SsrfUnresolvedResult {
  const { logUrl: url, logHost: hostname } = ctx;
  if (!policy.blockLocal) {
    logger.debug(
      { url, hostname },
      "No DNS records found; not blocking because the policy allows local addresses",
    );
    return buildUnresolvedResult(ctx, "no-records");
  }
  logger.error(
    { url, hostname, reason: "unresolvable_host" },
    "No DNS records found - blocking request",
  );
  throw new EgressDestinationRefusedError("unresolvable_host");
}

/** The URL, refused unless it parses and speaks http or https. */
function parseHttpUrl(url: string): URL {
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(url);
  } catch {
    throw new EgressDestinationRefusedError("invalid_url", "Invalid URL format");
  }

  if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
    throw new EgressDestinationRefusedError(
      "invalid_url",
      `Unsupported protocol: ${parsedUrl.protocol} — only http and https are allowed`,
    );
  }
  return parsedUrl;
}

/** Builds a validator for one address policy. */
export function createSsrfUrlValidator(policy: SsrfPolicy): SsrfUrlValidator {
  return async function validateUrlForSsrf(
    url: string,
    options?: SsrfValidationOptions,
  ): Promise<SsrfValidationResult> {
    const parsedUrl = parseHttpUrl(url);

    const hostname = bareHostname(parsedUrl);
    const requestHost = parsedUrl.hostname.toLowerCase();
    const port = portFor(parsedUrl);
    const path = parsedUrl.pathname + parsedUrl.search;

    const logName = options?.logName;
    const logUrl = logName ?? redactUrlForLog(url);
    const logHost = logName ?? hostname;
    const logged = { logName, logUrl, logHost };
    const ctx: ValidationContext = { url, ...logged, parsedUrl, hostname, requestHost, port, path };

    // Always refused, before anything an operator can relax is consulted. The one exception is
    // an on-premise host the operator named exactly.
    validateNotMetadataEndpoint(ctx);
    // A bound name is never resolved, so no suffix rule about what a name resolves to applies.
    const binding = findBinding(ctx, options?.privateEndpoints);
    if (binding) return resolveBound(ctx, binding);
    const allowlisted = isAllowlisted(ctx, policy);
    if (isCloudDomainJudged({ hostname, allowlisted, policy })) validateNotBlockedCloudDomain(ctx);

    if (allowlisted) return resolveAllowlisted(ctx);

    const ipVersion = isIP(hostname);
    if (ipVersion !== 0) {
      validateNotPrivateIpLiteral(ctx, policy.blockLocal);
      return buildResolvedResult(ctx, hostname);
    }

    let allAddresses: string[];
    try {
      allAddresses = await resolveHostname(hostname);
    } catch (dnsError) {
      return handleDnsFailure(ctx, policy, dnsError);
    }

    if (allAddresses.length === 0) return handleNoRecords(ctx, policy);

    validateResolvedAddresses(ctx, allAddresses, policy.blockLocal);

    const resolvedIp = allAddresses[0]!;
    logger.debug(
      { url: logUrl, hostname: logHost, resolvedIp },
      "URL validated and resolved for SSRF-safe fetch",
    );

    return buildResolvedResult(ctx, resolvedIp);
  };
}
