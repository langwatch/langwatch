/**
 * Which spans belong to an organization (ADR-202, amendment 2026-12-01), decided twice: the
 * condition added to every selector, and the check on every span that comes back. Each holds
 * without the other.
 */
import { traceQlString } from "./traceql-tokens.rules.ts";

const BROWSER_SERVICE = "langwatch-app-browser";
/** The ids our own code writes on a span, each naming an organization or a project. */
const ORGANIZATION_KEY = "organization.id";
const PROJECT_KEYS = ["tenant.id", "project.id", "langwatch.project.id", "langwatch.tenant_id"];
const PATH_KEY = "url.path";
/** Attributes only a page writes, whatever service its span names. */
const BROWSER_KEY = /^(?:browser\.|langwatch\.(?:navigation|boot|browser)\.)/;

export type TraceTenant = Readonly<{
  organizationId: string;
  /** The organization's projects, or the one project asked for. */
  projectIds: readonly string[];
  /** The slugs those projects have in page paths. */
  projectSlugs: readonly string[];
  /** Whether the organization's own id counts; false when one project was asked for. */
  isWholeOrganization: boolean;
}>;

/** A stored span as the check reads it, its resource's attributes included. */
export type TenantSpan = Readonly<{
  service: string | null;
  tenancy: TenantAttributes;
}>;

export type TenantAttributes = Readonly<{
  /** Every value found under a name, as text. */
  values: ReadonlyMap<string, readonly string[]>;
  /** Names that hold a value which is not text, such as a list. */
  notText: ReadonlySet<string>;
}>;

/** A deployment's own mark on browser spans: an attribute, and the text it holds on them. */
export type BrowserMark = Readonly<{ key: string; value: string }>;

/** The condition every selector carries: TraceQL true only for the tenant's spans. */
export function tenantConditionOf(tenant: TraceTenant): string {
  const ids = [
    ...(tenant.isWholeOrganization ? [tenant.organizationId] : []),
    ...tenant.projectIds,
  ];
  const server = [
    ...(tenant.isWholeOrganization
      ? [oneOf({ field: `span.${ORGANIZATION_KEY}`, values: [tenant.organizationId] })]
      : []),
    ...(ids.length > 0
      ? PROJECT_KEYS.map((key) => oneOf({ field: `span.${key}`, values: ids }))
      : []),
  ];
  const slugs = tenant.projectSlugs.map(escapedRegex).join("|");
  const browser = `span.${PATH_KEY} =~ ${traceQlString(`/(${slugs})(/.*)?`)}`;
  const service = traceQlString(BROWSER_SERVICE);
  const sides = [
    ...(server.length > 0
      ? [`(resource.service.name != ${service} && (${server.join(" || ")}))`]
      : []),
    ...(slugs === "" ? [] : [`(resource.service.name = ${service} && ${browser})`]),
  ];
  return sides.length > 0 ? sides.join(" || ") : "false";
}

/** One comparison per field, since a query's length has a limit; Tempo anchors the expression. */
function oneOf({ field, values }: { field: string; values: readonly string[] }): string {
  const [only] = values;
  return values.length === 1 && only !== undefined
    ? `${field} = ${traceQlString(only)}`
    : `${field} =~ ${traceQlString(values.map(escapedRegex).join("|"))}`;
}

/** RE2 reads escaped ASCII punctuation as itself, and takes no other escaped character. */
const escapedRegex = (text: string): string => text.replaceAll(/[!-/:-@[-`{-~]/g, "\\$&");

/** Whether a page wrote the span: its service says so, or any of its attributes does. */
export function isBrowserSpan({
  span,
  mark,
}: {
  span: TenantSpan;
  mark?: BrowserMark | undefined;
}): boolean {
  const { values, notText } = span.tenancy;
  const holds = (key: string, value: string) => (values.get(key) ?? []).includes(value);
  return (
    span.service === BROWSER_SERVICE ||
    holds("service.name", BROWSER_SERVICE) ||
    holds("telemetry.sdk.language", "webjs") ||
    [...values.keys(), ...notText].some((key) => BROWSER_KEY.test(key)) ||
    (mark !== undefined && holds(mark.key, mark.value))
  );
}

/** Every id the span carries must be one text of the tenant's, and one must be there. */
export function belongsToTenant({
  span,
  tenant,
  mark,
}: {
  span: TenantSpan;
  tenant: TraceTenant;
  mark?: BrowserMark | undefined;
}): boolean {
  if (span.service === null) return false;
  const { values, notText } = span.tenancy;
  const idKeys = [ORGANIZATION_KEY, ...PROJECT_KEYS];
  const isOneText = (key: string) => !notText.has(key) && (values.get(key)?.length ?? 1) === 1;
  if (!idKeys.every(isOneText)) return false;

  const projects = new Set(tenant.projectIds);
  const organizationIds = values.get(ORGANIZATION_KEY) ?? [];
  const projectIds = PROJECT_KEYS.flatMap((key) => values.get(key) ?? []);
  if (!organizationIds.every((id) => id === tenant.organizationId)) return false;
  if (!projectIds.every((id) => id === tenant.organizationId || projects.has(id))) return false;

  if (isBrowserSpan({ span, mark })) {
    const paths = values.get(PATH_KEY) ?? [];
    const [path] = paths;
    const isOnePath = paths.length === 1 && path !== undefined && !notText.has(PATH_KEY);
    return isOnePath && isTenantPath({ path, tenant });
  }
  return tenant.isWholeOrganization
    ? organizationIds.length + projectIds.length > 0
    : projectIds.some((id) => projects.has(id));
}

/** A page path's first segment is the project's slug, and no segment moves to another. */
function isTenantPath({ path, tenant }: { path: string; tenant: TraceTenant }): boolean {
  const [before, slug, ...rest] = path.split("/");
  return (
    before === "" &&
    slug !== undefined &&
    tenant.projectSlugs.includes(slug) &&
    rest.every((segment) => isPlainSegment(segment))
  );
}

/** Not `.` or `..`, and holding no separator, however many times it was encoded. */
function isPlainSegment(segment: string, depth = 0): boolean {
  if (segment === "." || segment === ".." || /[/\\]/.test(segment)) return false;
  if (!segment.includes("%")) return true;
  const decoded = asDecoded(segment);
  return decoded !== undefined && depth < 5 && isPlainSegment(decoded, depth + 1);
}

function asDecoded(segment: string): string | undefined {
  try {
    return decodeURIComponent(segment);
  } catch {
    return undefined;
  }
}
