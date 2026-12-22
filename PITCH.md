# PrizeNest — pitch script (DRAFT, not published)

Primary track: **AnomaPay** ("Onchain Privacy Made Easy", $10,000),
BNB Chain Privacy Hackathon. NEAR Intents appears only as a secondary
research surface — do not pitch this as an equal two-track product.
X copy lives in `X_POST_DRAFT.md`; shot-by-shot recording plan in
`VIDEO_STORYBOARD.md`.

**One-liner:** PrizeNest — award the prize in public, pay the winner
in private: organizers commit to a prize payout, prove exactly what
an auditor needs, and settle through AnomaPay's shielded pool so the
winner's wallet, amount, and memo never hit a public explorer.

## 90-second video pitch script

**[0:00 Problem]** "Winning should not dox you. But on a public
chain, every hackathon, bounty, and contest payout publishes the
winner's wallet, the exact amount, and the timing — forever. That
wallet is now linked to a person and a windfall: phishing, extortion,
and unwanted attention included. And organizers have the mirror
problem: sponsors demand proof the prize was real, but the usual
proof is a public transaction that exposes the winner."

**[0:22 Product]** "PrizeNest splits proof from exposure. The
organizer commits to the prize — who pays, who won, how much, and the
contest memo are each sealed in their own salted commitment. The
public sees the commitment and only the fields the organizer chose to
disclose, like the asset and chain. An auditor gets a
selective-disclosure proof of the amount and memo that verifies
against the commitment and reveals nothing about the winner. The
winner is paid to an AnomaPay Pay Address, inside the shielded pool
on BNB Smart Chain."

**[0:50 Demo]** *(screen)* "Here is a prize intent: organizer,
winner, and memo hidden; asset and chain disclosed. The public view
shows a commitment, not people. I generate a disclosure proof —
amount verified, winner still hidden. A payout quote whose fee would
eat the prize is rejected automatically. I accept the best quote and
settle — clearly labelled mock — and trying to settle the same prize
twice is blocked by a nullifier: one prize, one claim. And this
terminal run is real: the actual AnomaPay SDK, version 2.0.1,
initialising its Rust and WebAssembly core locally and deriving a
real Pay Address."

**[1:12 Honesty, limits, roadmap]** "What is real today: the
commitment and disclosure core, 52 passing tests, and the AnomaPay
identity layer running locally. What is not: settlement is mock, and
we say so on every screen — shielded mint, transfer, and burn need
Heliax-issued backend credentials, and our adapter refuses to fake
them. A commitment is also not escrow, so before real money,
PrizeNest needs proof of locked prize funds and winner
authentication; privacy for winners must never become a cover story
for fake prizes. With credentials, this same committed prize plugs
straight into AnomaPay. PrizeNest: award in public, pay in private."

## 30-second cut (if a shorter slot is required)

"Public prize payouts dox winners: wallet, amount, and timing,
forever. PrizeNest lets an organizer commit to a prize with the
winner, amount, and memo sealed in salted commitments, prove exactly
the fields an auditor needs with selective disclosure, and pay the
winner through AnomaPay's shielded pool on BNB Smart Chain. The
commitment core and the real AnomaPay SDK identity layer run today,
with 52 passing tests; settlement is labelled mock until Heliax
backend credentials land — we refuse to fake it. Award in public,
pay in private."

## Claims discipline — say / never say

Say, because it is true and checkable in the repo:

- "Per-field salted commitments + selective-disclosure proofs;
  tampering and forged disclosures are rejected; 52/52 tests pass."
- "Real local AnomaPay identity: `@anomaorg/anoma-app-sdk@2.0.1`,
  `initSdk` loads the Rust/WASM arm-bindings, keyring and Pay Address
  derivation execute locally."
- "Settlement is mock and labelled; the AnomaPay adapter names its
  blockers (Heliax credentials, no hardcoded BSC forwarder in SDK
  2.x) and refuses live execution."
- "NEAR Intents is a secondary dry-quote research surface; no
  testnet exists and confidential quotes need Partner auth."

Never say:

- "Shielded/private settlement works today" — it does not; only the
  identity layer and commitment layer run.
- "Zero-knowledge" — this is a salted-hash commitment scheme.
- "Untraceable / anonymous payouts" — mint/burn edges, timing, and
  disclosed fields can correlate; and that framing invites misuse.
- "`initWasm` / `allSupportedChains` are SDK features" — they are
  local wrappers; SDK 2.0.1 exports `initSdk` and no chain list.
- "The prize is escrowed/guaranteed" — a commitment is not proof of
  locked funds.

## Judge Q&A — short honest answers

- **Why AnomaPay first?** The payout itself is the privacy problem,
  and AnomaPay is the shielded ERC-20 rail already live on BNB Smart
  Chain. PrizeNest is the organizer/auditor/winner UX and proof
  layer that makes that rail usable for prizes.
- **Why not just pay from a fresh wallet?** The amount, timing, and
  funding trail still link organizer → winner on a public explorer.
  Commitments remove the public link; the shielded pool removes the
  on-chain link.
- **What stops a fake prize?** Today, nothing on-chain — a
  commitment proves consistency, not solvency. That is exactly why
  proof of locked funds is the first pre-mainnet requirement, ahead
  of any real payout.
- **What stops double-claims?** In the prototype, the nullifier
  ledger blocks a second settle. Live, AnomaPay's pool nullifiers
  do this cryptographically.
- **What do you need to go live?** Heliax backend/indexer/Envio
  credentials and the backend network configuration (forwarder,
  verifying key), then a small, explicitly budgeted BSC mainnet test
  — there is no free shielded testnet pool to practise in.
- **Where does NEAR Intents fit?** Secondary: a possible
  confidential cross-chain funding leg for sponsors. Dry quotes run
  live through a credential-holding proxy; confidential quotes are
  Partner-auth-gated (HTTP 401 without a key) and there is no
  testnet, so it is research, not the product.
