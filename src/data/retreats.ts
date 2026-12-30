/**
 * Upcoming SHAKE retreats, shown on /retreats.
 *
 * Prices are per person for the whole stay, in EUR. The booking endpoint keeps its own copy so a
 * visitor can't change what they pay: when you edit slugs or prices here, edit
 * supabase/functions/reserve-retreat/index.ts too.
 */
export type RetreatRoom = "shared" | "private";

export interface RetreatPhoto {
  src: string;
  alt: string;
  /** Creative Commons licenses require the author, license and source. */
  credit: { author: string; license: string; licenseUrl: string; source: string };
}

export interface RetreatVenue {
  name: string;
  about: string;
  facts: string[];
  website: string;
  /** The venue's own public account or video, shown with the platform's official embed. */
  media: { kind: "instagram"; handle: string } | { kind: "youtube"; id: string };
}

export interface Retreat {
  slug: string;
  place: string;
  country: string;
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
  /** Real photos of the area, the first one shown large. Add the venue's own photos here once they agree. */
  photos: RetreatPhoto[];
  venue: RetreatVenue;
}

export const ROOM_LABELS: Record<RetreatRoom, string> = {
  shared: "Shared room",
  private: "Private room",
};

export const RETREATS: Retreat[] = [
  {
    slug: "puerto-escondido",
    place: "Puerto Escondido",
    country: "Mexico",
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
    photos: [
      {
        src: "/images/retreats/puerto-escondido-1.webp",
        alt: "People on the beach at La Punta Zicatela at sunset",
        credit: { author: "Anna Bertho", license: "CC BY-SA 4.0", licenseUrl: "https://creativecommons.org/licenses/by-sa/4.0", source: "https://commons.wikimedia.org/wiki/File:Punta_Zicatela,_Puerto_Escondido.jpg" },
      },
      {
        src: "/images/retreats/puerto-escondido-2.webp",
        alt: "A paddleboarder on a pink sea at sunset, Zicatela Beach",
        credit: { author: "Adam Jones", license: "CC BY-SA 2.0", licenseUrl: "https://creativecommons.org/licenses/by-sa/2.0", source: "https://commons.wikimedia.org/wiki/File:Beach_Scene_at_Sunset_-_Zicatela_Beach_-_Puerto_Escondido_-_Oaxaca_-_Mexico_-_05_(6533468267).jpg" },
      },
      {
        src: "/images/retreats/puerto-escondido-3.webp",
        alt: "Waves rolling in at sunset, Zicatela Beach",
        credit: { author: "Adam Jones", license: "CC BY-SA 2.0", licenseUrl: "https://creativecommons.org/licenses/by-sa/2.0", source: "https://commons.wikimedia.org/wiki/File:Surf_at_Sunset_-_Zicatela_Beach_-_Puerto_Escondido_-_Oaxaca_-_Mexico_(6533419239).jpg" },
      },
    ],
    venue: {
      name: "Barbarenas",
      about: "An eco retreat in La Punta, built by hand with earth and wood.",
      facts: [
        "Three cabañas, three private rooms and a three-bed dorm",
        "Cabañas and private rooms have their own bathroom, and private rooms have a desk",
        "Open-air yoga shala with an ocean view, for up to 16 people",
        "Natural pool, garden and hammocks",
      ],
      website: "https://barbarenas.mx/en/",
      media: { kind: "instagram", handle: "barbarenas" },
    },
  },
  {
    slug: "orxeta",
    place: "Orxeta",
    country: "Spain",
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
    photos: [
      {
        src: "/images/retreats/orxeta-1.webp",
        alt: "Palm trees and a citrus garden in Orxeta with mountains behind",
        credit: { author: "Ximonic (Simo Räsänen)", license: "CC BY-SA 4.0", licenseUrl: "https://creativecommons.org/licenses/by-sa/4.0", source: "https://commons.wikimedia.org/wiki/File:Garden_landscape_in_Orxeta,_Alicante,_Valencia,_Spain,_2020_January.jpg" },
      },
      {
        src: "/images/retreats/orxeta-2.webp",
        alt: "A street of orange and white houses in Orxeta, with the bell tower at the end",
        credit: { author: "PiotrMig", license: "CC BY-SA 4.0", licenseUrl: "https://creativecommons.org/licenses/by-sa/4.0", source: "https://commons.wikimedia.org/wiki/File:Calle_Santo_Tomas,_Orxeta.jpg" },
      },
      {
        src: "/images/retreats/orxeta-3.webp",
        alt: "The Amadorio reservoir near Orxeta, with mountains around it",
        credit: { author: "Marina Sanz Biendicho", license: "CC BY 2.0", licenseUrl: "https://creativecommons.org/licenses/by/2.0", source: "https://commons.wikimedia.org/wiki/File:Embalse_del_Amadorio,_Orxeta.jpg" },
      },
    ],
    venue: {
      name: "Villa Dorothea",
      about: "A villa in the quiet hills of Orxeta, made for groups.",
      facts: [
        "15 rooms, for up to 26 guests",
        "Private pool and sunny terraces",
        "Indoor space for yoga and workshops",
        "Mediterranean food from a local chef",
      ],
      website: "https://villadorothearetreat.com/",
      media: { kind: "instagram", handle: "villadorothearetreat" },
    },
  },
  {
    slug: "koh-lanta",
    place: "Koh Lanta",
    country: "Thailand",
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
    photos: [
      {
        src: "/images/retreats/koh-lanta-1.webp",
        alt: "A longtail boat at sunset off Klong Khong Beach, Koh Lanta",
        credit: { author: "Stefan Fussan", license: "CC BY-SA 3.0", licenseUrl: "https://creativecommons.org/licenses/by-sa/3.0", source: "https://commons.wikimedia.org/wiki/File:Ko_Lanta_-_Klong_Khong_Beach_-_0043.jpg" },
      },
      {
        src: "/images/retreats/koh-lanta-2.webp",
        alt: "Palm trees and beach huts on Klong Khong Beach, Koh Lanta",
        credit: { author: "Marcin Konsek", license: "CC BY-SA 4.0", licenseUrl: "https://creativecommons.org/licenses/by-sa/4.0", source: "https://commons.wikimedia.org/wiki/File:2016_Prowincja_Krabi,_Ko_Lanta_Yai,_Plaża_Klong_Khong_(16).jpg" },
      },
      {
        src: "/images/retreats/koh-lanta-3.webp",
        alt: "Green hills and cliffs above the sea in Mu Ko Lanta National Park",
        credit: { author: "Krzysztof Golik", license: "CC BY-SA 4.0", licenseUrl: "https://creativecommons.org/licenses/by-sa/4.0", source: "https://commons.wikimedia.org/wiki/File:Mu_Ko_Lanta_NP_(26).jpg" },
      },
    ],
    venue: {
      name: "Lucia Yoga Thailand Retreat Center",
      about: "Tropical bungalows around a pool and garden, about 100 m from the beach.",
      facts: [
        "19 bungalows, each with its own bathroom and air conditioning",
        "Open-air 70 m² yoga shala, which also hosts local classes in the mornings",
        "Pool, garden, restaurant and bar",
        "Wi-Fi across the venue and in the bungalows",
      ],
      website: "https://www.luciayoga.com/yoga-retreat-venue-thailand/",
      media: { kind: "youtube", id: "9BZ-l-1NZdY" },
    },
  },
];
