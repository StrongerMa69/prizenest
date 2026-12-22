'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  createPaymentIntent, createAgentIntent, publicView,
  createDisclosure, verifyDisclosure, verifyIntent,
  createQuote, requestQuotes, acceptQuote, cancelIntent, IntentLedger,
} = require('../src/core');
const { MockSettlementAdapter, AnomaPayAdapter, NearIntentsAdapter, IntegrationBlockedError } = require('../src/adapters');

const NOW = Date.parse('2027-01-10T00:00:00Z');

test('payment intent: public view hides undisclosed fields', () => {
  const i = createPaymentIntent({ from: 'alice', to: 'bob', amount: 25, memo: 'rent', disclose: ['amount', 'asset'], now: NOW });
  const v = publicView(i);
  assert.equal(v.disclosed.amount, 25);
  assert.equal(v.disclosed.asset, 'USDT');
  assert.deepEqual(v.hiddenFields.sort(), ['chain', 'from', 'memo', 'to']);
  assert.equal(JSON.stringify(v).includes('alice'), false);
  assert.equal(JSON.stringify(v).includes('bob'), false);
  assert.equal(JSON.stringify(v).includes('rent'), false);
  assert.match(v.commitment, /^[0-9a-f]{64}$/);
});

test('agent intent: goal and budget hidden by default', () => {
  const i = createAgentIntent({ agent: 'agent-1', goal: 'buy market data', maxSpend: 10, now: NOW });
  const v = publicView(i);
  assert.deepEqual(v.disclosed, {});
  assert.equal(JSON.stringify(v).includes('buy market data'), false);
  assert.equal(i.status, 'open');
});

test('selective disclosure verifies; forged disclosure fails', () => {
  const i = createPaymentIntent({ from: 'alice', to: 'bob', amount: 25, now: NOW });
  const v = publicView(i);
  const proof = createDisclosure(i, ['amount']);
  assert.equal(verifyDisclosure(v, proof), true);
  // proof reveals amount only — no sender/receiver values or salts
  assert.deepEqual(Object.keys(proof.revealed), ['amount']);
  const forged = structuredClone(proof);
  forged.revealed.amount.value = 2500;
  assert.equal(verifyDisclosure(v, forged), false);
  const wrongIntent = createPaymentIntent({ from: 'alice', to: 'bob', amount: 25, now: NOW });
  assert.equal(verifyDisclosure(publicView(wrongIntent), proof), false);
});

test('tampering with a private field breaks verifyIntent and settlement', () => {
  const i = createAgentIntent({ agent: 'a', goal: 'g', maxSpend: 10, now: NOW });
  assert.equal(verifyIntent(i), true);
  i.fields.maxSpend = 10000;
  assert.equal(verifyIntent(i), false);
});

test('validation rejects bad intents', () => {
  assert.throws(() => createPaymentIntent({ from: 'a', to: 'b', amount: 0 }), /amount/);
  assert.throws(() => createPaymentIntent({ from: '', to: 'b', amount: 1 }), /from/);
  assert.throws(() => createAgentIntent({ agent: 'a', goal: 'g', maxSpend: -1 }), /maxSpend/);
  assert.throws(() => createPaymentIntent({ from: 'a', to: 'b', amount: 1, disclose: ['secret'] }), /disclose/);
});

test('solver quotes: budget/fee rules, sorting, rejection reasons', () => {
  const agent = createAgentIntent({ agent: 'a', goal: 'g', maxSpend: 10, now: NOW });
  const { quotes, rejected } = requestQuotes(agent, [
    { solver: 's-expensive', price: 11 },
    { solver: 's-mid', price: 8 },
    { solver: 's-best', price: 7.5 },
  ], { now: NOW });
  assert.deepEqual(quotes.map((q) => q.solver), ['s-best', 's-mid']);
  assert.equal(rejected.length, 1);
  assert.match(rejected[0].reason, /over budget/);

  const pay = createPaymentIntent({ from: 'a', to: 'b', amount: 25, now: NOW });
  assert.throws(() => createQuote(pay, { solver: 's', price: 25, now: NOW }), /fee/);
  assert.equal(createQuote(pay, { solver: 's', price: 0.25, now: NOW }).price, 0.25);
});

test('full E2E: create -> quote -> accept -> mock settle -> replay blocked', () => {
  const ledger = new IntentLedger();
  const i = createAgentIntent({ agent: 'agent-1', goal: 'buy data', maxSpend: 10, disclose: ['asset'], now: NOW });
  const { quotes } = requestQuotes(i, [{ solver: 's1', price: 8 }, { solver: 's2', price: 9 }], { now: NOW });
  acceptQuote(i, quotes[0], { now: NOW });
  const receipt = ledger.settleMock(i, quotes[0], { now: NOW });
  assert.equal(receipt.status, 'settled-mock');
  assert.match(receipt.note, /MOCK/);
  assert.equal(i.status, 'settled-mock');
  assert.throws(() => ledger.settleMock(i, quotes[0], { now: NOW }), /accepted|replay/);
});

test('settle without accepting, mismatched quote, expired quote/intent all fail', () => {
  const ledger = new IntentLedger();
  const i = createPaymentIntent({ from: 'a', to: 'b', amount: 25, now: NOW });
  const q = createQuote(i, { solver: 's', price: 0.1, now: NOW });
  assert.throws(() => ledger.settleMock(i, q, { now: NOW }), /accepted/);

  const other = createPaymentIntent({ from: 'a', to: 'c', amount: 25, now: NOW });
  assert.throws(() => acceptQuote(other, q, { now: NOW }), /does not match/);
  assert.throws(() => acceptQuote(i, q, { now: NOW + 61_000 }), /quote expired/);

  const short = createAgentIntent({ agent: 'a', goal: 'g', maxSpend: 5, ttlMs: 1000, now: NOW });
  assert.throws(() => createQuote(short, { solver: 's', price: 4, now: NOW + 2000 }), /expired/);
  assert.equal(short.status, 'expired');
});

test('cancel prevents quoting/settlement', () => {
  const i = createAgentIntent({ agent: 'a', goal: 'g', maxSpend: 5, now: NOW });
  cancelIntent(i, { now: NOW });
  assert.throws(() => createQuote(i, { solver: 's', price: 4, now: NOW }), /cancelled/);
});

test('mock adapter settles; real adapters refuse live execution with reasons', async () => {
  const mock = new MockSettlementAdapter();
  assert.equal(mock.status().ready, true);
  const i = createPaymentIntent({ from: 'a', to: 'b', amount: 25, now: NOW });
  const q = createQuote(i, { solver: 's', price: 0.1, now: NOW });
  acceptQuote(i, q, { now: NOW });
  assert.equal(mock.settle(i, q, { now: NOW }).status, 'settled-mock');

  const anoma = new AnomaPayAdapter();
  assert.equal(anoma.status().ready, false);
  assert.ok(anoma.status().blockers.some((b) => /Heliax/.test(b)));
  const plan = anoma.buildTransferPlan(createPaymentIntent({ from: 'a', to: 'b', amount: 1, now: NOW }));
  assert.equal(plan.executes, false);
  assert.ok(plan.steps.some((s) => /mint/.test(s)));
  await assert.rejects(() => anoma.settle(), IntegrationBlockedError);

  const near = new NearIntentsAdapter();
  assert.equal(near.status().dryQuoteReady, true);
  assert.ok(near.status().blockers.some((b) => /no NEAR Intents testnet/.test(b)));
  await assert.rejects(() => near.settle(), IntegrationBlockedError);
});

test('NEAR 1Click dry quote: hard-coded dry:true, injected fetch only, deposit address refused', async () => {
  const params = {
    originAsset: 'nep141:wrap.near', destinationAsset: 'nep141:usdt.tether-token.near',
    amount: '1000000000000000000000000', recipient: 'user.near', refundTo: 'user.near',
  };
  const noFetch = new NearIntentsAdapter();
  assert.equal(noFetch.buildDryQuoteRequest(params).dry, true);
  await assert.rejects(() => noFetch.requestDryQuote(params), IntegrationBlockedError);

  let sent;
  const fakeFetch = async (url, opts) => {
    sent = { url, body: JSON.parse(opts.body) };
    return { ok: true, json: async () => ({ quote: { amountOut: '42' } }) };
  };
  const near = new NearIntentsAdapter({ fetchImpl: fakeFetch });
  const out = await near.requestDryQuote(params);
  assert.equal(sent.url, 'https://1click.chaindefuser.com/v0/quote');
  assert.equal(sent.body.dry, true);
  assert.equal(sent.body.confidentiality, 'basic');
  assert.equal(out.executes, false);

  const evil = new NearIntentsAdapter({
    fetchImpl: async () => ({ ok: true, json: async () => ({ quote: { depositAddress: 'x' } }) }),
  });
  await assert.rejects(() => evil.requestDryQuote(params), /depositAddress/);
});

test('edge: non-finite ttl/eta and bad timestamps rejected', () => {
  assert.throws(() => createPaymentIntent({ from: 'a', to: 'b', amount: 1, ttlMs: Infinity, now: NOW }), /ttlMs/);
  assert.throws(() => createPaymentIntent({ from: 'a', to: 'b', amount: 1, ttlMs: NaN, now: NOW }), /ttlMs/);
  assert.throws(() => createAgentIntent({ agent: 'a', goal: 'g', maxSpend: 1, now: NaN }), /now/);
  const i = createAgentIntent({ agent: 'a', goal: 'g', maxSpend: 5, now: NOW });
  assert.throws(() => createQuote(i, { solver: 's', price: 1, etaSeconds: -1, now: NOW }), /etaSeconds/);
  assert.throws(() => createQuote(i, { solver: 's', price: 1, ttlMs: 0, now: NOW }), /ttlMs/);
  assert.throws(() => createPaymentIntent({ from: 'a', to: 'b', amount: '25', now: NOW }), /amount/);
});

test('edge: forged / over-budget / re-priced quotes cannot be accepted or settled', () => {
  const i = createAgentIntent({ agent: 'a', goal: 'g', maxSpend: 10, now: NOW });
  const q = createQuote(i, { solver: 's1', price: 8, now: NOW });
  const repriced = { ...q, price: 9 }; // signature no longer matches price
  assert.throws(() => acceptQuote(i, repriced, { now: NOW }), /signature/);
  const forged = { ...q, quoteId: 'q_forged', price: 999, mockSignature: 'x' };
  assert.throws(() => acceptQuote(i, forged, { now: NOW }), /over budget|signature/);
  acceptQuote(i, q, { now: NOW });
  // cannot switch to a different quote after accepting
  assert.throws(() => createQuote(i, { solver: 's2', price: 7, now: NOW }), /accepted/);
  assert.throws(() => acceptQuote(i, q, { now: NOW }), /accepted/);
});

test('edge: quote expiring between accept and settle blocks settlement; cancel idempotent', () => {
  const ledger = new IntentLedger();
  const i = createPaymentIntent({ from: 'a', to: 'b', amount: 25, ttlMs: 10 * 60 * 1000, now: NOW });
  const q = createQuote(i, { solver: 's', price: 0.1, ttlMs: 1000, now: NOW });
  acceptQuote(i, q, { now: NOW });
  assert.throws(() => ledger.settleMock(i, q, { now: NOW + 2000 }), /quote expired/);
  const c = createAgentIntent({ agent: 'a', goal: 'g', maxSpend: 5, now: NOW });
  cancelIntent(c, { now: NOW });
  assert.equal(cancelIntent(c, { now: NOW }).status, 'cancelled');
  assert.equal(c.events.filter((e) => e.type === 'cancelled').length, 1);
});

test('edge: empty memo/constraints allowed; duplicate disclose deduped; salts unique per intent', () => {
  const a = createPaymentIntent({ from: 'a', to: 'b', amount: 1, memo: '', disclose: ['amount', 'amount'], now: NOW });
  assert.deepEqual(a.disclose, ['amount']);
  const b = createPaymentIntent({ from: 'a', to: 'b', amount: 1, memo: '', now: NOW });
  assert.notEqual(a.commitment, b.commitment); // fresh salts => unlinkable commitments
  const g = createAgentIntent({ agent: 'a', goal: 'g', maxSpend: 1, constraints: '', now: NOW });
  assert.equal(verifyIntent(g), true);
});

test('negative: vacuous / malformed disclosure proofs never verify', () => {
  const i = createPaymentIntent({ from: 'alice', to: 'bob', amount: 25, now: NOW });
  const v = publicView(i);
  const proof = createDisclosure(i, ['amount']);
  assert.equal(verifyDisclosure(v, { ...proof, revealed: {} }), false);
  assert.equal(verifyDisclosure(v, { ...proof, revealed: null }), false);
  assert.equal(verifyDisclosure(v, { ...proof, revealed: [] }), false);
  assert.equal(verifyDisclosure(v, { ...proof, revealed: { amount: null } }), false);
  assert.equal(verifyDisclosure(v, { ...proof, revealed: { amount: { value: 25 } } }), false); // no salt
  assert.equal(verifyDisclosure(v, { ...proof, revealed: { amount: { value: '25', salt: proof.revealed.amount.salt } } }), false); // type coercion
  assert.equal(verifyDisclosure(v, { ...proof, revealed: { secret: { value: 1, salt: 'x' } } }), false); // unknown field
  assert.equal(verifyDisclosure(null, proof), false);
  assert.equal(verifyDisclosure(v, null), false);
  // tampered public view: swapped field commitment breaks the root
  const tamperedView = structuredClone(v);
  tamperedView.fieldCommitments.amount = '0'.repeat(64);
  assert.equal(verifyDisclosure(tamperedView, proof), false);
});

test('negative: quote expiry/asset/eta/id tampering breaks the binding signature', () => {
  const i = createAgentIntent({ agent: 'a', goal: 'g', maxSpend: 10, now: NOW });
  const q = createQuote(i, { solver: 's1', price: 8, ttlMs: 1000, now: NOW });
  // extending expiry after issuance must not resurrect an expired quote
  const extended = { ...q, expiresAt: new Date(NOW + 3600_000).toISOString() };
  assert.throws(() => acceptQuote(i, extended, { now: NOW + 2000 }), /signature/);
  assert.throws(() => acceptQuote(i, { ...q, asset: 'BNB' }, { now: NOW }), /asset|signature/);
  assert.throws(() => acceptQuote(i, { ...q, etaSeconds: 0 }, { now: NOW }), /signature/);
  assert.throws(() => acceptQuote(i, { ...q, quoteId: 'q_other' }, { now: NOW }), /signature/);
  assert.throws(() => acceptQuote(i, { ...q, solver: 's2' }, { now: NOW }), /signature/);
  assert.throws(() => acceptQuote(i, { ...q, expiresAt: 'not-a-date' }, { now: NOW }), /expiresAt|signature/);
  assert.throws(() => acceptQuote(i, null, { now: NOW }), /does not match/);
  // untouched quote still works
  acceptQuote(i, q, { now: NOW });
  assert.equal(i.status, 'accepted');
});

test('negative: malformed intents and tampered salts/commitments fail verifyIntent', () => {
  const i = createPaymentIntent({ from: 'a', to: 'b', amount: 5, now: NOW });
  assert.equal(verifyIntent(null), false);
  assert.equal(verifyIntent({}), false);
  const saltSwap = structuredClone(i);
  [saltSwap.salts.from, saltSwap.salts.to] = [saltSwap.salts.to, saltSwap.salts.from];
  assert.equal(verifyIntent(saltSwap), false);
  const idSwap = structuredClone(i);
  idSwap.id = 'vi_0000000000000000';
  assert.equal(verifyIntent(idSwap), false);
  const ledger = new IntentLedger();
  const q = createQuote(i, { solver: 's', price: 0.1, now: NOW });
  acceptQuote(i, q, { now: NOW });
  i.fields.amount = 500; // tamper after accept, before settle
  assert.throws(() => ledger.settleMock(i, q, { now: NOW }), /tampered/);
});

test('boundary: price == budget allowed for agents; fee just under amount allowed; equal fee rejected', () => {
  const agent = createAgentIntent({ agent: 'a', goal: 'g', maxSpend: 10, now: NOW });
  assert.equal(createQuote(agent, { solver: 's', price: 10, now: NOW }).price, 10);
  const pay = createPaymentIntent({ from: 'a', to: 'b', amount: 0.0002, now: NOW });
  assert.ok(createQuote(pay, { solver: 's', price: 0.0001, now: NOW }).price > 0);
  assert.throws(() => createQuote(pay, { solver: 's', price: 0.0002, now: NOW }), /fee/);
  assert.throws(() => createQuote(agent, { solver: '  ', price: 1, now: NOW }), /solver/);
  assert.throws(() => createQuote(agent, { solver: 's', price: NaN, now: NOW }), /price/);
  assert.throws(() => createQuote(agent, { solver: 's', price: Infinity, now: NOW }), /price/);
});

test('negative: requestQuotes robustness — non-array throws, junk entries rejected with reasons', () => {
  const i = createAgentIntent({ agent: 'a', goal: 'g', maxSpend: 10, now: NOW });
  assert.throws(() => requestQuotes(i, 's1', { now: NOW }), /array/);
  const { quotes, rejected } = requestQuotes(i, [null, {}, { solver: 'ok', price: 9 }], { now: NOW });
  assert.equal(quotes.length, 1);
  assert.equal(rejected.length, 2);
  assert.ok(rejected.every((r) => typeof r.reason === 'string' && r.reason.length > 0));
});

test('lifecycle negatives: cancel after accept blocks settle; settled cannot cancel or re-quote', () => {
  const ledger = new IntentLedger();
  const i = createAgentIntent({ agent: 'a', goal: 'g', maxSpend: 10, now: NOW });
  const q = createQuote(i, { solver: 's', price: 8, now: NOW });
  acceptQuote(i, q, { now: NOW });
  cancelIntent(i, { now: NOW });
  assert.throws(() => ledger.settleMock(i, q, { now: NOW }), /accepted|cancelled/);

  const j = createAgentIntent({ agent: 'a', goal: 'g', maxSpend: 10, now: NOW });
  const qj = createQuote(j, { solver: 's', price: 8, now: NOW });
  acceptQuote(j, qj, { now: NOW });
  ledger.settleMock(j, qj, { now: NOW });
  assert.throws(() => cancelIntent(j, { now: NOW }), /settled/);
  assert.throws(() => createQuote(j, { solver: 's2', price: 7, now: NOW }), /settled/);
});

test('privacy: disclosure proof contains no hidden values or salts; unicode/long fields commit fine', () => {
  const i = createPaymentIntent({ from: 'siti-rahmawati', to: 'budi', amount: 7, memo: 'rahasia-'.repeat(50), now: NOW });
  const proof = createDisclosure(i, ['asset']);
  const blob = JSON.stringify(proof);
  assert.equal(blob.includes('siti'), false);
  assert.equal(blob.includes('rahasia'), false);
  assert.equal(blob.includes(i.salts.from), false);
  assert.equal(verifyDisclosure(publicView(i), proof), true);
  const u = createAgentIntent({ agent: 'agen-🤖', goal: 'beli data — café ☕', maxSpend: 3, now: NOW });
  assert.equal(verifyIntent(u), true);
  assert.equal(JSON.stringify(publicView(u)).includes('café'), false);
});

test('adapter negatives: wrong-kind plan, bad dry-quote params, HTTP failure', async () => {
  const anoma = new AnomaPayAdapter();
  assert.throws(() => anoma.buildTransferPlan(createAgentIntent({ agent: 'a', goal: 'g', maxSpend: 1, now: NOW })), /payment/);
  const near = new NearIntentsAdapter();
  assert.throws(() => near.buildDryQuoteRequest({ originAsset: 'x' }), /required/);
  assert.throws(() => near.buildDryQuoteRequest({
    originAsset: 'a', destinationAsset: 'b', amount: '1', recipient: 'r', refundTo: 'r', confidentiality: 'secret',
  }), /confidentiality/);
  const failing = new NearIntentsAdapter({ fetchImpl: async () => ({ ok: false, status: 503, json: async () => ({}) }) });
  await assert.rejects(() => failing.requestDryQuote({
    originAsset: 'a', destinationAsset: 'b', amount: '1', recipient: 'r', refundTo: 'r',
  }), /503/);
  // Live-observed 2026-12-22: confidential dry quotes need authentication;
  // the server message must surface, not a bare status code.
  const unauth = new NearIntentsAdapter({
    fetchImpl: async () => ({
      ok: false, status: 401,
      text: async () => JSON.stringify({ message: 'User authentication is required for confidential intent quotes' }),
    }),
  });
  await assert.rejects(() => unauth.requestDryQuote({
    originAsset: 'a', destinationAsset: 'b', amount: '1', recipient: 'r', refundTo: 'r', confidentiality: 'advanced',
  }), /401 — User authentication is required for confidential intent quotes/);
  assert.equal(near.status().publicDryQuoteReady, true);
  assert.equal(near.status().confidentialDryQuoteReady, false);
});
