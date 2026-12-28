/**
 * Birthplace search over a bundled world city list.
 *
 * About 172,000 places from GeoNames (https://www.geonames.org, CC BY 4.0),
 * built by scripts/build-world-places.ts. The search runs on this server: what
 * a visitor types is never sent to an outside service, and no API key or quota
 * is involved.
 *
 * The list is imported rather than read from disk for the reason given in
 * lib/sabian/index.ts: a runtime file read can be missed by Next's file tracer
 * and then fail only in production.
 *
 * It stays as two long texts with one line per place, and only the lines that
 * match are unpacked. The site runs on a small machine that sleeps when idle
 * and wakes for the next visitor, so that visitor's first search must not pay
 * for unpacking all 172,000.
 */

import dataset from "../../../datasets/world-places.json";
import { foldPlaceName } from "@/lib/places/fold";
import type { PlaceResult } from "@/lib/types";

/** Other names people write for a country, beyond its name and ISO codes. */
const COUNTRY_ALIASES: Record<string, string> = {
  GB: "uk great britain",
  US: "america",
  AE: "uae",
  CD: "drc zaire",
  CI: "cote divoire",
  CZ: "czech republic",
  LK: "ceylon",
  MM: "burma",
  NL: "holland",
  SZ: "swaziland",
  TR: "turkiye",
  VN: "viet nam",
};

const FILLER = new Set(["the", "of", "and"]);

/**
 * How strongly each kind of match counts, on the same scale as log10 of the
 * population. A place really called this comes first, but a famous former name
 * ("Bombay") or a far bigger city that starts this way still outranks a
 * village.
 */
const MATCH = {
  exact: 4,
  /** Two or three letters are more likely the start of something longer. */
  exactShort: 2.5,
  /** The text is a country's name: "Guam", "Puerto Rico". */
  inCountry: 3.5,
  otherName: 2,
  inRegion: 1.5,
  start: 1,
  laterWord: 0.3,
  otherNameStart: -3,
};
/** Shorter than this, half-typed former names produce more noise than help. */
const MIN_OTHER_NAME_START = 4;
/** Most places to offer just for being in the region or country named. */
const MAX_INSIDE = 3;
/** "saint john newfoundland and labrador canada" */
const MAX_GUESSED_WORDS = 5;

/** A text with one line per place, largest place first, opened and closed by \n. */
class Lines {
  /** Where each line begins, plus one entry for the end of the text. */
  private readonly starts: number[] = [];

  constructor(private readonly text: string) {
    for (let at = 0; at >= 0; at = text.indexOf("\n", at + 1)) this.starts.push(at + 1);
  }

  get count(): number {
    return this.starts.length - 1;
  }

  line(i: number): string {
    return this.text.slice(this.starts[i], this.starts[i + 1] - 1);
  }

  /** The lines containing this text, in order. A leading \n means "starts with". */
  *containing(pattern: string): Generator<number> {
    let at = this.text.indexOf(pattern);
    while (at >= 0) {
      const i = this.lineAt(at + 1);
      yield i;
      at = this.text.indexOf(pattern, this.starts[i + 1] - 1);
    }
  }

  private lineAt(position: number): number {
    let [low, high] = [0, this.count - 1];
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if (this.starts[middle] <= position) low = middle;
      else high = middle - 1;
    }
    return low;
  }
}

/** A region or country. */
interface Area {
  name: string;
  folded: string;
  /** Every word and code that can stand for it after a comma. */
  words: string[];
}

interface World {
  names: Lines;
  places: Lines;
  regions: Area[];
  countries: Area[];
}

const words = (text: string) => foldPlaceName(text).split(" ").filter(Boolean);
const area = (name: string, codes: string): Area => ({
  name,
  folded: foldPlaceName(name),
  words: words(`${name} ${codes}`),
});

let loaded: World | undefined;

function world(): World {
  loaded ??= {
    names: new Lines(dataset.names),
    places: new Lines(dataset.places),
    regions: dataset.regions.map(([name, code]) => area(name, code)),
    countries: dataset.countries.map(([iso2, iso3, name]) =>
      area(name, `${iso2} ${iso3} ${COUNTRY_ALIASES[iso2] ?? ""}`)
    ),
  };
  return loaded;
}

interface Entry {
  place: PlaceResult;
  region: Area;
  country: Area;
  /** log10 of the population. */
  weight: number;
}

function entryAt(w: World, i: number): Entry {
  const [id, where, displayName, zone, latitude, longitude, population] = w.places.line(i).split("\t");
  const [countryIndex, regionIndex] = where.split(":");
  const country = w.countries[Number(countryIndex)];
  const region = w.regions[Number(regionIndex)];
  return {
    place: {
      id: `gn-${id}`,
      displayName,
      region: region.name || undefined,
      country: country.name,
      latitude: Number(latitude),
      longitude: Number(longitude),
      timezone: dataset.zones[Number(zone)],
    },
    region,
    country,
    weight: Math.log10(Number(population) + 1),
  };
}

/** One way to read what was typed: a place name, and where it is. */
interface Reading {
  name: string;
  qualifiers: string[];
  /** True when the split between name and region is our guess, not a comma. */
  guessed: boolean;
}

function readingsOf(query: string): Reading[] {
  const [head, ...rest] = query.split(",");
  const typed = words(head);
  if (typed.length === 0) return [];
  const where = (list: string[]) => list.filter((word) => !FILLER.has(word));
  const after = where(rest.flatMap(words));
  const readings: Reading[] = [{ name: typed.join(" "), qualifiers: after, guessed: false }];
  // "london ontario", "portland or", "new york ny usa"
  for (let split = typed.length - 1; split > 0 && typed.length - split <= MAX_GUESSED_WORDS; split--) {
    readings.push({
      name: typed.slice(0, split).join(" "),
      qualifiers: [...where(typed.slice(split)), ...after],
      guessed: true,
    });
  }
  return readings;
}

/** Each kind of match, with the places that match that way, largest first. */
function* scansFor(
  w: World,
  { name, guessed }: Reading
): Generator<{ score: number; found: Generator<number>; most?: number }> {
  const own = name.replaceAll(" ", "_");
  yield { score: name.length > 3 ? MATCH.exact : MATCH.exactShort, found: w.names.containing(`\n${own}|`) };
  yield { score: MATCH.otherName, found: w.names.containing(`|${name}|`) };
  // A guessed split is only believable when it leaves a complete name.
  if (guessed) return;
  yield { score: MATCH.start, found: w.names.containing(`\n${own}`) };
  yield { score: MATCH.laterWord, found: w.names.containing(`_${own}`) };
  if (name.length >= MIN_OTHER_NAME_START) {
    yield { score: MATCH.otherNameStart, found: w.names.containing(`|${name}`) };
  }
  for (const [i, country] of w.countries.entries()) {
    if (country.folded === name) {
      yield { score: MATCH.inCountry, found: w.places.containing(`\t${i}:`), most: MAX_INSIDE };
    }
  }
  for (const [i, region] of w.regions.entries()) {
    if (region.folded === name) {
      yield { score: MATCH.inRegion, found: w.places.containing(`:${i}\t`), most: MAX_INSIDE };
    }
  }
}

/**
 * Do "Ontario", "ON" or "rhode island" describe where this place is? "whole"
 * means every word fits completely, "part" that it may still be being typed.
 */
function locate({ region, country }: Entry, qualifiers: string[]): "whole" | "part" | "no" {
  if (qualifiers.length === 0) return "whole";
  const around = [...region.words, ...country.words];
  if (qualifiers.every((q) => around.includes(q))) return "whole";
  return qualifiers.every((q) => around.some((word) => word.startsWith(q))) ? "part" : "no";
}

type Scores = Map<string, { place: PlaceResult; score: number }>;

function keepBest(scores: Scores, place: PlaceResult, score: number) {
  if (score > (scores.get(place.id)?.score ?? -Infinity)) scores.set(place.id, { place, score });
}

function matchesFor(w: World, reading: Reading, limit: number): Scores {
  const matches = { whole: new Map() as Scores, part: new Map() as Scores };
  for (const { score, found, most = limit } of scansFor(w, reading)) {
    const taken = { whole: 0, part: 0 };
    for (const i of found) {
      const entry = entryAt(w, i);
      const fit = locate(entry, reading.qualifiers);
      if (fit === "no" || taken[fit] === most) continue;
      keepBest(matches[fit], entry.place, score + entry.weight);
      // Places come largest first, so later ones can only score lower.
      if (++taken[fit] === most && fit === "whole") break;
    }
  }
  // "MA" is Massachusetts; only without one could it be the start of Maryland.
  return matches.whole.size > 0 ? matches.whole : matches.part;
}

function best(w: World, readings: Reading[], limit: number): PlaceResult[] {
  const scores: Scores = new Map();
  for (const reading of readings) {
    for (const { place, score } of matchesFor(w, reading, limit).values()) keepBest(scores, place, score);
  }
  return [...scores.values()]
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map(({ place }) => place);
}

export function searchWorldPlaces(query: string, limit: number): PlaceResult[] {
  const readings = readingsOf(query);
  if (readings.length === 0) return [];
  const w = world();
  const found = best(w, readings, limit);
  if (found.length > 0 || readings[0].qualifiers.length === 0) return found;
  // "Prague, Czechoslovakia": the city is still there even if the country, as
  // it was named on the birth certificate, is not.
  return best(w, [{ ...readings[0], qualifiers: [] }], limit);
}

export function getWorldPlace(id: string): PlaceResult | null {
  const number = /^gn-([1-9]\d{0,9})$/.exec(id)?.[1];
  if (!number) return null;
  const w = world();
  const [i] = w.places.containing(`\n${number}\t`);
  return i === undefined ? null : entryAt(w, i).place;
}

/** Every place in the list. For checks; the site itself only searches. */
export function worldPlaces(): PlaceResult[] {
  const w = world();
  return Array.from({ length: w.places.count }, (_, i) => entryAt(w, i).place);
}
