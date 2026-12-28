import { describe, expect, it } from "vitest";
import { foldPlaceName } from "@/lib/places/fold";
import { getWorldPlace, searchWorldPlaces, worldPlaces } from "@/lib/places/world-index";
import { isValidTimezone, localToUtc } from "@/lib/time/birthtime";

const label = (p: { displayName: string; region?: string; country?: string }) =>
  [p.displayName, p.region, p.country].filter(Boolean).join(", ");
const first = (query: string) => {
  const [top] = searchWorldPlaces(query, 6);
  return top ? label(top) : "nothing found";
};

describe("birthplace search: what people type", () => {
  it.each([
    // The city alone: the one most people mean comes first.
    ["Chicago", "Chicago, Illinois, United States"],
    ["houston", "Houston, Texas, United States"],
    ["London", "London, England, United Kingdom"],
    ["New York", "New York City, New York, United States"],
    ["Mexico City", "Mexico City, Mexico"],
    ["Redondo Beach", "Redondo Beach, California, United States"],
    ["Brooklyn", "Brooklyn, New York, United States"],
    // With a state, province or country, with or without the comma.
    ["London, England", "London, England, United Kingdom"],
    ["London, UK", "London, England, United Kingdom"],
    ["London, Ontario", "London, Ontario, Canada"],
    ["london ontario", "London, Ontario, Canada"],
    ["Paris, Texas", "Paris, Texas, United States"],
    ["paris france", "Paris, Île-de-France, France"],
    ["Springfield, IL", "Springfield, Illinois, United States"],
    ["portland maine", "Portland, Maine, United States"],
    ["Newport, Rhode Island", "Newport, Rhode Island, United States"],
    ["Vancouver, WA, USA", "Vancouver, Washington, United States"],
    ["Washington, D.C.", "Washington, District of Columbia, United States"],
    ["Perth, Scotland", "Perth, Scotland, United Kingdom"],
    ["Newcastle, NSW", "Newcastle, New South Wales, Australia"],
    ["Hamilton, ON", "Hamilton, Ontario, Canada"],
    // Saint, St and St. are the same word.
    ["St. Louis", "St. Louis, Missouri, United States"],
    ["saint louis", "St. Louis, Missouri, United States"],
    ["Ft Worth", "Fort Worth, Texas, United States"],
    // Accents optional, in either direction.
    ["sao paulo", "São Paulo, Brazil"],
    ["Łódź", "Łódź, Łódź Voivodeship, Poland"],
    ["lodz", "Łódź, Łódź Voivodeship, Poland"],
    ["haiku hawaii", "Haʻikū, Hawaii, United States"],
    ["ewa beach", "‘Ewa Beach, Hawaii, United States"],
    // Former and English names, as they appear on older birth certificates.
    ["Bombay", "Mumbai, Maharashtra, India"],
    ["Saigon", "Ho Chi Minh City, Vietnam"],
    ["Leningrad", "Saint Petersburg, Russia"],
    ["Cologne", "Köln, North Rhine-Westphalia, Germany"],
    ["Kiev", "Kyiv, Kyiv City, Ukraine"],
  ])("%s -> %s", (query, expected) => {
    expect(first(query)).toBe(expected);
  });

  it.each([
    // A place really called this beats a bigger one that merely used to be.
    ["Manhattan", "Manhattan, New York, United States"],
    ["Franklin", "Franklin, Tennessee, United States"],
    ["Salisbury", "Salisbury, England, United Kingdom"],
    ["Bethlehem, PA", "Bethlehem, Pennsylvania, United States"],
    ["washington dc", "Washington, District of Columbia, United States"],
    // Airport codes must not hijack a half-typed name.
    ["los", "Los Angeles, California, United States"],
    ["NYC", "New York City, New York, United States"],
    // A state, island or country on its own offers its largest city.
    ["Puerto Rico", "San Juan, Puerto Rico"],
    ["Georgia, USA", "Atlanta, Georgia, United States"],
    ["Mexico", "Mexico City, Mexico"],
  ])("ranks %s -> %s", (query, expected) => {
    expect(first(query)).toBe(expected);
  });

  it("offers places in Guam for Guam", () => {
    expect(searchWorldPlaces("Guam", 3).map((p) => p.country)).toEqual(["Guam", "Guam", "Guam"]);
  });

  it("does not let a country crowd out towns with the same name", () => {
    const peru = searchWorldPlaces("Peru", 6).map(label);
    expect(peru[0]).toBe("Lima, Lima Province, Peru");
    expect(peru).toContain("Peru, Indiana, United States");
  });

  it("offers towns called Victoria before cities in the state of Victoria", () => {
    const victoria = searchWorldPlaces("Victoria", 6);
    expect(victoria[0].displayName).toBe("Victoria");
    expect(victoria.map(label)).toContain("Victoria, British Columbia, Canada");
  });

  it("takes a full state code at its word", () => {
    expect(searchWorldPlaces("Cambridge, MA", 1).map(label)).toEqual(["Cambridge, Massachusetts, United States"]);
    expect(new Set(searchWorldPlaces("Portland, OR", 6).map((p) => p.region))).toEqual(new Set(["Oregon"]));
    expect(first("bethlehem pa")).toBe("Bethlehem, Pennsylvania, United States");
  });

  it("finds small towns", () => {
    expect(first("Marfa, Texas")).toBe("Marfa, Texas, United States");
    expect(first("Glastonbury, England")).toBe("Glastonbury, England, United Kingdom");
  });

  it("still offers the city when the country no longer exists", () => {
    expect(first("Prague, Czechoslovakia")).toBe("Prague, Czechia");
    expect(first("Belgrade, Yugoslavia")).toContain("Belgrade");
  });

  it("suggests as you type", () => {
    expect(first("Los Ang")).toBe("Los Angeles, California, United States");
    expect(first("san")).not.toContain("Shanghai");
    expect(searchWorldPlaces("philad", 6).map(label)).toContain("Philadelphia, Pennsylvania, United States");
  });

  it("returns nothing for blank or unknown text, and respects the limit", () => {
    expect(searchWorldPlaces("", 6)).toEqual([]);
    expect(searchWorldPlaces("  ,, ", 6)).toEqual([]);
    expect(searchWorldPlaces("zzqxv", 6)).toEqual([]);
    expect(searchWorldPlaces("Springfield", 3)).toHaveLength(3);
  });

  it("never offers the made-up test towns", () => {
    expect(searchWorldPlaces("Testvale", 6)).toEqual([]);
    expect(searchWorldPlaces("Fictionalia", 6)).toEqual([]);
  });
});

describe("birthplace search: a choice survives the round trip", () => {
  it("finds the same place again by its id", () => {
    const [chicago] = searchWorldPlaces("Chicago", 1);
    expect(chicago.id).toMatch(/^gn-\d+$/);
    expect(getWorldPlace(chicago.id)).toEqual(chicago);
    expect(chicago.timezone).toBe("America/Chicago");
    expect(chicago.latitude).toBeCloseTo(41.85, 1);
    expect(chicago.longitude).toBeCloseTo(-87.65, 1);
  });

  it.each(["", "gn-", "gn-0", "gn-abc", "gn-1e3", "gn--5", "gn-999999999999", "london-uk", "__proto__"])(
    "rejects the id %j",
    (id) => {
      expect(getWorldPlace(id)).toBeNull();
    }
  );
});

describe("the city list itself", () => {
  const all = worldPlaces();

  it("covers the world", () => {
    expect(all.length).toBeGreaterThan(150_000);
    expect(new Set(all.map((p) => p.country)).size).toBeGreaterThan(200);
  });

  it("gives every place real coordinates", () => {
    const bad = all.filter(
      (p) => !(Math.abs(p.latitude) <= 90 && Math.abs(p.longitude) <= 180) || !p.displayName || !p.country
    );
    expect(bad.map(label)).toEqual([]);
  });

  it("names every place in an alphabet the form can search", () => {
    expect(all.map((p) => p.displayName).filter((name) => !/[a-z]/i.test(foldPlaceName(name)))).toEqual([]);
    expect(all.map((p) => foldPlaceName(p.displayName)).filter((name) => !/^[a-z0-9 ]+$/.test(name))).toEqual([]);
  });

  it("only uses time zones the chart calculation knows", () => {
    const zones = [...new Set(all.map((p) => p.timezone))];
    expect(zones.filter((zone) => !isValidTimezone(zone))).toEqual([]);
    for (const timezone of zones) {
      expect(typeof localToUtc({ date: "1985-07-04", time: "12:00", timezone }).utcOffsetMinutes).toBe("number");
    }
  });

  it("never shows two places with the same label", () => {
    const seen = new Set<string>();
    const repeated = all.map(label).filter((l) => seen.has(l) || !seen.add(l));
    expect(repeated).toEqual([]);
  });
});

describe("foldPlaceName", () => {
  it.each([
    ["São Paulo", "sao paulo"],
    ["  SAO-PAULO ", "sao paulo"],
    ["Tromsø", "tromso"],
    ["Gdańsk", "gdansk"],
    ["Coeur d’Alene", "coeur dalene"],
    ["O'Fallon", "ofallon"],
    ["Kaʻū", "kau"],
    ["St. John's", "saint johns"],
    ["Washington, D.C.", "washington dc"],
    ["", ""],
  ])("%j -> %j", (text, expected) => {
    expect(foldPlaceName(text)).toBe(expected);
  });
});
