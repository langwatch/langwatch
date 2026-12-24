import { UNKNOWN_ERROR_DESCRIPTION } from "@langwatch/browser-host/errors";
import { resolveUiFailureCopy } from "@langwatch/browser-host/feedback";
import { UiPageFailure } from "@langwatch/browser/page-fallbacks";

import { useOrganizationDashboardsRead } from "../../behavior/use-organization-dashboards-area.ts";

const TITLE = "Couldn't load Dashboards";

/** The shared line says we were notified, and a failed read only writes a server log line. */
const DESCRIPTION =
  "We couldn't check whether your organization has Dashboards. Try again in a moment.";

/**
 * At a Dashboards address whose organization flag could not be read (ADR-002, decision 6). It
 * reads again only when asked, so drawing it never sends a request of its own.
 */
export function OrganizationDashboardsFailure() {
  const { error, isReading, readAgain } = useOrganizationDashboardsRead({ enabled: true });
  // The title names what failed at every failure; the shared copy says why.
  const shared = resolveUiFailureCopy({ error, fallbackTitle: TITLE });
  const description =
    shared.description === UNKNOWN_ERROR_DESCRIPTION ? DESCRIPTION : shared.description;
  const copy = { ...shared, title: TITLE, description };
  return (
    <UiPageFailure
      copy={copy}
      retry={{ onRetry: readAgain, isRetrying: isReading, testId: "retry-dashboards" }}
    />
  );
}
