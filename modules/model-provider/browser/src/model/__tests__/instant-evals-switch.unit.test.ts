/**
 * What the Instant Evals card shows, from the access read the search bar's popover takes.
 * @see modules/instant-eval/specs/instant-eval-opt-in.feature
 */
import { describe, expect, it } from "vitest";

import { instantEvalsSwitchState } from "../instant-evals-switch.ts";

describe("given the access read for the Instant Evals card", () => {
  describe("when the server offers this reader the switch", () => {
    /** @scenario "An organization admin turns Instant Evals on and off in Settings" */
    it.each([
      [false, false],
      [true, true],
    ])("lets them change it, and reads on from the hosted release (%s)", (hostedReleased, isOn) => {
      expect(instantEvalsSwitchState({ hostedReleased, offer: "enable" })).toEqual({
        isOn,
        canChange: true,
        note: null,
        contactUs: false,
      });
    });
  });

  describe("when the server tells this reader to ask an admin", () => {
    /** @scenario "A member who may not manage the organization sees the state and is told to ask an admin" */
    it("shows the state, locked, and who to ask", () => {
      expect(instantEvalsSwitchState({ hostedReleased: false, offer: "ask_admin" })).toEqual({
        isOn: false,
        canChange: false,
        note: "Ask an organization admin to turn Instant Evals on.",
        contactUs: false,
      });
      expect(instantEvalsSwitchState({ hostedReleased: true, offer: "ask_admin" })).toMatchObject({
        isOn: true,
        canChange: false,
        note: "Only an organization admin can turn Instant Evals off.",
      });
    });
  });

  describe("when the plan decides", () => {
    /** @scenario "Where the plan or the install decides, Settings shows the state and who decides" */
    it("locks the switch and offers a word with us while they are off", () => {
      expect(instantEvalsSwitchState({ hostedReleased: false, offer: "contact_us" })).toEqual({
        isOn: false,
        canChange: false,
        note: "Instant Evals aren't enabled for your organization yet. Contact us to turn them on.",
        contactUs: true,
      });
      expect(instantEvalsSwitchState({ hostedReleased: true, offer: "contact_us" })).toMatchObject({
        isOn: true,
        canChange: false,
        contactUs: false,
      });
    });
  });

  describe("when a self-hosted install decides", () => {
    /** @scenario "Where the plan or the install decides, Settings shows the state and who decides" */
    it("locks the switch and names the license or the operator, never offering the switch", () => {
      expect(
        instantEvalsSwitchState({ hostedReleased: false, offer: "not_in_license" }),
      ).toMatchObject({ isOn: false, canChange: false, contactUs: false });
      expect(
        instantEvalsSwitchState({ hostedReleased: false, offer: "switched_off" }).note,
      ).toContain("Settings, Connect");
      expect(
        instantEvalsSwitchState({ hostedReleased: true, offer: "not_connected", viaConnect: true }),
      ).toMatchObject({
        isOn: true,
        canChange: false,
        note: "Your licence turns Instant Evals on for this install. An admin can switch them off in Settings, Connect.",
      });
    });
  });
});
