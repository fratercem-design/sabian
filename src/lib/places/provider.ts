/**
 * PlaceSearchProvider — resolves a free-text birthplace query into a
 * structured PlaceResult (canonical name, coordinates, IANA time zone).
 *
 * The default provider searches a world city list bundled with the app, so
 * the product works with no API key and the query never leaves this server. A
 * live provider (e.g. Open-Meteo Geocoding or Photon) can be configured behind
 * the same interface; it sends ONLY the free-text query to the external
 * service.
 */

import { env } from "@/lib/config";
import type { PlaceResult } from "@/lib/types";
import { placeIndex, PLACES } from "@/lib/places/place-index";
import { LivePlaceSearchProvider } from "@/lib/places/live-provider";

export interface PlaceSearchProvider {
  search(query: string, limit?: number): Promise<PlaceResult[]>;
  /**
   * Resolve a previously returned place by a stable id. OPTIONAL: live
   * geocoding APIs are search-based and have no stable id to look up later, so
   * live providers omit this and their search results carry a signed place
   * token instead (see lib/places/place-token.ts).
   */
  getById?(id: string): Promise<PlaceResult | null>;
}

function normalize(query: string): string {
  return query.trim().toLowerCase().replace(/\s+/g, " ");
}

/**
 * About 172,000 cities and towns from GeoNames. The list is loaded by the first
 * search, so pages that never look up a birthplace do not pay for it.
 */
export class WorldPlaceSearchProvider implements PlaceSearchProvider {
  async search(query: string, limit = 6): Promise<PlaceResult[]> {
    const { searchWorldPlaces } = await import("@/lib/places/world-index");
    return searchWorldPlaces(query, limit);
  }

  async getById(id: string): Promise<PlaceResult | null> {
    const { getWorldPlace } = await import("@/lib/places/world-index");
    return getWorldPlace(id);
  }
}

/**
 * The original 33 hand-picked places, including made-up test towns. No longer
 * searched by the site; kept so that its fixed ids keep resolving.
 */
export class LocalPlaceSearchProvider implements PlaceSearchProvider {
  async search(query: string, limit = 6): Promise<PlaceResult[]> {
    const q = normalize(query);
    if (!q) return [];
    const exact = placeIndex.filter((p) => p.displayName.toLowerCase() === q);
    const partial = placeIndex.filter(
      (p) => p.search.includes(q) && p.displayName.toLowerCase() !== q
    );
    return [...exact, ...partial].slice(0, limit).map((p) => ({
      id: p.id,
      displayName: p.displayName,
      region: p.region,
      country: p.country,
      latitude: p.latitude,
      longitude: p.longitude,
      timezone: p.timezone,
    }));
  }

  async getById(id: string): Promise<PlaceResult | null> {
    const found = PLACES.find((p) => p.id === id);
    return found ?? null;
  }
}

export function createPlaceSearchProvider(): LocalPlaceSearchProvider {
  return new LocalPlaceSearchProvider();
}

/**
 * Select the place search provider from environment configuration.
 * When GEOCODING_API_URL is configured, returns a live provider.
 * Otherwise returns the bundled world city list (default).
 */
export function selectPlaceSearchProvider(): PlaceSearchProvider {
  if (env.GEOCODING_API_URL) {
    return new LivePlaceSearchProvider();
  }
  return new WorldPlaceSearchProvider();
}
