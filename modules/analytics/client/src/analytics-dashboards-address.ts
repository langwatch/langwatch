/** The organization's Dashboards area: its library, and the board pages under it (ADR-002). */
export const ORGANIZATION_DASHBOARDS_PATH = "/dashboards";

/** The library's query key that opens its create dialog; the library drops it once open. */
export const NEW_DASHBOARD_QUERY_KEY = "new";

/** The library with its create dialog open, where Quick Search's "Create a dashboard" leads. */
export const NEW_DASHBOARD_PATH = `${ORGANIZATION_DASHBOARDS_PATH}?${NEW_DASHBOARD_QUERY_KEY}=1`;

/**
 * The areas a board opens in, each drawing its own chrome (ADR-003, Revisions R4): Dashboards,
 * Coding agents ("me"), LLM Ops (under a project), Gateway and Governance.
 */
export type DashboardArea = "dashboards" | "me" | "llm-ops" | "gateway" | "governance";

/** Where each area's board addresses sit; LLM Ops sits under the project, `/<slug>/dashboards`. */
export const AREA_BOARD_BASES = {
  dashboards: ORGANIZATION_DASHBOARDS_PATH,
  me: "/coding-agents/dashboards",
  gateway: "/gateway/dashboards",
  governance: "/governance/dashboards",
} as const satisfies Record<Exclude<DashboardArea, "llm-ops">, string>;

/** A board's address in an area; LLM Ops with no project falls back to the Dashboards area. */
export function areaBoardPath({
  area,
  dashboardId,
  projectSlug,
}: {
  area: DashboardArea;
  dashboardId: string;
  /** The project in view, whose address an LLM Ops board opens at. */
  projectSlug?: string | undefined;
}): string {
  const id = encodeURIComponent(dashboardId);
  if (area !== "llm-ops") return `${AREA_BOARD_BASES[area]}/${id}`;
  if (projectSlug === void 0) return `${ORGANIZATION_DASHBOARDS_PATH}/${id}`;
  return `/${encodeURIComponent(projectSlug)}/dashboards/${id}`;
}

/** Segments under an area's board base that name a page, not a board. */
const NON_BOARD_SEGMENTS: ReadonlySet<string> = new Set(["templates", "curated", "new"]);

type OrganizationArea = Exclude<DashboardArea, "llm-ops">;

const ORGANIZATION_AREAS: readonly OrganizationArea[] = [
  "dashboards",
  "me",
  "gateway",
  "governance",
];

/**
 * The organization-level area and board an address opens (`/dashboards/<id>`,
 * `/coding-agents/dashboards/<id>`, `/gateway/...`, `/governance/...`); null for any other
 * address, a project's included, which the shell reads by its project.
 */
export function organizationAreaBoardAt(
  pathname: string,
): { area: OrganizationArea; dashboardId: string } | null {
  let end = pathname.length;
  while (end > 0 && pathname[end - 1] === "/") end -= 1;
  const trimmed = pathname.slice(0, end);
  for (const area of ORGANIZATION_AREAS) {
    const base = AREA_BOARD_BASES[area];
    if (!trimmed.startsWith(`${base}/`)) continue;
    const segment = trimmed.slice(base.length + 1);
    if (segment === "" || segment.includes("/") || NON_BOARD_SEGMENTS.has(segment)) return null;
    try {
      return { area, dashboardId: decodeURIComponent(segment) };
    } catch {
      return null;
    }
  }
  return null;
}
