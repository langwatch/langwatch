import { describe, expect, it } from "vitest";

import { admissionSeat } from "../admission-seat.ts";

describe("admissionSeat", () => {
  it("keeps the requested role while a full seat is free", () => {
    expect(admissionSeat({ requested: "ADMIN", fullSeatFree: true, liteSeatFree: false })).toEqual({
      role: "ADMIN",
      pending: false,
    });
  });

  it("admits a requested admin past the full seats as a Lite Member", () => {
    expect(admissionSeat({ requested: "ADMIN", fullSeatFree: false, liteSeatFree: true })).toEqual({
      role: "EXTERNAL",
      pending: false,
    });
  });

  it("holds the person pending when the Lite Member seats are used up too", () => {
    expect(
      admissionSeat({ requested: "MEMBER", fullSeatFree: false, liteSeatFree: false }),
    ).toEqual({ role: "EXTERNAL", pending: true });
  });

  it("never moves a Developer, whose seat is its own", () => {
    expect(
      admissionSeat({ requested: "DEVELOPER", fullSeatFree: false, liteSeatFree: false }),
    ).toEqual({ role: "DEVELOPER", pending: false });
  });

  describe("when the organization lands directory arrivals on a Lite Member seat", () => {
    /** @scenario "A SCIM create lands on a Lite Member seat when the organization chose Lite" */
    it("admits a member as a Lite Member though a full seat is free", () => {
      expect(
        admissionSeat({
          requested: "MEMBER",
          fullSeatFree: true,
          liteSeatFree: true,
          directorySeat: "LITE",
        }),
      ).toEqual({ role: "EXTERNAL", pending: false });
    });

    /** @scenario "A Lite directory seat with no Lite Member seat left holds the person pending" */
    it("holds the person pending when no Lite Member seat is left", () => {
      expect(
        admissionSeat({
          requested: "MEMBER",
          fullSeatFree: true,
          liteSeatFree: false,
          directorySeat: "LITE",
        }),
      ).toEqual({ role: "EXTERNAL", pending: true, waitsForLite: true });
    });

    /** @scenario "A directory group asserting the admin role still takes a free full seat" */
    it("keeps an asserted admin on a free full seat", () => {
      expect(
        admissionSeat({
          requested: "ADMIN",
          fullSeatFree: true,
          liteSeatFree: true,
          directorySeat: "LITE",
        }),
      ).toEqual({ role: "ADMIN", pending: false });
    });

    /** @scenario "A Lite directory seat leaves a Developer joiner seat alone" */
    it("never moves a Developer", () => {
      expect(
        admissionSeat({
          requested: "DEVELOPER",
          fullSeatFree: true,
          liteSeatFree: true,
          directorySeat: "LITE",
        }),
      ).toEqual({ role: "DEVELOPER", pending: false });
    });
  });
});
