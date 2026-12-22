# VeilIntent — pitch script + X intro (DRAFTS, not published)

## 90-second video pitch script

**[0:00 Problem]** "Every payment and every AI-agent trade on a public chain
leaks: who paid whom, how much, and — for agents — the whole strategy.
Privacy tools exist, but they ask users to understand shielded pools and
solver relays before they can send ten dollars."

**[0:20 Product]** "VeilIntent is one intent layer with two faces. For people:
a private payment intent — sender, receiver and memo stay hidden, you choose
exactly which fields to disclose, like the amount for an invoice. For AI
agents: a confidential intent — the goal and budget are committed, never
published, so solvers compete to fill it without seeing the strategy."

**[0:45 Demo]** *(screen)* "I create a payment intent. The public sees only a
commitment and the fields I disclosed. I generate a selective-disclosure
proof — it verifies against the commitment and reveals nothing else. Three
solvers quote; the over-budget one is rejected automatically. I accept the
best quote and settle — clearly labelled mock — and settling twice is blocked
by a nullifier, like a shielded pool in miniature."

**[1:10 Honesty + roadmap]** "Settlement today is mock, and we say so on
every screen. The adapters are real interfaces grounded in the official docs:
AnomaPay's shielded pool is live on BNB Smart Chain and needs Heliax backend
credentials; NEAR Intents has no testnet and its confidential solver relay is
allowlisted, so we integrate its free 1Click dry-run confidential quotes
first. With credentials, the same intent plugs into both. Tests pass;
the demo is a single static file. VeilIntent: state what you want, reveal
only what you choose."

## X intro draft (do not post without Sir's approval)

Introducing VeilIntent — one private intent layer for the @BNBCHAIN Privacy
Hackathon, built for both the AnomaPay and NEAR Intents tracks.

💸 Private payment intents: sender/receiver/memo hidden, disclose only what
you choose
🤖 Confidential agent intents: goal + budget committed, solvers quote blind
🔐 Per-field commitments + selective-disclosure proofs, nullifier replay
protection, tests included

Mock settlement is labelled everywhere — real AnomaPay/NEAR adapters are
stubbed against the official docs until credentials land. Demo + code soon.

#BNBChain #Privacy #AnomaPay #NEARIntents

## Shorter alt (single post)

VeilIntent: state what you want, reveal only what you choose. Private payment
intents (AnomaPay track) + confidential AI-agent intents (NEAR Intents track)
in one prototype for the BNB Chain Privacy Hackathon — commitments, selective
disclosure, solver quotes, labelled mock settlement, passing tests.
