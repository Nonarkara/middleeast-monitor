/** Contract for functions/_lib/aircraft.mjs. Fetch is stubbed; no network. */
import assert from 'node:assert/strict';
import { QUERY_POINTS, handleAircraftRequest } from '../functions/_lib/aircraft.mjs';

const memoryCache = () => {
    const jar = new Map();
    return {
        async match(request) { return jar.get(request.url)?.clone(); },
        async put(request, response) { jar.set(request.url, response.clone()); },
    };
};
const upstream = (ac, calls, status = 200) => async (url) => {
    calls?.push(url);
    return new Response(JSON.stringify({ ac }), { status });
};
let clock = Date.parse('2026-12-28T00:00:00Z');
const now = () => clock;
const call = (deps, { method = 'GET', query = '' } = {}) => handleAircraftRequest(
    new Request(`https://example.test/api/aircraft${query}`, { method }),
    { now, staggerMs: 0, ...deps },
);

const planes = [
    { hex: 'a1', flight: 'UAE1  ', lat: 25, lon: 55, alt_baro: 35000, t: 'A388' },
    { hex: 'a1', flight: 'UAE1  ', lat: 25, lon: 55, alt_baro: 35000 },
    { hex: 'a2', lat: 29, lon: 48, alt_baro: 'ground' },
    { hex: 'far', lat: 51, lon: 0 },
    { hex: 'nopos' },
];

// Fixed upstream: nothing from the request reaches it.
const calls = [];
const store = memoryCache();
const first = await call({ fetchImpl: upstream(planes, calls), cacheStore: store }, { query: '?url=https://evil.test&lat=0' });
assert.equal(first.status, 200);
assert.equal(calls.length, QUERY_POINTS.length);
assert.ok(calls.every((u) => /^https:\/\/api\.adsb\.lol\/v2\/point\/[\d.]+\/[\d.]+\/250$/.test(u)));
assert.equal(first.headers.get('access-control-allow-origin'), null);
const body = await first.json();
assert.equal(body.source, 'adsb.lol');
assert.equal(body.answered, QUERY_POINTS.length);
assert.deepEqual(body.aircraft.map((a) => [a.hex, a.callsign, a.ground]), [['a1', 'UAE1', false], ['a2', 'a2', true]]);

// Fresh cache: no upstream call.
clock += 60_000;
const second = [];
assert.equal((await call({ fetchImpl: upstream([], second), cacheStore: store })).status, 200);
assert.equal(second.length, 0);

// Upstream down after expiry: the old picture, marked stale with its real time.
clock += 5 * 60_000;
const down = [];
const stale = await (await call({ fetchImpl: upstream([], down, 429), cacheStore: store })).json();
assert.equal(stale.stale, true);
assert.equal(stale.fetchedAt, body.fetchedAt);
assert.equal(down.length, QUERY_POINTS.length);
// ...and no hammering inside the retry window.
await call({ fetchImpl: upstream([], down, 429), cacheStore: store });
assert.equal(down.length, QUERY_POINTS.length);

// Too old to show: an error, never an empty success.
clock += 40 * 60_000;
assert.equal((await call({ fetchImpl: upstream([], null, 500), cacheStore: store })).status, 502);
assert.equal((await call({ fetchImpl: async () => new Response('<html>'), cacheStore: memoryCache() })).status, 502);

// Partial answers are reported as partial.
let n = 0;
const partial = await (await call({
    fetchImpl: async () => new Response(JSON.stringify({ ac: [] }), { status: n++ ? 429 : 200 }),
    cacheStore: memoryCache(),
})).json();
assert.equal(partial.answered, 1);
assert.equal(partial.points, QUERY_POINTS.length);

assert.equal((await call({ fetchImpl: upstream([]), cacheStore: null }, { method: 'POST' })).status, 405);
console.log('PASS: aircraft function contract.');
