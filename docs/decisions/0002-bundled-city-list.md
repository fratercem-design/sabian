# ADR 0002 — Birthplace search from a bundled city list

- Status: implemented
- Date: 2026-12-27
- Replaces: the geocoding row of ADR 0001 (Open-Meteo commercial API)

## Context

The site went live with a hand-picked list of 33 places. Visitors born in Chicago, Houston or
Miami could not find their birthplace, and so could not get a reading. ADR 0001 planned a paid
geocoding subscription to fix this, which was never set up.

## Decision

Search a copy of the GeoNames city list that ships with the app.

## Why

- It is free, with no subscription, key or quota to run out.
- What a visitor types about their birthplace never leaves the server.
- It includes the IANA time zone of every place, which the chart needs.
- It cannot be down when the site is up.

## Consequences

- `datasets/world-places.json` adds about 14 MB to the repository (6 MB compressed).
- The list is loaded by the first search after the server starts. On the production build that
  search took about 0.3 s of processor time and later ones about 0.02 s. The server peaked at
  about 310 MB while running the whole browser test suite, on a machine meant to have 512 MB.
- Very small places are missing. The form suggests the nearest larger town.
- GeoNames must stay credited on the Methodology page (CC BY 4.0).

## Rollback

Set `GEOCODING_API_URL` to use an outside geocoder instead.
