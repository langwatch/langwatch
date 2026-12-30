/**
 * A saved Google Cloud location as a staff read may repeat it (ADR-202). The field is free text on
 * older rows, so only the closed shape of a region name leaves; anything else reads "invalid".
 */
const REGION =
  /^(?:africa|asia|australia|europe|me|northamerica|southamerica|us)-(?:north|south|east|west|central|northeast|northwest|southeast|southwest)[1-9][0-9]?$/;

/** The locations that name no single region. */
const MULTI_REGIONS: ReadonlySet<string> = new Set(["global", "us", "eu"]);

export function reportedGoogleRegionOf({ location }: { location: string }): string {
  return MULTI_REGIONS.has(location) || REGION.test(location) ? location : "invalid";
}
