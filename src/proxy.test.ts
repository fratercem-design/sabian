import { describe, expect, it, afterEach } from "vitest";
import type { NextRequest } from "next/server";
import { allowedMobileOrigin, getClientKey, proxy } from "@/proxy";

/** A real Request — getClientKey only reads headers, but keep it faithful. */
function req(headers: Record<string, string>): NextRequest {
  return new Request("http://localhost/api/test", { headers }) as unknown as NextRequest;
}

// Save and restore rather than delete: the variable may be set in the ambient
// environment, and clobbering it would leak into unrelated tests.
const originalHops = process.env.TRUSTED_PROXY_HOPS;
const originalFlyApp = process.env.FLY_APP_NAME;
afterEach(() => {
  if (originalHops === undefined) {
    delete process.env.TRUSTED_PROXY_HOPS;
  } else {
    process.env.TRUSTED_PROXY_HOPS = originalHops;
  }
  if (originalFlyApp === undefined) {
    delete process.env.FLY_APP_NAME;
  } else {
    process.env.FLY_APP_NAME = originalFlyApp;
  }
});

describe("getClientKey", () => {
  it("trusts x-vercel-forwarded-for (set by the platform edge)", () => {
    expect(getClientKey(req({ "x-vercel-forwarded-for": "203.0.113.7" }))).toEqual({
      key: "203.0.113.7",
      source: "trusted",
    });
  });

  // Regression guard: these headers are client-settable. Trusting either one
  // let an attacker mint an unlimited number of rate-limit buckets simply by
  // varying the header, fully bypassing the limiter.
  it("does NOT trust cf-connecting-ip", () => {
    const { key, source } = getClientKey(req({ "cf-connecting-ip": "10.1.0.1" }));
    expect(source).toBe("untrusted");
    expect(key).not.toBe("10.1.0.1");
  });

  it("does NOT trust x-real-ip", () => {
    const { key, source } = getClientKey(req({ "x-real-ip": "10.2.0.1" }));
    expect(source).toBe("untrusted");
    expect(key).not.toBe("10.2.0.1");
  });

  it("ignores x-forwarded-for when no trusted hop count is configured", () => {
    const { source } = getClientKey(req({ "x-forwarded-for": "10.0.0.1" }));
    expect(source).toBe("untrusted");
  });

  it("collapses spoofed headers onto ONE shared key, not one bucket each", () => {
    const a = getClientKey(req({ "cf-connecting-ip": "10.1.0.1" }));
    const b = getClientKey(req({ "x-real-ip": "10.2.0.9" }));
    const c = getClientKey(req({ "x-forwarded-for": "10.3.0.4" }));
    expect(new Set([a.key, b.key, c.key]).size).toBe(1);
  });

  it("takes the rightmost untrusted hop when TRUSTED_PROXY_HOPS is set", () => {
    process.env.TRUSTED_PROXY_HOPS = "1";
    // client-forged, real-client, trusted-proxy
    const r = req({ "x-forwarded-for": "1.1.1.1, 198.51.100.5, 192.0.2.1" });
    expect(getClientKey(r)).toEqual({ key: "198.51.100.5", source: "trusted" });
  });

  it("rejects a forged chain shorter than the declared hop count", () => {
    process.env.TRUSTED_PROXY_HOPS = "2";
    const { source } = getClientKey(req({ "x-forwarded-for": "1.1.1.1" }));
    expect(source).toBe("untrusted");
  });

  // The original test sent both headers together to assert precedence between
  // them. Under the current model neither is trusted, so the meaningful
  // assertion is that presenting both still yields no trusted identity.
  it("does NOT trust cf-connecting-ip and x-real-ip even when both are sent", () => {
    const { key, source } = getClientKey(
      req({ "cf-connecting-ip": "203.0.113.1", "x-real-ip": "192.168.1.1" })
    );
    expect(source).toBe("untrusted");
    expect(key).not.toBe("203.0.113.1");
    expect(key).not.toBe("192.168.1.1");
  });

  // Regression guard for the likeliest route back to the bug: declaring a
  // trusted proxy must trust ONLY the XFF chain, never re-enable the
  // client-settable headers alongside it.
  it("does not re-trust cf-connecting-ip when TRUSTED_PROXY_HOPS is set", () => {
    process.env.TRUSTED_PROXY_HOPS = "1";
    const r = req({
      "cf-connecting-ip": "10.1.0.1",
      "x-real-ip": "10.2.0.1",
      "x-forwarded-for": "1.1.1.1, 198.51.100.5, 192.0.2.1",
    });
    expect(getClientKey(r)).toEqual({ key: "198.51.100.5", source: "trusted" });
  });

  it("prefers the platform header over a forged proxy chain", () => {
    process.env.TRUSTED_PROXY_HOPS = "1";
    const r = req({
      "x-vercel-forwarded-for": "203.0.113.7",
      "cf-connecting-ip": "10.1.0.1",
      "x-forwarded-for": "1.1.1.1, 2.2.2.2",
    });
    expect(getClientKey(r).key).toBe("203.0.113.7");
  });
});

describe("getClientKey on Fly", () => {
  it("trusts fly-client-ip when the runtime says we are on Fly", () => {
    process.env.FLY_APP_NAME = "sabian";
    expect(getClientKey(req({ "fly-client-ip": "203.0.113.7" }))).toEqual({
      key: "203.0.113.7",
      source: "trusted",
    });
  });

  it("does NOT trust fly-client-ip anywhere else", () => {
    delete process.env.FLY_APP_NAME;
    const { source } = getClientKey(req({ "fly-client-ip": "203.0.113.7" }));
    expect(source).toBe("untrusted");
  });

  // Off Vercel, Vercel's header is just another value the client chose.
  it("ignores a client-sent x-vercel-forwarded-for", () => {
    process.env.FLY_APP_NAME = "sabian";
    const r = req({ "fly-client-ip": "203.0.113.7", "x-vercel-forwarded-for": "1.1.1.1" });
    expect(getClientKey(r)).toEqual({ key: "203.0.113.7", source: "trusted" });
    expect(getClientKey(req({ "x-vercel-forwarded-for": "1.1.1.1" })).source).toBe("untrusted");
  });
});

describe("mobile app CORS", () => {
  it("allows only the exact production Capacitor origins", () => {
    expect(allowedMobileOrigin("capacitor://localhost", "production")).toBe("capacitor://localhost");
    expect(allowedMobileOrigin("https://localhost", "production")).toBe("https://localhost");
    expect(allowedMobileOrigin("https://localhost.evil.example", "production")).toBeNull();
    expect(allowedMobileOrigin("https://www.psychesymbols.xyz", "production")).toBeNull();
  });

  it("keeps local Vite origins development-only", () => {
    expect(allowedMobileOrigin("http://127.0.0.1:4174", "development")).toBe("http://127.0.0.1:4174");
    expect(allowedMobileOrigin("http://127.0.0.1:4174", "production")).toBeNull();
  });

  it("answers an allowed preflight without consuming the API route", () => {
    const request = new Request("https://www.psychesymbols.xyz/api/readings", {
      method: "OPTIONS",
      headers: { origin: "capacitor://localhost", "access-control-request-method": "POST" },
    }) as unknown as NextRequest;
    const response = proxy(request);
    expect(response.status).toBe(204);
    expect(response.headers.get("access-control-allow-origin")).toBe("capacitor://localhost");
    expect(response.headers.get("access-control-allow-methods")).toContain("DELETE");
  });

  it("rejects untrusted preflight origins", () => {
    const request = new Request("https://www.psychesymbols.xyz/api/readings", {
      method: "OPTIONS",
      headers: { origin: "https://evil.example", "access-control-request-method": "POST" },
    }) as unknown as NextRequest;
    expect(proxy(request).status).toBe(403);
  });
});

describe("private reading headers", () => {
  it("sets no-store and noindex headers on personal reading pages", () => {
    const request = new Request("https://www.psychesymbols.xyz/reading/private-id") as unknown as NextRequest;
    const response = proxy(request);
    expect(response.headers.get("cache-control")).toContain("private");
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(response.headers.get("x-robots-tag")).toContain("noindex");
    expect(response.headers.get("x-robots-tag")).toContain("noarchive");
  });
});
