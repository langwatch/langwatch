import { resolveUiFailureCopy } from "@langwatch/browser-host/feedback";
import { UiPageFailure } from "@langwatch/browser/page-fallbacks";

import { useOrganizationDashboardsRead } from "../../behavior/use-organization-dashboards-area.ts";

const TITLE = "Couldn't load Dashboards";

/**
 * At a Dashboards address whose organization flag could not be read (ADR-002, decision 6). It
 * reads again only when asked, so drawing it never sends a request of its own.
 */
export function OrganizationDashboardsFailure() {
  const { error, isReading, readAgain } = useOrganizationDashboardsRead({
    enabled: true,
    retryOnMount: false,
  });
  // The title names what failed at every failure; the shared copy says why.
  const copy = { ...resolveUiFailureCopy({ error, fallbackTitle: TITLE }), title: TITLE };
  return (
    <UiPageFailure
      copy={copy}
      retry={{ onRetry: readAgain, isRetrying: isReading, testId: "retry-dashboards" }}
    />
  );
}
