// Distances shown between members. Positions are city-level (SHAKE stores no precise location), so everything is "about".

/** Countries that measure everyday distance in miles. */
const MILE_REGIONS = new Set(["US", "GB", "LR", "MM"]);
const MILE_COUNTRY_NAMES = new Set(["usa", "united states", "united kingdom", "uk", "liberia", "myanmar"]);

/** Region of the device's language setting, e.g. "en-US" -> "US". Null when the setting has no region ("es", "pt"). */
function deviceRegion(): string | null {
  const langs = typeof navigator !== "undefined" ? [...(navigator.languages ?? []), navigator.language] : [];
  for (const l of langs) {
    const m = /^[a-z]{2,3}[-_]([A-Za-z]{2})\b/.exec(l ?? "");
    if (m) return m[1].toUpperCase();
  }
  return null;
}

/** Miles for the countries that use them (US, UK, Liberia, Myanmar), kilometres everywhere else. What counts is the country
 *  the member is in (their city), not the language of their phone: an English phone in Portugal still gets km. Only when the
 *  country isn't known does the device region decide. */
export function usesMiles(cityCountry?: string | null): boolean {
  if (cityCountry) return MILE_COUNTRY_NAMES.has(cityCountry.trim().toLowerCase());
  const region = deviceRegion();
  return !!region && MILE_REGIONS.has(region);
}

/** "In your city", "35 km" or "22 mi". Rounded: nobody needs more precision than a city can give. */
export function formatDistance(km: number, miles: boolean): string {
  if (km <= 0) return "In your city";
  const value = miles ? km * 0.621371 : km;
  const rounded = value < 100 ? Math.max(1, Math.round(value)) : Math.round(value / 5) * 5;
  return `${rounded.toLocaleString()} ${miles ? "mi" : "km"}`;
}
