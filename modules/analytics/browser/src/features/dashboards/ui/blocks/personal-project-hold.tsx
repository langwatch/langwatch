/**
 * Why a Coding agents dashboard cannot be made yet: it is kept in the member's own personal
 * project, and never in another in its place.
 * @see modules/dashboard/specs/dashboards-where-you-make-them.feature
 */

import { Banner, BannerAction } from "@langwatch/design-system/banner";
import { Text } from "@langwatch/design-system/primitives";

/** The personal project is still being found, could not be read, or is not there to use. */
export type PersonalProjectHold =
  | Readonly<{ kind: "finding" }>
  | Readonly<{ kind: "failed"; onRetry: () => void }>
  | Readonly<{ kind: "none" }>;

export function PersonalProjectHoldNote({ hold }: { hold: PersonalProjectHold }) {
  if (hold.kind === "finding") {
    return (
      <Text as="output" display="block" textStyle="bodySm" color="fg.muted">
        Finding your personal project…
      </Text>
    );
  }
  if (hold.kind === "failed") {
    return (
      <Banner
        status="error"
        title="Couldn't load your personal project"
        action={<BannerAction onClick={hold.onRetry}>Retry</BannerAction>}
      >
        Coding agents dashboards are kept there, so this one can't be created yet.
      </Banner>
    );
  }
  return (
    <Banner status="warning" title="You have no personal project to keep this in">
      Coding agents dashboards are kept in your own personal project. Ask an admin for one you can
      create dashboards in.
    </Banner>
  );
}
