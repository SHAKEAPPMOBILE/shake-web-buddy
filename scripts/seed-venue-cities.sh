#!/usr/bin/env bash
# Seed the cultural venues of SHAKE's main cities (see list-venues.mjs for why this runs from a computer, not the edge),
# then start the edge crawler for each. Needs SUPABASE_SERVICE_ROLE_KEY (the vault secret). Safe to re-run: venues are upserted.
#   SUPABASE_SERVICE_ROLE_KEY=... bash scripts/seed-venue-cities.sh
set -u
cd "$(dirname "$0")/.."
URL="${SUPABASE_URL:-https://mpgrjzubegorcijgfjri.supabase.co}"

# name | lat | lng | time zone  (names exactly as the app sends them)
CITIES='Porto|41.1579|-8.6291|Europe/Lisbon
Los Angeles|34.0522|-118.2437|America/Los_Angeles
San Francisco|37.7749|-122.4194|America/Los_Angeles
New York City|40.7128|-74.0060|America/New_York
Panama City|8.9824|-79.5199|America/Panama
Barcelona|41.3874|2.1686|Europe/Madrid
Madrid|40.4168|-3.7038|Europe/Madrid
Miami|25.7617|-80.1918|America/New_York
Dallas|32.7767|-96.7970|America/Chicago
Seattle|47.6062|-122.3321|America/Los_Angeles
Washington D.C.|38.9072|-77.0369|America/New_York
London|51.5074|-0.1278|Europe/London
Bogotá|4.7110|-74.0721|America/Bogota
Guadalajara|20.6597|-103.3496|America/Mexico_City
Dubai|25.2048|55.2708|Asia/Dubai
Mumbai|19.0760|72.8777|Asia/Kolkata
Bangalore|12.9716|77.5946|Asia/Kolkata
Chennai|13.0827|80.2707|Asia/Kolkata
Cairo|30.0444|31.2357|Africa/Cairo
Tokyo|35.6762|139.6503|Asia/Tokyo'

echo "$CITIES" | while IFS='|' read -r name lat lng tz; do
  echo "=== $name"
  ok=0
  for attempt in 1 2 3; do
    if node scripts/list-venues.mjs "$name" "$lat" "$lng" "$tz" 2>&1 | grep -E "venues with a website|loaded"; then ok=1; fi
    [ "$ok" = 1 ] && break
    echo "  (attempt $attempt found nothing, retrying)"; sleep 8
  done
  [ "$ok" = 1 ] && curl -s -m 30 -X POST "$URL/functions/v1/crawl-venues" -H "Authorization: Bearer $SUPABASE_SERVICE_ROLE_KEY" -H "Content-Type: application/json" \
    -d "{\"city\":\"$name\",\"lat\":$lat,\"lng\":$lng,\"tz\":\"$tz\",\"async\":true}" >/dev/null && echo "  crawl started"
done
echo ALL_DONE
