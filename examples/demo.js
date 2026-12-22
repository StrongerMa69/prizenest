'use strict';
/** End-to-end CLI demo: node examples/demo.js — mock settlement, no funds. */
const {
  createPaymentIntent, createAgentIntent, publicView, createDisclosure,
  verifyDisclosure, requestQuotes, acceptQuote, IntentLedger,
} = require('../src/core');
const { AnomaPayAdapter, NearIntentsAdapter } = require('../src/adapters');

const ledger = new IntentLedger();
const show = (label, obj) => console.log(`\n== ${label} ==\n` + JSON.stringify(obj, null, 2));

// 1) Private payment intent (AnomaPay track): disclose amount+asset only.
const pay = createPaymentIntent({
  from: 'alice', to: 'bob', amount: 25, asset: 'USDT', memo: 'invoice #7',
  disclose: ['amount', 'asset'],
});
show('Payment intent — PUBLIC view (sender/receiver/memo hidden)', publicView(pay));
const proof = createDisclosure(pay, ['amount']);
show('Selective disclosure proof (amount only)', proof);
console.log('Disclosure verifies against public view:', verifyDisclosure(publicView(pay), proof));

// 2) Confidential agent intent (NEAR Intents track): goal + budget hidden.
const agent = createAgentIntent({
  agent: 'agent-1', goal: 'buy 1h of market data', maxSpend: 10, asset: 'USDT',
  constraints: 'freshness < 60s', disclose: ['asset'],
});
show('Agent intent — PUBLIC view (goal/budget hidden)', publicView(agent));

// 3) Solver quotes (mock), accept best, mock-settle both intents.
for (const [intent, solvers] of [
  [pay, [{ solver: 'solver-a', price: 0.25 }, { solver: 'solver-b', price: 0.4 }]],
  [agent, [{ solver: 'solver-a', price: 8 }, { solver: 'solver-b', price: 12 }]], // 12 > budget: rejected
]) {
  const { quotes, rejected } = requestQuotes(intent, solvers);
  show(`Quotes for ${intent.kind} intent`, { quotes, rejected });
  acceptQuote(intent, quotes[0]);
  show(`Receipt (${intent.kind})`, ledger.settleMock(intent, quotes[0]));
}

// 4) Real-integration status (honest blockers, nothing executed).
show('AnomaPay adapter status', new AnomaPayAdapter().status());
show('NEAR Intents adapter status', new NearIntentsAdapter().status());
