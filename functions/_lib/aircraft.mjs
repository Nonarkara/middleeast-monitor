/**
 * Live aircraft for Middle East // War Monitor.
 *
 *   GET /api/aircraft → { source, fetchedAt, stale, points, answered, aircraft[] }
 *
 * api.adsb.lol (readsb v2, keyless) sends no CORS header, so the page cannot
 * ask it directly. The upstream and the query circles are fixed here: nothing
 * from the request reaches the upstream URL, so this is not a relay.
 *
 * Coverage is six 250 nm circles, not the whole region. The reply says how many
 * answered so the page never presents a partial count as a full one.
 */

const UPSTREAM = 'https://api.adsb.lol/v2/point';
const RADIUS_NM = 250;
export const QUERY_POINTS = [
    [33.5, 36], // Levant
    [30, 32],   // Egypt / Sinai
    [26, 52],   // Gulf
    [32, 46],   // Iraq / Kuwait
    [35, 52],   // Iran
    [16, 43],   // Red Sea / Yemen
];
const BOUNDS = { latMin: 10, latMax: 42, lonMin: 24, lonMax: 65 };
const FRESH_MS = 3 * 60 * 1000;
const STALE_MS = 30 * 60 * 1000;
const RETRY_MS = 60 * 1000;
const TIMEOUT_MS = 9000;
const STAGGER_MS = 250;
const CACHE_KEY = 'https://aircraft.internal/v1';
const FAILED_KEY = 'https://aircraft.internal/v1-failed';

const reply = (payload, status, cacheControl) => new Response(JSON.stringify(payload), {
    status,
    headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': cacheControl,
        'X-Content-Type-Options': 'nosniff',
    },
});

const readCache = async (store, key) => {
    if (!store) return null;
    try {
        const hit = await store.match(new Request(key));
        return hit ? await hit.json() : null;
    } catch {
        return null;
    }
};

const writeCache = async (store, key, payload, maxAgeMs) => {
    if (!store) return;
    try {
        await store.put(new Request(key), reply(payload, 200, `public, s-maxage=${Math.round(maxAgeMs / 1000)}`));
    } catch {
        // A cache write must not fail the request.
    }
};

const toAircraft = (ac) => {
    const { lat, lon } = ac || {};
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
    if (lat < BOUNDS.latMin || lat > BOUNDS.latMax || lon < BOUNDS.lonMin || lon > BOUNDS.lonMax) return null;
    return {
        hex: String(ac.hex || ''),
        callsign: String(ac.flight || '').trim() || String(ac.r || ac.hex || ''),
        type: String(ac.t || ''),
        lat,
        lon,
        ground: ac.alt_baro === 'ground',
    };
};

const fetchPoint = async ([lat, lon], fetchImpl) => {
    const res = await fetchImpl(`${UPSTREAM}/${lat}/${lon}/${RADIUS_NM}`, {
        redirect: 'manual',
        headers: { accept: 'application/json' },
        signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`upstream status ${res.status}`);
    const data = await res.json();
    if (!Array.isArray(data?.ac)) throw new Error('upstream payload has no ac array');
    return data.ac;
};

/**
 * @param {Request} request
 * @param {{ fetchImpl?: typeof fetch, cacheStore?: object | null, now?: () => number, staggerMs?: number }} [deps]
 */
export const handleAircraftRequest = async (request, deps = {}) => {
    if (request.method !== 'GET') return reply({ error: 'Method not allowed' }, 405, 'no-store');

    const fetchImpl = deps.fetchImpl || ((url, init) => fetch(url, init));
    const store = deps.cacheStore === undefined ? (globalThis.caches?.default ?? null) : deps.cacheStore;
    const now = deps.now || Date.now;
    const staggerMs = deps.staggerMs ?? STAGGER_MS;
    const browserCache = 'public, max-age=60';

    const last = await readCache(store, CACHE_KEY);
    const age = last ? now() - Date.parse(last.fetchedAt) : Infinity;
    if (age < FRESH_MS) return reply(last, 200, browserCache);

    const fallback = () => (age < STALE_MS
        ? reply({ ...last, stale: true }, 200, 'no-store')
        : reply({ error: 'Aircraft feed unavailable' }, 502, 'no-store'));

    const failed = await readCache(store, FAILED_KEY);
    if (failed && now() - failed.at < RETRY_MS) return fallback();

    const results = await Promise.allSettled(QUERY_POINTS.map(async (point, i) => {
        if (i && staggerMs) await new Promise((resolve) => setTimeout(resolve, i * staggerMs));
        return fetchPoint(point, fetchImpl);
    }));

    const seen = new Map();
    let answered = 0;
    for (const result of results) {
        if (result.status !== 'fulfilled') continue;
        answered += 1;
        for (const raw of result.value) {
            const ac = toAircraft(raw);
            if (ac) seen.set(ac.hex || `${ac.lat},${ac.lon}`, ac);
        }
    }

    if (!answered) {
        await writeCache(store, FAILED_KEY, { at: now() }, RETRY_MS);
        return fallback();
    }

    const payload = {
        source: 'adsb.lol',
        fetchedAt: new Date(now()).toISOString(),
        stale: false,
        points: QUERY_POINTS.length,
        answered,
        aircraft: [...seen.values()],
    };
    await writeCache(store, CACHE_KEY, payload, STALE_MS);
    return reply(payload, 200, browserCache);
};
