import type { FrontendFeatureFlag } from "@langwatch/feature-flag-contract";
import { CODING_AGENTS_PATH } from "@langwatch/user-contract";

import type { DashboardsSidebarHint } from "./dashboards-sidebar-hint.ts";
import {
  isOrganizationDashboardsPath,
  isOrganizationScopedProduct,
  isPathUnder,
  isSettingsShellRoute,
  type ProductId,
  productById,
  productFromPathname,
  seatReachesProduct,
} from "./products.ts";

/**
 * The root address, which resolves where a reader belongs rather than
 * displaying anything. Named once: the chrome's data gate and the page body's
 * membership gate both have to agree, and neither may refuse a reader here.
 */
export function isResolverAddress(pathname: string): boolean {
  return pathname === "/";
}

export interface ShellRoute {
  /**
   * The settings detour, which covers the settings pages and the
   * internal ops pages. Both draw the settings chrome.
   */
  isSettingsRoute: boolean;
  isPersonalScopeRoute: boolean;
  isOrgScopeRoute: boolean;
  /**
   * The root resolver. It names no project, and the screen that chooses one
   * renders inside this chrome — so waiting for a project here waits on this
   * route's own output. specs/navigation/navigation-v2-landing.feature.
   */
  isResolverRoute: boolean;
  /** Null on the settings detour, which is not a product. */
  activeProductId: ProductId | null;
  /**
   * The product the address names when the viewer's seat does not reach it,
   * with the grant the standard permission alert names; null when the page opens.
   */
  seatRefusal: SeatRefusal | null;
}

export interface SeatRefusal {
  productId: ProductId;
  permission: string;
}

/**
 * The seat gate every page in the shell sits behind (ARCHITECTURE.md §10): a
 * page that belongs to no product is not seat-gated.
 */
function seatRefusalAt({
  pathname,
  organizationRole,
}: {
  pathname: string;
  organizationRole: string | null | undefined;
}): SeatRefusal | null {
  const productId = productFromPathname(pathname);
  if (!productId) return null;
  const product = productById(productId);
  if (seatReachesProduct({ product, organizationRole })) return null;
  const permission = product.gates.find((gate) => gate.permission)?.permission ?? product.label;
  return { productId, permission };
}

/**
 * An open board draws its home product as the server answers it, whatever its address. With the
 * organization's library on, a project's Dashboards pages are LLM Ops (owner decision D1), a
 * personal project's Coding agents; without it the LLM Ops hint holds.
 */
function activeProductFor({
  isSettingsRoute,
  isPersonalChrome,
  isOrganizationLibrary,
  addressedProductId,
  sidebarHint,
  boardHomeProduct,
  hasOrganizationLibrary,
}: {
  isSettingsRoute: boolean;
  isPersonalChrome: boolean;
  isOrganizationLibrary: boolean;
  addressedProductId: ProductId | null;
  sidebarHint: DashboardsSidebarHint | null;
  boardHomeProduct: ProductId | null;
  hasOrganizationLibrary: boolean;
}): ProductId | null {
  if (isSettingsRoute) return null;
  if (addressedProductId === "dashboards") {
    return dashboardsAddressProductFor({
      isPersonalChrome,
      isOrganizationLibrary,
      sidebarHint,
      boardHomeProduct,
      hasOrganizationLibrary,
    });
  }
  if (isPersonalChrome) return "me";
  return addressedProductId ?? "llm-ops";
}

/** The product a Dashboards address draws, as `activeProductFor` describes. */
function dashboardsAddressProductFor({
  isPersonalChrome,
  isOrganizationLibrary,
  sidebarHint,
  boardHomeProduct,
  hasOrganizationLibrary,
}: {
  isPersonalChrome: boolean;
  isOrganizationLibrary: boolean;
  sidebarHint: DashboardsSidebarHint | null;
  boardHomeProduct: ProductId | null;
  hasOrganizationLibrary: boolean;
}): ProductId {
  if (boardHomeProduct) return boardHomeProduct;
  if (isOrganizationLibrary) return "dashboards";
  if (hasOrganizationLibrary) return isPersonalChrome ? "me" : "llm-ops";
  return sidebarHint === "llm-ops" ? "llm-ops" : "dashboards";
}

/**
 * Whether the address names a product whose page-closing flag answered off. Main drew
 * that 404 with no product chrome around it (WithFeatureFlagGuard outside the layout).
 */
export function isSwitchedOffProductAt({
  pathname,
  isFlagOff,
}: {
  pathname: string;
  isFlagOff: (flag: FrontendFeatureFlag) => boolean;
}): boolean {
  const productId = isSettingsShellRoute(pathname) ? null : productFromPathname(pathname);
  if (!productId) return false;
  return productById(productId).gates.some(
    (gate) => gate.closesPages === true && gate.flag !== void 0 && isFlagOff(gate.flag),
  );
}

/** Product and scope resolver; settings detour is not a product; match on segment boundary */
export function resolveShellRoute({
  pathname,
  isPersonalScope,
  isOrgScope,
  isOnOwnPersonalProject,
  isOnPersonalProject = false,
  organizationRole,
  sidebarHint = null,
  boardHomeProduct = null,
  hasOrganizationLibrary = false,
}: {
  pathname: string;
  isPersonalScope: boolean;
  isOrgScope: boolean;
  isOnOwnPersonalProject: boolean;
  /** Whether any personal project is in view, a colleague's included: it draws Coding agents. */
  isOnPersonalProject?: boolean;
  /** The viewer's seat; the seat gate refuses a product it does not reach. */
  organizationRole: string | null | undefined;
  /** The sidebar this tab last came from; only a Dashboards address reads it. */
  sidebarHint?: DashboardsSidebarHint | null;
  /** The open board's home product, if the seat reaches it; only a Dashboards address reads it. */
  boardHomeProduct?: ProductId | null;
  /** Whether the organization's Dashboards library is on (ADR-002). */
  hasOrganizationLibrary?: boolean;
}): ShellRoute {
  const isSettingsRoute = isSettingsShellRoute(pathname);
  // The product the ADDRESS names, before any sticky scope is applied.
  const addressedProductId = productFromPathname(pathname);
  /** Org-scoped products: exclude personal scope to avoid wrong shell at /gateway */
  const isOrgScopedProduct = isOrganizationScopedProduct(addressedProductId);
  // The organization's Dashboards library needs no project, and draws no project chip.
  const isOrganizationLibrary = isOrganizationDashboardsPath(pathname);
  const isPersonalScopeRoute =
    !isSettingsRoute &&
    !isOrgScopedProduct &&
    !isOrganizationLibrary &&
    (isPersonalScope ||
      isPathUnder({ pathname, base: CODING_AGENTS_PATH }) ||
      isOnOwnPersonalProject);
  // A colleague's personal project draws Coding agents too, though it is no personal-scope route.
  const isPersonalChrome =
    isPersonalScopeRoute ||
    (isOnPersonalProject && !isSettingsRoute && !isOrgScopedProduct && !isOrganizationLibrary);
  const activeProductId = activeProductFor({
    isSettingsRoute,
    isPersonalChrome,
    isOrganizationLibrary,
    addressedProductId,
    sidebarHint,
    boardHomeProduct,
    hasOrganizationLibrary,
  });
  const isOrgScopeRoute =
    isOrgScope ||
    isSettingsRoute ||
    isOrganizationLibrary ||
    isOrganizationScopedProduct(activeProductId);

  return {
    isSettingsRoute,
    isPersonalScopeRoute,
    isOrgScopeRoute,
    isResolverRoute: isResolverAddress(pathname),
    activeProductId,
    seatRefusal: seatRefusalAt({ pathname, organizationRole }),
  };
}
