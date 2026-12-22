'use strict';
/**
 * VeilIntent demo server + credential-holding proxy.
 *
 * Why a server at all: NEAR 1Click confidential (basic/advanced) dry quotes
 * return HTTP 401 without Partner authentication, and a Partner credential
 * must NEVER reach the browser. So the browser talks only to this local
 * proxy; the proxy reads credentials from server environment variables and
 * attaches them upstream:
 *
 *   NEAR_1CLICK_API_KEY        -> sent as  X-API-Key: <value>
 *   NEAR_1CLICK_BEARER_TOKEN   -> sent as  Authorization: Bearer <value>
 *   BSC_RPC_URL                -> optional BSC JSON-RPC endpoint override
 *   PORT / HOST                -> listen address (default 127.0.0.1:8080)
 *
 * Guarantees enforced here (and covered by test/server.test.js):
 *  - Credentials come from env only. Any Authorization / X-API-Key header a
 *    browser sends is ignored and never forwarded.
 *  - Quote requests are rebuilt from an allowlist with dry:true hard-coded;
 *    a client cannot turn this into a live (deposit-address) quote.
 *  - An upstream response containing a depositAddress is refused, not relayed.
 *  - Upstream 401 is passed through as 401 with inviteOnly:true so the UI can
 *    show its "401 · invite-only" badge.
 *  - BSC inspection is read-only: only an allowlist of eth_* read methods is
 *    ever sent; there is no send/sign path.
 *  - Nothing here moves funds, signs, or spends gas.
 */
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const NEAR_BASE_URL = 'https://1click.chaindefuser.com';
const DEFAULT_BSC_RPC_URLS = [
  'https://bsc-rpc.publicnode.com',
  'https://bsc-dataseed.binance.org',
];
const BSC_READ_METHODS = new Set([
  'eth_chainId', 'eth_blockNumber', 'eth_gasPrice',
  'eth_getBlockByNumber', 'eth_getBalance', 'eth_getCode',
]);
const MAX_BODY_BYTES = 16 * 1024;
const UPSTREAM_TIMEOUT_MS = 10_000;
const TOKEN_CACHE_MS = 60_000;

const PRIVACY_WARNING =
  'Foreign-to-foreign swaps: confidentiality covers the swap, not the deposit and payout. ' +
  'With `confidentiality` set, the swap itself settles on the NEAR private shard instead of ' +
  'NEAR mainnet. The deposit on the origin chain and the payout on the destination chain are ' +
  'still public transactions. They usually happen close in time and carry similar value, so an ' +
  'observer can often pair them and trace the swap end to end. Don’t present this mode to your ' +
  'users as making deposits and withdrawals unlinkable.';
const PRIVACY_WARNING_SOURCE =
  'https://docs.near-intents.org/integration/distribution-channels/1click-api/quickstart/confidential-swaps';

function authHeadersFromEnv(env) {
  const headers = {};
  if (env.NEAR_1CLICK_API_KEY) headers['X-API-Key'] = env.NEAR_1CLICK_API_KEY;
  if (env.NEAR_1CLICK_BEARER_TOKEN) headers.Authorization = `Bearer ${env.NEAR_1CLICK_BEARER_TOKEN}`;
  return headers;
}

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(body);
}

async function readJsonBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw Object.assign(new Error('request body too large'), { status: 413 });
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw Object.assign(new Error('request body must be valid JSON'), { status: 400 }); }
}

async function fetchJson(fetchImpl, url, opts = {}) {
  const res = await fetchImpl(url, { ...opts, signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS) });
  const text = typeof res.text === 'function' ? await res.text() : JSON.stringify(await res.json());
  let json = null;
  try { json = JSON.parse(text); } catch { /* non-JSON upstream body */ }
  return { status: res.status, ok: res.ok, json, text };
}

function validateQuoteInput(input) {
  const errors = [];
  const str = (v, name, max = 200) => {
    if (typeof v !== 'string' || !v.trim() || v.length > max) errors.push(`${name} must be a non-empty string (max ${max} chars)`);
    return typeof v === 'string' ? v.trim() : v;
  };
  const originAsset = str(input.originAsset, 'originAsset');
  const destinationAsset = str(input.destinationAsset, 'destinationAsset');
  const recipient = str(input.recipient, 'recipient', 128);
  const refundTo = str(input.refundTo ?? input.recipient, 'refundTo', 128);
  const amount = typeof input.amount === 'number' ? String(input.amount) : input.amount;
  if (typeof amount !== 'string' || !/^[0-9]+$/.test(amount) || amount === '0') {
    errors.push('amount must be a positive integer string in the origin asset smallest unit');
  }
  const confidentiality = input.confidentiality ?? 'public';
  if (!['public', 'basic', 'advanced'].includes(confidentiality)) {
    errors.push('confidentiality must be public|basic|advanced');
  }
  const slippageTolerance = input.slippageTolerance ?? 100;
  if (!Number.isInteger(slippageTolerance) || slippageTolerance < 0 || slippageTolerance > 10_000) {
    errors.push('slippageTolerance must be an integer 0..10000 (basis points)');
  }
  if (originAsset && originAsset === destinationAsset) errors.push('originAsset and destinationAsset must differ');
  return { errors, value: { originAsset, destinationAsset, recipient, refundTo, amount, confidentiality, slippageTolerance } };
}

/** Rebuild the upstream body from scratch: dry:true can never be overridden. */
function buildDryQuoteBody(v, now = Date.now()) {
  return {
    dry: true,
    swapType: 'EXACT_INPUT',
    slippageTolerance: v.slippageTolerance,
    originAsset: v.originAsset,
    depositType: 'ORIGIN_CHAIN',
    destinationAsset: v.destinationAsset,
    amount: v.amount,
    recipient: v.recipient,
    recipientType: 'DESTINATION_CHAIN',
    refundTo: v.refundTo,
    refundType: 'ORIGIN_CHAIN',
    confidentiality: v.confidentiality,
    deadline: new Date(now + 10 * 60 * 1000).toISOString(),
  };
}

const hexToBigInt = (hex) => (typeof hex === 'string' && /^0x[0-9a-fA-F]+$/.test(hex) ? BigInt(hex) : null);

async function bscRpc(fetchImpl, rpcUrls, calls) {
  for (const call of calls) {
    if (!BSC_READ_METHODS.has(call.method)) throw new Error(`BSC method not allowlisted: ${call.method}`);
  }
  let lastError = null;
  for (const url of rpcUrls) {
    try {
      const payload = calls.map((c, i) => ({ jsonrpc: '2.0', id: i + 1, method: c.method, params: c.params || [] }));
      const { ok, status, json } = await fetchJson(fetchImpl, url, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
      });
      if (!ok || !Array.isArray(json)) throw new Error(`BSC RPC HTTP ${status}`);
      const byId = new Map(json.map((r) => [r.id, r]));
      const results = payload.map((p) => {
        const r = byId.get(p.id);
        if (!r || r.error) throw new Error(`BSC RPC ${p.method}: ${r?.error?.message || 'no result'}`);
        return r.result;
      });
      return { rpcUrl: url, results };
    } catch (e) { lastError = e; }
  }
  throw lastError || new Error('BSC RPC unreachable');
}

function createServer({ env = process.env, fetchImpl = globalThis.fetch, publicDir = path.join(__dirname, '..', 'dist') } = {}) {
  if (typeof fetchImpl !== 'function') throw new Error('createServer requires a fetch implementation');
  const nearBase = env.NEAR_1CLICK_BASE_URL || NEAR_BASE_URL;
  const bscRpcUrls = env.BSC_RPC_URL ? [env.BSC_RPC_URL, ...DEFAULT_BSC_RPC_URLS] : DEFAULT_BSC_RPC_URLS;
  let tokenCache = null; // { at, tokens }

  async function handleTokens(url, res) {
    const blockchain = (url.searchParams.get('blockchain') || '').toLowerCase();
    if (blockchain && !/^[a-z0-9_-]{1,32}$/.test(blockchain)) {
      return sendJson(res, 400, { error: 'invalid blockchain filter' });
    }
    if (!tokenCache || Date.now() - tokenCache.at > TOKEN_CACHE_MS) {
      const up = await fetchJson(fetchImpl, `${nearBase}/v0/tokens`, {
        headers: { Accept: 'application/json', ...authHeadersFromEnv(env) },
      });
      if (!up.ok || !Array.isArray(up.json)) {
        return sendJson(res, up.status === 401 ? 401 : 502, {
          error: 'NEAR 1Click token list failed', upstreamStatus: up.status,
          inviteOnly: up.status === 401,
          message: up.json?.message || 'upstream error',
        });
      }
      tokenCache = { at: Date.now(), tokens: up.json };
    }
    const tokens = blockchain
      ? tokenCache.tokens.filter((t) => String(t.blockchain).toLowerCase() === blockchain)
      : tokenCache.tokens;
    return sendJson(res, 200, {
      source: `${nearBase}/v0/tokens`, live: true, dry: true, executes: false,
      fetchedAt: new Date(tokenCache.at).toISOString(),
      totalCount: tokenCache.tokens.length, count: tokens.length,
      authConfigured: Object.keys(authHeadersFromEnv(env)).length > 0,
      tokens,
    });
  }

  async function handleQuote(req, res) {
    const input = await readJsonBody(req);
    const { errors, value } = validateQuoteInput(input && typeof input === 'object' ? input : {});
    if (errors.length) return sendJson(res, 400, { error: 'invalid dry-quote request', details: errors });
    const body = buildDryQuoteBody(value);
    const up = await fetchJson(fetchImpl, `${nearBase}/v0/quote`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...authHeadersFromEnv(env) },
      body: JSON.stringify(body),
    });
    if (up.status === 401) {
      return sendJson(res, 401, {
        error: 'confidential dry quote requires Partner authentication',
        inviteOnly: true,
        badge: '401 · invite-only',
        message: up.json?.message || 'User authentication is required for confidential intent quotes',
        hint: 'Set NEAR_1CLICK_API_KEY and/or NEAR_1CLICK_BEARER_TOKEN in the server environment (never in the browser), or use confidentiality:"public" for the unauthenticated dry quote.',
        dry: true, executes: false, confidentiality: value.confidentiality,
        privacyWarning: PRIVACY_WARNING, privacyWarningSource: PRIVACY_WARNING_SOURCE,
      });
    }
    if (!up.ok) {
      return sendJson(res, up.status >= 400 && up.status < 500 ? up.status : 502, {
        error: 'NEAR 1Click dry quote failed', upstreamStatus: up.status,
        message: up.json?.message || 'upstream error', dry: true, executes: false,
      });
    }
    if (up.json?.quote?.depositAddress || up.json?.depositAddress) {
      // A dry run must never yield a deposit address; refuse rather than relay.
      return sendJson(res, 502, { error: 'unexpected depositAddress in dry-run response — refusing to relay it', dry: true, executes: false });
    }
    return sendJson(res, 200, {
      source: `${nearBase}/v0/quote`, live: true, dry: true, executes: false,
      note: 'Live dry-run quote only — no deposit address, nothing to send funds to, no swap executed.',
      request: { originAsset: value.originAsset, destinationAsset: value.destinationAsset, amount: value.amount, confidentiality: value.confidentiality },
      quote: up.json?.quote ?? up.json,
      privacyWarning: PRIVACY_WARNING, privacyWarningSource: PRIVACY_WARNING_SOURCE,
    });
  }

  async function handleBscInspect(url, res) {
    const address = url.searchParams.get('address') || '';
    if (address && !/^0x[0-9a-fA-F]{40}$/.test(address)) {
      return sendJson(res, 400, { error: 'address must be a 0x-prefixed 20-byte hex address' });
    }
    const calls = [
      { method: 'eth_chainId' }, { method: 'eth_blockNumber' },
      { method: 'eth_gasPrice' }, { method: 'eth_getBlockByNumber', params: ['latest', false] },
    ];
    if (address) {
      calls.push({ method: 'eth_getBalance', params: [address, 'latest'] });
      calls.push({ method: 'eth_getCode', params: [address, 'latest'] });
    }
    const { rpcUrl, results } = await bscRpc(fetchImpl, bscRpcUrls, calls);
    const [chainId, blockNumber, gasPrice, block, balance, code] = results;
    const blockTs = block ? hexToBigInt(block.timestamp) : null;
    const out = {
      source: rpcUrl, live: true, readOnly: true, executes: false,
      fetchedAt: new Date().toISOString(),
      chainId: Number(hexToBigInt(chainId)),
      chain: 'BNB Smart Chain',
      blockNumber: Number(hexToBigInt(blockNumber)),
      gasPriceWei: String(hexToBigInt(gasPrice)),
      gasPriceGwei: Number(hexToBigInt(gasPrice)) / 1e9,
      latestBlock: block ? {
        number: Number(hexToBigInt(block.number)),
        hash: block.hash,
        timestamp: blockTs === null ? null : new Date(Number(blockTs) * 1000).toISOString(),
        txCount: Array.isArray(block.transactions) ? block.transactions.length : null,
        gasUsed: String(hexToBigInt(block.gasUsed)),
        gasLimit: String(hexToBigInt(block.gasLimit)),
      } : null,
    };
    if (address) {
      out.address = {
        address,
        balanceWei: String(hexToBigInt(balance)),
        balanceBnb: Number(hexToBigInt(balance)) / 1e18,
        isContract: typeof code === 'string' && code !== '0x',
        codeBytes: typeof code === 'string' ? Math.max(0, (code.length - 2) / 2) : null,
      };
    }
    return sendJson(res, 200, out);
  }

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://localhost');
      if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) {
        const html = await fs.promises.readFile(path.join(publicDir, 'index.html'));
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
        return res.end(html);
      }
      if (req.method === 'GET' && url.pathname === '/api/health') {
        return sendJson(res, 200, {
          ok: true, service: 'veilintent-demo-proxy',
          nearAuthConfigured: Object.keys(authHeadersFromEnv(env)).length > 0,
          note: 'Credentials, if configured, live only in server env and are never sent to the browser.',
        });
      }
      if (req.method === 'GET' && url.pathname === '/api/near/tokens') return await handleTokens(url, res);
      if (req.method === 'POST' && url.pathname === '/api/near/quote') return await handleQuote(req, res);
      if (req.method === 'GET' && url.pathname === '/api/bsc/inspect') return await handleBscInspect(url, res);
      return sendJson(res, 404, { error: 'not found' });
    } catch (e) {
      return sendJson(res, e.status || 502, { error: e.message || 'proxy error', executes: false });
    }
  });
  return server;
}

if (require.main === module) {
  const port = Number(process.env.PORT || 8080);
  const host = process.env.HOST || '127.0.0.1';
  createServer().listen(port, host, () => {
    console.log(`VeilIntent demo + proxy at http://${host}:${port}`);
    console.log(`NEAR Partner auth configured (server env only): ${Object.keys(authHeadersFromEnv(process.env)).length > 0}`);
    console.log('Dry quotes only (dry:true forced); BSC inspection read-only; no funds move.');
  });
}

module.exports = {
  createServer, authHeadersFromEnv, buildDryQuoteBody, validateQuoteInput,
  PRIVACY_WARNING, PRIVACY_WARNING_SOURCE, BSC_READ_METHODS, DEFAULT_BSC_RPC_URLS,
};
