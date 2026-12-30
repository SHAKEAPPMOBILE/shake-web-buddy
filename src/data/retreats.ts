/**
 * Upcoming SHAKE retreats, shown on /retreats.
 *
 * Prices are per person for the whole stay, in EUR. The booking endpoint keeps its own copy so a
 * visitor can't change what they pay: when you edit slugs or prices here, edit
 * supabase/functions/reserve-retreat/index.ts too.
 */
export type RetreatRoom = "shared" | "private";

export interface Retreat {
  slug: string;
  place: string;
  region: string;
  dates: string;
  nights: number;
  summary: string;
  prices: Record<RetreatRoom, number>;
  included: string[];
  notIncluded: string[];
  gettingThere: string;
  /** Background of the detail panel; matches the sky in the illustration. */
  tint: string;
  imageAlt: string;
}

export const ROOM_LABELS: Record<RetreatRoom, string> = {
  shared: "Shared room",
  private: "Private room",
};

export const RETREATS: Retreat[] = [
  {
    slug: "puerto-escondido",
    place: "Puerto Escondido",
    region: "Oaxaca, Mexico",
    dates: "11–15 March 2027",
    nights: 4,
    summary:
      "Four nights in La Punta, the calm corner of a famous surf town. The whole eco retreat is ours: a palm-roofed yoga shala with an ocean view, a pool, a garden and a plant-based kitchen.",
    prices: { shared: 890, private: 1090 },
    included: [
      "4 nights, with the place to ourselves",
      "Plant-based breakfast, lunch and dinner",
      "Open-air yoga shala and equipment",
      "Pool, garden and shared spaces",
    ],
    notIncluded: ["Flights and airport transfers", "Surf lessons, massage and temazcal (bookable there)"],
    gettingThere: "About 10 km from Puerto Escondido airport (PXM).",
    tint: "#FEE0C4",
    imageAlt: "Illustration of a surfer riding a large blue wave beside a thatched shelter at sunset",
  },
  {
    slug: "orxeta",
    place: "Orxeta",
    region: "Alicante, Spain",
    dates: "22–25 March 2027",
    nights: 3,
    summary:
      "A long pause in the hills behind the Costa Blanca. Slow breakfasts, time by the pool, yoga, and mountains on one side with the beach a short taxi ride away on the other.",
    prices: { shared: 810, private: 990 },
    included: [
      "3 nights in the villa",
      "Breakfast and lunch every day",
      "Coffee, tea and water all day",
      "Pool, yoga room and villa facilities",
    ],
    notIncluded: ["Flights and airport transfers", "Dinners, which we'll go out for together"],
    gettingThere: "About 40 minutes by car from Alicante airport (ALC).",
    tint: "#FDEBC0",
    imageAlt: "Illustration of three people sitting by a villa pool with lemon trees and purple mountains",
  },
  {
    slug: "koh-lanta",
    place: "Koh Lanta",
    region: "Krabi, Thailand",
    dates: "4–11 April 2027",
    nights: 7,
    summary:
      "A full week on a Thai island, sleeping in garden and pool bungalows about 100 m from the beach. The big days out are already in the price: a speedboat, a national park and a cooking class.",
    prices: { shared: 1690, private: 2090 },
    included: [
      "7 nights in an air-conditioned bungalow",
      "Daily meals, except two dinners out and lunch on arrival and departure days",
      "Snorkelling trip by speedboat",
      "National park tour and Thai cooking class",
      "Yoga space and equipment",
    ],
    notIncluded: ["Flights", "Two dinners out on the island"],
    gettingThere: "About 2 hours from Krabi airport (KBV), including a ferry.",
    tint: "#FDD9D3",
    imageAlt: "Illustration of friends in a longtail boat between green limestone islands under a pink sun",
  },
];
