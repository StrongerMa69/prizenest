'use strict';
/**
 * VeilIntent core — unified private payment intent (AnomaPay track)
 * + confidential agent intent (NEAR Intents track).
 *
 * Privacy model (prototype, honestly scoped):
 * - Every private field gets its own salted SHA-256 field commitment.
 * - The intent commitment is a hash over the sorted field commitments.
 * - Selective disclosure reveals (value + field salt) for chosen fields only;
 *   a verifier can check them against the public field commitments without
 *   learning anything about the other fields (their salts stay secret).
 * - This is a commitment scheme, NOT zero-knowledge proofs and NOT shielded
 *   settlement. Real shielded execution is delegated to the adapters in
 *   adapters.js (AnomaPay / NEAR Intents) once credentials exist.
 * - Settlement here is MOCK and always labelled as such.
 */
const crypto = require('node:crypto');

const PAYMENT_FIELDS = ['from', 'to', 'amount', 'asset', 'chain', 'memo'];
const AGENT_FIELDS = ['agent', 'goal', 'maxSpend', 'asset', 'constraints'];
const STATUSES = ['created', 'open', 'quoted', 'accepted', 'settled-mock', 'cancelled', 'expired'];

function sha256(str) {
  return crypto.createHash('sha256').update(str, 'utf8').digest('hex');
}
/** Canonical JSON: stable key order so commitments are reproducible. */
function canonical(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  return '{' + Object.keys(value).sort()
    .map((k) => JSON.stringify(k) + ':' + canonical(value[k])).join(',') + '}';
}
function fieldCommitment(field, value, salt) {
  return sha256(canonical(['veilintent/field/v1', field, value, salt]));
}
function rootCommitment(fieldCommitments) {
  const entries = Object.keys(fieldCommitments).sort()
    .map((f) => [f, fieldCommitments[f]]);
  return sha256(canonical(['veilintent/intent/v1', entries]));
}
function requireString(v, name) {
  if (typeof v !== 'string' || !v.trim()) throw new Error(`invalid intent: ${name} must be a non-empty string`);
  return v.trim();
}
function requirePositive(v, name) {
  if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) {
    throw new Error(`invalid intent: ${name} must be a finite number > 0`);
  }
  return v;
}
function validateDisclose(disclose, allowed) {
  if (!Array.isArray(disclose)) throw new Error('invalid intent: disclose must be an array');
  for (const f of disclose) {
    if (!allowed.includes(f)) throw new Error(`invalid intent: cannot disclose unknown field "${f}"`);
  }
  return [...new Set(disclose)];
}

function requireFinitePositive(v, name) {
  if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) {
    throw new Error(`invalid intent: ${name} must be a finite number > 0`);
  }
  return v;
}
function requireTimestamp(now) {
  if (typeof now !== 'number' || !Number.isFinite(now)) {
    throw new Error('invalid intent: now must be a finite timestamp');
  }
  return now;
}

function buildIntent(kind, fields, { disclose = [], ttlMs = 15 * 60 * 1000, now = Date.now() } = {}) {
  requireFinitePositive(ttlMs, 'ttlMs');
  requireTimestamp(now);
  const salts = {};
  const fieldCommitments = {};
  for (const [field, value] of Object.entries(fields)) {
    salts[field] = crypto.randomBytes(16).toString('hex');
    fieldCommitments[field] = fieldCommitment(field, value, salts[field]);
  }
  const commitment = rootCommitment(fieldCommitments);
  const intent = {
    id: 'vi_' + commitment.slice(0, 16),
    kind, // 'payment' | 'agent'
    fields, // PRIVATE — never publish this object as-is; use publicView()
    salts, // PRIVATE
    fieldCommitments,
    commitment,
    disclose: validateDisclose(disclose, Object.keys(fields)),
    status: kind === 'agent' ? 'open' : 'created',
    createdAt: new Date(now).toISOString(),
    expiresAt: new Date(now + ttlMs).toISOString(),
    events: [{ type: 'created', at: new Date(now).toISOString() }],
  };
  return intent;
}

/** Private payment intent (AnomaPay track surface). */
function createPaymentIntent({ from, to, amount, asset = 'USDT', chain = 'BNB Smart Chain', memo = '', disclose = [], ttlMs, now } = {}) {
  return buildIntent('payment', {
    from: requireString(from, 'from'),
    to: requireString(to, 'to'),
    amount: requirePositive(amount, 'amount'),
    asset: requireString(asset, 'asset'),
    chain: requireString(chain, 'chain'),
    memo: typeof memo === 'string' ? memo : (() => { throw new Error('invalid intent: memo must be a string'); })(),
  }, { disclose, ttlMs, now });
}

/** Confidential agent intent (NEAR Intents track surface). */
function createAgentIntent({ agent, goal, maxSpend, asset = 'USDT', constraints = '', disclose = [], ttlMs, now } = {}) {
  return buildIntent('agent', {
    agent: requireString(agent, 'agent'),
    goal: requireString(goal, 'goal'),
    maxSpend: requirePositive(maxSpend, 'maxSpend'),
    asset: requireString(asset, 'asset'),
    constraints: typeof constraints === 'string' ? constraints : (() => { throw new Error('invalid intent: constraints must be a string'); })(),
  }, { disclose, ttlMs, now });
}

/** What the public / a solver board may see: commitments + disclosed fields only. */
function publicView(intent) {
  const disclosed = {};
  for (const f of intent.disclose) disclosed[f] = intent.fields[f];
  return {
    id: intent.id,
    kind: intent.kind,
    commitment: intent.commitment,
    fieldCommitments: { ...intent.fieldCommitments },
    disclosed,
    hiddenFields: Object.keys(intent.fields).filter((f) => !intent.disclose.includes(f)),
    status: intent.status,
    createdAt: intent.createdAt,
    expiresAt: intent.expiresAt,
  };
}

/**
 * Selective-disclosure proof for chosen fields. Reveals only those fields'
 * values + salts; every other field stays hidden behind its commitment.
 */
function createDisclosure(intent, fields) {
  const allowed = Object.keys(intent.fields);
  const chosen = validateDisclose(fields, allowed);
  const revealed = {};
  for (const f of chosen) revealed[f] = { value: intent.fields[f], salt: intent.salts[f] };
  return { intentId: intent.id, commitment: intent.commitment, revealed };
}

/** Verify a disclosure against a public view. Returns true/false, never throws on bad proofs. */
function verifyDisclosure(view, proof) {
  try {
    if (!view || !proof || proof.commitment !== view.commitment || proof.intentId !== view.id) return false;
    if (rootCommitment(view.fieldCommitments) !== view.commitment) return false;
    // A proof that reveals nothing proves nothing — reject vacuous proofs.
    if (!proof.revealed || typeof proof.revealed !== 'object' || Array.isArray(proof.revealed)) return false;
    const entries = Object.entries(proof.revealed);
    if (entries.length === 0) return false;
    for (const [field, entry] of entries) {
      if (!entry || typeof entry !== 'object' || typeof entry.salt !== 'string' || !('value' in entry)) return false;
      const { value, salt } = entry;
      if (fieldCommitment(field, value, salt) !== view.fieldCommitments[field]) return false;
    }
    return true;
  } catch { return false; }
}

/** Recompute commitments from the private intent (tamper check). */
function verifyIntent(intent) {
  try {
  if (!intent || !intent.fields || !intent.salts || !intent.fieldCommitments) return false;
  for (const [field, value] of Object.entries(intent.fields)) {
    if (fieldCommitment(field, value, intent.salts[field]) !== intent.fieldCommitments[field]) return false;
  }
  return rootCommitment(intent.fieldCommitments) === intent.commitment
    && intent.id === 'vi_' + intent.commitment.slice(0, 16);
  } catch { return false; }
}

function isExpired(intent, now = Date.now()) {
  return now > Date.parse(intent.expiresAt);
}
function assertLive(intent, now) {
  if (isExpired(intent, now)) {
    intent.status = 'expired';
    throw new Error('intent expired');
  }
  if (['settled-mock', 'cancelled'].includes(intent.status)) {
    throw new Error(`intent is ${intent.status}`);
  }
}

/**
 * A solver quote bound to the intent commitment.
 * Payment intents: price = solver fee (must be < amount).
 * Agent intents:   price = fill price (must be <= maxSpend budget).
 * The "signature" is a mock binding hash, NOT a cryptographic solver signature.
 */
function quoteSignature(q) {
  return sha256(canonical(['veilintent/mock-quote-sig/v2', q.quoteId, q.intentId, q.commitment,
    q.solver, q.price, q.asset, q.etaSeconds, q.expiresAt]));
}
/** Re-check a quote object against the intent (forged-quote defence). */
function assertValidQuote(intent, quote, now = Date.now()) {
  requireTimestamp(now);
  if (!quote || quote.commitment !== intent.commitment || quote.intentId !== intent.id) {
    throw new Error('quote does not match intent commitment');
  }
  requireString(quote.solver, 'solver');
  requirePositive(quote.price, 'price');
  if (intent.kind === 'agent' && quote.price > intent.fields.maxSpend) {
    throw new Error(`quote over budget: ${quote.price} > maxSpend ${intent.fields.maxSpend}`);
  }
  if (intent.kind === 'payment' && quote.price >= intent.fields.amount) {
    throw new Error(`quote fee must be < amount: ${quote.price} >= ${intent.fields.amount}`);
  }
  if (quote.asset !== intent.fields.asset) throw new Error('quote asset does not match intent asset');
  if (typeof quote.etaSeconds !== 'number' || !Number.isFinite(quote.etaSeconds) || quote.etaSeconds < 0) {
    throw new Error('invalid quote: etaSeconds must be a finite number >= 0');
  }
  if (!Number.isFinite(Date.parse(quote.expiresAt))) throw new Error('invalid quote: expiresAt must be a valid date');
  // Signature binds quoteId, asset, ETA and expiry too — extending expiresAt,
  // swapping asset/ETA, or renaming the quote after issuance breaks it.
  const expectedSig = quoteSignature(quote);
  if (quote.mockSignature !== expectedSig) throw new Error('quote signature mismatch');
  if (now > Date.parse(quote.expiresAt)) throw new Error('quote expired');
}

function createQuote(intent, { solver, price, etaSeconds = 60, ttlMs = 60 * 1000, now = Date.now() } = {}) {
  assertLive(intent, now);
  requireTimestamp(now);
  if (intent.status === 'accepted') throw new Error('intent already has an accepted quote');
  requireString(solver, 'solver');
  requirePositive(price, 'price');
  if (typeof etaSeconds !== 'number' || !Number.isFinite(etaSeconds) || etaSeconds < 0) {
    throw new Error('invalid quote: etaSeconds must be a finite number >= 0');
  }
  requireFinitePositive(ttlMs, 'ttlMs');
  if (intent.kind === 'agent' && price > intent.fields.maxSpend) {
    throw new Error(`quote over budget: ${price} > maxSpend ${intent.fields.maxSpend}`);
  }
  if (intent.kind === 'payment' && price >= intent.fields.amount) {
    throw new Error(`quote fee must be < amount: ${price} >= ${intent.fields.amount}`);
  }
  const quote = {
    quoteId: 'q_' + sha256(canonical([intent.commitment, solver, price, now])).slice(0, 16),
    intentId: intent.id,
    commitment: intent.commitment,
    solver, price,
    asset: intent.fields.asset,
    etaSeconds,
    expiresAt: new Date(now + ttlMs).toISOString(),
    note: 'mock solver quote — no real solver, funds, or chain transaction',
  };
  quote.mockSignature = quoteSignature(quote);
  intent.status = 'quoted';
  intent.events.push({ type: 'quoted', solver, price, at: new Date(now).toISOString() });
  return quote;
}

/** Ask several mock solvers and return valid quotes sorted best-first. */
function requestQuotes(intent, solvers, { now = Date.now() } = {}) {
  if (!Array.isArray(solvers)) throw new Error('invalid quote request: solvers must be an array');
  const quotes = [];
  const rejected = [];
  for (const s of solvers) {
    try { quotes.push(createQuote(intent, { ...s, now })); }
    catch (e) { rejected.push({ solver: s && s.solver, reason: e.message }); }
  }
  quotes.sort((a, b) => a.price - b.price);
  return { quotes, rejected };
}

function acceptQuote(intent, quote, { now = Date.now() } = {}) {
  assertLive(intent, now);
  if (intent.status === 'accepted') throw new Error('intent already has an accepted quote');
  assertValidQuote(intent, quote, now);
  intent.status = 'accepted';
  intent.acceptedQuoteId = quote.quoteId;
  intent.events.push({ type: 'quote-accepted', quoteId: quote.quoteId, solver: quote.solver, at: new Date(now).toISOString() });
  return intent;
}

function cancelIntent(intent, { now = Date.now() } = {}) {
  requireTimestamp(now);
  if (intent.status === 'settled-mock') throw new Error('cannot cancel a settled intent');
  if (intent.status === 'cancelled') return intent; // idempotent
  intent.status = 'cancelled';
  intent.events.push({ type: 'cancelled', at: new Date(now).toISOString() });
  return intent;
}

/**
 * Replay-protection ledger: each intent commitment may settle at most once.
 * The nullifier is derived from commitment + quote, mirroring (in miniature,
 * and without ZK) the nullifier idea in shielded pools.
 */
class IntentLedger {
  constructor() { this.nullifiers = new Set(); this.receipts = []; }
  settleMock(intent, quote, { now = Date.now() } = {}) {
    if (!verifyIntent(intent)) throw new Error('commitment mismatch: intent was tampered with');
    if (intent.status !== 'accepted' || intent.acceptedQuoteId !== quote?.quoteId) {
      throw new Error('settle requires an accepted quote for this intent');
    }
    assertLive(intent, now);
    assertValidQuote(intent, quote, now); // expiry + price + signature re-checked at settle
    const nullifier = sha256(canonical(['veilintent/nullifier/v1', intent.commitment, quote.quoteId]));
    if (this.nullifiers.has(nullifier)) throw new Error('replay blocked: nullifier already spent');
    this.nullifiers.add(nullifier);
    intent.status = 'settled-mock';
    const receipt = {
      receiptId: 'r_' + nullifier.slice(0, 16),
      intentId: intent.id,
      kind: intent.kind,
      commitment: intent.commitment,
      nullifier,
      solver: quote.solver,
      price: quote.price,
      asset: quote.asset,
      status: 'settled-mock',
      settledAt: new Date(now).toISOString(),
      note: 'MOCK settlement — no real funds moved, no chain transaction, no gas spent',
    };
    intent.events.push({ type: 'settled-mock', receiptId: receipt.receiptId, at: receipt.settledAt });
    this.receipts.push(receipt);
    return receipt;
  }
}

module.exports = {
  PAYMENT_FIELDS, AGENT_FIELDS, STATUSES,
  createPaymentIntent, createAgentIntent,
  publicView, createDisclosure, verifyDisclosure, verifyIntent,
  createQuote, requestQuotes, acceptQuote, cancelIntent, assertValidQuote,
  IntentLedger, isExpired, canonical, sha256,
};
