/**
 * Which spans belong to an organization (ADR-202, amendment 2026-12-01), decided twice: the
 * condition added to every selector, and the check on every span that comes back. Each holds
 * without the other.
 */
import { BROWSER_SERVICE } from "./trace-field.rules.ts";
import { traceQlString } from "./traceql-tokens.rules.ts";

export type TraceTenant = Readonly<{
  organizationId: string;
  /** The organization's projects, or the one project asked for. */
  projectIds: readonly string[];
  /** The slugs those projects have in page paths. */
  projectSlugs: readonly string[];
}>;

/** A stored span as the check reads it: every value found per attribute. */
export type TenantSpan = Readonly<{
  service: string | null;
  attributes: ReadonlyMap<string, readonly string[]>;
}>;

/** The ids our own code writes on a span, each naming an organization or a project. */
const ORGANIZATION_KEY = "organization.id";
const PROJECT_KEYS = ["tenant.id", "project.id", "langwatch.project.id", "langwatch.tenant_id"];
const PATH_KEY = "url.path";

/** The ids that stand for the whole organization; none when one project was asked for. */
export type TraceTenantReach = Readonly<{ isWholeOrganization: boolean }>;

/** The condition every selector carries: TraceQL true only for the tenant's spans. */
export function tenantConditionOf(tenant: TraceTenant & TraceTenantReach): string {
  const organization = traceQlString(tenant.organizationId);
  const ids = tenant.projectIds.map(traceQlString);
  const projects = PROJECT_KEYS.flatMap((key) =>
    [...(tenant.isWholeOrganization ? [organization] : []), ...ids].map(
      (id) => `span.${key} = ${id}`,
    ),
  );
  const server = [
    ...(tenant.isWholeOrganization ? [`span.${ORGANIZATION_KEY} = ${organization}`] : []),
    ...projects,
  ];
  const browser = tenant.projectSlugs.flatMap((slug) => [
    `span.${PATH_KEY} = ${traceQlString(`/${slug}`)}`,
    `span.${PATH_KEY} =~ ${traceQlString(`^/${escapedRegex(slug)}/.*$`)}`,
  ]);
  const service = traceQlString(BROWSER_SERVICE);
  const sides = [
    ...(server.length > 0
      ? [`(resource.service.name != ${service} && (${server.join(" || ")}))`]
      : []),
    ...(browser.length > 0
      ? [`(resource.service.name = ${service} && (${browser.join(" || ")}))`]
      : []),
  ];
  return sides.length > 0 ? sides.join(" || ") : "false";
}

/** RE2 reads escaped ASCII punctuation as itself, and takes no other escaped character. */
const escapedRegex = (text: string): string => text.replaceAll(/[!-/:-@[-`{-~]/g, "\\$&");

/** Every id the span carries must be the tenant's, and one must be there. */
export function belongsToTenant({
  span,
  tenant,
}: {
  span: TenantSpan;
  tenant: TraceTenant & TraceTenantReach;
}): boolean {
  if (span.service === null) return false;
  if (span.service === BROWSER_SERVICE) {
    const paths = span.attributes.get(PATH_KEY) ?? [];
    return paths.length > 0 && paths.every((path) => isTenantPath({ path, tenant }));
  }
  const projects = new Set(tenant.projectIds);
  const isOwn = (id: string) => id === tenant.organizationId || projects.has(id);
  const organizationIds = span.attributes.get(ORGANIZATION_KEY) ?? [];
  const projectIds = PROJECT_KEYS.flatMap((key) => span.attributes.get(key) ?? []);
  if (!organizationIds.every((id) => id === tenant.organizationId)) return false;
  if (!projectIds.every(isOwn)) return false;
  return tenant.isWholeOrganization
    ? organizationIds.length + projectIds.length > 0
    : projectIds.some((id) => projects.has(id));
}

/** A page path's first segment is the project's slug. */
function isTenantPath({ path, tenant }: { path: string; tenant: TraceTenant }): boolean {
  const [before, slug] = path.split("/");
  return before === "" && slug !== undefined && tenant.projectSlugs.includes(slug);
}
