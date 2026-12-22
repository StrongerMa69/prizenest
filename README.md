# PrizeNest — Private Prize Payouts, AnomaPay-First

**BNB Chain Privacy Hackathon** · **primary track: AnomaPay**
("Onchain Privacy Made Easy", $10,000) · secondary research surface:
NEAR Intents ("Confidential Intents", $10,000) ·
HackQuest handle `nguyenhtet437` · deadline **15 Jan 2027 23:59 UTC**

> **Award the prize in public. Pay the winner in private.**
> PrizeNest lets a contest, hackathon, or bounty organizer commit to a
> prize payout without publishing who won, who paid, or why — then prove
> exactly the fields an auditor, sponsor, or winner needs to see, and
> nothing else. The intended settlement rail is **AnomaPay's shielded
> pool on BNB Smart Chain**.

⚠️ **Mock settlement, clearly labelled everywhere.** No real funds, no
wallet connection, no gas, and no chain transaction in this prototype.
What is real today: the commitment + selective-disclosure core, and a
local AnomaPay identity layer running the actual
`@anomaorg/anoma-app-sdk@2.0.1` Rust/WASM code. What is blocked, and
refuses to fake it: shielded mint/transfer/burn, which need
Heliax-issued backend/indexer/Envio credentials. See
[docs/INTEGRATION.md](docs/INTEGRATION.md) for the official-docs
research and exact blockers.

> Naming note: PrizeNest is the product direction of this rewrite. The
> code, demo UI, repo, and package still carry the earlier working name
> **VeilIntent** (`veilintent` in `package.json`, `vi_` intent ids,
> `veilintent/*` commitment domains). Renaming those is a separate code
> change; nothing in this document claims it has happened.

## The problem PrizeNest solves

Public prize payouts leak by default. A hackathon, bounty, or contest
payout on a public chain typically exposes, forever and to everyone:

- **the winner's wallet** — now linkable to a real person, a prize
  amount, and every future transaction that wallet makes;
- **the exact amount and timing** — an invitation to phishing,
  extortion, copy-trading, and unwanted attention, especially for
  winners in places where a visible windfall is a safety risk;
- **the organizer's treasury movements** — sponsor budgets, payout
  schedules, and internal memo details competitors can read.

Organizers still need the opposite of secrecy in one place:
**accountability**. Sponsors and auditors need proof that a real prize
of a stated size was committed and paid once — without that proof
doxxing the winner. PrizeNest is built around that tension:
commit everything, disclose selectively, settle shielded.

## How a prize payout works in PrizeNest

A prize payout is modelled as a **private payment intent** — the
existing, tested core type — with prize semantics:

| Intent field | PrizeNest meaning | Default visibility |
|---|---|---|
| `from` | Organizer / sponsor identity | Hidden |
| `to` | Winner identifier (target: AnomaPay Pay Address) | Hidden |
| `amount` | Prize amount | Hidden, or disclosed for a public prize proof |
| `asset` | Prize asset (e.g. `USDT`) | Usually disclosed |
| `chain` | Settlement chain (`BNB Smart Chain`) | Usually disclosed |
| `memo` | Contest / category / internal reference | Hidden |

1. **Commit.** The organizer creates the intent. Every field gets its
   own salted SHA-256 commitment; the public view is the root
   commitment plus only the fields the organizer chose to disclose
   (typically `asset` + `chain`, optionally `amount`).
2. **Prove selectively.** A disclosure proof reveals `(value, salt)`
   for chosen fields only — e.g. `amount` + `memo` to an auditor, or
   `amount` + `asset` to the winner — and verifies against the public
   commitments while revealing nothing about `from` or `to`.
3. **Quote.** Payout-route/fee quotes are bound to the commitment;
   a fee that is not strictly less than the prize amount is rejected,
   as are expired, forged, or re-priced quotes. (Prototype mock
   solvers; see Limitations — AnomaPay settlement itself does not
   need a solver market.)
4. **Settle once.** Accepting a quote and settling produces a receipt
   plus a nullifier; a second settle of the same prize is blocked —
   one prize, one claim. Today this step is **mock**; the production
   path is the AnomaPay adapter below.
5. **Winner receives shielded.** The target flow pays the winner's
   AnomaPay Pay Address inside the shielded pool; the winner burns
   (withdraws) to a public wallet only when and where they choose.

The confidential **agent intent** type (`agent`, `goal`, `maxSpend`,
`asset`, `constraints`) remains in the core as a secondary surface —
e.g. a future sponsor-side agent that funds a prize nest under a
hidden budget — and the NEAR Intents dry-quote panel remains as
cross-chain funding research. Neither is the headline: **PrizeNest is
an AnomaPay product first.**

## Architecture

```mermaid
flowchart LR
  O[Organizer] -->|create prize intent<br/>choose disclosures| C[PrizeNest core<br/>per-field commitments<br/>selective disclosure · quotes]
  W[Winner] -->|Pay Address<br/>real local WASM identity| C
  C -->|public view: commitment<br/>+ disclosed fields only| P[Public / sponsor / auditor]
  C -->|disclosure proof<br/>chosen fields only| P
  C --> A{Settlement adapter}
  A -->|default, labelled| M[MockSettlementAdapter<br/>receipt + nullifier<br/>replay blocked]
  A -.->|PRIMARY PATH<br/>needs Heliax credentials| AP[AnomaPayAdapter<br/>keyring → indexer → mint →<br/>shielded transfer → burn]
  A -.->|secondary research<br/>dry quotes only, no testnet| NE[NearIntentsAdapter<br/>1Click dry quote<br/>confidentiality: basic]
```

- `src/core.js` — intent engine (payment + agent), per-field
  commitments, selective disclosure, quote rules, one-way lifecycle
  (create → quoted → accepted → settled-mock, plus cancel/expiry),
  nullifier replay ledger. Zero dependencies.
- `src/anoma-identity.mjs` — **real local AnomaPay identity layer**
  (`@anomaorg/anoma-app-sdk@2.0.1`, Rust/WASM, ESM entry): SDK
  initialisation, user keyring, public keys, Pay Address
  encode/validate/decode, deterministic keyring
  serialize/deserialize, backend-env abstraction, `TransferBuilder`
  construction. No network, no funds. Exact exports below.
- `src/adapters.js` — `MockSettlementAdapter` (default),
  `AnomaPayAdapter` (real identity, blocked settlement, explicit
  transfer plan), `NearIntentsAdapter` (dry-run quotes only). Live
  `settle()` on both real adapters throws `IntegrationBlockedError`
  with named blockers instead of simulating success.
- `index.html` + `src/browser-main.mjs` — Vite-built demo page (`npm run build`, base `/prizenest/`, real WASM emitted to `dist/assets/*.wasm`; commitments
  computed in-browser via WebCrypto; intent fields never leave the
  page). Panels 5–6 are live but secondary: NEAR 1Click token list +
  dry quote and BSC public-RPC inspection, both via the local proxy;
  on a static host without the proxy they say so instead of faking
  data. UI still shows the VeilIntent working name.
- `src/server.js` — demo server + credential-holding proxy. Browser
  talks only to `/api/near/tokens`, `/api/near/quote`,
  `/api/bsc/inspect`. Any NEAR Partner credential comes from **server
  env only** (`NEAR_1CLICK_API_KEY` → `X-API-Key`,
  `NEAR_1CLICK_BEARER_TOKEN` → `Authorization: Bearer`) and never
  reaches the browser. Quote bodies are rebuilt from an allowlist
  with `dry:true` forced; a `depositAddress` in a dry response is
  refused; upstream 401 is surfaced as invite-only; BSC inspection is
  a read-only RPC method allowlist.
- `examples/demo.js` — CLI end-to-end run. `examples/anoma-identity.mjs`
  — ephemeral real WASM keyring → Pay Address, local only.
- `test/` — 52 `node:test` cases (23 core + 19 real-WASM identity +
  10 proxy).
- `PITCH.md`, `X_POST_DRAFT.md`, `VIDEO_STORYBOARD.md` — submission
  drafts (unpublished; posting needs explicit approval).
- `docs/INTEGRATION.md` — official-docs findings, sources, blockers.

This unifies the earlier single-track prototypes in `../veilpay` and
`../intentveil` (kept for reference).

## AnomaPay SDK integration — exact exports and `initSdk`

Package: `@anomaorg/anoma-app-sdk@2.0.1` (peers `viem`, `zod`;
Node ≥ 22). The identity layer imports **exactly these 16 names**
from the SDK's ESM entry — no more, and the docs claim no others:

| SDK export | How PrizeNest uses it |
|---|---|
| `initSdk` | Initialises the Rust/WASM arm-bindings; wrapped by local `initWasm()` (below) |
| `createUserKeyring` | Wrapped: enforces exactly-32-byte seed (the SDK silently accepts wrong-length seeds that collide) |
| `createUserKeyringFromIkm` | Wrapped: validates IKM ≥ 32 bytes + non-empty salt |
| `extractUserPublicKeys` | Wrapped pass-through: keyring → public keys |
| `getUserPublicKeysFromKeyring` | Re-exported unchanged |
| `getPayAddressFromKeyring` | Re-exported unchanged |
| `encodePayAddress` | Wrapped pass-through: public keys → 135-byte base58 Pay Address (CRC32-checked) |
| `decodePayAddress` | Wrapped: validates first so failures carry the SDK's reason |
| `isValidPayAddress` | Wrapped as a total predicate: `false`, never throws, on garbage input |
| `toUserKeyringJson` | Used by local `serializeKeyring()` (deterministic, sorted keys) |
| `fromUserKeyringJson` | Used by local `deserializeKeyring()` after strict shape validation |
| `KeyPair` | Re-exported unchanged |
| `NullifierKeyPair` | Re-exported unchanged |
| `KeyPairSerializer` | Re-exported unchanged |
| `TransferBuilder` | Used by local `initTransferBuilder()`: construction only, from an env-supplied verifying key; nothing built or submitted |
| `PAY_ADDRESS_BYTE_LENGTH` | Re-exported unchanged |

Names that are **ours, not SDK exports** — earlier AnomaPay docs
describe some of these, but SDK 2.0.1 does not export them, and this
repo does not pretend otherwise:

- `initWasm()` — local idempotent alias for the SDK's `initSdk()`
  (see below). There is **no `initWasm` export in SDK 2.x**.
- `allSupportedChains()`, `getChainConfig()`, `getBscChainConfig()` —
  local helpers returning only env-configured chains (default `[]` /
  `null`). SDK 2.x ships **no hardcoded chain list and no BSC
  forwarder address**; chain config (forwarder, transfer-logic
  verifying key, fee keys, tokens) is supplied by the credentialed
  Anoma backend's network configuration. Nothing here is invented.
- `createIdentity()`, `serializeKeyring()`, `deserializeKeyring()`,
  `readAnomaBackendEnv()`, `validateChainConfig()`,
  `initTransferBuilder()`, `isWasmInitialized()` — local wrappers /
  guards around the exports above.

SDK exports that exist but are **not imported or executed here**
(named in the adapter's transfer plan only, as future steps):
`createUserKeyringFromPasskey`, `ParametersDraftResolver`,
`PayloadBuilder`, and the at-rest encryption helpers
(`encryptJson`/`decryptJson`, `aesEncrypt`/`aesDecrypt`). Claiming
them as integrated would be false; they become relevant only with
Heliax backend credentials and a browser passkey flow.

### What `initSdk` actually does (and does not do)

`initSdk` is the SDK's own initialiser: it loads and instantiates the
**arm-bindings Rust/WASM module** that implements the AnomaPay
cryptography (keyring derivation, Pay Address encoding, transfer
building primitives). It is asynchronous and must complete before
keyring or `TransferBuilder` operations are meaningful.

Our `initWasm()` wrapper around it adds four things, and only these:

1. **Idempotence** — concurrent/repeat calls share one
   initialisation; a failed init clears the cached promise so a
   retry is possible.
2. **A Node-only fetch shim** — arm-bindings loads its `.wasm` via
   `fetch(new URL(..., import.meta.url))`, and Node's fetch cannot
   read `file://` URLs, so `file:*.wasm` fetches are served from
   disk; every other fetch delegates untouched. Browsers need no
   shim.
3. **A loud pre-init guard** — wrapper functions such as
   `createUserKeyring` throw `WASM not initialized — await
   initWasm() first` instead of failing deep inside the SDK.
4. **A status label** — `{ initialized: true, label: … }` stating
   that identity is real/local and settlement is not configured.

What `initSdk` does **not** do: it does not connect to any Anoma
backend, indexer, or chain; it does not create an identity or
register discovery keys; it does not configure BSC or supply a
forwarder address; and it authorises no funds movement. Initialising
the SDK is loading a local cryptographic library — the network steps
(indexer registration → mint → shielded transfer → burn) remain
blocked behind Heliax credentials, and `AnomaPayAdapter.settle()`
refuses under every env configuration in this prototype.

One more exactness note: the SDK's **CJS entry is broken upstream**
(`bs58.default.encode is not a function` in `encodePayAddress`,
verified against 2.0.1), so the identity layer is ESM (`.mjs`) and
CommonJS code reaches it via dynamic `loadAnomaIdentity()`.

## Privacy model — who sees what

| Observer | Sees | Does not see |
|---|---|---|
| Public / other contestants | Root + field commitments, disclosed fields (typically `asset`, `chain`), status, timestamps | Organizer, winner, amount (unless disclosed), memo; salts |
| Sponsor / auditor with a disclosure proof | Exactly the disclosed fields (e.g. `amount`, `memo`), verified against the commitment | Every non-disclosed field; disclosure of one field leaks nothing about the others (independent salts) |
| Winner | Their own Pay Address; whatever the organizer discloses to them | Organizer treasury details beyond the prize |
| Mock solver (prototype) | Commitment + disclosed fields; its own quote | Hidden fields — quote rules (fee < amount) are checked by the core, not by revealing the amount to the solver |
| Chain observers (future AnomaPay flow) | Mint (deposit) and burn (withdraw) edges on BSC | The shielded transfer inside the pool — that privacy is AnomaPay's cryptography, not this prototype's |
| Anoma backend/indexer (future) | Whatever the credentialed backend requires to prove/submit | — a trust assumption to evaluate with Heliax, not assumed away here |

Core mechanics: per-field commitments are SHA-256 over canonical
JSON of `['veilintent/field/v1', field, value, salt]` with a fresh
16-byte salt per field; the root commitment hashes the sorted field
commitments. Brute-forcing a hidden field requires its secret salt,
so low-entropy values (a round prize amount, a known contest name)
stay hidden while the salt does. Identical prizes produce unlinkable
commitments because salts are fresh. Tampering with any private
field breaks verification; vacuous or malformed disclosure proofs
are rejected.

## Limitations — stated plainly

- **Commitments are not zero-knowledge proofs, and not shielded
  settlement.** This layer proves "these disclosed fields match what
  was committed"; it does not hide value on-chain. That is
  AnomaPay's job, reached through the adapter once credentials
  exist.
- **A commitment is not escrow.** Nothing here proves the organizer
  actually holds or locked the prize funds. PrizeNest today proves
  intent and consistency, not solvency (see Misuse).
- **Settlement is mock.** The nullifier ledger is in-memory; there
  are no funds, no chain transaction, no gas, no shielded pool, and
  no persistence across restarts.
- **Mock quote "signatures" are binding hashes** anyone can
  recompute — they detect tampering with a quote object, they do
  not authenticate a solver. Real solver authentication (e.g.
  NEAR's NEP-413 `token_diff`) is out of scope for the AnomaPay
  path, which needs no solver market.
- **No identity, eligibility, or sybil layer.** Nothing proves the
  `to` party is the legitimate winner, that judging was fair, or
  that one person did not win under many names. A disclosure proof
  proves field values, not personhood.
- **Key management is the operator's problem.** A keyring and its
  serialized form contain private keys; this prototype generates
  ephemeral identities and stores nothing. Production needs
  encrypted storage (SDK `encryptJson` exists, unwired) or passkeys,
  plus recovery — losing the keyring loses the prize.
- **Metadata still leaks.** Creation/expiry timestamps, disclosed
  asset/chain, quote prices, and — in the future live flow — mint
  and burn timing/amounts can correlate a prize with a person even
  when fields are hidden. Privacy here is field-level, not
  traffic-level.
- **Disclosure is irrevocable and bearer-like.** Once `(value, salt)`
  is revealed, anyone holding it can re-verify and re-share it
  forever. Disclose per-audience, minimally.
- **AnomaPay live path is credential-gated.** Backend/indexer/Envio
  access requires Heliax-issued credentials; SDK 2.x hardcodes no
  BSC forwarder; BSC is mainnet, so a live test spends real funds
  and needs explicit budget approval. Env presence is labelled
  `configured-not-verified` — endpoints are never contacted by the
  identity module, and the API-key value is never returned.
- **NEAR Intents is secondary and dry-run only.** No testnet exists
  (official FAQ); confidential basic/advanced dry quotes return
  HTTP 401 without a Partner API key/JWT (live-checked 2026-12-22);
  the confidential solver relay is allowlisted. Its own docs warn
  that origin deposit and destination payout stay public and
  pairable — not unlinkable.
- **Demo parity caveat.** The browser demo mirrors core rules in
  inline JS rather than importing `src/core.js`; the tested source
  of truth is `src/`. Static hosting has no proxy, so live panels
  report offline rather than faking data.

## Misuse — what PrizeNest must not become

Privacy for winners is legitimate; the same machinery can be abused.
Naming the abuse cases is part of the design, and several mitigations
are **required before real money**, not present today:

- **Fake prizes.** An organizer commits to a prize they never fund,
  collecting entries and publicity. *Today:* commitment ≠ escrow, so
  this is possible in the prototype's model. *Required:* proof of
  locked funds (shielded balance attestation or escrow) bound to the
  commitment before entries open.
- **Double-claim / replay.** Paying or claiming one prize twice.
  *Today:* nullifier blocks a second mock settle of the same intent.
  *Required live:* AnomaPay's own nullifiers inside the pool, plus
  binding the commitment to a unique contest id so a proof cannot be
  replayed across contests.
- **Winner impersonation.** Substituting a Pay Address, or presenting
  someone else's disclosure proof as proof of being the winner.
  *Today:* proofs prove fields, not identity. *Required:* winner
  authentication (signing with the keyring / passkey) and
  out-of-band Pay Address confirmation; never accept a disclosure
  proof as identity.
- **Laundering, bribery, sanctions/tax evasion dressed as prizes.**
  "Contest winnings" are a classic cover story. PrizeNest must not
  be marketed as untraceable or as a compliance bypass. *Required
  before real money:* organizer verification, prize-source
  attestation, amount limits, auditor disclosure policy (who can
  demand which fields), tax/reporting guidance for winners, and
  legal review per jurisdiction. Selective disclosure is the
  accountability tool here — it exists so a legitimate organizer
  *can* prove a prize to an auditor without doxxing the winner.
- **Cherry-picked disclosure.** Revealing `amount` to look generous
  while hiding that `to` is the organizer's own alt. *Mitigation:*
  disclosure policies set by the sponsor/auditor (e.g. amount +
  memo + winner-eligibility credential), not solely by the
  organizer.
- **Correlation attacks.** Timing a mint/burn against a public
  winner announcement, or matching a disclosed round amount.
  *Mitigation guidance:* delay and batch payouts, avoid disclosing
  exact amounts publicly, winners burn to fresh wallets.
- **Social engineering.** Fake "PrizeNest claim" pages harvesting
  keyrings/seeds. *Rule, stated everywhere:* a keyring/seed is never
  entered into a website to "claim"; only the Pay Address is
  shareable.

## Simulated/local vs real SDK integration (exact boundary)

| Layer | Status | What is real | What is simulated / missing |
|---|---|---|---|
| Commitments + selective disclosure (`src/core.js`, demo WebCrypto) | ✅ real, local | Salted SHA-256 per-field commitments, canonical JSON, disclosure verification, tamper detection | Not ZK; no on-chain anchoring; salts/fields live only in the private intent object |
| Prize quote rules | ⚠️ local simulation | Fee < amount rule, expiry, commitment binding, forged/re-priced/extended-expiry quote rejection | Mock solvers; binding hash, not a cryptographic solver signature; no solver network |
| Settlement | ⚠️ mock only | Nullifier replay protection, receipt shape, one-way lifecycle | In-memory ledger; no funds, chain tx, gas, or shielded pool |
| AnomaPay identity | ✅ real, local WASM | `@anomaorg/anoma-app-sdk@2.0.1`; the 16 exact exports above execute locally, fuzz-tested (256 seeds, CRC32 mutation); `TransferBuilder` constructs from an env verifying key | No Heliax credentials → indexer registration/mint/transfer/burn blocked, `settle()` refuses; no hardcoded BSC forwarder in SDK 2.x |
| NEAR Intents adapter + proxy (secondary) | ✅ live dry-run | Live 1Click token list + dry quotes via `src/server.js` (`dry:true` forced, allowlisted inputs, `depositAddress` refused); Partner credential from server env only; 401 → invite-only badge | No Partner key configured → confidential dry quotes 401; no testnet; live fill needs mainnet funds + budget approval |
| BSC inspection | ✅ live, read-only | Public JSON-RPC via proxy: chainId/block/gas/latest block + optional balance/code, read-only allowlist with fallback | Inspection only — no wallet, signing, or transaction path |
| Demo web app | ✅ real | In-browser commitments; intent fields never leave the page; live panels call only the local proxy | Inline-JS mirror of core rules; mock solvers/receipts; VeilIntent working name still in UI |
| Tests | ✅ real | 52 `node:test` cases: privacy, disclosure forgery, quote tampering, lifecycle negatives, adapter refusals, real-WASM identity fuzz, proxy credential/dry/401/BSC guardrails | No on-chain/backend settlement tests — impossible without Heliax/Partner credentials |

Rule of thumb for judges: **everything labelled mock/dry/plan
executes nothing**; the network-capable paths are the NEAR dry
quote/token list and BSC read-only inspection, both behind the
local proxy. The AnomaPay identity layer is real cryptography
running locally; AnomaPay settlement is honestly blocked, not
simulated.

Live-check record (2026-12-22, read-only, $0): NEAR tokens 235
total / 16 BSC; public dry quote 10 NEAR (BSC) → ≈20.58 USDC, no
deposit address; basic/advanced → HTTP 401; BSC chainId 56.

## Run

```bash
npm install            # @anomaorg/anoma-app-sdk + viem + zod (Node >= 22)
npm test               # 52 node:test cases (core + real-WASM identity + proxy)
npm run demo           # CLI end-to-end: prize payment + agent intent, quotes, receipts
npm run demo:identity  # ephemeral real WASM keyring -> Pay Address (local only)
npm run serve          # demo + live proxy at http://127.0.0.1:8080
npm run serve:static   # static-only demo (live panels report proxy offline)
# Optional, server env only (never browser): NEAR_1CLICK_API_KEY /
# NEAR_1CLICK_BEARER_TOKEN unlock confidential basic/advanced dry quotes;
# without them those return 401 invite-only and public dry quotes still work.
```

## Live links

- Repo: https://github.com/StrongerMa69/veilintent
- Demo: https://strongerma69.github.io/veilintent/
- Note: the public repo/demo still carry the VeilIntent working name
  and root-level copies (`index.html`, `core.js`, `adapters.js`,
  `PITCH.md`); this workspace tree (`src/`, `public/`, `test/`,
  `docs/`) is the source of truth — sync the full tree and apply the
  PrizeNest rename in code/UI before final submission so `npm test`
  runs from the repo as documented.

## Hardening record (23 Dec 2026 pass)

- Quote objects are re-validated at accept **and** settle time
  (`assertValidQuote`): commitment match, solver, fee/budget rule,
  binding-hash recomputation over quoteId/price/asset/ETA/expiry,
  and expiry — a forged, re-priced, or expired-between-accept-and-
  settle quote cannot settle; extending `expiresAt` after issuance
  breaks the binding hash.
- State machine is one-way: no new quotes and no quote-switching
  after an accept; cancel is idempotent; settled intents cannot
  cancel.
- Non-finite `ttlMs` / `etaSeconds` / timestamps are rejected;
  empty memo/constraints are valid; duplicate disclosures are
  de-duplicated; fresh per-field salts make identical prizes
  unlinkable.
- Vacuous/malformed disclosure proofs are rejected; `verifyIntent`
  is total (malformed input → `false`, never throws) and checks the
  intent id against the commitment; `requestQuotes` rejects junk
  solver entries with reasons instead of crashing.
- Demo UI: inline validation (no `alert`), tiny-amount quotes never
  round to 0, quote buttons lock after settlement, copy-public-view
  button, labels/`aria-live`/focus rings.
- Tests: **52/52 pass** (23 core + 19 real-WASM identity + 10 proxy).

## Submission checklist (before 15 Jan 2027 23:59 UTC)

- [x] Push codebase to a public repo — done (sync full tree + PrizeNest rename, see note above)
- [x] Deploy static demo — done (GitHub Pages)
- [ ] Re-confirm on HackQuest track selection: **AnomaPay primary**;
      NEAR Intents only as a secondary selection if multi-select is
      allowed and wanted
- [ ] Record video pitch from `VIDEO_STORYBOARD.md` / `PITCH.md` (required)
- [ ] Post X intro from `X_POST_DRAFT.md` (required; needs explicit approval)
- [ ] Final HackQuest submission (needs explicit approval)
- [ ] Optional, approval-gated: request Heliax credentials to upgrade
      the AnomaPay adapter from blocked to a live test flow; NEAR
      Partner key only if the secondary surface is pursued

## Security notes

- Private intent objects (`fields` + `salts`) and keyrings /
  serialized keyrings must never be published, logged, or committed;
  only `publicView()`, disclosure proofs, public keys, and the Pay
  Address are shareable.
- Mock quote "signatures" are binding hashes, not cryptographic
  solver signatures.
- The demo stores nothing. Intent fields never leave the browser;
  live panels send only their shown inputs to the local proxy. NEAR
  Partner credentials exist only in server env — the browser page
  contains no auth-header code at all (test-enforced). AnomaPay
  backend env is read for labels/blockers only; the API-key value is
  never returned and endpoints are never contacted.
