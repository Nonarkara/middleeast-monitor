/**
 * Contract for functions/_lib/feedProxy.mjs.
 * Mocked cases never touch the network. The last two calls do: one allowlisted
 * feed (BBC world RSS) and one rejected host (example.com).
 */
import assert from 'node:assert/strict';
import { FEED_PROXY_RULES, handleFeedProxyRequest, inspectUpstream } from '../functions/_lib/feedProxy.mjs';

const ORIGIN = 'https://middleeast-monitor.pages.dev';

const EXPECTED_RULES = [
    { host: 'feeds.reuters.com' },
    { host: 'news.yahoo.com' },
    { host: 'feeds.bbci.co.uk' },
    { host: 'www.aljazeera.com' },
    { host: 'www.theguardian.com' },
    { host: 'rss.cnn.com' },
    { host: 'rss.dw.com' },
    { host: 'www.france24.com' },
    { host: 'www.euronews.com' },
    { host: 'api.reliefweb.int' },
    { host: 'api.acleddata.com' },
    { host: 'api.unhcr.org' },
    { host: 'query1.finance.yahoo.com' },
    { host: 'query2.finance.yahoo.com' },
    { host: 'api.hpc.tools' },
];

assert.deepEqual(FEED_PROXY_RULES, EXPECTED_RULES);
assert.equal(FEED_PROXY_RULES.some((rule) => rule.host === 'news.google.com'), false);
assert.equal(JSON.stringify(FEED_PROXY_RULES).includes('*'), false);

const memoryCache = () => {
    const jar = new Map();
    return {
        async match(request) {
            const hit = jar.get(request.url);
            return hit ? hit.clone() : undefined;
        },
        async put(request, response) {
            jar.set(request.url, response.clone());
        },
    };
};

const call = (target, { path = '/api/proxy/get', method = 'GET', origin, fetchImpl, cacheStore = memoryCache() } = {}) => {
    const headers = new Headers();
    if (origin) headers.set('origin', origin);
    const href = target
        ? `${ORIGIN}${path}?url=${encodeURIComponent(target)}`
        : `${ORIGIN}${path}`;
    return handleFeedProxyRequest(new Request(href, { method, headers }), { fetchImpl, cacheStore });
};

const jsonFetch = (text, { status = 200, headers = {}, calls } = {}) => {
    const impl = async (url, init) => {
        calls?.push({ url, init });
        return new Response(text, { status, headers });
    };
    return impl;
};

const denied = [
    'https://example.com/',
    'http://127.0.0.1/',
    'http://169.254.169.254/latest/meta-data/',
    'http://localhost/secret',
    'https://metadata.google.internal/',
    'file:///etc/passwd',
    'https://user:pass@feeds.bbci.co.uk/news/world/rss.xml',
    'https://feeds.bbci.co.uk:8443/news/world/rss.xml',
    'https://rsshub.app/',
    'https://rsshub.app/twitter/user/someone',
    'https://feeds.bbci.co.uk.evil.example/rss.xml',
    'not a url',
];

for (const target of denied) {
    const calls = [];
    const res = await call(target, { fetchImpl: jsonFetch('nope', { calls }) });
    assert.equal(res.status, 400, target);
    const body = await res.json();
    assert.equal(body.error, 'url host not allowed');
    assert.equal(calls.length, 0, `fetch must not run for ${target}`);
    assert.equal(res.headers.get('access-control-allow-origin'), null);
    assert.equal(JSON.stringify(res.headers).includes('*'), false);
}

const missing = await call('', { path: '/api/proxy/raw', fetchImpl: jsonFetch('x') });
assert.equal(missing.status, 400);
assert.equal((await missing.json()).error, 'Missing ?url= parameter');

const posted = await call('https://feeds.bbci.co.uk/news/world/rss.xml', {
    method: 'POST',
    fetchImpl: jsonFetch('x', { calls: [] }),
});
assert.equal(posted.status, 405);
assert.equal((await posted.json()).error, 'Method not allowed');

const bbc = 'https://feeds.bbci.co.uk/news/world/rss.xml';
const rss = '<?xml version="1.0"?><rss version="2.0"><channel><title>BBC</title></channel></rss>';
const calls = [];
const cache = memoryCache();
const raw = await call(bbc, {
    path: '/api/proxy/raw',
    origin: ORIGIN,
    fetchImpl: jsonFetch(rss, { headers: { 'content-type': 'text/xml; charset=utf-8' }, calls }),
    cacheStore: cache,
});
assert.equal(raw.status, 200);
assert.equal(await raw.text(), rss);
assert.equal(raw.headers.get('content-type'), 'text/xml; charset=utf-8');
assert.match(raw.headers.get('cache-control'), /s-maxage=180/);
assert.equal(raw.headers.get('access-control-allow-origin'), ORIGIN);
assert.equal(calls.length, 1);
assert.equal(calls[0].init.method, 'GET');
assert.equal(calls[0].init.redirect, 'manual');

const again = await call(bbc, {
    path: '/api/proxy/get',
    fetchImpl: jsonFetch('should-not-run', { calls }),
    cacheStore: cache,
});
assert.equal(again.status, 200);
assert.equal(calls.length, 1, 'second request must come from the cache');
const wrapped = await again.json();
assert.equal(wrapped.contents, rss);
assert.equal(wrapped.status.url, bbc);
assert.equal(wrapped.status.content_type, 'text/xml; charset=utf-8');
assert.equal(again.headers.get('x-tech-cache'), 'hit');
assert.match(again.headers.get('cache-control'), /s-maxage=180/);

const foreign = await call(bbc, {
    path: '/api/proxy/raw',
    origin: 'https://evil.example',
    fetchImpl: jsonFetch(rss, { headers: { 'content-type': 'text/xml' } }),
    cacheStore: memoryCache(),
});
assert.equal(foreign.status, 200);
assert.equal(foreign.headers.get('access-control-allow-origin'), null);
assert.equal(foreign.headers.get('vary'), 'Origin');

const preflight = await handleFeedProxyRequest(new Request(`${ORIGIN}/api/proxy/get?url=${encodeURIComponent(bbc)}`, {
    method: 'OPTIONS',
    headers: { origin: 'https://evil.example' },
}), { fetchImpl: jsonFetch('x'), cacheStore: memoryCache() });
assert.equal(preflight.status, 204);
assert.equal(preflight.headers.get('access-control-allow-origin'), null);

const samePreflight = await handleFeedProxyRequest(new Request(`${ORIGIN}/api/proxy/raw`, {
    method: 'OPTIONS',
    headers: { origin: ORIGIN },
}), { fetchImpl: jsonFetch('x'), cacheStore: memoryCache() });
assert.equal(samePreflight.status, 204);
assert.equal(samePreflight.headers.get('access-control-allow-origin'), ORIGIN);

const redirectCalls = [];
const redirectImpl = async (url) => {
    redirectCalls.push(url);
    if (redirectCalls.length === 1) {
        return new Response(null, { status: 302, headers: { location: 'https://example.com/stolen' } });
    }
    return new Response('should-not-run', { status: 200 });
};
const bounced = await call(bbc, { path: '/api/proxy/raw', fetchImpl: redirectImpl, cacheStore: memoryCache() });
assert.equal(bounced.status, 400);
assert.equal(redirectCalls.length, 1);
assert.equal((await bounced.json()).error, 'url host not allowed');

const noLocation = await call(bbc, {
    path: '/api/proxy/raw',
    fetchImpl: async () => new Response(null, { status: 302 }),
    cacheStore: memoryCache(),
});
assert.equal(noLocation.status, 502);
assert.match((await noLocation.json()).message, /redirect not allowed/);

const hopCalls = [];
const hopImpl = async (url) => {
    hopCalls.push(url);
    if (url === 'https://query1.finance.yahoo.com/v8/finance/chart/BZ=F?interval=1d&range=2d') {
        return new Response(null, {
            status: 307,
            headers: { location: 'https://query2.finance.yahoo.com/v8/finance/chart/BZ=F?interval=1d&range=2d' },
        });
    }
    return new Response('{"chart":{"result":[{"meta":{"regularMarketPrice":1}}]}}', {
        status: 200,
        headers: { 'content-type': 'application/json' },
    });
};
const yahoo = 'https://query1.finance.yahoo.com/v8/finance/chart/BZ=F?interval=1d&range=2d';
const chart = await call(yahoo, { fetchImpl: hopImpl, cacheStore: memoryCache() });
assert.equal(chart.status, 200);
assert.deepEqual(hopCalls, [
    yahoo,
    'https://query2.finance.yahoo.com/v8/finance/chart/BZ=F?interval=1d&range=2d',
]);
const chartBody = await chart.json();
assert.match(chartBody.contents, /regularMarketPrice/);

const huge = await call(bbc, {
    path: '/api/proxy/raw',
    fetchImpl: async () => new Response('x', { status: 200, headers: { 'content-length': String(2_000_001) } }),
    cacheStore: memoryCache(),
});
assert.equal(huge.status, 502);
assert.match((await huge.json()).message, /too large/);

const fat = await call(bbc, {
    path: '/api/proxy/raw',
    fetchImpl: async () => new Response(new Uint8Array(2_000_001), { status: 200, headers: { 'content-type': 'text/plain' } }),
    cacheStore: memoryCache(),
});
assert.equal(fat.status, 502);

assert.equal(inspectUpstream('http://rss.cnn.com/rss/edition_world.rss').ok, true);
assert.equal(inspectUpstream('https://rsshub.app/apnews/topics/middle-east').ok, false);
assert.equal(inspectUpstream('https://opensky-network.org/api/states/all').ok, false);

const upstreamError = await call(bbc, { fetchImpl: jsonFetch('blocked', { status: 403 }), cacheStore: memoryCache() });
assert.equal(upstreamError.status, 502);
assert.equal((await upstreamError.json()).message, 'upstream status 403');
assert.equal(inspectUpstream('https://api.hpc.tools/v1/public/plan/year/2025?format=json').ok, true);

const liveBbc = await handleFeedProxyRequest(new Request(
    `${ORIGIN}/api/proxy/raw?url=${encodeURIComponent(bbc)}`
), { cacheStore: null });
assert.equal(liveBbc.status, 200, 'live BBC fetch');
const liveText = await liveBbc.text();
assert.match(liveText, /<rss|<feed|<\?xml/i);
assert.match(liveBbc.headers.get('cache-control') || '', /s-maxage=180/);
assert.equal(liveBbc.headers.get('access-control-allow-origin'), null);
assert.equal((liveBbc.headers.get('access-control-allow-origin') || '').includes('*'), false);

const liveDenied = await handleFeedProxyRequest(new Request(
    `${ORIGIN}/api/proxy/get?url=${encodeURIComponent('https://example.com/')}`
), { cacheStore: null });
assert.equal(liveDenied.status, 400);
const liveDeniedBody = await liveDenied.json();
assert.equal(liveDeniedBody.error, 'url host not allowed');

console.log(`PASS: feed proxy contract. Live BBC body ${liveText.length} bytes. example.com rejected.`);
