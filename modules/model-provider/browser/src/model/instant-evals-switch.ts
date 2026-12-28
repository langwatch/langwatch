/**
 * What the Instant Evals card in Settings > Model providers shows, from the same access read the
 * search bar's popover takes: on or off, whether this reader may throw the switch, and when not,
 * who decides instead. The server's offer already names the reader's authority.
 * @see modules/instant-eval/specs/instant-eval-opt-in.feature
 */
import { hostedDecisionModelUnavailableNote } from "./decision-model-options.ts";

/** The card's state. `canChange` is true only where the server offers this reader the switch. */
export type InstantEvalsSwitchState = {
  isOn: boolean;
  canChange: boolean;
  /** One line under the switch saying who decides, or null when the reader does. */
  note: string | null;
  /** Shown beside the note: a word with us where the plan decides. */
  contactUs: boolean;
};

/** Where an organization whose plan decides asks for Instant Evals, as the popover links it. */
export const INSTANT_EVALS_CONTACT_US_HREF =
  "mailto:support@langwatch.ai?subject=Please%20enable%20Instant%20Evals";

const ASK_ADMIN_ON = "Ask an organization admin to turn Instant Evals on.";
const ASK_ADMIN_OFF = "Only an organization admin can turn Instant Evals off.";
const PLAN_DECIDES_ON = "Your plan turns Instant Evals on for your organization.";
const PLAN_DECIDES_OFF =
  "Instant Evals aren't enabled for your organization yet. Contact us to turn them on.";
const LICENSE_DECIDES_ON =
  "Your licence turns Instant Evals on for this install. An admin can switch them off in Settings, Connect.";
const INSTALL_DECIDES_ON = "Whoever runs this install decides when Instant Evals are on.";

export function instantEvalsSwitchState(access: {
  hostedReleased: boolean;
  offer: string;
  viaConnect?: boolean;
}): InstantEvalsSwitchState {
  const isOn = access.hostedReleased;
  switch (access.offer) {
    case "enable":
      return { isOn, canChange: true, note: null, contactUs: false };
    case "ask_admin":
      return {
        isOn,
        canChange: false,
        note: isOn ? ASK_ADMIN_OFF : ASK_ADMIN_ON,
        contactUs: false,
      };
    case "contact_us":
      return {
        isOn,
        canChange: false,
        note: isOn ? PLAN_DECIDES_ON : PLAN_DECIDES_OFF,
        contactUs: !isOn,
      };
  }
  // A self-hosted install: its license and its operator decide, never this card (main #8416).
  if (isOn) {
    return {
      isOn,
      canChange: false,
      note: access.viaConnect ? LICENSE_DECIDES_ON : INSTALL_DECIDES_ON,
      contactUs: false,
    };
  }
  return {
    isOn,
    canChange: false,
    note: hostedDecisionModelUnavailableNote(access) ?? INSTALL_DECIDES_ON,
    contactUs: false,
  };
}
