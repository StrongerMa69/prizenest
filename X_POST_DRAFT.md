# X post draft — DO NOT POST without explicit approval

PrizeNest, AnomaPay-primary. Every claim below is checkable in the
repo today: commitment/disclosure core + real local AnomaPay SDK
identity are real; settlement is mock and labelled; shielded
transfer is blocked on Heliax credentials. Do not edit the honesty
lines out to make the post punchier.

## Main post

Introducing PrizeNest — private prize payouts for the @BNBCHAIN Privacy Hackathon, built AnomaPay-first. 🏆

Award the prize in public. Pay the winner in private.

Public payouts dox winners: wallet, amount, timing — forever. PrizeNest seals organizer, winner, amount + memo in per-field commitments, lets auditors verify exactly the fields they need via selective disclosure, and targets AnomaPay's shielded pool on BNB Smart Chain for the payout itself.

Real today: commitment core, 52 passing tests, and the actual @anomaorg/anoma-app-sdk@2.0.1 identity layer (initSdk → Rust/WASM keyring → Pay Address) running locally.
Honest scope: settlement is mock + labelled — shielded mint/transfer/burn need Heliax backend credentials, and the adapter refuses to fake them.

Demo: https://strongerma69.github.io/veilintent/
Code: https://github.com/StrongerMa69/veilintent

#BNBChain #Privacy #AnomaPay

## Shorter alt (single post)

PrizeNest: award in public, pay in private. 🏆 Private prize payouts for the @BNBCHAIN Privacy Hackathon, AnomaPay-first — winner/amount/memo sealed in commitments, selective disclosure for auditors, real AnomaPay SDK identity layer locally, labelled mock settlement until Heliax credentials land. 52/52 tests pass.

## Thread version (4 posts, optional)

1/ Winning should not dox you. But public hackathon/bounty payouts publish the winner's wallet, exact amount, and timing forever — while organizers still owe sponsors proof the prize was real. PrizeNest splits proof from exposure. Built for the @BNBCHAIN Privacy Hackathon, AnomaPay-first. 🧵

2/ How: the organizer commits to the prize — from, to, amount, asset, chain, memo each get their own salted commitment. The public sees the commitment + only disclosed fields (asset, chain). An auditor gets a selective-disclosure proof of amount + memo that verifies against the commitment and reveals nothing about the winner. One prize, one claim: a nullifier blocks double-settle.

3/ The payout rail is AnomaPay's shielded pool on BNB Smart Chain. Real today: the actual @anomaorg/anoma-app-sdk@2.0.1 running locally — initSdk loads the Rust/WASM core, derives a user keyring and a real Pay Address. Exact SDK exports and boundaries are documented in the README; no invented chain config, no fake forwarder address.

4/ Honest scope: settlement is mock and labelled everywhere. Shielded mint/transfer/burn need Heliax-issued backend credentials, so the adapter refuses instead of simulating success — and a commitment is not escrow, so proof of locked prize funds is required before real money. 52/52 tests pass.
Demo: https://strongerma69.github.io/veilintent/
Code: https://github.com/StrongerMa69/veilintent
#BNBChain #Privacy #AnomaPay

## Posting notes

- Repo/demo URLs still carry the VeilIntent working name; update
  this draft if the rename lands before posting, and never post a
  PrizeNest URL that does not resolve.
- No NEAR Intents hashtag/headline: it is a secondary dry-quote
  research surface in this build, not a co-equal track claim. Add
  it back only if HackQuest track selection is confirmed to include
  it and the post can stay accurate about dry-run-only status.
- Do not attach screenshots showing a keyring, seed, serialized
  keyring, email, or HackQuest dashboard. A Pay Address and the
  public commitment view are safe to show.
