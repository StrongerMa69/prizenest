/**
 * PrizeNest browser entry — REAL @anomaorg/anoma-app-sdk WASM, local only.
 * Loads arm-bindings WASM via SDK initSdk (our initWasm alias), creates a
 * throwaway in-memory identity to prove Pay Address encode/validate/decode
 * works in the browser, and wires CSV batch validation to the real SDK.
 * Nothing is stored (no localStorage), sent, signed, or settled.
 * Backend submission awaits Heliax credentials — no fake tx hashes.
 */
import {
  initWasm, createIdentity, isValidPayAddress, decodePayAddress,
} from './anoma-identity.mjs';
import { validateBatchCsv, estimateBatchProof } from './workbench.mjs';

const $ = (id) => document.getElementById(id);

async function boot() {
  const status = $('wasmStatus');
  try {
    await initWasm();
    const id = createIdentity();
    const ok = isValidPayAddress(id.payAddress);
    const decoded = decodePayAddress(id.payAddress);
    status.innerHTML =
      `<span class="ok">Real WASM loaded</span> — @anomaorg/anoma-app-sdk@2.0.1 ` +
      `initSdk() OK. Throwaway in-memory Pay Address generated and ` +
      `${ok ? 'validated' : 'FAILED validation'} locally ` +
      `(decoded keys: ${Object.keys(decoded).join(', ')}). ` +
      `Keyring is never stored or sent; reload discards it.`;
    $('wasmPayAddress').textContent = id.payAddress;
    $('wasmPanel').hidden = false;
  } catch (err) {
    status.innerHTML = `<span class="bad">WASM failed to load:</span> ${err.message}`;
  }
}

function validateCsv() {
  const out = $('csvOut');
  try {
    const result = validateBatchCsv($('csvInput').value);
    const est = result.summary.validRows > 0
      ? estimateBatchProof(result)
      : 'skipped: no valid recipients';
    out.textContent = JSON.stringify({ ...result, proofEstimate: est }, null, 2);
  } catch (err) {
    out.textContent = `Validation error: ${err.message}`;
  }
}

document.addEventListener('DOMContentLoaded', () => {
  $('csvValidateBtn')?.addEventListener('click', validateCsv);
  boot();
});
