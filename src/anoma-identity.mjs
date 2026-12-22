/**
 * AnomaPay identity layer — REAL SDK/WASM, local only.
 *
 * Wires @anomaorg/anoma-app-sdk@2.0.1 (Node >= 22, ESM entry — the SDK's
 * CJS entry is broken upstream: `bs58.default.encode is not a function`
 * in encodePayAddress, verified 2026-12-23; always import the ESM entry).
 *
 * What is real here (executes locally, no network, no funds):
 *   initWasm()            -> SDK initSdk() = arm-bindings initArmBindings()
 *                            (Rust/WASM). SDK 2.x has no `initWasm` export;
 *                            this is the documented-name alias for it.
 *   createUserKeyring()   -> authority/discovery/encryption/nullifier keys
 *   extractUserPublicKeys / encodePayAddress / isValidPayAddress /
 *   decodePayAddress      -> 135-byte Pay Address (base58, CRC32 checked)
 *   serializeKeyring()    -> toUserKeyringJson, deterministic JSON string
 *   deserializeKeyring()  -> fromUserKeyringJson, shape-validated first
 *   initTransferBuilder() -> TransferBuilder.init(verifyingKey), only when
 *                            a backend-supplied chain config provides the
 *                            key. Construction only; nothing is submitted.
 *
 * What is NOT here / honestly labelled:
 *   - SDK 2.x ships NO hardcoded `allSupportedChains` list and NO BSC
 *     forwarder address. Chain config (forwarder, transfer-logic verifying
 *     key, fee keys, tokens) comes from the Anoma backend's network
 *     configuration, which needs Heliax-issued credentials. So
 *     allSupportedChains() below returns ONLY env-configured chains
 *     (usually []), each labelled with its source. Nothing is invented.
 *   - Backend/indexer/Envio endpoints are read from env
 *     (readAnomaBackendEnv) and NEVER contacted by this module. Env
 *     presence is not verification; the API key value is never returned.
 *   - No mint/transfer/burn, no Permit2 signature, no mainnet anything.
 *     Settlement stays behind AnomaPayAdapter.settle(), which refuses.
 *
 * Private-key hygiene: a keyring and its serialized form contain private
 * keys. Never log them, never commit them, never send them anywhere.
 * Only the Pay Address / public keys are shareable. Test seeds in this
 * repo are throwaway fixtures, not real identities.
 */
import {
  initSdk,
  createUserKeyring as sdkCreateUserKeyring,
  createUserKeyringFromIkm as sdkCreateUserKeyringFromIkm,
  extractUserPublicKeys as sdkExtractUserPublicKeys,
  getUserPublicKeysFromKeyring,
  getPayAddressFromKeyring,
  encodePayAddress as sdkEncodePayAddress,
  decodePayAddress as sdkDecodePayAddress,
  isValidPayAddress as sdkIsValidPayAddress,
  toUserKeyringJson,
  fromUserKeyringJson,
  KeyPair,
  NullifierKeyPair,
  KeyPairSerializer,
  TransferBuilder,
  PAY_ADDRESS_BYTE_LENGTH,
} from '@anomaorg/anoma-app-sdk';

export {
  getUserPublicKeysFromKeyring,
  getPayAddressFromKeyring,
  KeyPair,
  NullifierKeyPair,
  KeyPairSerializer,
  TransferBuilder,
  PAY_ADDRESS_BYTE_LENGTH,
};

export const ANOMA_SDK_PACKAGE = '@anomaorg/anoma-app-sdk';
export const BSC_CHAIN_ID = 56;
export const IDENTITY_LAYER_LABEL =
  'real local WASM identity (keyring + Pay Address); backend/settlement not configured, nothing submitted';

// ---------------------------------------------------------------- WASM init

let wasmInitPromise = null;
let wasmReady = false;

/**
 * Node's fetch cannot read file:// URLs, but arm-bindings loads its .wasm
 * via fetch(new URL(..., import.meta.url)). In Node only, intercept
 * file:*.wasm fetches and serve the bytes from disk; every other fetch
 * delegates to the original implementation untouched. Browsers (where
 * fetch of a same-origin .wasm works) get no shim.
 */
async function installNodeWasmFetchShim() {
  const isNode = typeof process !== 'undefined' && Boolean(process.versions?.node);
  if (!isNode || typeof globalThis.fetch !== 'function') return false;
  if (globalThis.__veilintentWasmFetchShim) return true;
  const fs = await import('node:fs');
  const { fileURLToPath } = await import('node:url');
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = typeof input === 'string' ? input
      : input instanceof URL ? input.href
      : input?.url;
    if (typeof url === 'string' && url.startsWith('file:') && url.endsWith('.wasm')) {
      const bytes = fs.readFileSync(fileURLToPath(url));
      return new Response(bytes, { headers: { 'Content-Type': 'application/wasm' } });
    }
    return originalFetch(input, init);
  };
  globalThis.__veilintentWasmFetchShim = true;
  return true;
}

/**
 * Initialise the Rust/WASM arm-bindings (SDK `initSdk`). Idempotent:
 * concurrent/repeat calls share one initialisation. Must be awaited
 * before createUserKeyring / initTransferBuilder in this layer, so a
 * missing WASM init fails loudly here instead of deep inside the SDK.
 */
export function initWasm() {
  if (!wasmInitPromise) {
    wasmInitPromise = (async () => {
      await installNodeWasmFetchShim();
      await initSdk();
      wasmReady = true;
      return { initialized: true, label: IDENTITY_LAYER_LABEL };
    })();
    // Allow a retry after a failed init instead of caching the rejection.
    wasmInitPromise.catch(() => { wasmInitPromise = null; wasmReady = false; });
  }
  return wasmInitPromise;
}

export function isWasmInitialized() { return wasmReady; }

function assertWasmReady(fnName) {
  if (!wasmReady) {
    throw new Error(`${fnName}: WASM not initialized — await initWasm() first`);
  }
}

// ------------------------------------------------------------------- keyring

/**
 * Create a user keyring. With no seed, keys are random (real identity —
 * handle as a secret). With a seed, derivation is deterministic.
 * The SDK itself silently accepts wrong-length seeds (0/31/33-byte seeds
 * all derive the SAME keyring, verified 2026-12-23), so this wrapper
 * enforces exactly 32 bytes to prevent accidental weak/colliding keys.
 */
export function createUserKeyring(seed) {
  assertWasmReady('createUserKeyring');
  if (seed !== undefined) {
    if (!(seed instanceof Uint8Array) || seed.length !== 32) {
      throw new Error('createUserKeyring: seed must be a 32-byte Uint8Array (or omitted for random)');
    }
  }
  return sdkCreateUserKeyring(seed);
}

/** Deterministic keyring from input key material + domain-separation salt. */
export function createUserKeyringFromIkm(ikm, salt) {
  assertWasmReady('createUserKeyringFromIkm');
  if (!(ikm instanceof Uint8Array) || ikm.length < 32) {
    throw new Error('createUserKeyringFromIkm: ikm must be a Uint8Array of at least 32 bytes');
  }
  if (typeof salt !== 'string' || !salt) {
    throw new Error('createUserKeyringFromIkm: salt must be a non-empty string');
  }
  return sdkCreateUserKeyringFromIkm(ikm, salt);
}

export function extractUserPublicKeys(keyring) {
  return sdkExtractUserPublicKeys(keyring);
}

/** Convenience: keyring + public keys + Pay Address in one object. PRIVATE keyring inside. */
export function createIdentity({ seed } = {}) {
  const keyring = createUserKeyring(seed);
  const publicKeys = extractUserPublicKeys(keyring);
  return { keyring, publicKeys, payAddress: encodePayAddress(publicKeys), label: IDENTITY_LAYER_LABEL };
}

// --------------------------------------------------------------- Pay Address

export function encodePayAddress(publicKeys) {
  return sdkEncodePayAddress(publicKeys);
}

/** Total predicate: false (never throws) for garbage / non-string input. */
export function isValidPayAddress(payAddress) {
  try { return sdkIsValidPayAddress(payAddress); } catch { return false; }
}

/** Throws on invalid input (wrong length, bad base58, CRC32 mismatch). */
export function decodePayAddress(payAddress) {
  if (!isValidPayAddress(payAddress)) {
    // Let the SDK produce its specific reason where it can.
    return sdkDecodePayAddress(payAddress);
  }
  return sdkDecodePayAddress(payAddress);
}

// -------------------------------------------------------------- serialization

function sortKeysDeep(value) {
  if (Array.isArray(value)) return value.map(sortKeysDeep);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.keys(value).sort().map((k) => [k, sortKeysDeep(value[k])]),
    );
  }
  return value;
}

/**
 * Serialize a keyring to a deterministic JSON string (sorted keys; same
 * keyring -> byte-identical string). CONTAINS PRIVATE KEYS — store only
 * encrypted, never log or commit. (SDK encryptJson/aesEncrypt exist for
 * at-rest encryption; wiring storage is out of scope here.)
 */
export function serializeKeyring(keyring) {
  return JSON.stringify(sortKeysDeep(toUserKeyringJson(keyring)));
}

const HEX_32 = /^0x[0-9a-fA-F]{64}$/;
const HEX_33 = /^0x[0-9a-fA-F]{66}$/;

function assertKeyringJsonShape(obj) {
  const fail = (why) => { throw new Error(`deserializeKeyring: invalid keyring JSON — ${why}`); };
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) fail('expected an object');
  for (const pair of ['authorityKeyPair', 'discoveryKeyPair', 'encryptionKeyPair']) {
    const p = obj[pair];
    if (!p || typeof p !== 'object') fail(`${pair} missing`);
    if (!HEX_32.test(p.privateKey || '')) fail(`${pair}.privateKey must be 0x + 64 hex chars`);
    if (!HEX_33.test(p.publicKey || '')) fail(`${pair}.publicKey must be 0x + 66 hex chars (compressed secp256k1)`);
  }
  const nk = obj.nullifierKeyPair;
  if (!nk || typeof nk !== 'object') fail('nullifierKeyPair missing');
  if (!HEX_32.test(nk.nk || '')) fail('nullifierKeyPair.nk must be 0x + 64 hex chars');
  if (!HEX_32.test(nk.cnk || '')) fail('nullifierKeyPair.cnk must be 0x + 64 hex chars');
  if (!HEX_32.test(obj.storageKey || '')) fail('storageKey must be 0x + 64 hex chars');
}

/** Restore a keyring from serializeKeyring() output (string or parsed object). */
export function deserializeKeyring(serialized) {
  assertWasmReady('deserializeKeyring');
  let obj = serialized;
  if (typeof serialized === 'string') {
    try { obj = JSON.parse(serialized); } catch { throw new Error('deserializeKeyring: not valid JSON'); }
  }
  assertKeyringJsonShape(obj);
  return fromUserKeyringJson(obj);
}

// ------------------------------------------------- backend env + chain config
//
// Env vars (see .env.example; values are operator-supplied, never committed):
//   ANOMA_BACKEND_URL / ANOMA_INDEXER_URL / ANOMA_ENVIO_URL
//   ANOMA_BACKEND_API_KEY            (presence reported, value never returned)
//   ANOMA_CHAINS_JSON                JSON array of chain configs as mapped
//                                    from the backend network configuration:
//                                    [{chainId, network, forwarderAddress,
//                                      transferLogicVerifyingKey, testnet?,
//                                      enabled?, genericCallForwarderAddress?}]
//   ANOMA_BSC_FORWARDER_ADDRESS      convenience single-chain BSC wiring,
//   ANOMA_BSC_TRANSFER_LOGIC_VERIFYING_KEY   merged with ANOMA_CHAINS_JSON

const EVM_ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const VERIFYING_KEY = /^(0x)?[0-9a-fA-F]{64}$/;

/** Validate + normalize one chain config. Throws with the exact reason. */
export function validateChainConfig(chain, source = 'env') {
  const fail = (why) => { throw new Error(`invalid chain config (${source}): ${why}`); };
  if (!chain || typeof chain !== 'object' || Array.isArray(chain)) fail('expected an object');
  if (!Number.isInteger(chain.chainId) || chain.chainId <= 0) fail('chainId must be a positive integer');
  if (typeof chain.network !== 'string' || !chain.network.trim()) fail('network must be a non-empty string');
  if (!EVM_ADDRESS.test(chain.forwarderAddress || '')) {
    fail('forwarderAddress must be a 0x + 40 hex char EVM address (from backend config — never invented)');
  }
  if (!VERIFYING_KEY.test(chain.transferLogicVerifyingKey || '')) {
    fail('transferLogicVerifyingKey must be 64 hex chars (optional 0x), from backend config');
  }
  if (chain.genericCallForwarderAddress !== undefined
      && chain.genericCallForwarderAddress !== null
      && !EVM_ADDRESS.test(chain.genericCallForwarderAddress)) {
    fail('genericCallForwarderAddress must be a 0x + 40 hex char EVM address');
  }
  return {
    chainId: chain.chainId,
    network: chain.network.trim(),
    // BSC (56) is mainnet; testnet is whatever the backend config says,
    // defaulting to false so a mainnet chain is never mislabelled testnet.
    testnet: chain.testnet === true,
    enabled: chain.enabled !== false,
    forwarderAddress: chain.forwarderAddress,
    genericCallForwarderAddress: chain.genericCallForwarderAddress ?? null,
    // SDK TransferBuilder.init expects 64 hex chars WITHOUT 0x.
    transferLogicVerifyingKey: chain.transferLogicVerifyingKey.replace(/^0x/, '').toLowerCase(),
    source,
    label: 'env-configured, unverified — endpoints not contacted by this module',
  };
}

function parseChainsEnv(env, blockers) {
  const chains = [];
  const raw = env.ANOMA_CHAINS_JSON;
  if (raw) {
    let parsed;
    try { parsed = JSON.parse(raw); } catch {
      blockers.push('ANOMA_CHAINS_JSON is not valid JSON — ignored');
      parsed = null;
    }
    if (parsed !== null) {
      if (!Array.isArray(parsed)) {
        blockers.push('ANOMA_CHAINS_JSON must be a JSON array of chain configs — ignored');
      } else {
        parsed.forEach((entry, i) => {
          try { chains.push(validateChainConfig(entry, `ANOMA_CHAINS_JSON[${i}]`)); }
          catch (e) { blockers.push(e.message); }
        });
      }
    }
  }
  const bscForwarder = env.ANOMA_BSC_FORWARDER_ADDRESS;
  const bscVk = env.ANOMA_BSC_TRANSFER_LOGIC_VERIFYING_KEY;
  if (bscForwarder || bscVk) {
    if (!bscForwarder || !bscVk) {
      blockers.push('ANOMA_BSC_FORWARDER_ADDRESS and ANOMA_BSC_TRANSFER_LOGIC_VERIFYING_KEY must be set together — BSC chain not configured');
    } else if (chains.some((c) => c.chainId === BSC_CHAIN_ID)) {
      blockers.push('BSC chain defined in both ANOMA_CHAINS_JSON and ANOMA_BSC_* vars — refusing to guess which is correct');
    } else {
      try {
        chains.push(validateChainConfig({
          chainId: BSC_CHAIN_ID, network: 'bsc', testnet: false,
          forwarderAddress: bscForwarder, transferLogicVerifyingKey: bscVk,
        }, 'ANOMA_BSC_* env vars'));
      } catch (e) { blockers.push(e.message); }
    }
  }
  const seen = new Set();
  return chains.filter((c) => {
    if (seen.has(c.chainId)) {
      blockers.push(`duplicate chainId ${c.chainId} in env config — keeping the first`);
      return false;
    }
    seen.add(c.chainId);
    return true;
  });
}

function parseUrlEnv(value, name, blockers) {
  if (!value) return null;
  try {
    const url = new URL(value);
    if (!['http:', 'https:'].includes(url.protocol)) throw new Error('protocol');
    url.username = ''; url.password = ''; // never surface embedded credentials
    return url.toString().replace(/\/$/, '');
  } catch {
    blockers.push(`${name} is not a valid http(s) URL — ignored`);
    return null;
  }
}

/**
 * Read backend configuration from env WITHOUT contacting anything.
 * Returns presence/labels/blockers only; the API key value never leaves env.
 */
export function readAnomaBackendEnv(env = process.env) {
  const blockers = [];
  const backendUrl = parseUrlEnv(env.ANOMA_BACKEND_URL, 'ANOMA_BACKEND_URL', blockers);
  const indexerUrl = parseUrlEnv(env.ANOMA_INDEXER_URL, 'ANOMA_INDEXER_URL', blockers);
  const envioUrl = parseUrlEnv(env.ANOMA_ENVIO_URL, 'ANOMA_ENVIO_URL', blockers);
  const hasApiKey = Boolean(env.ANOMA_BACKEND_API_KEY);
  const chains = parseChainsEnv(env, blockers);

  if (!backendUrl) blockers.push('ANOMA_BACKEND_URL not set (Heliax-issued backend endpoint required)');
  if (!indexerUrl) blockers.push('ANOMA_INDEXER_URL not set (Heliax-issued indexer endpoint required)');
  if (!hasApiKey) blockers.push('ANOMA_BACKEND_API_KEY not set (Heliax-issued credentials required)');
  if (chains.length === 0) {
    blockers.push('no chain config in env (ANOMA_CHAINS_JSON / ANOMA_BSC_*): SDK 2.x ships no hardcoded chain list or BSC forwarder — both come from the backend network configuration');
  }
  blockers.push('live shielded transfer would spend mainnet funds/gas — disabled in this prototype');

  const configured = Boolean(backendUrl && indexerUrl && hasApiKey && chains.length > 0);
  const anySet = Boolean(backendUrl || indexerUrl || envioUrl || hasApiKey || chains.length > 0);
  return {
    label: configured
      ? 'configured-not-verified (env present; endpoints/credentials NOT contacted or checked)'
      : anySet ? 'partially-configured' : 'unconfigured',
    configured,
    live: false,
    backendUrl, indexerUrl, envioUrl,
    hasApiKey, // boolean only — the value is never returned
    chains,
    bsc: chains.find((c) => c.chainId === BSC_CHAIN_ID) ?? null,
    blockers,
    note: 'Identity layer is real local WASM. Backend settlement is not executed by this module under any env configuration.',
  };
}

/**
 * SDK 2.x removed the hardcoded chain list older docs describe; the honest
 * equivalent is exactly the env-configured chains (default: none).
 */
export function allSupportedChains(env = process.env) {
  return readAnomaBackendEnv(env).chains;
}

export function getChainConfig(chainIdOrNetwork, env = process.env) {
  const chains = allSupportedChains(env);
  return chains.find((c) => c.chainId === chainIdOrNetwork || c.network === chainIdOrNetwork) ?? null;
}

/** BSC chain config from env, or null. forwarderAddress is backend-supplied, never hardcoded. */
export function getBscChainConfig(env = process.env) {
  return getChainConfig(BSC_CHAIN_ID, env);
}

// ------------------------------------------------------------- TransferBuilder

/**
 * Construct the SDK TransferBuilder for an env/backend chain config.
 * Clean boundary: construction is local WASM; building mint parameters
 * additionally needs real resources + a Permit2 signature, and submitting
 * needs the credentialed backend — neither happens here.
 */
export async function initTransferBuilder(chainConfig) {
  const chain = validateChainConfig(chainConfig, chainConfig?.source || 'argument');
  await initWasm();
  const builder = await TransferBuilder.init(chain.transferLogicVerifyingKey);
  return {
    builder,
    chainId: chain.chainId,
    network: chain.network,
    testnet: chain.testnet,
    forwarderAddress: chain.forwarderAddress,
    label: 'TransferBuilder constructed locally from env-supplied verifying key (unverified); no parameters built or submitted',
  };
}
