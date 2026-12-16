import { describe, expect, it } from "vitest";

import {
  findRedactionMarkers,
  hasRedactionMarker,
  normalizePresidioMarkers,
  redactionMarkerRanges,
} from "../markers";

describe("findRedactionMarkers", () => {
  describe("given plain markers", () => {
    it("counts each known entity", () => {
      const counts = findRedactionMarkers(
        "call [PHONE_NUMBER] or [PHONE_NUMBER], mail <EMAIL_ADDRESS>",
      );

      expect(Object.fromEntries(counts)).toEqual({ PHONE_NUMBER: 2, EMAIL_ADDRESS: 1 });
    });

    it("ignores bracketed text that names no entity", () => {
      expect(findRedactionMarkers("[INFO] <div> [DEBUG_2]").size).toBe(0);
    });
  });

  describe("given numbered markers", () => {
    it("counts them under the entity they number", () => {
      const counts = findRedactionMarkers("[PERSON_1] met [PERSON_12] at <LOCATION_3>");

      expect(Object.fromEntries(counts)).toEqual({ PERSON: 2, LOCATION: 1 });
    });

    it("keeps an entity whose own name has an underscore", () => {
      const counts = findRedactionMarkers("[US_SSN_2] and [IN_VEHICLE_REGISTRATION_10]");

      expect(Object.fromEntries(counts)).toEqual({ US_SSN: 1, IN_VEHICLE_REGISTRATION: 1 });
    });

    it("counts the model's own types under the entity they stand for", () => {
      const counts = findRedactionMarkers(
        "[NAME_1] lives at [ADDRESS_1], mail [EMAIL_1], call [PHONE_NUMBER_2] or [PHONE_1]",
      );

      expect(Object.fromEntries(counts)).toEqual({
        PERSON: 1,
        LOCATION: 1,
        EMAIL_ADDRESS: 1,
        PHONE_NUMBER: 2,
      });
    });

    it("ignores a numbered marker naming no known type", () => {
      expect(hasRedactionMarker("step [STEP_1], ticket [TICKET_42], [NAME_0]")).toBe(false);
    });

    it("needs the number for the model's own types", () => {
      expect(hasRedactionMarker("Dear [NAME], see [ADDRESS]")).toBe(false);
    });
  });
});

describe("normalizePresidioMarkers", () => {
  it("rewrites angle markers to brackets", () => {
    expect(normalizePresidioMarkers("hi <PERSON>")).toBe("hi [PERSON]");
  });

  it("keeps a numbered marker's number", () => {
    expect(normalizePresidioMarkers("hi <PERSON_2> <NAME_1>")).toBe("hi [PERSON_2] [NAME_1]");
  });

  it("leaves unknown angle content alone", () => {
    expect(normalizePresidioMarkers("<TICKET_1> <NAME> <div>")).toBe("<TICKET_1> <NAME> <div>");
  });
});

describe("redactionMarkerRanges", () => {
  describe("given bracket, angle and wrapped markers", () => {
    it("covers each marker, and the wrapping brackets when it is wrapped", () => {
      const text = "a [PERSON] b <EMAIL_ADDRESS> c <[PERSON]> d [PERSON]>";

      const ranges = redactionMarkerRanges(text).map((r) => text.slice(r.start, r.end));

      expect(ranges).toEqual(["[PERSON]", "<EMAIL_ADDRESS>", "<[PERSON]>", "[PERSON]"]);
    });
  });

  describe("given bracketed text that names no entity", () => {
    it("covers nothing", () => {
      expect(redactionMarkerRanges("[INFO] <div> [DEBUG_2]")).toEqual([]);
      expect(redactionMarkerRanges(undefined)).toEqual([]);
    });
  });
});
