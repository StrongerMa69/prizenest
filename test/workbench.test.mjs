/**
 * PrizeNest workbench core tests (src/workbench.mjs).
 * Real SDK address validation/decode + real WebCrypto PBKDF2/AES-GCM,
 * all local: no network, no backend, no funds. Seeds/passwords below are
 * throwaway fixtures, never real identities or credentials.
 */
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import {
  initWasm, createIdentity, serializeKeyring, getPayAddressFromKeyring,
  decodePayAddress,
} from '../src/anoma-identity.mjs';
import {
  BACKUP_FORMAT, BACKUP_VERSION, DEFAULT_PBKDF2_ITERATIONS,
  MIN_PBKDF2_ITERATIONS, createEncryptedBackup, decryptEncryptedBackup,
  restoreEncryptedBackup, parseCsv, validateBatchCsv, estimateBatchProof,
  DEFAULT_PROOF_COEFFICIENTS,
} from '../src/workbench.mjs';

const FAST = { iterations: MIN_PBKDF2_ITERATIONS }; // floor, keeps tests quick
const PASSWORD = 'correct horse battery staple';
let alice; let bob; let carol;

before(async () => {
  await initWasm();
  const seed = (n) => Uint8Array.from({ length: 32 }, (_, i) => i + n);
  alice = createIdentity({ seed: seed(1) });
  bob = createIdentity({ seed: seed(101) });
  carol = createIdentity({ seed: seed(201) });
});

// ------------------------------------------------------- encrypted backup

test('backup: envelope shape, defaults, and no plaintext leakage', async () => {
  const env = await createEncryptedBackup(alice.keyring, PASSWORD, FAST);
  assert.equal(env.format, BACKUP_FORMAT);
  assert.equal(env.version, BACKUP_VERSION);
  assert.equal(env.kdf.name, 'PBKDF2');
  assert.equal(env.kdf.hash, 'SHA-256');
  assert.equal(env.kdf.iterations, MIN_PBKDF2_ITERATIONS);
  assert.equal(Buffer.from(env.kdf.salt, 'base64').length, 16);
  assert.equal(env.cipher.name, 'AES-GCM');
  assert.equal(Buffer.from(env.cipher.iv, 'base64').length, 12);
  assert.ok(Buffer.from(env.ciphertext, 'base64').length > 16);
  assert.equal(env.payAddress, undefined, 'Pay Address omitted by default');

  const serialized = serializeKeyring(alice.keyring);
  const { authorityKeyPair } = JSON.parse(serialized);
  const wire = JSON.stringify(env);
  assert.ok(!wire.includes(authorityKeyPair.privateKey.slice(2)), 'private key must not appear in envelope');
  assert.ok(!wire.includes(PASSWORD), 'password must not appear in envelope');
  assert.ok(!wire.includes(serialized.slice(0, 64)), 'plaintext must not appear in envelope');
  assert.equal(DEFAULT_PBKDF2_ITERATIONS, 600_000);
});

test('backup: roundtrip via keyring, serialized string, and JSON envelope', async () => {
  const serialized = serializeKeyring(alice.keyring);
  const fromKeyring = await createEncryptedBackup(alice.keyring, PASSWORD, FAST);
  assert.equal(await decryptEncryptedBackup(fromKeyring, PASSWORD), serialized);
  // Envelope survives a JSON serialize/parse cycle (how it would be stored).
  const stored = JSON.parse(JSON.stringify(fromKeyring));
  assert.equal(await decryptEncryptedBackup(JSON.stringify(stored), PASSWORD), serialized);

  const fromString = await createEncryptedBackup(serialized, PASSWORD, FAST);
  assert.equal(await decryptEncryptedBackup(fromString, PASSWORD), serialized);

  const restored = await restoreEncryptedBackup(fromKeyring, PASSWORD);
  assert.equal(getPayAddressFromKeyring(restored), alice.payAddress);
  assert.equal(serializeKeyring(restored), serialized);
});

test('backup: fresh salt+IV each time; fixed salt+IV is deterministic', async () => {
  const a = await createEncryptedBackup(alice.keyring, PASSWORD, FAST);
  const b = await createEncryptedBackup(alice.keyring, PASSWORD, FAST);
  assert.notEqual(a.kdf.salt, b.kdf.salt);
  assert.notEqual(a.cipher.iv, b.cipher.iv);
  assert.notEqual(a.ciphertext, b.ciphertext);

  const fixed = { ...FAST, salt: new Uint8Array(16).fill(7), iv: new Uint8Array(12).fill(9) };
  const c = await createEncryptedBackup(alice.keyring, PASSWORD, fixed);
  const d = await createEncryptedBackup(alice.keyring, PASSWORD, fixed);
  assert.equal(c.ciphertext, d.ciphertext);
  assert.equal(await decryptEncryptedBackup(c, PASSWORD), serializeKeyring(alice.keyring));
});

test('backup: wrong password and tampering all fail with the generic error', async () => {
  const env = await createEncryptedBackup(alice.keyring, PASSWORD, FAST);
  await assert.rejects(decryptEncryptedBackup(env, 'wrong password entirely'),
    /wrong password or corrupted\/tampered/);

  const flip = (b64) => {
    const bytes = Buffer.from(b64, 'base64');
    bytes[0] ^= 1;
    return bytes.toString('base64');
  };
  const tamperedCipher = { ...env, ciphertext: flip(env.ciphertext) };
  await assert.rejects(decryptEncryptedBackup(tamperedCipher, PASSWORD),
    /wrong password or corrupted\/tampered/);
  const tamperedSalt = { ...env, kdf: { ...env.kdf, salt: flip(env.kdf.salt) } };
  await assert.rejects(decryptEncryptedBackup(tamperedSalt, PASSWORD),
    /wrong password or corrupted\/tampered/);
  // Header is AAD-bound: quietly lowering iterations must not decrypt.
  const tamperedIterations = {
    ...env, kdf: { ...env.kdf, iterations: env.kdf.iterations + 1 },
  };
  await assert.rejects(decryptEncryptedBackup(tamperedIterations, PASSWORD),
    /wrong password or corrupted\/tampered/);
});

test('backup: weak/hostile parameters and malformed envelopes rejected', async () => {
  await assert.rejects(createEncryptedBackup(alice.keyring, 'short', FAST), /at least 8/);
  await assert.rejects(createEncryptedBackup(alice.keyring, PASSWORD, { iterations: 1_000 }),
    /iterations must be/);
  await assert.rejects(createEncryptedBackup('{"not":"a keyring"}', PASSWORD, FAST),
    /unexpected shape/);
  await assert.rejects(createEncryptedBackup('not json', PASSWORD, FAST), /not valid JSON/);

  const env = await createEncryptedBackup(alice.keyring, PASSWORD, FAST);
  // DoS guard: absurd iteration count rejected BEFORE deriving.
  await assert.rejects(
    decryptEncryptedBackup({ ...env, kdf: { ...env.kdf, iterations: 999_999_999 } }, PASSWORD),
    /iterations must be/);
  await assert.rejects(decryptEncryptedBackup({ ...env, format: 'other' }, PASSWORD), /format must be/);
  await assert.rejects(decryptEncryptedBackup({ ...env, version: 99 }, PASSWORD), /unsupported version/);
  await assert.rejects(decryptEncryptedBackup({ ...env, ciphertext: '!!!' }, PASSWORD), /base64/);
  await assert.rejects(decryptEncryptedBackup('not json', PASSWORD), /not valid JSON/);
  await assert.rejects(decryptEncryptedBackup(null, PASSWORD), /envelope object/);
});

test('backup: includePayAddress is opt-in and validated on decrypt', async () => {
  const env = await createEncryptedBackup(alice.keyring, PASSWORD,
    { ...FAST, includePayAddress: true });
  assert.equal(env.payAddress, alice.payAddress);
  assert.equal(await decryptEncryptedBackup(env, PASSWORD), serializeKeyring(alice.keyring));
  await assert.rejects(
    decryptEncryptedBackup({ ...env, payAddress: 'garbage' }, PASSWORD),
    /not a valid Pay Address/);
  await assert.rejects(
    createEncryptedBackup(serializeKeyring(alice.keyring), PASSWORD,
      { ...FAST, includePayAddress: true }),
    /needs the keyring object/);
});

// ------------------------------------------------------------- batch CSV

test('csv: valid batch with exact decimal totals per asset', () => {
  const csv = [
    'payAddress,amount,asset,label',
    `${alice.payAddress},0.1,USDT,first prize`,
    `${bob.payAddress},0.2,USDT,second prize`,
    `${carol.payAddress},5,BNB,bonus`,
  ].join('\n');
  const res = validateBatchCsv(csv);
  assert.equal(res.ok, true);
  assert.deepEqual(res.errors, []);
  assert.equal(res.summary.totalRows, 3);
  assert.equal(res.summary.validRows, 3);
  assert.equal(res.summary.uniqueRecipients, 3);
  // 0.1 + 0.2 must be exactly "0.3" (BigInt-scaled, never float money).
  assert.deepEqual(res.summary.totalsByAsset, { BNB: '5', USDT: '0.3' });
  assert.deepEqual(res.summary.grossTotalsByAsset, res.summary.totalsByAsset);
  assert.equal(res.rows[0].line, 2);
  assert.equal(res.rows[0].amount, '0.1');
  // Decoded public keys on the row match the real SDK decode.
  const decoded = decodePayAddress(alice.payAddress);
  assert.equal(res.rows[0].publicKeys.authorityPublicKey,
    Buffer.from(decoded.authorityPublicKey).toString('hex'));
  assert.equal(res.rows[0].publicKeys.nullifierKeyCommitment.length, 64);
});

test('csv: duplicate recipients grouped by decoded identity; exact dup flagged', () => {
  const csv = [
    'payAddress,amount,asset,label',
    `${alice.payAddress},10,USDT,winner`,
    `${bob.payAddress},5,USDT,runner-up`,
    `${alice.payAddress},10,USDT,winner again`, // exact duplicate entry
    `${alice.payAddress},3,USDT,extra`, // same recipient, different amount
  ].join('\n');
  const res = validateBatchCsv(csv);
  assert.equal(res.ok, false, 'duplicates fail the batch by default');
  assert.equal(res.summary.validRows, 2);
  assert.equal(res.summary.duplicateRows, 2);
  assert.equal(res.summary.uniqueRecipients, 2);
  assert.deepEqual(res.duplicates, [{ payAddress: alice.payAddress, lines: [2, 4, 5], count: 3 }]);
  assert.equal(res.rows[2].status, 'duplicate');
  assert.equal(res.rows[2].duplicateOf, 2);
  assert.equal(res.rows[2].exactDuplicateOf, 2);
  assert.equal(res.rows[3].duplicateOf, 2);
  assert.equal(res.rows[3].exactDuplicateOf, null);
  // Payable total counts alice once; gross exposes the double-pay risk.
  assert.deepEqual(res.summary.totalsByAsset, { USDT: '15' });
  assert.deepEqual(res.summary.grossTotalsByAsset, { USDT: '28' });
  assert.equal(validateBatchCsv(csv, { allowDuplicates: true }).ok, true);
});

test('csv: invalid addresses carry the real SDK reason; batch not ok', () => {
  const tampered = alice.payAddress.slice(0, -1)
    + (alice.payAddress.endsWith('1') ? '2' : '1'); // breaks CRC32
  const csv = [
    'payAddress,amount,asset',
    `${alice.payAddress},10,USDT`,
    'garbage,5,USDT',
    `${tampered},5,USDT`,
    ',5,USDT',
  ].join('\n');
  const res = validateBatchCsv(csv);
  assert.equal(res.ok, false);
  assert.equal(res.summary.validRows, 1);
  assert.equal(res.summary.invalidRows, 3);
  assert.match(res.rows[1].issues[0].message, /expected 135 bytes/);
  assert.equal(res.rows[2].status, 'invalid', 'CRC-tampered address rejected by SDK');
  assert.match(res.rows[3].issues[0].message, /payAddress is required/);
  assert.deepEqual(res.errors.map((e) => e.line), [3, 4, 5]);
  assert.deepEqual(res.summary.totalsByAsset, { USDT: '10' });
});

test('csv: amount validation (zero, negative, exponent, precision, junk)', () => {
  const rows = ['0', '-5', '1e3', '1.1234567890123456789', 'ten', '1,000', ''];
  const csv = ['payAddress,amount,asset',
    ...rows.map((a) => `${alice.payAddress},"${a}",USDT`)].join('\n');
  const res = validateBatchCsv(csv);
  assert.equal(res.summary.invalidRows, rows.length);
  for (const row of res.rows) {
    assert.ok(row.issues.some((i) => i.field === 'amount'), JSON.stringify(row));
  }
  // Address-only mode: amount optional, duplicates still detected.
  const noAmounts = validateBatchCsv(
    `payAddress\n${alice.payAddress}\n${bob.payAddress}\n${alice.payAddress}`,
    { requireAmount: false });
  assert.equal(noAmounts.summary.validRows, 2);
  assert.equal(noAmounts.summary.duplicateRows, 1);
  assert.deepEqual(noAmounts.summary.totalsByAsset, {});
});

test('csv: quoting, CRLF, BOM, aliases, headerless, unknown column', () => {
  const quoted = '\uFEFFrecipient,prize,symbol,memo\r\n'
    + `${alice.payAddress},10.500,USDT,"grand prize, ""winner"""\r\n`
    + `${bob.payAddress},2,USDT,plain\r\n`;
  const res = validateBatchCsv(quoted);
  assert.equal(res.ok, true);
  assert.equal(res.rows[0].label, 'grand prize, "winner"');
  assert.equal(res.rows[0].amount, '10.5', 'amount normalized');
  assert.equal(res.rows[0].line, 2);
  assert.equal(res.rows[1].line, 3);

  const headerless = validateBatchCsv(
    `${alice.payAddress},10,USDT,first\n${bob.payAddress},5,USDT,second`);
  assert.equal(headerless.ok, true);
  assert.equal(headerless.rows[0].line, 1);
  assert.deepEqual(headerless.summary.totalsByAsset, { USDT: '15' });

  const unknown = validateBatchCsv(
    `payAddress,amount,asset,favoriteColor\n${alice.payAddress},10,USDT,green`);
  assert.equal(unknown.ok, true);
  assert.match(unknown.warnings.join(' '), /unknown column "favoriteColor"/);
});

test('csv: defaultAsset, unspecified-asset warning, structural errors', () => {
  const noAsset = validateBatchCsv(`payAddress,amount\n${alice.payAddress},10`);
  assert.equal(noAsset.ok, true);
  assert.deepEqual(noAsset.summary.totalsByAsset, { unspecified: '10' });
  assert.match(noAsset.warnings.join(' '), /no asset/);

  const withDefault = validateBatchCsv(
    `payAddress,amount\n${alice.payAddress},10`, { defaultAsset: 'USDT' });
  assert.deepEqual(withDefault.summary.totalsByAsset, { USDT: '10' });
  assert.deepEqual(withDefault.warnings, []);

  assert.throws(() => validateBatchCsv(''), /empty/);
  assert.throws(() => validateBatchCsv('payAddress,amount'), /no data rows/);
  assert.throws(() => validateBatchCsv('amount,asset\n10,USDT'), /no payAddress column/);
  assert.throws(() => validateBatchCsv(
    `payAddress,amount\n${alice.payAddress},1\n${bob.payAddress},2`, { maxRows: 1 }),
  /maxRows/);
  assert.throws(() => parseCsv('"unterminated'), /unterminated quoted field/);
});

// --------------------------------------------------------- proof estimator

test('estimator: linear model, breakdown, range, honest label', () => {
  const est = estimateBatchProof(10);
  assert.match(est.label, /uncalibrated/);
  assert.match(est.label, /NOT a measured/);
  assert.equal(est.recipientCount, 10);
  assert.equal(est.createdResources, 10);
  assert.equal(est.totalResources, 11);
  const c = DEFAULT_PROOF_COEFFICIENTS;
  assert.equal(est.breakdownMs.base, c.baseProvingMs);
  assert.equal(est.breakdownMs.recipients, 10 * c.perRecipientMs);
  assert.equal(est.breakdownMs.resources, 11 * c.perResourceMs);
  assert.equal(est.sequentialProvingMs,
    c.baseProvingMs + 10 * c.perRecipientMs + 11 * c.perResourceMs);
  assert.equal(est.estimatedProvingMs, est.sequentialProvingMs, '1 worker = sequential');
  assert.ok(est.provingRangeSeconds.low < est.estimatedProvingSeconds);
  assert.ok(est.provingRangeSeconds.high > est.estimatedProvingSeconds);
  assert.ok(est.proofSizeBytes > c.baseProofBytes);
  assert.ok(est.peakMemoryMb > c.baseMemoryMb);
  assert.equal(est.chunking, null, 'no targetSeconds -> no chunking');

  // Monotonic in batch size; more workers never slower.
  assert.ok(estimateBatchProof(20).estimatedProvingMs > est.estimatedProvingMs);
  assert.ok(estimateBatchProof(20).proofSizeBytes > est.proofSizeBytes);
  const parallel = estimateBatchProof(10, { workers: 4 });
  assert.ok(parallel.estimatedProvingMs < est.estimatedProvingMs);
  assert.ok(parallel.estimatedProvingMs >= c.baseProvingMs, 'fixed setup does not parallelize');
});

test('estimator: accepts count, rows array, batch result, options object', () => {
  const batch = validateBatchCsv([
    'payAddress,amount,asset',
    `${alice.payAddress},10,USDT`,
    `${bob.payAddress},5,USDT`,
    `${alice.payAddress},10,USDT`, // duplicate: excluded from payable count
    'garbage,5,USDT', // invalid: excluded
  ].join('\n'));
  assert.equal(estimateBatchProof(batch).recipientCount, 2);
  assert.equal(estimateBatchProof(batch.rows).recipientCount, 2);
  assert.equal(estimateBatchProof({ recipientCount: 7 }).recipientCount, 7);
  assert.equal(estimateBatchProof([{}, {}, {}]).recipientCount, 3);
});

test('estimator: chunking against a time budget; coefficient overrides', () => {
  const est = estimateBatchProof(100, { targetSeconds: 30 });
  assert.equal(est.chunking.fitsInOneChunk, false);
  assert.ok(est.chunking.recipientsPerChunk >= 1);
  assert.ok(est.chunking.recipientsPerChunk < 100);
  assert.equal(est.chunking.chunkCount,
    Math.ceil(100 / est.chunking.recipientsPerChunk));
  // A chunk of the suggested size really fits the budget under the model.
  const chunk = estimateBatchProof(est.chunking.recipientsPerChunk);
  assert.ok(chunk.estimatedProvingSeconds <= 30, `${chunk.estimatedProvingSeconds}s <= 30s`);

  const roomy = estimateBatchProof(2, { targetSeconds: 600 });
  assert.equal(roomy.chunking.fitsInOneChunk, true);
  assert.equal(roomy.chunking.chunkCount, 1);

  const zeroed = estimateBatchProof(5, {
    coefficients: { baseProvingMs: 0, perRecipientMs: 0, perResourceMs: 0 },
  });
  assert.equal(zeroed.estimatedProvingMs, 0);
});

test('estimator: invalid inputs rejected', () => {
  for (const bad of [0, -1, 1.5, 'ten', null, {}]) {
    assert.throws(() => estimateBatchProof(bad), /recipientCount|pass a recipient count/);
  }
  assert.throws(() => estimateBatchProof(5, { workers: 0 }), /workers/);
  assert.throws(() => estimateBatchProof(5, { targetSeconds: 0 }), /targetSeconds/);
  assert.throws(() => estimateBatchProof(5, { coefficients: { perRecipientMs: -1 } }),
    /coefficients\.perRecipientMs/);
  assert.throws(() => estimateBatchProof(5, { coefficients: { lowFactor: 2 } }), /lowFactor/);
});
