/**
 * PrizeNest workbench core — local-only helpers for private prize payouts
 * on the VeilIntent / AnomaPay identity layer.
 *
 * Three pieces, all executing locally (no network, no backend, no funds):
 *
 *   1. Encrypted keyring backup
 *      createEncryptedBackup() wraps serializeKeyring() output (which
 *      contains PRIVATE KEYS) in PBKDF2-HMAC-SHA-256 + AES-256-GCM via
 *      WebCrypto. decryptEncryptedBackup() returns the serialized string;
 *      restoreEncryptedBackup() additionally deserializes it back into a
 *      keyring (requires initWasm() from anoma-identity.mjs first).
 *
 *   2. Batch CSV validation
 *      validateBatchCsv() parses a recipient CSV (payAddress, amount,
 *      asset, label) and validates every Pay Address with the REAL SDK
 *      functions isValidPayAddress / decodePayAddress imported directly
 *      from @anomaorg/anoma-app-sdk. Duplicate recipients are detected on
 *      the DECODED public keys, not just string equality, and exact
 *      duplicate entries (same recipient + amount + asset) are flagged
 *      separately. Address validation needs no WASM init (verified
 *      against SDK 2.0.1); it is pure base58 + CRC32 + length checking.
 *
 *   3. Proof estimator
 *      estimateBatchProof() is a transparent HEURISTIC for planning batch
 *      sizes (proving time / proof size / memory). It is NOT a measured
 *      Anoma benchmark and proves nothing: every coefficient is exposed
 *      and overridable so it can be calibrated against real
 *      TransferBuilder measurements once a backend config exists.
 *
 * Browser-compatible: WebCrypto (globalThis.crypto.subtle) + TextEncoder
 * only, no node:* imports. Requires a secure context in browsers.
 *
 * Private-key hygiene: a backup envelope is safe to store; the password
 * and the decrypted serialized keyring are not. Never log either.
 */
import {
  isValidPayAddress as sdkIsValidPayAddress,
  decodePayAddress as sdkDecodePayAddress,
} from '@anomaorg/anoma-app-sdk';
import {
  serializeKeyring,
  deserializeKeyring,
  getPayAddressFromKeyring,
} from './anoma-identity.mjs';

export const PRIZENEST_LABEL =
  'PrizeNest workbench core — local only; encrypted backup + CSV validation are real, proof estimate is an uncalibrated heuristic, nothing is submitted';

// ---------------------------------------------------------- encrypted backup

export const BACKUP_FORMAT = 'prizenest/encrypted-backup';
export const BACKUP_VERSION = 1;
/** OWASP-recommended PBKDF2-HMAC-SHA-256 iteration count. */
export const DEFAULT_PBKDF2_ITERATIONS = 600_000;
/** Floor enforced on creation AND decryption (weak/DoS parameter guard). */
export const MIN_PBKDF2_ITERATIONS = 100_000;
export const MAX_PBKDF2_ITERATIONS = 5_000_000;
const SALT_BYTES = 16;
const IV_BYTES = 12; // 96-bit nonce, the AES-GCM standard size
const MIN_PASSWORD_LENGTH = 8;

function subtle() {
  const s = globalThis.crypto?.subtle;
  if (!s) throw new Error('WebCrypto subtle is unavailable (Node >= 22 or a secure browser context required)');
  return s;
}
function randomBytes(n) {
  return globalThis.crypto.getRandomValues(new Uint8Array(n));
}
function bytesToBase64(bytes) {
  let bin = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    bin += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(bin);
}
const BASE64_RE = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
function base64ToBytes(str, field) {
  if (typeof str !== 'string' || str.length === 0 || !BASE64_RE.test(str)) {
    throw new Error(`invalid backup: ${field} must be non-empty base64`);
  }
  let bin;
  try { bin = atob(str); } catch { throw new Error(`invalid backup: ${field} is not valid base64`); }
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  // Reject non-canonical encodings (e.g. padded variants of the same bytes).
  if (bytesToBase64(out) !== str) throw new Error(`invalid backup: ${field} is not canonical base64`);
  return out;
}

function assertPassword(password) {
  if (typeof password !== 'string' || password.length < MIN_PASSWORD_LENGTH) {
    throw new Error(`password must be a string of at least ${MIN_PASSWORD_LENGTH} characters (a long passphrase is strongly recommended)`);
  }
  if (password.length > 1024) throw new Error('password must be at most 1024 characters');
  return password;
}
function assertIterations(iterations) {
  if (!Number.isInteger(iterations)
      || iterations < MIN_PBKDF2_ITERATIONS
      || iterations > MAX_PBKDF2_ITERATIONS) {
    throw new Error(`iterations must be an integer between ${MIN_PBKDF2_ITERATIONS} and ${MAX_PBKDF2_ITERATIONS}`);
  }
  return iterations;
}

/** Shape-check a serialized keyring without needing WASM init. */
function assertSerializedKeyring(serialized) {
  let obj;
  try { obj = JSON.parse(serialized); } catch {
    throw new Error('serialized keyring is not valid JSON');
  }
  const hex32 = /^0x[0-9a-fA-F]{64}$/;
  const hex33 = /^0x[0-9a-fA-F]{66}$/;
  const bad = !obj || typeof obj !== 'object' || Array.isArray(obj)
    || ['authorityKeyPair', 'discoveryKeyPair', 'encryptionKeyPair'].some((p) =>
      !obj[p] || !hex32.test(obj[p].privateKey || '') || !hex33.test(obj[p].publicKey || ''))
    || !obj.nullifierKeyPair
    || !hex32.test(obj.nullifierKeyPair.nk || '')
    || !hex32.test(obj.nullifierKeyPair.cnk || '')
    || !hex32.test(obj.storageKey || '');
  if (bad) throw new Error('serialized keyring has an unexpected shape (expected serializeKeyring() output)');
  return serialized;
}

/**
 * Additional authenticated data: binds the ciphertext to the envelope
 * header, so tampering with format/version/KDF/cipher parameters makes
 * AES-GCM decryption fail instead of silently changing the derivation.
 */
function backupAad({ format, version, kdf, cipher }) {
  return new TextEncoder().encode(JSON.stringify([
    format, version, kdf.name, kdf.hash, kdf.iterations, kdf.salt,
    cipher.name, cipher.iv,
  ]));
}

async function deriveBackupKey(password, salt, iterations) {
  const material = await subtle().importKey(
    'raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveKey'],
  );
  return subtle().deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', salt, iterations },
    material,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

/**
 * Encrypt a keyring (object) or its serializeKeyring() string under a
 * password. Returns a JSON-serializable envelope safe to store anywhere
 * the password is not.
 *
 * Options:
 *   iterations        PBKDF2 iterations (default 600_000, floor 100_000)
 *   includePayAddress also store the (public) Pay Address in cleartext
 *                     metadata so a backup can be identified without
 *                     decrypting — off by default, it links the backup
 *                     file to that identity
 *   now               ms timestamp for createdAt (tests)
 *   salt / iv         Uint8Array overrides — TESTS ONLY; reusing a
 *                     salt+IV pair under the same password breaks AES-GCM
 */
export async function createEncryptedBackup(keyringOrSerialized, password, options = {}) {
  assertPassword(password);
  const iterations = assertIterations(options.iterations ?? DEFAULT_PBKDF2_ITERATIONS);
  const isSerialized = typeof keyringOrSerialized === 'string';
  const serialized = isSerialized
    ? assertSerializedKeyring(keyringOrSerialized)
    : serializeKeyring(keyringOrSerialized);

  const salt = options.salt ?? randomBytes(SALT_BYTES);
  const iv = options.iv ?? randomBytes(IV_BYTES);
  if (!(salt instanceof Uint8Array) || salt.length < SALT_BYTES || salt.length > 32) {
    throw new Error(`salt must be a Uint8Array of ${SALT_BYTES}..32 bytes`);
  }
  if (!(iv instanceof Uint8Array) || iv.length !== IV_BYTES) {
    throw new Error(`iv must be a ${IV_BYTES}-byte Uint8Array`);
  }
  const now = options.now ?? Date.now();
  if (!Number.isFinite(now)) throw new Error('now must be a finite timestamp');

  const envelope = {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    createdAt: new Date(now).toISOString(),
    kdf: {
      name: 'PBKDF2', hash: 'SHA-256', iterations,
      salt: bytesToBase64(salt),
    },
    cipher: { name: 'AES-GCM', iv: bytesToBase64(iv) },
    ciphertext: null, // filled below; AAD covers header fields only
  };
  if (options.includePayAddress) {
    if (isSerialized) {
      throw new Error('includePayAddress needs the keyring object (a serialized string alone does not carry its Pay Address here)');
    }
    envelope.payAddress = getPayAddressFromKeyring(keyringOrSerialized);
  }

  const key = await deriveBackupKey(password, salt, iterations);
  const ciphertext = await subtle().encrypt(
    { name: 'AES-GCM', iv, additionalData: backupAad(envelope) },
    key,
    new TextEncoder().encode(serialized),
  );
  envelope.ciphertext = bytesToBase64(new Uint8Array(ciphertext));
  return envelope;
}

function parseBackupEnvelope(backup) {
  let env = backup;
  if (typeof backup === 'string') {
    try { env = JSON.parse(backup); } catch { throw new Error('invalid backup: not valid JSON'); }
  }
  const fail = (why) => { throw new Error(`invalid backup: ${why}`); };
  if (!env || typeof env !== 'object' || Array.isArray(env)) fail('expected an envelope object');
  if (env.format !== BACKUP_FORMAT) fail(`format must be "${BACKUP_FORMAT}"`);
  if (env.version !== BACKUP_VERSION) fail(`unsupported version ${JSON.stringify(env.version)}`);
  if (!env.kdf || env.kdf.name !== 'PBKDF2' || env.kdf.hash !== 'SHA-256') {
    fail('kdf must be PBKDF2 with SHA-256');
  }
  // Bounds-checked BEFORE deriving, so a hostile envelope cannot force a
  // multi-billion-iteration derivation (DoS) or a weakened one.
  assertIterations(env.kdf.iterations);
  if (!env.cipher || env.cipher.name !== 'AES-GCM') fail('cipher must be AES-GCM');
  const salt = base64ToBytes(env.kdf.salt, 'kdf.salt');
  if (salt.length < SALT_BYTES || salt.length > 32) fail(`kdf.salt must decode to ${SALT_BYTES}..32 bytes`);
  const iv = base64ToBytes(env.cipher.iv, 'cipher.iv');
  if (iv.length !== IV_BYTES) fail(`cipher.iv must decode to ${IV_BYTES} bytes`);
  const ciphertext = base64ToBytes(env.ciphertext, 'ciphertext');
  if (ciphertext.length <= 16) fail('ciphertext too short (missing AES-GCM tag/payload)');
  if (env.payAddress !== undefined && !sdkIsValidPayAddress(env.payAddress)) {
    fail('payAddress metadata is not a valid Pay Address');
  }
  return { env, salt, iv, ciphertext };
}

/**
 * Decrypt a backup envelope (object or JSON string) back to the exact
 * serializeKeyring() string. Wrong password and tampered envelope are
 * deliberately indistinguishable (single generic error).
 */
export async function decryptEncryptedBackup(backup, password) {
  assertPassword(password);
  const { env, salt, iv, ciphertext } = parseBackupEnvelope(backup);
  const key = await deriveBackupKey(password, salt, env.kdf.iterations);
  let plaintext;
  try {
    plaintext = await subtle().decrypt(
      { name: 'AES-GCM', iv, additionalData: backupAad(env) },
      key,
      ciphertext,
    );
  } catch {
    throw new Error('decryption failed: wrong password or corrupted/tampered backup');
  }
  const serialized = new TextDecoder().decode(plaintext);
  try {
    return assertSerializedKeyring(serialized);
  } catch {
    throw new Error('decryption failed: payload is not a serialized keyring');
  }
}

/**
 * Decrypt AND deserialize into a live keyring. Requires initWasm() from
 * anoma-identity.mjs to have been awaited (deserializeKeyring enforces it).
 */
export async function restoreEncryptedBackup(backup, password) {
  return deserializeKeyring(await decryptEncryptedBackup(backup, password));
}

export const exportEncryptedBackup = createEncryptedBackup;
export const importEncryptedBackup = restoreEncryptedBackup;

// ------------------------------------------------------------- batch CSV

const COLUMN_ALIASES = {
  payAddress: ['payaddress', 'payaddr', 'address', 'recipient', 'recipientaddress', 'to'],
  amount: ['amount', 'prize', 'prizeamount', 'value', 'quantity'],
  asset: ['asset', 'token', 'symbol', 'currency'],
  label: ['label', 'name', 'memo', 'note', 'description'],
};
const ALIAS_TO_FIELD = new Map(
  Object.entries(COLUMN_ALIASES).flatMap(([field, aliases]) =>
    aliases.map((a) => [a, field])),
);
const normalizeHeader = (h) => h.toLowerCase().replace(/[\s_-]+/g, '');

/**
 * Minimal RFC 4180 CSV parser: quoted fields, "" escapes, commas and
 * newlines inside quotes, CRLF, BOM. Returns records with the 1-based
 * physical line each record STARTS on (for error reporting).
 */
export function parseCsv(text) {
  if (typeof text !== 'string') throw new Error('CSV input must be a string');
  const src = text.replace(/^\uFEFF/, '');
  const records = [];
  let field = '';
  let record = [];
  let inQuotes = false;
  let line = 1;
  let recordLine = 1;
  let fieldQuoted = false;

  const endField = () => { record.push(field); field = ''; fieldQuoted = false; };
  const endRecord = () => {
    endField();
    // Skip blank lines (a lone empty field) but keep line accounting.
    if (!(record.length === 1 && record[0].trim() === '')) {
      records.push({ line: recordLine, cells: record });
    }
    record = [];
  };

  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (inQuotes) {
      if (ch === '"') {
        if (src[i + 1] === '"') { field += '"'; i++; }
        else inQuotes = false;
      } else {
        if (ch === '\n') line++;
        field += ch;
      }
      continue;
    }
    if (ch === '"' && field === '' && !fieldQuoted) {
      inQuotes = true; fieldQuoted = true;
    } else if (ch === ',') {
      endField();
    } else if (ch === '\r') {
      if (src[i + 1] === '\n') i++;
      endRecord(); line++; recordLine = line;
    } else if (ch === '\n') {
      endRecord(); line++; recordLine = line;
    } else {
      field += ch;
    }
  }
  if (inQuotes) throw new Error(`CSV parse error: unterminated quoted field starting near line ${recordLine}`);
  if (field !== '' || record.length > 0) endRecord();
  return records;
}

const AMOUNT_RE = /^(?:0|[1-9]\d*)(?:\.\d+)?$/;
/** Parse a positive decimal amount string; returns normalized form + scaled BigInt. */
function parseAmount(raw, maxDecimals) {
  if (typeof raw !== 'string' || raw.length > 64 || !AMOUNT_RE.test(raw)) return null;
  const [intPart, fracPart = ''] = raw.split('.');
  if (fracPart.length > maxDecimals) return null;
  const scaled = BigInt(intPart) * 10n ** BigInt(maxDecimals)
    + BigInt(fracPart.padEnd(maxDecimals, '0') || '0');
  if (scaled <= 0n) return null;
  const frac = fracPart.replace(/0+$/, '');
  return { normalized: frac ? `${intPart}.${frac}` : intPart, scaled };
}
function formatScaled(scaled, maxDecimals) {
  const base = 10n ** BigInt(maxDecimals);
  const intPart = (scaled / base).toString();
  const frac = (scaled % base).toString().padStart(maxDecimals, '0').replace(/0+$/, '');
  return frac ? `${intPart}.${frac}` : intPart;
}

function bytesToHex(bytes) {
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Validate a prize-batch CSV. Expected columns (header aliases accepted,
 * see COLUMN_ALIASES): payAddress, amount, asset, label. Headerless input
 * is accepted in that column order; a header row is auto-detected.
 *
 * Every address is checked with the real SDK isValidPayAddress and, when
 * valid, decodePayAddress; duplicates are grouped by the decoded public
 * keys, so the same identity cannot slip in twice under any encoding.
 *
 * Row-level problems are collected, never thrown. Structural problems
 * (empty input, no payAddress column, too many rows, broken quoting)
 * throw. `ok` is true only with zero invalid rows and — unless
 * allowDuplicates — zero duplicate recipients.
 *
 * Options: requireAmount (default true), defaultAsset, maxRows
 * (default 10_000), maxDecimals (default 18), allowDuplicates (false),
 * hasHeader ('auto' | 'always' | 'never', default 'auto').
 *
 * Totals: totalsByAsset sums payable rows only (valid, first occurrence
 * per recipient); grossTotalsByAsset also counts duplicate rows, so the
 * double-pay exposure is visible instead of hidden.
 */
export function validateBatchCsv(csvText, options = {}) {
  const {
    requireAmount = true,
    defaultAsset = null,
    maxRows = 10_000,
    maxDecimals = 18,
    allowDuplicates = false,
    hasHeader = 'auto',
  } = options;
  if (!Number.isInteger(maxRows) || maxRows <= 0) throw new Error('maxRows must be a positive integer');
  if (!Number.isInteger(maxDecimals) || maxDecimals < 0 || maxDecimals > 36) {
    throw new Error('maxDecimals must be an integer between 0 and 36');
  }
  if (!['auto', 'always', 'never'].includes(hasHeader)) {
    throw new Error('hasHeader must be "auto", "always", or "never"');
  }

  const records = parseCsv(csvText);
  if (records.length === 0) throw new Error('CSV is empty: no header or data rows');

  const warnings = [];
  let columns = ['payAddress', 'amount', 'asset', 'label'];
  let dataRecords = records;
  const firstCells = records[0].cells.map((c) => normalizeHeader(c.trim()));
  const looksLikeHeader = firstCells.some((c) => ALIAS_TO_FIELD.has(c));
  if (hasHeader === 'always' || (hasHeader === 'auto' && looksLikeHeader)) {
    columns = records[0].cells.map((c) => ALIAS_TO_FIELD.get(normalizeHeader(c.trim())) ?? null);
    records[0].cells.forEach((c, i) => {
      if (columns[i] === null && c.trim() !== '') warnings.push(`unknown column "${c.trim()}" ignored`);
    });
    const seenFields = new Set();
    for (const f of columns) {
      if (f && seenFields.has(f)) throw new Error(`CSV header maps two columns to "${f}"`);
      if (f) seenFields.add(f);
    }
    if (!columns.includes('payAddress')) {
      throw new Error('CSV header has no payAddress column (aliases: payAddress, address, recipient, to)');
    }
    dataRecords = records.slice(1);
  }
  if (dataRecords.length === 0) throw new Error('CSV has a header but no data rows');
  if (dataRecords.length > maxRows) {
    throw new Error(`CSV has ${dataRecords.length} data rows, over the maxRows limit of ${maxRows}`);
  }

  const rows = [];
  const errors = [];
  const firstByRecipient = new Map(); // decoded-key hex -> first row
  const firstByEntry = new Map(); // recipient|amount|asset -> first row
  const duplicateGroups = new Map(); // recipient hex -> group
  const payableTotals = new Map();
  const grossTotals = new Map();
  const addTotal = (map, asset, scaled) => {
    const key = asset ?? 'unspecified';
    map.set(key, (map.get(key) ?? 0n) + scaled);
  };

  for (const { line, cells } of dataRecords) {
    const raw = {};
    columns.forEach((fieldName, i) => {
      if (fieldName) raw[fieldName] = (cells[i] ?? '').trim();
    });
    const row = {
      line,
      payAddress: raw.payAddress || null,
      amount: null,
      asset: raw.asset || defaultAsset || null,
      label: raw.label || null,
      status: 'valid', // 'valid' | 'invalid' | 'duplicate'
      issues: [],
      duplicateOf: null,
      exactDuplicateOf: null,
      publicKeys: null,
    };
    const issue = (fieldName, message) => {
      row.issues.push({ field: fieldName, message });
      errors.push({ line, field: fieldName, message });
    };

    // --- Pay Address: real SDK validation + decode
    let recipientKey = null;
    if (!row.payAddress) {
      issue('payAddress', 'payAddress is required');
    } else if (!sdkIsValidPayAddress(row.payAddress)) {
      // Let the SDK state its specific reason (length / base58 / CRC32).
      let reason = 'invalid Pay Address';
      try { sdkDecodePayAddress(row.payAddress); } catch (e) { reason = e.message; }
      issue('payAddress', reason);
    } else {
      const decoded = sdkDecodePayAddress(row.payAddress);
      row.publicKeys = {
        authorityPublicKey: bytesToHex(decoded.authorityPublicKey),
        discoveryPublicKey: bytesToHex(decoded.discoveryPublicKey),
        encryptionPublicKey: bytesToHex(decoded.encryptionPublicKey),
        nullifierKeyCommitment: bytesToHex(decoded.nullifierKeyCommitment),
      };
      recipientKey = Object.values(row.publicKeys).join(':');
    }

    // --- amount (decimal string, BigInt-scaled; never float money)
    let scaledAmount = null;
    if (!raw.amount) {
      if (requireAmount) issue('amount', 'amount is required');
    } else {
      const parsed = parseAmount(raw.amount, maxDecimals);
      if (!parsed) {
        issue('amount', `amount "${raw.amount}" must be a positive decimal with at most ${maxDecimals} decimal places`);
      } else {
        row.amount = parsed.normalized;
        scaledAmount = parsed.scaled;
      }
    }
    if (row.asset !== null && !/^[A-Za-z0-9._-]{1,32}$/.test(row.asset)) {
      issue('asset', `asset "${row.asset}" must be 1..32 chars of [A-Za-z0-9._-]`);
    }
    if (cells.length > columns.length && cells.slice(columns.length).some((c) => c.trim() !== '')) {
      issue('row', `row has ${cells.length} cells but only ${columns.length} columns are defined`);
    }

    if (row.issues.length > 0) {
      row.status = 'invalid';
      rows.push(row);
      continue;
    }

    // --- duplicates, keyed on decoded identity
    const first = firstByRecipient.get(recipientKey);
    if (first) {
      row.status = 'duplicate';
      row.duplicateOf = first.line;
      const entryKey = `${recipientKey}|${row.amount ?? ''}|${row.asset ?? ''}`;
      const firstEntry = firstByEntry.get(entryKey);
      if (firstEntry) row.exactDuplicateOf = firstEntry.line;
      let group = duplicateGroups.get(recipientKey);
      if (!group) {
        group = { payAddress: first.payAddress, lines: [first.line], count: 1 };
        duplicateGroups.set(recipientKey, group);
      }
      group.lines.push(line);
      group.count = group.lines.length;
    } else {
      firstByRecipient.set(recipientKey, row);
      firstByEntry.set(`${recipientKey}|${row.amount ?? ''}|${row.asset ?? ''}`, row);
      if (scaledAmount !== null) addTotal(payableTotals, row.asset, scaledAmount);
    }
    if (scaledAmount !== null) addTotal(grossTotals, row.asset, scaledAmount);
    rows.push(row);
  }

  const invalidRows = rows.filter((r) => r.status === 'invalid').length;
  const duplicateRows = rows.filter((r) => r.status === 'duplicate').length;
  const validRows = rows.length - invalidRows - duplicateRows;
  if (rows.some((r) => r.status !== 'invalid' && r.asset === null)) {
    warnings.push('some rows have no asset (no asset column/value and no defaultAsset); totals group them under "unspecified"');
  }
  const totals = (map) => Object.fromEntries(
    [...map.entries()].sort(([a], [b]) => a.localeCompare(b))
      .map(([asset, scaled]) => [asset, formatScaled(scaled, maxDecimals)]),
  );

  return {
    ok: invalidRows === 0 && (allowDuplicates || duplicateRows === 0),
    rows,
    errors,
    warnings,
    duplicates: [...duplicateGroups.values()],
    summary: {
      totalRows: rows.length,
      validRows,
      invalidRows,
      duplicateRows,
      uniqueRecipients: firstByRecipient.size,
      totalsByAsset: totals(payableTotals),
      grossTotalsByAsset: totals(grossTotals),
    },
    label: 'validated locally with real SDK isValidPayAddress/decodePayAddress; no payout submitted',
  };
}

// ---------------------------------------------------------- proof estimator

/**
 * Planning coefficients — UNCALIBRATED defaults, deliberately exposed.
 * They are not Anoma measurements; replace them via options.coefficients
 * once real TransferBuilder proving times are measured on target hardware.
 */
export const DEFAULT_PROOF_COEFFICIENTS = Object.freeze({
  baseProvingMs: 2_500, // fixed setup per batch proof
  perRecipientMs: 1_800, // marginal proving per recipient action
  perResourceMs: 900, // marginal proving per consumed/created resource
  baseProofBytes: 32_768,
  perRecipientProofBytes: 8_192,
  perResourceProofBytes: 1_024,
  baseMemoryMb: 256,
  perRecipientMemoryMb: 24,
  baseVerifyMs: 50,
  perRecipientVerifyMs: 25,
  lowFactor: 0.6, // uncertainty band around the point estimate
  highFactor: 1.8,
});

function assertNonNegativeFinite(v, name) {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) {
    throw new Error(`${name} must be a finite number >= 0`);
  }
  return v;
}
function assertPositiveInt(v, name, max = 1_000_000) {
  if (!Number.isInteger(v) || v <= 0 || v > max) {
    throw new Error(`${name} must be an integer between 1 and ${max}`);
  }
  return v;
}

/** Accept a count, a rows array, a validateBatchCsv() result, or an options object. */
function recipientCountFrom(input) {
  if (typeof input === 'number') return input;
  if (Array.isArray(input)) {
    // A rows array from validateBatchCsv(): count payable rows only.
    // Plain arrays (no status field) count in full.
    return input.filter((r) => !r || typeof r !== 'object'
      || r.status === 'valid' || r.status === undefined).length;
  }
  if (input && typeof input === 'object') {
    if (input.recipientCount !== undefined) return input.recipientCount;
    if (input.summary?.validRows !== undefined) return input.summary.validRows;
    if (Array.isArray(input.rows)) {
      return input.rows.filter((r) => r.status === 'valid' || r.status === undefined).length;
    }
  }
  throw new Error('estimateBatchProof: pass a recipient count, a rows array, a validateBatchCsv() result, or { recipientCount }');
}

/**
 * Estimate proving time / proof size / memory for a batch payout proof.
 *
 * Model (linear, coefficients overridable): one action per recipient,
 * `resourcesPerRecipient` created resources each (default 1) plus
 * `consumedResources` funding resources (default 1). Variable proving
 * work parallelizes across `workers` (default 1); fixed setup does not.
 * Returns a point estimate with a low/high uncertainty band, a breakdown,
 * and — given `targetSeconds` — a suggested chunk size so each chunk's
 * estimated proving time fits the budget.
 */
export function estimateBatchProof(input, options = {}) {
  const recipientCount = assertPositiveInt(recipientCountFrom(input), 'recipientCount');
  const resourcesPerRecipient = assertPositiveInt(
    options.resourcesPerRecipient ?? input?.resourcesPerRecipient ?? 1, 'resourcesPerRecipient', 100);
  const consumedResources = assertPositiveInt(
    options.consumedResources ?? input?.consumedResources ?? 1, 'consumedResources', 10_000);
  const workers = assertPositiveInt(options.workers ?? input?.workers ?? 1, 'workers', 256);
  const c = { ...DEFAULT_PROOF_COEFFICIENTS, ...(options.coefficients ?? {}) };
  for (const [k, v] of Object.entries(c)) assertNonNegativeFinite(v, `coefficients.${k}`);
  if (c.lowFactor > 1 || c.highFactor < 1) {
    throw new Error('coefficients.lowFactor must be <= 1 and highFactor >= 1');
  }

  const createdResources = recipientCount * resourcesPerRecipient;
  const totalResources = createdResources + consumedResources;
  const variableMs = recipientCount * c.perRecipientMs + totalResources * c.perResourceMs;
  const sequentialMs = c.baseProvingMs + variableMs;
  const wallMs = c.baseProvingMs + Math.ceil(variableMs / workers);
  const proofSizeBytes = Math.round(
    c.baseProofBytes + recipientCount * c.perRecipientProofBytes
    + totalResources * c.perResourceProofBytes);
  const peakMemoryMb = Math.round(c.baseMemoryMb + recipientCount * c.perRecipientMemoryMb);
  const verifyMs = c.baseVerifyMs + recipientCount * c.perRecipientVerifyMs;

  let chunking = null;
  if (options.targetSeconds !== undefined) {
    assertNonNegativeFinite(options.targetSeconds, 'targetSeconds');
    if (options.targetSeconds <= 0) throw new Error('targetSeconds must be > 0');
    const budgetMs = options.targetSeconds * 1000;
    // Marginal wall-clock cost of one more recipient at this worker count.
    const marginalMs = (c.perRecipientMs + resourcesPerRecipient * c.perResourceMs) / workers;
    const fixedMs = c.baseProvingMs + (consumedResources * c.perResourceMs) / workers;
    const perChunk = marginalMs > 0
      ? Math.max(1, Math.floor((budgetMs - fixedMs) / marginalMs))
      : recipientCount;
    chunking = {
      targetSeconds: options.targetSeconds,
      recipientsPerChunk: Math.min(perChunk, recipientCount),
      chunkCount: Math.ceil(recipientCount / Math.min(perChunk, recipientCount)),
      fitsInOneChunk: wallMs <= budgetMs,
    };
  }

  const round1 = (n) => Math.round(n * 10) / 10;
  return {
    label: 'heuristic planning estimate — uncalibrated coefficients, NOT a measured Anoma proof benchmark; no proof generated',
    recipientCount,
    resourcesPerRecipient,
    consumedResources,
    createdResources,
    totalResources,
    workers,
    estimatedProvingMs: Math.round(wallMs),
    estimatedProvingSeconds: round1(wallMs / 1000),
    provingRangeSeconds: {
      low: round1((wallMs * c.lowFactor) / 1000),
      high: round1((wallMs * c.highFactor) / 1000),
    },
    sequentialProvingMs: Math.round(sequentialMs),
    estimatedVerifyMs: Math.round(verifyMs),
    proofSizeBytes,
    proofSizeKiB: round1(proofSizeBytes / 1024),
    peakMemoryMb,
    breakdownMs: {
      base: c.baseProvingMs,
      recipients: recipientCount * c.perRecipientMs,
      resources: totalResources * c.perResourceMs,
    },
    chunking,
    coefficients: c,
    assumptions: [
      'one action per recipient',
      `${resourcesPerRecipient} created resource(s) per recipient + ${consumedResources} consumed funding resource(s)`,
      `variable proving work parallelizes across ${workers} worker(s); fixed setup does not`,
      'coefficients are uncalibrated planning defaults until measured against real TransferBuilder proving',
    ],
  };
}
