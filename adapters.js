'use strict';
/**
 * Settlement adapters.
 *
 * Default: MockSettlementAdapter (clearly labelled, zero cost, zero chain I/O).
 *
 * Real-integration adapters are interface-complete stubs grounded in the
 * official docs (see docs/INTEGRATION.md). They deliberately REFUSE to
 * execute live transfers because:
 *  - AnomaPay: backend / indexer / Envio access requires credentials issued
 *    by Heliax; supported chains in the SDK are mainnets (incl. BSC) plus
 *    Ethereum Sepolia — there is no free BSC-testnet shielded pool to spend
 *    test funds in, and mainnet gas is out of scope for this prototype.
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
 * AnomaPay adapter stub.
 * Real flow per docs.anoma.net: create keyring (passkey) -> Pay Address ->
 * register discovery keys with Indexer -> mint (Permit2 deposit into shielded
 * pool) -> shielded transfer -> burn (withdraw). Transfers are built with
 * @anomaorg/anoma-app-sdk (TransferBuilder / ParametersDraftResolver /
 * PayloadBuilder) and submitted to the proving backend
 * (TransferBackendClient.transfer).
 */
class AnomaPayAdapter {
  constructor({ sdk = null, backendUrl = null, indexerUrl = null, envioUrl = null, credentials = null, chain = 'BNB Smart Chain' } = {}) {
    this.name = 'anomapay';
    this.sdk = sdk; this.backendUrl = backendUrl; this.indexerUrl = indexerUrl;
    this.envioUrl = envioUrl; this.credentials = credentials; this.chain = chain;
  }
  blockers() {
    const b = [];
    if (!this.sdk) b.push('@anomaorg/anoma-app-sdk not installed/bundled');
    if (!this.credentials) b.push('Heliax-issued backend/indexer/Envio credentials not provided (required per docs.anoma.net/build-simple-app)');
    if (!this.backendUrl || !this.indexerUrl) b.push('backend/indexer endpoint URLs not configured');
    b.push('live shielded transfer would spend mainnet funds/gas — disabled in this prototype');
    return b;
  }
  status() {
    const blockers = this.blockers();
    return { adapter: this.name, live: false, ready: false, chain: this.chain, blockers };
  }
  /** Map a VeilIntent payment intent onto the documented AnomaPay steps. Plan only — executes nothing. */
  buildTransferPlan(intent) {
    if (intent.kind !== 'payment') throw new Error('AnomaPay adapter only plans payment intents');
    return {
      adapter: this.name, executes: false, chain: intent.fields.chain, asset: intent.fields.asset,
      commitment: intent.commitment,
      steps: [
        'create/restore keyring via WebAuthn passkey (createUserKeyringFromPasskey)',
        'share Pay Address (getPayAddressFromKeyring); validate counterparty with isValidPayAddress/decodePayAddress',
        'register discovery keys with Indexer (IndexerClient.addKeys)',
        'mint: Permit2-authorised ERC-20 deposit into the shielded pool via forwarder',
        'transfer: build shielded transfer (ParametersDraftResolver + PayloadBuilder), submit via TransferBackendClient.transfer, poll transactionStatus',
        'burn: withdraw to an EVM wallet when the recipient wants public funds',
      ],
      blockers: this.blockers(),
    };
  }
  async settle() { throw new IntegrationBlockedError(this.name, this.blockers()); }
}

/**
 * NEAR Intents adapter stub.
 * Real surfaces per docs.near-intents.org:
 *  - 1Click Swap API: POST https://1click.chaindefuser.com/v0/quote with
 *    dry:true validates and prices without executing (no deposit address).
 *    confidentiality: 'basic' | 'advanced' enables a confidential swap.
 *  - Solver Message Bus (wss://solver-relay-v2.chaindefuser.com/ws): needs a
 *    Partner JWT, KYC/KYB, a NEAR mainnet account and deposited liquidity in
 *    intents.near; confidential solvers are allowlisted on intents.far.
 *  - No testnet exists (official FAQ) — hence dry-run quotes only here.
 */
class NearIntentsAdapter {
  constructor({ apiKey = null, fetchImpl = null, baseUrl = 'https://1click.chaindefuser.com' } = {}) {
    this.name = 'near-intents';
    this.apiKey = apiKey; this.fetchImpl = fetchImpl; this.baseUrl = baseUrl;
  }
  blockers() {
    const b = ['no NEAR Intents testnet exists (official FAQ) — live fills require NEAR mainnet funds'];
    if (!this.apiKey) b.push('no Partner API key/JWT (unauthenticated quotes carry an extra fee; solver relay requires KYC/KYB)');
    b.push('confidential-relay solver access is allowlist-gated');
    return b;
  }
  status() {
    return { adapter: this.name, live: false, ready: false, dryQuoteReady: true, blockers: this.blockers() };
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
    const headers = { 'Content-Type': 'application/json' };
    if (this.apiKey) headers['X-API-Key'] = this.apiKey;
    const res = await this.fetchImpl(`${this.baseUrl}/v0/quote`, {
      method: 'POST', headers, body: JSON.stringify(body),
    });
    if (!res.ok) throw new Error(`1Click dry quote failed: HTTP ${res.status}`);
    const json = await res.json();
    if (json?.quote?.depositAddress) {
      // A dry run must not return a deposit address; refuse to surface one.
      throw new Error('unexpected depositAddress in dry-run response — refusing to use it');
    }
    return { dry: true, executes: false, response: json };
  }
  async settle() { throw new IntegrationBlockedError(this.name, this.blockers()); }
}

module.exports = { MockSettlementAdapter, AnomaPayAdapter, NearIntentsAdapter, IntegrationBlockedError };
