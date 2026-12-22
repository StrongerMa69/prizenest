'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createServer, authHeadersFromEnv, buildDryQuoteBody, PRIVACY_WARNING } = require('../src/server');
const { NearIntentsAdapter } = require('../src/adapters');

const SECRET_KEY = 'test-api-key-DO-NOT-LEAK';
const SECRET_BEARER = 'test-bearer-DO-NOT-LEAK';
const ENV = { NEAR_1CLICK_API_KEY: SECRET_KEY, NEAR_1CLICK_BEARER_TOKEN: SECRET_BEARER };

const jsonRes = (status, obj) => ({
  status, ok: status >= 200 && status < 300,
  text: async () => JSON.stringify(obj), json: async () => obj,
});

async function withServer({ env = {}, fetchImpl }, fn) {
  const server = createServer({ env, fetchImpl });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try { await fn(base); } finally { await new Promise((r) => server.close(r)); }
}

const TOKENS = [
  { assetId: 'nep141:near-bsc', symbol: 'NEAR', blockchain: 'bsc', decimals: 18, price: 2.07 },
  { assetId: 'nep141:usdc-bsc', symbol: 'USDC', blockchain: 'bsc', decimals: 18, price: 1 },
  { assetId: 'nep141:wrap.near', symbol: 'wNEAR', blockchain: 'near', decimals: 24, price: 2.07 },
];
const QUOTE_INPUT = {
  originAsset: 'nep141:near-bsc', destinationAsset: 'nep141:usdc-bsc',
  amount: '10000000000000000000', recipient: '0x1111111111111111111111111111111111111111',
  confidentiality: 'public',
};

test('proxy tokens: env X-API-Key/Bearer attached upstream, never returned to browser', async () => {
  let upstream;
  const fetchImpl = async (url, opts) => { upstream = { url, opts }; return jsonRes(200, TOKENS); };
  await withServer({ env: ENV, fetchImpl }, async (base) => {
    const r = await fetch(`${base}/api/near/tokens?blockchain=bsc`, {
      headers: { Authorization: 'Bearer browser-supplied-evil', 'X-API-Key': 'browser-evil' },
    });
    const text = await r.text();
    const j = JSON.parse(text);
    assert.equal(r.status, 200);
    assert.equal(j.count, 2); // bsc filter
    assert.equal(j.totalCount, 3);
    assert.equal(j.authConfigured, true);
    assert.equal(text.includes(SECRET_KEY), false);
    assert.equal(text.includes(SECRET_BEARER), false);
    assert.equal(upstream.url, 'https://1click.chaindefuser.com/v0/tokens');
    assert.equal(upstream.opts.headers['X-API-Key'], SECRET_KEY);
    assert.equal(upstream.opts.headers.Authorization, `Bearer ${SECRET_BEARER}`);
    assert.notEqual(upstream.opts.headers.Authorization, 'Bearer browser-supplied-evil');
  });
});

test('proxy quote: dry:true forced, client extras stripped, browser auth ignored', async () => {
  let upstream;
  const fetchImpl = async (url, opts) => {
    upstream = { url, opts, body: JSON.parse(opts.body) };
    return jsonRes(201, { quote: { amountOutFormatted: '20.58', timeEstimate: 40 } });
  };
  await withServer({ env: ENV, fetchImpl }, async (base) => {
    const r = await fetch(`${base}/api/near/quote`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer browser-evil' },
      body: JSON.stringify({ ...QUOTE_INPUT, dry: false, swapType: 'EXACT_OUTPUT', evil: 'x' }),
    });
    const text = await r.text();
    const j = JSON.parse(text);
    assert.equal(r.status, 200);
    assert.equal(j.dry, true); assert.equal(j.executes, false);
    assert.equal(j.quote.amountOutFormatted, '20.58');
    assert.equal(j.privacyWarning, PRIVACY_WARNING);
    assert.equal(upstream.body.dry, true); // client dry:false overridden
    assert.equal(upstream.body.swapType, 'EXACT_INPUT');
    assert.equal('evil' in upstream.body, false);
    assert.equal(upstream.opts.headers.Authorization, `Bearer ${SECRET_BEARER}`);
    assert.equal(text.includes(SECRET_KEY), false);
    assert.equal(text.includes(SECRET_BEARER), false);
  });
});

test('proxy quote: upstream 401 passes through as invite-only (badge contract)', async () => {
  const fetchImpl = async () => jsonRes(401, {
    message: 'User authentication is required for confidential intent quotes',
  });
  await withServer({ env: {}, fetchImpl }, async (base) => {
    const r = await fetch(`${base}/api/near/quote`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...QUOTE_INPUT, confidentiality: 'basic' }),
    });
    const j = await r.json();
    assert.equal(r.status, 401);
    assert.equal(j.inviteOnly, true);
    assert.equal(j.badge, '401 · invite-only');
    assert.match(j.message, /User authentication is required/);
    assert.match(j.hint, /server environment/);
    assert.equal(j.executes, false);
  });
});

test('proxy quote: depositAddress in dry response is refused, never relayed', async () => {
  const fetchImpl = async () => jsonRes(201, { quote: { depositAddress: '0xdeadbeefcafe' } });
  await withServer({ env: {}, fetchImpl }, async (base) => {
    const r = await fetch(`${base}/api/near/quote`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(QUOTE_INPUT),
    });
    const text = await r.text();
    assert.equal(r.status, 502);
    assert.equal(text.includes('0xdeadbeefcafe'), false);
  });
});

test('proxy quote: invalid input rejected locally, upstream never called', async () => {
  let calls = 0;
  const fetchImpl = async () => { calls += 1; return jsonRes(200, {}); };
  await withServer({ env: {}, fetchImpl }, async (base) => {
    for (const bad of [
      { ...QUOTE_INPUT, amount: '1.5' }, { ...QUOTE_INPUT, amount: '0' },
      { ...QUOTE_INPUT, confidentiality: 'secret' },
      { ...QUOTE_INPUT, destinationAsset: QUOTE_INPUT.originAsset },
      { originAsset: 'x' },
    ]) {
      const r = await fetch(`${base}/api/near/quote`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(bad),
      });
      assert.equal(r.status, 400);
    }
    assert.equal(calls, 0);
  });
});

test('BSC inspect: read-only allowlist, hex parsed, address balance/code', async () => {
  let sentMethods;
  const fetchImpl = async (url, opts) => {
    const payload = JSON.parse(opts.body);
    sentMethods = payload.map((p) => p.method);
    const results = {
      eth_chainId: '0x38', eth_blockNumber: '0x8657f0e', eth_gasPrice: '0x2faf080',
      eth_getBlockByNumber: {
        number: '0x8657f0e', hash: '0xabc', timestamp: '0x694a0000',
        transactions: ['0x1', '0x2'], gasUsed: '0x5208', gasLimit: '0x2faf080',
      },
      eth_getBalance: '0xde0b6b3a7640000', eth_getCode: '0x60016002',
    };
    return jsonRes(200, payload.map((p) => ({ jsonrpc: '2.0', id: p.id, result: results[p.method] })));
  };
  await withServer({ env: {}, fetchImpl }, async (base) => {
    const r = await fetch(`${base}/api/bsc/inspect?address=0x1111111111111111111111111111111111111111`);
    const j = await r.json();
    assert.equal(r.status, 200);
    assert.equal(j.chainId, 56);
    assert.equal(j.blockNumber, 0x8657f0e);
    assert.equal(j.gasPriceGwei, 0.05);
    assert.equal(j.latestBlock.txCount, 2);
    assert.equal(j.address.balanceBnb, 1);
    assert.equal(j.address.isContract, true);
    assert.equal(j.readOnly, true); assert.equal(j.executes, false);
    assert.ok(sentMethods.every((m) => !/send|sign/i.test(m)));
    const bad = await fetch(`${base}/api/bsc/inspect?address=not-an-address`);
    assert.equal(bad.status, 400);
  });
});

test('BSC inspect: falls back to second public RPC when first fails', async () => {
  const urls = [];
  const fetchImpl = async (url, opts) => {
    urls.push(url);
    if (urls.length === 1) throw new Error('connection refused');
    const payload = JSON.parse(opts.body);
    const results = {
      eth_chainId: '0x38', eth_blockNumber: '0x10', eth_gasPrice: '0x1',
      eth_getBlockByNumber: { number: '0x10', hash: '0x0', timestamp: '0x694a0000', transactions: [], gasUsed: '0x0', gasLimit: '0x1' },
    };
    return jsonRes(200, payload.map((p) => ({ jsonrpc: '2.0', id: p.id, result: results[p.method] })));
  };
  await withServer({ env: {}, fetchImpl }, async (base) => {
    const r = await fetch(`${base}/api/bsc/inspect`);
    const j = await r.json();
    assert.equal(r.status, 200);
    assert.equal(j.chainId, 56);
    assert.equal(urls.length, 2);
    assert.equal(j.source, urls[1]);
  });
});

test('health + static demo served; no credential material in browser page', async () => {
  const fetchImpl = async () => jsonRes(200, TOKENS);
  await withServer({ env: ENV, fetchImpl }, async (base) => {
    const h = await (await fetch(`${base}/api/health`)).json();
    assert.equal(h.ok, true);
    assert.equal(h.nearAuthConfigured, true);
    assert.equal(JSON.stringify(h).includes(SECRET_KEY), false);
    const html = await (await fetch(`${base}/`)).text();
    assert.equal(html.includes(SECRET_KEY), false);
    assert.equal(html.includes(SECRET_BEARER), false);
    assert.equal(html.includes('NEAR_1CLICK_API_KEY'), false); // env names stay server-side docs only
    assert.match(html, /401 · INVITE-ONLY/);
    assert.match(html, /\/api\/near\/tokens/);
    assert.match(html, /\/api\/near\/quote/);
    assert.match(html, /\/api\/bsc\/inspect/);
    // exact privacy warning present (whitespace-normalised)
    const norm = html.replace(/\s+/g, ' ');
    assert.ok(norm.includes(PRIVACY_WARNING.replace(/\s+/g, ' ')), 'exact privacy warning in UI');
  });
});

test('adapter: bearer + api-key headers, live token list via injected fetch', async () => {
  let seen;
  const near = new NearIntentsAdapter({
    apiKey: SECRET_KEY, bearerToken: SECRET_BEARER,
    fetchImpl: async (url, opts) => { seen = { url, opts }; return { ok: true, json: async () => TOKENS }; },
  });
  assert.equal(near.status().authConfigured, true);
  assert.equal(near.status().confidentialDryQuoteReady, true);
  const bsc = await near.listTokens({ blockchain: 'bsc' });
  assert.equal(bsc.length, 2);
  assert.equal(seen.opts.headers['X-API-Key'], SECRET_KEY);
  assert.equal(seen.opts.headers.Authorization, `Bearer ${SECRET_BEARER}`);
  assert.deepEqual(authHeadersFromEnv({}), {});
  assert.equal(buildDryQuoteBody({ ...QUOTE_INPUT, slippageTolerance: 100, refundTo: QUOTE_INPUT.recipient }).dry, true);
});

test('source hygiene: browser page has no auth-header code; server reads env only', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  assert.equal(/X-API-Key|Authorization|Bearer/.test(html), false);
  const server = fs.readFileSync(path.join(__dirname, '..', 'src', 'server.js'), 'utf8');
  assert.match(server, /NEAR_1CLICK_API_KEY/);
  assert.match(server, /NEAR_1CLICK_BEARER_TOKEN/);
});
