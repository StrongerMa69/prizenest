# VeilIntent — Private Payments & Confidential Agent Intents

**BNB Chain Privacy Hackathon** · one project, two tracks:
**AnomaPay** ("Onchain Privacy Made Easy", $10,000) +
**NEAR Intents** ("Confidential Intents", $10,000) ·
HackQuest handle `nguyenhtet437` · deadline **15 Jan 2027 23:59 UTC**

> **State what you want. Reveal only what you choose.**
> A private payment intent for people, and a confidential intent for AI
> agents, sharing one commitment + selective-disclosure + solver-quote core.

⚠️ **Mock settlement, clearly labelled everywhere.** No real funds, no wallet
connection, no gas, no chain transaction in this prototype. Real AnomaPay /
NEAR Intents execution sits behind adapters that refuse to fake it — see
[docs/INTEGRATION.md](docs/INTEGRATION.md) for the official-docs research and
the exact blockers (Heliax credentials; NEAR has no testnet + gated solver
relay).

## What it does

| | 💸 Private payment (AnomaPay track) | 🤖 Confidential agent intent (NEAR Intents track) |
|---|---|---|
| Private fields | `from`, `to`, `amount`, `memo` | `goal`, `maxSpend` (budget), `constraints` |
| Public view | commitment + only fields you disclose (e.g. `amount`, `asset`) | commitment + only fields you disclose (e.g. `asset`) |
| Solver rule | quote fee must be < amount | quote price must be ≤ budget |
| Fill | mock settle → receipt + nullifier | mock fill → receipt + nullifier |

Core mechanics (`src/core.js`, zero dependencies):

- **Per-field commitments** — each field is hashed with its own 16-byte salt
  (SHA-256 over canonical JSON); the intent commitment hashes the sorted
  field commitments. Brute-forcing a hidden field requires its secret salt.
- **Selective disclosure** — a proof reveals `(value, salt)` for chosen
  fields only; anyone can verify it against the public field commitments
  without learning anything about the other fields.
- **Solver quotes bound to the commitment** — over-budget / over-fee quotes
  are rejected with reasons; quotes expire; mismatched quotes can't settle.
- **Nullifier replay protection** — an intent settles at most once
  (`IntentLedger`); a second settle attempt is blocked.
- **Lifecycle** — create → quoted → accepted → settled-mock, plus cancel and
  expiry. Tampering with any private field breaks verification.

Honest scope: this is a **commitment scheme, not zero-knowledge proofs** and
not shielded settlement. It is the UX/intent layer that makes AnomaPay and
NEAR Intents understandable; the cryptography that hides value on-chain is
theirs, reached through the adapters.

## Architecture

```mermaid
flowchart LR
  U[User / AI agent] -->|create intent, choose disclosures| C[VeilIntent core<br/>commitments · disclosure · quotes]
  C -->|public view: commitment + disclosed fields| B[Solver board]
  B -->|quotes bound to commitment| C
  C --> A{Settlement adapter}
  A -->|default, labelled| M[MockSettlementAdapter<br/>receipt + nullifier]
  A -.->|needs Heliax credentials| AP[AnomaPayAdapter<br/>passkey keyring → mint →<br/>shielded transfer → burn]
  A -.->|dry-run quotes only;<br/>no testnet exists| NE[NearIntentsAdapter<br/>1Click dry quote,<br/>confidentiality: basic]
```

- `src/core.js` — intent engine (payment + agent), disclosure, quotes, ledger.
- `src/adapters.js` — mock adapter + AnomaPay / NEAR Intents adapter stubs
  grounded in the official docs; live `settle()` throws with named blockers.
- `public/index.html` — the whole live demo as **one static file** (no CDN,
  no build step, works offline; commitments computed in-browser via
  WebCrypto with the same scheme as the core).
- `examples/demo.js` — CLI end-to-end run.
- `test/core.test.js` — `node:test` suite (privacy, disclosure forgery,
  budget rules, replay, expiry, adapter refusals, dry-quote guardrails).
- `PITCH.md` — 90-second video pitch script + X intro drafts (unpublished).
- `docs/INTEGRATION.md` — official-docs findings, sources, blockers, next steps.

This unifies the earlier single-track prototypes in `../veilpay` and
`../intentveil` (kept for reference) into one polished E2E project.

## Run

```bash
npm test          # node --test test/   (Node >= 18, no dependencies to install)
npm run demo      # CLI end-to-end: payment + agent intent, quotes, receipts
npm run serve     # static demo at http://localhost:8080
# …or just open public/index.html in a browser
```

## Deploy the live demo (free, static)

`public/` is deployable as-is to any static host at $0 — e.g. GitHub Pages
(publish the `public/` folder / `gh-pages` branch), Cloudflare Pages, or
Netlify Drop. No backend, no API keys, no hosting spend. (Not deployed yet —
needs Sir's go-ahead and choice of host/account.)

## Submission checklist (before 15 Jan 2027 23:59 UTC)

- [ ] Re-confirm on HackQuest that one project may select both tracks
- [ ] Push codebase to a public repo (link required)
- [ ] Deploy `public/` static demo (app-website link required)
- [ ] Record video pitch from `PITCH.md` (required)
- [ ] Post X intro from `PITCH.md` (required; needs Sir's approval)
- [ ] Optional, approval-gated: request Heliax credentials / NEAR Partner key
      to upgrade adapters from stub to live test flow

## Security notes

- Private intent objects (`fields` + `salts`) must never be published; only
  `publicView()` and disclosure proofs are safe to share.
- Mock quote "signatures" are binding hashes, not cryptographic solver
  signatures — real solvers sign intents (NEAR: NEP-413 `token_diff`).
- The demo stores nothing and sends nothing over the network.
