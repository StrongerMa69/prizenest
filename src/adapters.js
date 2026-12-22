'use strict';
/**
 * Settlement adapters.
 *
 * Default: MockSettlementAdapter (clearly labelled, zero cost, zero chain I/O).
 *
 * Real-integration adapters are grounded in the official docs (see
 * docs/INTEGRATION.md). The AnomaPay IDENTITY layer is real local WASM
 * (src/anoma-identity.mjs: initWasm/createUserKeyring/Pay Address via
 * @anomaorg/anoma-app-sdk@2.0.1). Settlement adapters deliberately REFUSE
 * to execute live transfers because:
 *  - AnomaPay: backend / indexer / Envio access requires credentials issued
 *    by Heliax; SDK 2.x ships no hardcoded chain list/BSC forwarder (both
 *    come from the credentialed backend config), there is no free
 *    BSC-testnet shielded pool to spend test funds in, and mainnet gas is
 *    out of scope for this prototype.
 *  - NEAR Intents: there is NO testnet deployment (official FAQ). The solver
 *    Message Bus requires a Partner JWT + KYC/KYB, and confidential-relay
 *    solvers are allowlisted. The one free, no-funds surface is a 1Click
 *    DRY-RUN quote (dry:true returns no deposit address and executes
 *    nothing), which NearIntentsAdapter can build and, only when a fetch
 *    implementation is explicitly injected, request.
 *
 * Nothing in this file moves funds, spends gas, or fakes a transaction hash.
 */
const { IntentLedger } = require('./core');

class IntegrationBlockedError extends Error {
  constructor(adapter, reasons) {
    super(`${adapter} live execution blocked: ${reasons.join('; ')}`);
    this.name = 'IntegrationBlockedError';
    this.reasons = reasons;
  }
}

class MockSettlementAdapter {
  constructor() { this.name = 'mock'; this.ledger = new IntentLedger(); }
  status() {
    return { adapter: this.name, live: false, ready: true, note: 'Mock settlement only — no real funds, no gas.' };
  }
  settle(intent, quote, opts) { return this.ledger.settleMock(intent, quote, opts); }
}

/**
 * AnomaPay adapter: real local identity layer, blocked settlement.
 * Identity (src/anoma-identity.mjs, ESM — the SDK CJS entry is broken
 * upstream) executes locally: initWasm -> createUserKeyring ->
 * extractUserPublicKeys -> encodePayAddress/isValidPayAddress/
 * decodePayAddress -> serialize/deserialize keyring. Chain config incl.
 * the BSC forwarder comes only from env/backend config
 * (readAnomaBackendEnv); SDK 2.x hardcodes none of it.
 * Remaining real flow (NOT executed): register discovery keys with the
 * Indexer -> mint (Permit2 deposit into shielded pool) -> shielded
 * transfer (TransferBuilder/ParametersDraftResolver/PayloadBuilder,
 * submitted to the proving backend) -> burn (withdraw).
 */
class AnomaPayAdapter {
  /**
   * @param backendEnv result of readAnomaBackendEnv() from
   *   src/anoma-identity.mjs (optional; defaults to unconfigured labels).
   */
  constructor({ backendEnv = null, chain = 'BNB Smart Chain' } = {}) {
    this.name = 'anomapay';
    this.backendEnv = backendEnv; this.chain = chain;
  }
  blockers() {
    if (this.backendEnv) return [...this.backendEnv.blockers];
    return [
      'Heliax-issued backend/indexer/Envio credentials not provided (required per docs.anoma.net/build-simple-app); backend env not configured (see .env.example)',
      'no chain config in env: SDK 2.x ships no hardcoded chain list or BSC forwarder — both come from the backend network configuration',
      'live shielded transfer would spend mainnet funds/gas — disabled in this prototype',
    ];
  }
  status() {
    return {
      adapter: this.name, live: false, ready: false, chain: this.chain,
      identityLayer: 'real local WASM via src/anoma-identity.mjs (@anomaorg/anoma-app-sdk@2.0.1): initWasm, createUserKeyring, extractUserPublicKeys, encode/isValid/decode Pay Address, serialize/deserialize keyring',
      settlement: 'blocked — not executed under any env configuration in this prototype',
      backend: this.backendEnv
        ? { label: this.backendEnv.label, configured: this.backendEnv.configured, bscForwarderAddress: this.backendEnv.bsc?.forwarderAddress ?? null }
        : { label: 'unconfigured', configured: false, bscForwarderAddress: null },
      blockers: this.blockers(),
    };
  }
  /** Map a VeilIntent payment intent onto the AnomaPay steps. Plan only — executes nothing. */
  buildTransferPlan(intent) {
    if (intent.kind !== 'payment') throw new Error('AnomaPay adapter only plans payment intents');
    const bsc = this.backendEnv?.bsc ?? null;
    return {
      adapter: this.name, executes: false, chain: intent.fields.chain, asset: intent.fields.asset,
      commitment: intent.commitment,
      bscForwarderAddress: bsc?.forwarderAddress ?? null,
      bscForwarderSource: bsc ? bsc.source : 'not configured — backend-supplied via env, never hardcoded',
      steps: [
        'REAL/local: await initWasm(); createUserKeyring() (or createUserKeyringFromPasskey in a browser)',
        'REAL/local: extractUserPublicKeys + encodePayAddress; validate counterparty with isValidPayAddress/decodePayAddress',
        'BLOCKED: register discovery keys with Indexer (needs Heliax credentials)',
        'BLOCKED: mint — Permit2-authorised ERC-20 deposit into the shielded pool via the backend-configured forwarder',
        'BLOCKED: transfer — TransferBuilder (env verifying key) + ParametersDraftResolver + PayloadBuilder, submit to proving backend, poll status',
        'BLOCKED: burn — withdraw to an EVM wallet when the recipient wants public funds',
      ],
      blockers: this.blockers(),
    };
  }
  async settle() { throw new IntegrationBlockedError(this.name, this.blockers()); }
}

/**
 * Load the ESM identity layer from CommonJS. Dynamic import is required:
 * the SDK's CJS entry throws in encodePayAddress (bs58 interop, verified
 * against 2.0.1), while its ESM entry works.
 */
async function loadAnomaIdentity() {
  return import('./anoma-identity.mjs');
}

/**
 * NEAR Intents adapter stub.
 * Real surfaces per docs.near-intents.org:
 *  - 1Click Swap API: POST https://1click.chaindefuser.com/v0/quote with
 *    dry:true validates and prices without executing (no deposit address).
 *    confidentiality: 'basic' | 'advanced' enables a confidential swap, but
 *    live-check 2026-12-22: confidential quotes (even dry) require user
 *    authentication (HTTP 401 without a Partner API key/JWT); only the
 *    public dry quote succeeds unauthenticated.
 *  - Solver Message Bus (wss://solver-relay-v2.chaindefuser.com/ws): needs a
 *    Partner JWT, KYC/KYB, a NEAR mainnet account and deposited liquidity in
 *    intents.near; confidential solvers are allowlisted on intents.far.
 *  - No testnet exists (official FAQ) — hence dry-run quotes only here.
 */
class NearIntentsAdapter {
  constructor({ apiKey = null, bearerToken = null, fetchImpl = null, baseUrl = 'https://1click.chaindefuser.com' } = {}) {
    this.name = 'near-intents';
    // Server-side only: apiKey -> X-API-Key, bearerToken -> Authorization: Bearer.
    // In the demo these come from server env via src/server.js, never the browser.
    this.apiKey = apiKey; this.bearerToken = bearerToken;
    this.fetchImpl = fetchImpl; this.baseUrl = baseUrl;
  }
  authHeaders() {
    const h = {};
    if (this.apiKey) h['X-API-Key'] = this.apiKey;
    if (this.bearerToken) h.Authorization = `Bearer ${this.bearerToken}`;
    return h;
  }
  get authConfigured() { return Boolean(this.apiKey || this.bearerToken); }
  blockers() {
    const b = ['no NEAR Intents testnet exists (official FAQ) — live fills require NEAR mainnet funds'];
    if (!this.authConfigured) {
      b.push('no Partner API key/JWT: public dry quotes work unauthenticated (extra fee), but confidentiality basic/advanced dry quotes return HTTP 401 "User authentication is required for confidential intent quotes" (live-checked 2026-12-22); solver relay requires KYC/KYB');
    }
    b.push('confidential-relay solver access is allowlist-gated');
    return b;
  }
  status() {
    return {
      adapter: this.name, live: false, ready: false,
      // dryQuoteReady = a dry quote can be requested; only the public
      // variant succeeds without credentials (see blockers).
      dryQuoteReady: true, publicDryQuoteReady: true,
      confidentialDryQuoteReady: this.authConfigured,
      authConfigured: this.authConfigured,
      blockers: this.blockers(),
    };
  }
  /**
   * Build a 1Click DRY-RUN quote request body. dry:true is hard-coded:
   * this prototype never requests a live deposit address.
   * Asset ids must be 1Click asset identifiers (from its token list).
   */
  buildDryQuoteRequest({ originAsset, destinationAsset, amount, recipient, refundTo, confidentiality = 'basic', deadline, slippageTolerance = 100 } = {}) {
    for (const [k, v] of Object.entries({ originAsset, destinationAsset, amount, recipient, refundTo })) {
      if (v === undefined || v === null || v === '') throw new Error(`dry quote: ${k} is required`);
    }
    if (!['public', 'basic', 'advanced'].includes(confidentiality)) {
      throw new Error('dry quote: confidentiality must be public|basic|advanced');
    }
    return {
      dry: true, // hard-coded: validate + price only, never execute
      swapType: 'EXACT_INPUT',
      slippageTolerance,
      originAsset, depositType: 'ORIGIN_CHAIN',
      destinationAsset, amount: String(amount),
      recipient, recipientType: 'DESTINATION_CHAIN',
      refundTo, refundType: 'ORIGIN_CHAIN',
      confidentiality,
      deadline: deadline || new Date(Date.now() + 10 * 60 * 1000).toISOString(),
    };
  }
  /**
   * Request the dry-run quote. Requires an explicitly injected fetch so tests
   * and the static demo never make surprise network calls.
   */
  async requestDryQuote(params) {
    if (!this.fetchImpl) {
      throw new IntegrationBlockedError(this.name, ['no fetch implementation injected — dry quote not sent']);
    }
    const body = this.buildDryQuoteRequest(params);
    const headers = { 'Content-Type': 'application/json', ...this.authHeaders() };
    const res = await this.fetchImpl(`${this.baseUrl}/v0/quote`, {
      method: 'POST', headers, body: JSON.stringify(body),
    });
    if (!res.ok) {
      // Surface the server's message verbatim (e.g. the 401 auth requirement
      // for confidential quotes) instead of a bare status code.
      let detail = '';
      try {
        const text = typeof res.text === 'function' ? await res.text() : '';
        if (text) {
          try { detail = JSON.parse(text).message || text; } catch { detail = text; }
        } else if (typeof res.json === 'function') {
          detail = (await res.json())?.message || '';
        }
      } catch { /* error body unreadable — status alone will have to do */ }
      throw new Error(`1Click dry quote failed: HTTP ${res.status}${detail ? ` — ${detail}` : ''}`);
    }
    const json = await res.json();
    if (json?.quote?.depositAddress) {
      // A dry run must not return a deposit address; refuse to surface one.
      throw new Error('unexpected depositAddress in dry-run response — refusing to use it');
    }
    return { dry: true, executes: false, response: json };
  }
  /** Live 1Click token list (read-only). Injected fetch only, like the dry quote. */
  async listTokens({ blockchain = null } = {}) {
    if (!this.fetchImpl) {
      throw new IntegrationBlockedError(this.name, ['no fetch implementation injected — token list not requested']);
    }
    const res = await this.fetchImpl(`${this.baseUrl}/v0/tokens`, {
      headers: { Accept: 'application/json', ...this.authHeaders() },
    });
    if (!res.ok) throw new Error(`1Click token list failed: HTTP ${res.status}`);
    const tokens = await res.json();
    if (!Array.isArray(tokens)) throw new Error('1Click token list: unexpected response shape');
    return blockchain
      ? tokens.filter((t) => String(t.blockchain).toLowerCase() === String(blockchain).toLowerCase())
      : tokens;
  }
  async settle() { throw new IntegrationBlockedError(this.name, this.blockers()); }
}

module.exports = { MockSettlementAdapter, AnomaPayAdapter, NearIntentsAdapter, IntegrationBlockedError, loadAnomaIdentity };
