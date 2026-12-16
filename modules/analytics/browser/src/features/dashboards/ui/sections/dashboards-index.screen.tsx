/** `/[project]/dashboards` has no page of its own: it opens the member's My dashboard. */

import { UiPageLoading, UiPageNotFound } from "@langwatch/browser/page-fallbacks";
import { AccessState } from "@langwatch/design-system/access-state";
import { Box } from "@langwatch/design-system/primitives";
import { HandledErrorAlert } from "@langwatch/error-views";

import { useLandingBoard } from "../../behavior/use-landing-board.ts";
import { DashboardsGate } from "./dashboards-gate.tsx";

function LandingRedirect() {
  const { loadError, createError, nothingToOpen } = useLandingBoard();
  // A refused list reads as the same not-found page the board screen shows (AC21).
  if (loadError) return <UiPageNotFound />;
  if (nothingToOpen) {
    return (
      <Box maxWidth="640px" marginX="auto" padding={8}>
        <AccessState
          kind="unavailable"
          data-testid="dashboards-none-to-open"
          title="No dashboards in this project yet"
          description="Ask a teammate who builds dashboards to make one. It shows here once they do."
        />
      </Box>
    );
  }
  if (!createError) return <UiPageLoading />;
  return (
    <Box maxWidth="640px" marginX="auto" padding={8}>
      <HandledErrorAlert error={createError} fallbackTitle="Your dashboard could not be made" />
    </Box>
  );
}

export default function DashboardsIndexScreen() {
  return (
    <DashboardsGate>
      <LandingRedirect />
    </DashboardsGate>
  );
}
