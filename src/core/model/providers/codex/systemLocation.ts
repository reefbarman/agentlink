import * as fs from "node:fs";

import type { CoreWebApproximateLocation } from "@agentlink/protocol/web-access-policy";

/**
 * The tz database's own timezone-to-country tables, shipped with macOS and
 * most Linux distributions. `zone.tab` has one country per zone;
 * `zone1970.tab` may list several, and the first is the main one.
 */
const ZONE_TABLE_PATHS = [
  "/usr/share/zoneinfo/zone.tab",
  "/usr/share/zoneinfo/zone1970.tab",
];

let cachedZoneCountries: ReadonlyMap<string, string> | undefined;

export function parseZoneTable(text: string): Map<string, string> {
  const countries = new Map<string, string>();
  for (const line of text.split("\n")) {
    if (!line || line.startsWith("#")) continue;
    const [codes, , zone] = line.split("\t");
    const country = codes?.split(",")[0]?.trim();
    if (zone && country && /^[A-Z]{2}$/.test(country)) {
      countries.set(zone.trim(), country);
    }
  }
  return countries;
}

function systemZoneCountries(): ReadonlyMap<string, string> {
  if (cachedZoneCountries) return cachedZoneCountries;
  for (const path of ZONE_TABLE_PATHS) {
    try {
      const countries = parseZoneTable(fs.readFileSync(path, "utf8"));
      if (countries.size > 0) {
        cachedZoneCountries = countries;
        return countries;
      }
    } catch {
      // Not every system ships the table (Windows does not).
    }
  }
  cachedZoneCountries = new Map();
  return cachedZoneCountries;
}

/**
 * Approximate location from this computer's timezone, without network access
 * or permissions: the IANA timezone and the country it belongs to. Returns
 * nothing when the country is unknown (for example UTC, or no zone table),
 * because a timezone alone does not change provider ranking.
 */
export function detectSystemApproximateLocation(
  options: {
    timeZone?: string;
    zoneCountries?: ReadonlyMap<string, string>;
  } = {},
): CoreWebApproximateLocation | undefined {
  let timeZone = options.timeZone;
  if (timeZone === undefined) {
    try {
      timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    } catch {
      return undefined;
    }
  }
  if (!timeZone) return undefined;
  const country = (options.zoneCountries ?? systemZoneCountries()).get(
    timeZone,
  );
  return country ? { country, timezone: timeZone } : undefined;
}
