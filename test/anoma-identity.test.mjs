/**
 * Real-WASM tests for src/anoma-identity.mjs (@anomaorg/anoma-app-sdk 2.0.1).
 * Everything runs locally: no network, no backend, no funds. Seeds below are
 * throwaway deterministic fixtures, never real identities.
 */
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import {
  initWasm, isWasmInitialized, createUserKeyring, createUserKeyringFromIkm,
  createIdentity, extractUserPublicKeys, encodePayAddress, decodePayAddress,
  isValidPayAddress, getPayAddressFromKeyring, getUserPublicKeysFromKeyring,
  serializeKeyring, deserializeKeyring, KeyPair, NullifierKeyPair,
  KeyPairSerializer, PAY_ADDRESS_BYTE_LENGTH, readAnomaBackendEnv,
  allSupportedChains, getBscChainConfig, validateChainConfig,
  initTransferBuilder, BSC_CHAIN_ID,
} from '../src/anoma-identity.mjs';

const require = createRequire(import.meta.url);
const { createPaymentIntent, publicView, createDisclosure, verifyDisclosure } = require('../src/core.js');

/** Deterministic PRNG so the fuzz corpus is identical on every run. */
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rand = mulberry32(0x5eed);
function randomSeed() {
  const s = new Uint8Array(32);
  for (let i = 0; i < 32; i++) s[i] = Math.floor(rand() * 256);
  return s;
}
const FIXTURE_SEED = Uint8Array.from({ length: 32 }, (_, i) => i + 1);

before(async () => { await initWasm(); });

test('initWasm: initializes real WASM and is idempotent', async () => {
  assert.equal(isWasmInitialized(), true);
  const again = await initWasm();
  assert.equal(again.initialized, true);
  assert.match(again.label, /real local WASM/);
});

test('pre-init guard: createUserKeyring before initWasm fails loudly (fresh process)', () => {
  const script = `
    import { createUserKeyring } from './src/anoma-identity.mjs';
    try { createUserKeyring(); console.log('NO-THROW'); }
    catch (e) { console.log('THREW: ' + e.message); }`;
  const res = spawnSync(process.execPath, ['--input-type=module', '-e', script],
    { cwd: new URL('..', import.meta.url).pathname, encoding: 'utf8' });
  assert.match(res.stdout, /THREW: .*await initWasm\(\) first/);
});

test('createUserKeyring + extractUserPublicKeys: key shapes', () => {
  const kr = createUserKeyring(FIXTURE_SEED);
  assert.deepEqual(Object.keys(kr).sort(),
    ['authorityKeyPair', 'discoveryKeyPair', 'encryptionKeyPair', 'nullifierKeyPair', 'storageKey']);
  assert.equal(kr.storageKey.length, 32);
  const pub = extractUserPublicKeys(kr);
  assert.equal(pub.authorityPublicKey.length, 33);
  assert.equal(pub.discoveryPublicKey.length, 33);
  assert.equal(pub.encryptionPublicKey.length, 33);
  assert.equal(pub.nullifierKeyCommitment.length, 32);
  // extractUserPublicKeys and getUserPublicKeysFromKeyring agree byte-for-byte.
  const pub2 = getUserPublicKeysFromKeyring(kr);
  for (const k of Object.keys(pub)) assert.deepEqual([...pub[k]], [...pub2[k]]);
});

test('seed guard: wrong-length seeds rejected (SDK alone would silently collide them)', () => {
  for (const bad of [new Uint8Array(0), new Uint8Array(31), new Uint8Array(33), 'seed', 42]) {
    assert.throws(() => createUserKeyring(bad), /32-byte Uint8Array/);
  }
});

test('encode/isValid/decode Pay Address roundtrip', () => {
  const { keyring, publicKeys, payAddress } = createIdentity({ seed: FIXTURE_SEED });
  assert.equal(PAY_ADDRESS_BYTE_LENGTH, 135);
  assert.equal(isValidPayAddress(payAddress), true);
  assert.equal(getPayAddressFromKeyring(keyring), payAddress);
  const decoded = decodePayAddress(payAddress);
  for (const k of Object.keys(publicKeys)) assert.deepEqual([...decoded[k]], [...publicKeys[k]]);
  assert.equal(encodePayAddress(decoded), payAddress);
});

test('isValidPayAddress is total; decodePayAddress throws with reasons', () => {
  for (const junk of ['', 'garbage', '!!!', null, undefined, 42, {}, []]) {
    assert.equal(isValidPayAddress(junk), false, JSON.stringify(junk));
  }
  assert.throws(() => decodePayAddress(''), /cannot be empty/);
  assert.throws(() => decodePayAddress('garbage'), /expected 135 bytes/);
});

test('deterministic: same seed -> same Pay Address and byte-identical serialization', () => {
  const a = createIdentity({ seed: FIXTURE_SEED });
  const b = createIdentity({ seed: FIXTURE_SEED });
  assert.equal(a.payAddress, b.payAddress);
  assert.equal(serializeKeyring(a.keyring), serializeKeyring(b.keyring));
  // Serialized form is stable across a deserialize roundtrip too.
  const restored = deserializeKeyring(serializeKeyring(a.keyring));
  assert.equal(serializeKeyring(restored), serializeKeyring(a.keyring));
  assert.equal(getPayAddressFromKeyring(restored), a.payAddress);
});

test('random keyrings differ; IKM derivation is deterministic and salt-separated', () => {
  assert.notEqual(getPayAddressFromKeyring(createUserKeyring()),
    getPayAddressFromKeyring(createUserKeyring()));
  const ikm = new Uint8Array(32).fill(9);
  const a = getPayAddressFromKeyring(createUserKeyringFromIkm(ikm, 'veilintent-test'));
  assert.equal(a, getPayAddressFromKeyring(createUserKeyringFromIkm(ikm, 'veilintent-test')));
  assert.notEqual(a, getPayAddressFromKeyring(createUserKeyringFromIkm(ikm, 'other-salt')));
  assert.throws(() => createUserKeyringFromIkm(new Uint8Array(16), 'x'), /at least 32/);
  assert.throws(() => createUserKeyringFromIkm(ikm, ''), /salt/);
});

test('deserializeKeyring validates shape before touching the SDK', () => {
  assert.throws(() => deserializeKeyring('not json'), /not valid JSON/);
  assert.throws(() => deserializeKeyring({}), /authorityKeyPair missing/);
  const good = JSON.parse(serializeKeyring(createUserKeyring(FIXTURE_SEED)));
  const tampered = { ...good, storageKey: '0xzz' };
  assert.throws(() => deserializeKeyring(tampered), /storageKey/);
  const shortPub = JSON.parse(JSON.stringify(good));
  shortPub.authorityKeyPair.publicKey = '0x' + 'ab'.repeat(32);
  assert.throws(() => deserializeKeyring(shortPub), /66 hex/);
  assert.equal(getPayAddressFromKeyring(deserializeKeyring(good)),
    getPayAddressFromKeyring(createUserKeyring(FIXTURE_SEED)));
});

test('KeyPairSerializer roundtrips authority and nullifier pairs', () => {
  const kr = createUserKeyring(FIXTURE_SEED);
  const kp = KeyPairSerializer.fromJson(KeyPair, KeyPairSerializer.toJson(kr.authorityKeyPair));
  assert.deepEqual([...kp.publicKey], [...kr.authorityKeyPair.publicKey]);
  assert.deepEqual([...kp.privateKey], [...kr.authorityKeyPair.privateKey]);
  const nk = KeyPairSerializer.fromJson(NullifierKeyPair, KeyPairSerializer.toJson(kr.nullifierKeyPair));
  assert.deepEqual([...nk.cnk], [...kr.nullifierKeyPair.cnk]);
});

test('fuzz: 256 deterministic seeds — encode/decode/serialize roundtrip, all addresses distinct', () => {
  const seen = new Set();
  for (let i = 0; i < 256; i++) {
    const seed = randomSeed();
    const { keyring, publicKeys, payAddress } = createIdentity({ seed });
    assert.equal(isValidPayAddress(payAddress), true);
    assert.ok(!seen.has(payAddress), 'duplicate pay address in fuzz corpus');
    seen.add(payAddress);
    const decoded = decodePayAddress(payAddress);
    for (const k of Object.keys(publicKeys)) assert.deepEqual([...decoded[k]], [...publicKeys[k]]);
    const serialized = serializeKeyring(keyring);
    assert.equal(serializeKeyring(deserializeKeyring(serialized)), serialized);
    assert.equal(getPayAddressFromKeyring(deserializeKeyring(serialized)), payAddress);
    // Same seed re-derives the identical identity (determinism under fuzz).
    assert.equal(createIdentity({ seed }).payAddress, payAddress);
  }
  assert.equal(seen.size, 256);
});

test('fuzz: single-character mutations and truncations of a Pay Address are invalid (CRC32)', () => {
  const { payAddress } = createIdentity({ seed: FIXTURE_SEED });
  const alphabet = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
  let mutations = 0;
  for (let pos = 0; pos < payAddress.length; pos += 3) {
    const orig = payAddress[pos];
    const replacement = alphabet[(alphabet.indexOf(orig) + 17) % alphabet.length];
    const mutated = payAddress.slice(0, pos) + replacement + payAddress.slice(pos + 1);
    assert.equal(isValidPayAddress(mutated), false, `mutation at ${pos} must be invalid`);
    mutations++;
  }
  assert.ok(mutations >= 60);
  for (const cut of [1, 10, 50, payAddress.length - 1]) {
    assert.equal(isValidPayAddress(payAddress.slice(0, cut)), false);
  }
  assert.equal(isValidPayAddress(payAddress + '1'), false);
  // Random base58 garbage of plausible length is (overwhelmingly) invalid;
  // assert the predicate at least never throws and rejects this corpus.
  for (let i = 0; i < 64; i++) {
    let s = '';
    for (let j = 0; j < 184; j++) s += alphabet[Math.floor(rand() * alphabet.length)];
    assert.equal(isValidPayAddress(s), false);
  }
});

test('backend env: unconfigured by default, honest blockers, no invented BSC forwarder', () => {
  const env = readAnomaBackendEnv({});
  assert.equal(env.label, 'unconfigured');
  assert.equal(env.configured, false);
  assert.equal(env.live, false);
  assert.equal(env.bsc, null);
  assert.deepEqual(allSupportedChains({}), []);
  assert.equal(getBscChainConfig({}), null);
  assert.ok(env.blockers.some((b) => /Heliax/.test(b)));
  assert.ok(env.blockers.some((b) => /no hardcoded chain list or BSC forwarder/.test(b)));
});

test('backend env: BSC wiring from env vars; API key value never returned', () => {
  const fakeForwarder = '0x' + '11'.repeat(20); // synthetic test value, not a real deployment
  const fakeVk = 'ab'.repeat(32);
  const env = readAnomaBackendEnv({
    ANOMA_BACKEND_URL: 'https://backend.example.invalid',
    ANOMA_INDEXER_URL: 'https://indexer.example.invalid',
    ANOMA_BACKEND_API_KEY: 'test-only-not-a-real-key',
    ANOMA_BSC_FORWARDER_ADDRESS: fakeForwarder,
    ANOMA_BSC_TRANSFER_LOGIC_VERIFYING_KEY: '0x' + fakeVk,
  });
  assert.equal(env.configured, true);
  assert.match(env.label, /configured-not-verified/);
  assert.equal(env.hasApiKey, true);
  assert.equal(JSON.stringify(env).includes('test-only-not-a-real-key'), false);
  assert.equal(env.bsc.chainId, BSC_CHAIN_ID);
  assert.equal(env.bsc.network, 'bsc');
  assert.equal(env.bsc.testnet, false); // BSC is mainnet, never mislabelled
  assert.equal(env.bsc.forwarderAddress, fakeForwarder);
  assert.equal(env.bsc.transferLogicVerifyingKey, fakeVk); // 0x stripped for SDK
  assert.equal(getBscChainConfig({
    ANOMA_BSC_FORWARDER_ADDRESS: fakeForwarder,
    ANOMA_BSC_TRANSFER_LOGIC_VERIFYING_KEY: fakeVk,
  }).forwarderAddress, fakeForwarder);
});

test('backend env: malformed values become blockers, never silent config', () => {
  const env = readAnomaBackendEnv({
    ANOMA_BACKEND_URL: 'not a url',
    ANOMA_CHAINS_JSON: '{broken json',
    ANOMA_BSC_FORWARDER_ADDRESS: '0x123', // too short, and vk missing
  });
  assert.equal(env.backendUrl, null);
  assert.deepEqual(env.chains, []);
  assert.ok(env.blockers.some((b) => /ANOMA_BACKEND_URL/.test(b)));
  assert.ok(env.blockers.some((b) => /ANOMA_CHAINS_JSON is not valid JSON/.test(b)));
  assert.ok(env.blockers.some((b) => /must be set together/.test(b)));
  // Credentials embedded in a URL are stripped before surfacing.
  const withCreds = readAnomaBackendEnv({ ANOMA_BACKEND_URL: 'https://user:pass@backend.example.invalid/' });
  assert.equal(withCreds.backendUrl, 'https://backend.example.invalid');
  // Conflicting BSC definitions refuse to guess.
  const conflict = readAnomaBackendEnv({
    ANOMA_CHAINS_JSON: JSON.stringify([{
      chainId: 56, network: 'bsc',
      forwarderAddress: '0x' + '22'.repeat(20), transferLogicVerifyingKey: 'cd'.repeat(32),
    }]),
    ANOMA_BSC_FORWARDER_ADDRESS: '0x' + '11'.repeat(20),
    ANOMA_BSC_TRANSFER_LOGIC_VERIFYING_KEY: 'ab'.repeat(32),
  });
  assert.equal(conflict.chains.length, 1);
  assert.ok(conflict.blockers.some((b) => /refusing to guess/.test(b)));
});

test('validateChainConfig rejects invented/malformed forwarder and verifying key', () => {
  assert.throws(() => validateChainConfig({ chainId: 56, network: 'bsc' }), /forwarderAddress/);
  assert.throws(() => validateChainConfig({
    chainId: 56, network: 'bsc',
    forwarderAddress: '0x' + '11'.repeat(20), transferLogicVerifyingKey: 'xyz',
  }), /transferLogicVerifyingKey/);
  assert.throws(() => validateChainConfig({
    chainId: -1, network: 'bsc',
    forwarderAddress: '0x' + '11'.repeat(20), transferLogicVerifyingKey: 'ab'.repeat(32),
  }), /chainId/);
});

test('TransferBuilder: constructs locally from env-supplied verifying key; refuses without one', async () => {
  const chain = getBscChainConfig({
    ANOMA_BSC_FORWARDER_ADDRESS: '0x' + '11'.repeat(20), // synthetic
    ANOMA_BSC_TRANSFER_LOGIC_VERIFYING_KEY: 'ab'.repeat(32), // synthetic
  });
  const { builder, chainId, testnet, label } = await initTransferBuilder(chain);
  assert.equal(chainId, 56);
  assert.equal(testnet, false);
  assert.equal(typeof builder.buildMintParameters, 'function');
  assert.match(label, /no parameters built or submitted/);
  await assert.rejects(() => initTransferBuilder(null), /invalid chain config/);
  await assert.rejects(() => initTransferBuilder({ chainId: 56, network: 'bsc' }), /forwarderAddress/);
});

test('wiring: Pay Address as payment-intent recipient, disclosure still verifies', () => {
  const recipient = createIdentity({ seed: FIXTURE_SEED });
  const intent = createPaymentIntent({
    from: 'alice', to: recipient.payAddress, amount: 25, asset: 'USDT',
    chain: 'BNB Smart Chain', disclose: ['amount', 'asset'],
  });
  const view = publicView(intent);
  assert.equal(JSON.stringify(view).includes(recipient.payAddress), false); // hidden until disclosed
  const proof = createDisclosure(intent, ['to']);
  assert.equal(verifyDisclosure(view, proof), true);
  assert.equal(isValidPayAddress(proof.revealed.to.value), true);
});

test('adapter wiring: AnomaPayAdapter reports real identity + blocked settlement; CJS loader works', async () => {
  const { AnomaPayAdapter, loadAnomaIdentity } = require('../src/adapters.js');
  const identity = await loadAnomaIdentity();
  assert.equal(typeof identity.initWasm, 'function');
  const unconfigured = new AnomaPayAdapter();
  assert.equal(unconfigured.status().ready, false);
  assert.match(unconfigured.status().identityLayer, /real local WASM/);
  assert.equal(unconfigured.status().backend.bscForwarderAddress, null);
  await assert.rejects(() => unconfigured.settle(), /live execution blocked/);
  const backendEnv = readAnomaBackendEnv({
    ANOMA_BSC_FORWARDER_ADDRESS: '0x' + '11'.repeat(20),
    ANOMA_BSC_TRANSFER_LOGIC_VERIFYING_KEY: 'ab'.repeat(32),
  });
  const configured = new AnomaPayAdapter({ backendEnv });
  assert.equal(configured.status().backend.bscForwarderAddress, '0x' + '11'.repeat(20));
  const intent = createPaymentIntent({ from: 'a', to: 'b', amount: 1 });
  const plan = configured.buildTransferPlan(intent);
  assert.equal(plan.executes, false);
  assert.ok(plan.steps.some((s) => s.startsWith('REAL/local')));
  assert.ok(plan.steps.some((s) => s.startsWith('BLOCKED: mint')));
});
