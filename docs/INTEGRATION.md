# Real-integration research (official docs, checked 2026-12-22)

Goal: find a **free testnet** path for AnomaPay and NEAR Intents. Conclusion:
neither offers a free, permissionless testnet for the shielded/confidential
flow, so this prototype ships interface-complete adapter stubs
(`src/adapters.js`) that refuse to fake live execution, plus the one free
no-funds surface that does exist (NEAR 1Click dry-run quotes).

## AnomaPay — "Onchain Privacy Made Easy" ($10,000)

Sources:
- https://docs.anoma.net/anoma-pay-introduction
- https://docs.anoma.net/build-simple-app
- https://docs.anoma.net/transfers
- https://docs.anoma.net/api-clients
- https://docs.anoma.net/key-management

Findings:
- AnomaPay is a shielded ERC-20 payments network; V1 is live on Ethereum
  Mainnet, **BNB Smart Chain**, Arbitrum, Monad, Stable (USDC/USDT/etc.).
- **Blocker:** "Access to Anoma Pay backend, indexer, and Envio endpoints
  (contact Heliax for credentials)" is a stated prerequisite. Without those
  credentials, mint/transfer/burn cannot complete.
- Real flow: keyring (`createUserKeyring` / passkey variant) → Pay Address
  → register discovery keys with Indexer → mint (Permit2 deposit to
  forwarder) → shielded transfer (`TransferBuilder` +
  `ParametersDraftResolver` + `PayloadBuilder`, submitted to the proving
  backend) → burn (withdraw).

### SDK 2.0.1 wired locally (2026-12-23, real WASM identity layer)

Installed `@anomaorg/anoma-app-sdk@2.0.1` (+ peer `viem`, `zod`, Node ≥ 22)
and wired `src/anoma-identity.mjs`. Verified against the installed package,
which differs from older docs — do not trust the old names:

- There is **no `initWasm` and no `allSupportedChains` export** in SDK 2.x
  (checked 1.2.0 and 2.0.1). WASM init is `initSdk()` (= arm-bindings
  `initArmBindings`); our `initWasm()` is an idempotent alias for it, with a
  Node-only `file:*.wasm` fetch shim (Node fetch cannot read `file://`).
- There is **no hardcoded chain list and no BSC forwarder address** in the
  SDK. `SupportedChainConfig` (forwarder, transfer-logic verifying key, fee
  keys, tokens) is mapped by the app from the backend's network
  configuration. Our `allSupportedChains()` therefore returns only
  env-configured chains (default `[]`), and `getBscChainConfig()` returns
  `null` until `ANOMA_CHAINS_JSON` / `ANOMA_BSC_*` are set from a real
  backend response (see `.env.example`). Nothing is invented.
- The SDK's **CJS entry is broken** (`bs58.default.encode is not a function`
  in `encodePayAddress`); the ESM entry works, hence `.mjs` + dynamic
  `loadAnomaIdentity()` from CommonJS.
- The SDK silently accepts wrong-length seeds (0/31/33-byte seeds derive the
  *same* keyring); our `createUserKeyring` enforces exactly 32 bytes.
- Real and tested locally (`test/anoma-identity.test.mjs`, 19 tests incl.
  256-seed deterministic fuzz roundtrips + CRC32 mutation fuzz):
  `initWasm`, `createUserKeyring`, `createUserKeyringFromIkm`,
  `extractUserPublicKeys`, `encodePayAddress`, `isValidPayAddress`,
  `decodePayAddress`, deterministic `serializeKeyring`/`deserializeKeyring`
  (SDK `to/fromUserKeyringJson`), `KeyPairSerializer`, backend-env
  abstraction (`readAnomaBackendEnv`: labels/blockers only, API-key value
  never returned, endpoints never contacted), and `initTransferBuilder`
  construction from an env-supplied 64-hex verifying key.
- `TransferBuilder` boundary: construction is clean local WASM. Building
  mint parameters needs real resources + a Permit2 signature and submitting
  needs the credentialed backend — neither is done here, and no synthetic
  verifying key/forwarder is ever presented as a real deployment.
- Adapter: `AnomaPayAdapter.status()` reports the real identity layer +
  blocked settlement; `buildTransferPlan()` labels each step REAL/local vs
  BLOCKED; `settle()` throws `IntegrationBlockedError` under every env
  configuration in this prototype.

Next step to go live (needs Sir's approval + Heliax contact): request backend/
indexer/Envio credentials for the hackathon, populate `.env` from the real
backend network configuration, then test mint/transfer/burn on a testnet
chain if the backend config offers one; BSC mainnet only with explicit
budget approval.

## NEAR Intents — "Confidential Intents" ($10,000)

Sources:
- https://docs.near-intents.org/resources/faqs
- https://docs.near-intents.org/integration/distribution-channels/1click-api/quickstart/making-a-request
- https://docs.near-intents.org/api-reference/oneclick/request-a-swap-quote
- https://docs.near-intents.org/integration/market-makers/quickstart
- https://docs.near-intents.org/integration/market-makers/example
- https://docs.near-intents.org/integration/market-makers/confidential-example
- https://docs.near-intents.org/changelog/overview

Findings:
- **No testnet:** official FAQ — "There is no testnet deployment and no plans
  for one. We recommend testing on NEAR mainnet using separate dev/test NEAR
  accounts." Live fills therefore require real (if small) mainnet funds.
- **Solver path is gated:** becoming a market maker needs a Partner Portal API
  key/JWT plus KYC/KYB, a NEAR mainnet account, and liquidity deposited in
  the `intents.near` verifier. Confidential-intent solvers additionally sit
  behind an allowlist on the private relay (`intents.far`, `imt:`-wrapped
  assets, versioned nonces, `private_signed_data` bundles).
- **Free surface that exists:** the 1Click Swap API
  `POST https://1click.chaindefuser.com/v0/quote` with `"dry": true`
  "to validate parameters and get a quote without executing the swap" — a dry
  run returns no `depositAddress`. `confidentiality: "basic" | "advanced"`
  enables a confidential swap on a normal quote; `depositType` /
  `recipientType` accept `ORIGIN_CHAIN | INTENTS | CONFIDENTIAL_INTENTS`.
  Unauthenticated quotes carry an extra fee vs partner-authenticated ones.
- Adapter: `NearIntentsAdapter.buildDryQuoteRequest()` hard-codes `dry: true`
  and `confidentiality: 'basic'`; `requestDryQuote()` only sends when a fetch
  implementation is explicitly injected (tests use a fake), and refuses any
  response containing a `depositAddress`. `settle()` throws with blockers.
- **Live check 2026-12-22 (read-only, $0, no wallet):** `GET /v0/tokens`
  → HTTP 200, 235 tokens. Dry quote BSC NEAR → BSC USDC (10 NEAR,
  `ORIGIN_CHAIN` → `DESTINATION_CHAIN`) with `confidentiality: "public"`
  → HTTP 201, `amountOutFormatted ≈ 20.66`, and **no `depositAddress` /
  `deadline` / `timeWhenInactive`** in the quote, as documented. The same
  dry quote with `confidentiality: "basic"` and `"advanced"` → **HTTP 401**
  `{"message":"User authentication is required for confidential intent quotes",…}`
  — confidential quotes need a Partner API key/JWT even when dry; only the
  public dry quote is unauthenticated. Adapter now surfaces that message
  verbatim and reports `confidentialDryQuoteReady: false` without a key.
- **Privacy boundary (official docs):** foreign-to-foreign
  `basic`/`advanced` settles the swap on the NEAR private shard, but the
  origin-chain deposit and destination-chain payout remain public,
  usually close in time and similar in value, so they can often be paired
  — do not present it as unlinkable deposits/withdrawals.
  https://docs.near-intents.org/integration/distribution-channels/1click-api/quickstart/confidential-swaps

Next step to go live (needs Sir's approval): apply for a Partner API key,
then — only with an explicit small mainnet budget — run one minimal
confidential 1Click swap end-to-end. Until then: dry quotes + mock fills.

### Demo wiring (live dry tokens/quote + BSC inspection, 2026-12-22)

- `src/server.js` (`npm run serve`, 127.0.0.1:8080) serves the demo and
  proxies `GET /api/near/tokens`, `POST /api/near/quote`,
  `GET /api/bsc/inspect`. The browser never holds a credential: Partner auth
  is read from server env only — `NEAR_1CLICK_API_KEY` → `X-API-Key`,
  `NEAR_1CLICK_BEARER_TOKEN` → `Authorization: Bearer` — attached upstream
  only; browser-supplied auth headers are ignored, and neither value nor env
  name appears in the page (test-enforced). Quote bodies are rebuilt from an
  allowlist with `dry:true` forced (client `dry:false` is overridden) and a
  `depositAddress` in any dry response is refused with 502, never relayed.
- UI panel 5 loads the live BSC token list, runs live dry quotes
  (public/basic/advanced), and on upstream 401 shows the **401 · invite-only**
  badge with the server message verbatim. It also displays the exact
  privacy warning from the confidential-swaps docs page (deposit/payout stay
  public and pairable; not unlinkable) with its source link.
- UI panel 6 inspects BSC live via public JSON-RPC through the proxy:
  read-only allowlist (`eth_chainId`, `eth_blockNumber`, `eth_gasPrice`,
  `eth_getBlockByNumber`, optional `eth_getBalance`/`eth_getCode`), default
  `https://bsc-rpc.publicnode.com` with `bsc-dataseed.binance.org` fallback
  (`BSC_RPC_URL` overrides). No send/sign path exists.
- Live re-check through the proxy, 2026-12-22 ~17:07 UTC: tokens 235 total /
  16 BSC, `authConfigured:false`; public dry quote 10 NEAR (BSC) →
  `amountOutFormatted 20.5836…` USDC, no `depositAddress`; basic and
  advanced → HTTP 401 invite-only; BSC `chainId 56`, block 140870018,
  gas 0.05 gwei, USDC contract code present. Static hosting (GitHub Pages)
  has no proxy, so live panels there report offline rather than faking data.

## Hackathon frame

- https://www.bnbchain.org/en/blog/introducing-the-bnb-chain-privacy-hackathon-with-65-000-in-base-prizes
- Runs 15 Dec 2026 → **15 Jan 2027 23:59 UTC**; nine tracks, $65,000 base.
- NEAR Intents: "Build with confidential intents. Proposed categories include
  AI agents, DeFi, and payments." — $10,000.
- AnomaPay: "Use AnomaPay to make onchain privacy easier to use or
  understand. Technical builds, LLM-assisted projects and non-code entries are
  welcome." — $10,000.
- Submission items (per HackQuest coverage): codebase link, app website,
  social-media introduction, video pitch. Registered handle: `nguyenhtet437`.
  One project selecting both tracks is the working assumption from Sir's
  registration — re-confirm on HackQuest before submitting.
