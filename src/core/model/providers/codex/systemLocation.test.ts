import { describe, expect, it } from "vitest";
import {
  detectSystemApproximateLocation,
  parseZoneTable,
} from "./systemLocation.js";

const ZONE_TAB = [
  "# tzdb timezone descriptions",
  "AU\t-2728+15302\tAustralia/Brisbane\tQueensland (most areas)",
  "GB\t+513030-0000731\tEurope/London",
  "AU,AQ\t-3352+15113\tAustralia/Sydney\tNew South Wales (most areas)",
  "",
].join("\n");

describe("detectSystemApproximateLocation", () => {
  const zoneCountries = parseZoneTable(ZONE_TAB);

  it("maps the timezone to its country", () => {
    expect(
      detectSystemApproximateLocation({
        timeZone: "Australia/Brisbane",
        zoneCountries,
      }),
    ).toEqual({ country: "AU", timezone: "Australia/Brisbane" });
    expect(
      detectSystemApproximateLocation({
        timeZone: "Australia/Sydney",
        zoneCountries,
      }),
    ).toEqual({ country: "AU", timezone: "Australia/Sydney" });
  });

  it("returns nothing when the country is unknown", () => {
    for (const timeZone of ["UTC", "Etc/GMT+5", ""]) {
      expect(
        detectSystemApproximateLocation({ timeZone, zoneCountries }),
      ).toBeUndefined();
    }
  });

  it("returns nothing without a zone table", () => {
    expect(
      detectSystemApproximateLocation({
        timeZone: "Europe/London",
        zoneCountries: new Map(),
      }),
    ).toBeUndefined();
  });
});
