# PrizeNest video pitch — script + storyboard (90s, draft)

Primary track: **AnomaPay**. NEAR Intents gets no demo segment; at
most one end-card line as secondary research. Voiceover is the
90-second script in `PITCH.md`, timed to the table below.

⚠️ **Rename caveat before recording:** the demo UI, repo, and package
still show the VeilIntent working name. Either (a) apply the
PrizeNest rename in code/UI first (separate code task), or (b) open
with a PrizeNest title card and narrate the payment panel in prize
terms (organizer / winner / memo) without claiming the on-screen
title already says PrizeNest. Do not crop out the
**MOCK SETTLEMENT — NO REAL FUNDS** badge to hide the mismatch; the
badge stays in frame.

| Time | Visual | Narration (from PITCH.md) |
|---|---|---|
| 0:00–0:22 | Title card: "PrizeNest — award in public, pay in private", then a public-explorer-style payout list: winner wallet, amount, timestamp exposed; highlight the winner row | Winning should not dox you. Public payouts publish the winner's wallet, exact amount, and timing forever — and organizers still owe sponsors proof the prize was real. |
| 0:22–0:50 | Demo home (mock badge visible). Prize intent form filled as organizer → winner, amount + asset, memo = contest/category; disclose = asset + chain only. Cut to public view: commitment + disclosed fields, no people, no amount, no memo | PrizeNest seals organizer, winner, amount, and memo in per-field commitments. The public sees the commitment and only disclosed fields. The winner is paid to an AnomaPay Pay Address inside the shielded pool on BNB Smart Chain. |
| 0:50–1:12 | Screen record, in order: (1) selective-disclosure proof for amount verifies, winner still hidden; (2) over-fee payout quote rejected on screen; (3) accept best quote → mock receipt + nullifier; (4) "settle again" → replay blocked, hold 2s; (5) terminal `npm run demo:identity` → real SDK keyring + Pay Address; (6) `npm test` → 52/52 | Disclosure proof verifies, reveals nothing else. A fee that would eat the prize is rejected automatically. Mock settle, clearly labelled; a second settle is blocked by a nullifier — one prize, one claim. And the AnomaPay SDK identity layer is real: initSdk, Rust/WASM, a real Pay Address, locally. |
| 1:12–1:30 | README architecture diagram + simulated-vs-real table, AnomaPay adapter blockers highlighted; end card (last 3s): PrizeNest · AnomaPay-first · demo URL · repo URL · "Mock settlement — shielded transfer pending Heliax credentials" | Settlement today is mock, said on every screen. Shielded mint, transfer, and burn need Heliax backend credentials; the adapter refuses to fake them. A commitment is not escrow — proof of locked funds comes before real money. PrizeNest: award in public, pay in private. |

## Shot list / recording order (record in this sequence, edit to 90s)

1. **Title card (3s, edit-in):** PrizeNest name, one-liner,
   "AnomaPay track · BNB Chain Privacy Hackathon". No fake UI.
2. **Problem visual:** explorer-style list (mock data, clearly
   generic addresses — never a real winner's wallet). Zoom the
   winner/amount/timing row.
3. **Demo home:** badges in frame from second 0, including
   MOCK SETTLEMENT. If the UI still says VeilIntent, keep the shot
   honest per the rename caveat above.
4. **Create prize intent:** from = organizer, to = winner,
   amount + asset filled, memo = contest/category reference,
   disclose = asset + chain → Create → zoom public view: commitment
   only, no organizer/winner/amount/memo.
5. **Selective disclosure:** generate proof revealing amount (the
   auditor view) → `verifies: true`; point out winner/organizer
   remain hidden. Say explicitly: disclosure is per-audience and
   irrevocable once shared.
6. **Quotes:** show the rejected over-fee quote with its reason,
   then accept the best quote → mock receipt + nullifier on screen.
7. **Replay block (money shot, hold 2s):** attempt to settle the
   same prize again → blocked message. Caption: "One prize, one
   claim."
8. **Real SDK identity (terminal):** `npm run demo:identity` —
   ephemeral keyring, Pay Address printed, local-only label visible.
   Caption the exact boundary: "`initSdk` = SDK loads Rust/WASM
   locally; no backend, no funds." Never show a seed, keyring JSON,
   or private key — the demo prints none; keep it that way.
9. **Tests + honesty table:** `npm test` → 52/52, then README
   simulated-vs-real table with the AnomaPay row (identity real,
   settlement blocked on Heliax credentials) held long enough to
   read.
10. **End card (3s):** PrizeNest · award in public, pay in private ·
    demo URL · repo URL · mock-settlement line. Optional small
    print only: "Secondary research: NEAR Intents dry quotes."

## Privacy / misuse beats that must survive the edit

- Mock label visible in every demo shot; never narrate a mock
  receipt as a real payout.
- One sentence on limits: commitment ≠ escrow, and proof of locked
  prize funds + winner authentication are required before real
  money. Cutting this for pace misrepresents the product.
- Never say "untraceable", "anonymous", or "zero-knowledge".
  Approved phrasing: "sealed commitments", "selective disclosure",
  "shielded pool (AnomaPay, pending credentials)".
- No real person's wallet, Pay Address tied to a real identity,
  email, HackQuest dashboard, notifications, or credentials on
  screen. Demo identities are ephemeral and labelled as such.

## Recording checklist

- 1080p screen record of `public/index.html` via `npm run serve`
  (local proxy up, so no panel shows a fake/offline state unless
  narrated) + terminal captures for shots 8–9.
- Captions burned in; narration matches PITCH.md verbatim; total
  runtime ≤ 90s with the end card held a full 3s.
- Verify every on-screen number before export: 52/52 tests,
  SDK 2.0.1, $10,000 AnomaPay track, deadline 15 Jan 2027 23:59 UTC
  if shown.
- Final watch-through check: mock badge visible, no keys/seeds,
  no VeilIntent/PrizeNest name confusion left unexplained, demo +
  repo URLs correct and resolving.
