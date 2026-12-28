/**
 * Build datasets/world-places.json, the city list behind the birthplace search.
 *
 * Source: GeoNames (https://www.geonames.org), licensed CC BY 4.0. Every
 * populated place with more than 1,000 people, plus seats of local government.
 *
 * Usage:
 *   npm run build:places                 download the current files
 *   npm run build:places -- --from DIR   use files already downloaded to DIR
 *
 * What is changed from the source: columns the site does not need are dropped,
 * coordinates are rounded to four decimals (about 11 metres), names are shown
 * in the Latin alphabet, and where two places would read identically their
 * county is added to the region.
 *
 * The two long text columns, `names` and `places`, are laid out for searching
 * in place: see src/lib/places/world-index.ts.
 */

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { inflateRawSync } from "node:zlib";
import { foldPlaceName } from "../src/lib/places/fold";

const BASE = "https://download.geonames.org/export/dump/";
const OUTPUT = join(process.cwd(), "datasets", "world-places.json");
/** Former and foreign names are kept for places at least this large. */
const ALTERNATE_NAMES_FROM_POPULATION = 15_000;

/** Region names that read badly after the city, e.g. "Washington, Washington, D.C.". */
const REGION_LABELS: Record<string, string> = { "US.DC": "District of Columbia" };
const COUNTRY_LABELS: Record<string, string> = { NL: "Netherlands", PS: "Palestinian Territories" };

/** Postal codes by GeoNames region code. US codes already are the postal code. */
const POSTAL_CODES: Record<string, Record<string, string>> = {
  AU: { "01": "ACT", "02": "NSW", "03": "NT", "04": "QLD", "05": "SA", "06": "TAS", "07": "VIC", "08": "WA" },
  CA: {
    "01": "AB", "02": "BC", "03": "MB", "04": "NB", "05": "NL", "07": "NS", "08": "ON",
    "09": "PE", "10": "QC", "11": "SK", "12": "YT", "13": "NT", "14": "NU",
  },
};
const postalCode = (country: string, region: string) =>
  country === "US" ? region : (POSTAL_CODES[country]?.[region] ?? "");

const fromIndex = process.argv.indexOf("--from");
const fromDir = fromIndex > -1 ? process.argv[fromIndex + 1] : undefined;

async function load(name: string): Promise<Buffer> {
  if (fromDir) return readFileSync(join(fromDir, name));
  const res = await fetch(BASE + name);
  if (!res.ok) throw new Error(`${name}: HTTP ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

/** Read one file out of a zip, so this runs on Windows without extra tools. */
function unzip(zip: Buffer, name: string): string {
  const end = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (end < 0) throw new Error("Not a zip file");
  let at = zip.readUInt32LE(end + 16);
  for (let i = zip.readUInt16LE(end + 10); i > 0; i--) {
    const [method, size] = [zip.readUInt16LE(at + 10), zip.readUInt32LE(at + 20)];
    const [nameLen, extraLen, noteLen] = [28, 30, 32].map((o) => zip.readUInt16LE(at + o));
    const local = zip.readUInt32LE(at + 42);
    if (zip.toString("utf8", at + 46, at + 46 + nameLen) === name) {
      const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
      const body = zip.subarray(start, start + size);
      return (method === 0 ? body : inflateRawSync(body)).toString("utf8");
    }
    at += 46 + nameLen + extraLen + noteLen;
  }
  throw new Error(`${name} is not in the zip`);
}

const rowsOf = (text: string) =>
  text.split("\n").filter((line) => line && !line.startsWith("#")).map((line) => line.replace(/\r$/, "").split("\t"));

interface Place {
  id: number;
  name: string;
  alternates: string[];
  lat: number;
  lon: number;
  country: string;
  region?: string;
  county?: string;
  postal: string;
  population: number;
  zone: string;
}

const OTHER_ALPHABETS = /[\p{Script=Arabic}\p{Script=Cyrillic}\p{Script=Greek}]/u;

/** "Ho Chi Minh City (HCMC)" without the note in brackets. */
const plain = (name: string | undefined) => name?.replace(/ \([^)]*\)$/, "");

/** Collect distinct entries and hand back their position. */
function table<T>(keyOf: (entry: T) => string) {
  const entries: T[] = [];
  const seen = new Map<string, number>();
  return {
    entries,
    index(entry: T): number {
      const key = keyOf(entry);
      let at = seen.get(key);
      if (at === undefined) {
        at = entries.push(entry) - 1;
        seen.set(key, at);
      }
      return at;
    },
  };
}

function alternatesFor(name: string, ascii: string, listed: string, population: number): string[] {
  const own = foldPlaceName(name);
  const kept = new Set<string>();
  const candidates = [ascii, ...(population >= ALTERNATE_NAMES_FROM_POPULATION ? listed.split(",") : [])];
  for (const candidate of candidates) {
    // Three capitals are an airport code ("LOS" is Lagos), except the one
    // people really use as a name.
    if (/^[A-Z]{3}$/.test(candidate) && candidate !== "NYC") continue;
    const folded = foldPlaceName(candidate);
    // Latin letters only: the form is in English. Skip anything a search for
    // the main name already finds.
    if (!/^[a-z0-9 ]{3,40}$/.test(folded) || folded.startsWith(own)) continue;
    kept.add(folded);
  }
  return [...kept].sort();
}

async function main() {
  const [zip, admin1, admin2, countryInfo] = await Promise.all([
    load("cities1000.zip"), load("admin1CodesASCII.txt"), load("admin2Codes.txt"), load("countryInfo.txt"),
  ]);
  const regionNames = new Map(rowsOf(admin1.toString("utf8")).map((r) => [r[0], r[1]]));
  const countyNames = new Map(rowsOf(admin2.toString("utf8")).map((r) => [r[0], r[1]]));
  const countryRows = new Map(rowsOf(countryInfo.toString("utf8")).map((r) => [r[0], { iso3: r[1], name: r[4] }]));

  const places: Place[] = rowsOf(unzip(zip, "cities1000.txt")).map((r) => {
    const population = Number(r[14]) || 0;
    const regionKey = `${r[8]}.${r[10]}`;
    const name = OTHER_ALPHABETS.test(r[1]) ? r[2] : r[1];
    return {
      id: Number(r[0]),
      name,
      alternates: alternatesFor(name, r[2], r[3], population),
      lat: Number(r[4]),
      lon: Number(r[5]),
      country: r[8],
      region: REGION_LABELS[regionKey] ?? plain(regionNames.get(regionKey)),
      county: plain(countyNames.get(`${regionKey}.${r[11]}`)),
      postal: postalCode(r[8], r[10]),
      population,
      zone: r[17],
    };
  });
  places.sort((a, b) => b.population - a.population || a.id - b.id);

  // Two Newports in England need telling apart; one London does not.
  const label = (p: Place) => [p.name, p.region, p.country].join("|");
  const counts = new Map<string, number>();
  for (const p of places) counts.set(label(p), (counts.get(label(p)) ?? 0) + 1);
  for (const p of places) {
    if ((counts.get(label(p)) ?? 0) > 1 && p.county && p.county !== p.region) {
      p.region = [p.county, p.region].filter(Boolean).join(", ");
    }
  }
  // Still identical after adding the county: keep the largest.
  const taken = new Set<string>();
  const kept = places.filter((p) => !taken.has(label(p)) && taken.add(label(p)));

  // "Mexico City, Mexico" rather than "Mexico City, Mexico City, Mexico".
  for (const p of kept) {
    if (!p.region || foldPlaceName(p.region) !== foldPlaceName(p.name)) continue;
    const short = { ...p, region: undefined };
    if (taken.has(label(short))) continue;
    taken.add(label(short));
    p.region = undefined;
  }

  const regions = table((r: { country: string; name: string; postal: string }) => `${r.country}|${r.name}`);
  const countries = table((code: string) => code);
  const zones = table((zone: string) => zone);
  const names = kept.map((p) => [foldPlaceName(p.name).replaceAll(" ", "_"), ...p.alternates, ""].join("|"));
  const facts = kept.map((p) =>
    [
      p.id,
      `${countries.index(p.country)}:${regions.index({ country: p.country, name: p.region ?? "", postal: p.postal })}`,
      p.name, zones.index(p.zone), p.lat.toFixed(4), p.lon.toFixed(4), p.population,
    ].join("\t")
  );
  const lines = (column: string[]) => `\n${column.join("\n")}\n`;

  const output = {
    source: "GeoNames, https://www.geonames.org",
    license: "CC BY 4.0, https://creativecommons.org/licenses/by/4.0/",
    retrieved: new Date().toISOString().slice(0, 10),
    format: {
      names: "One line per place, largest first: name with _ for spaces, then other names, each closed by |",
      places: "Same order: id, country:region, name, time zone, latitude, longitude, population",
    },
    regions: regions.entries.map((r) => [r.name, r.postal]),
    countries: countries.entries.map((code) => {
      const country = countryRows.get(code);
      if (!country) throw new Error(`Unknown country ${code}`);
      return [code, country.iso3, COUNTRY_LABELS[code] ?? country.name];
    }),
    zones: zones.entries,
    names: lines(names),
    places: lines(facts),
  };
  // One entry per line for the short lists, so changes to them can be reviewed.
  const body = Object.entries(output).map(([key, value]) => {
    const list = Array.isArray(value) ? `[\n${value.map((entry) => `  ${JSON.stringify(entry)}`).join(",\n")}\n ]` : "";
    return ` ${JSON.stringify(key)}: ${list || JSON.stringify(value)}`;
  });
  writeFileSync(OUTPUT, `{\n${body.join(",\n")}\n}\n`);
  console.log(
    `${kept.length} places, ${countries.entries.length} countries, ${zones.entries.length} time zones; ` +
      `${places.length - kept.length} indistinguishable duplicates dropped.`
  );
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
