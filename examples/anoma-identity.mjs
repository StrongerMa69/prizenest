/**
 * Real local AnomaPay identity demo: node examples/anoma-identity.mjs
 * Creates an EPHEMERAL keyring via the SDK's Rust/WASM bindings and prints
 * only shareable data (Pay Address + public-key fingerprints + backend-env
 * status). Private keys / serialized keyring are never printed.
 * No network, no backend, no funds.
 */
import {
  initWasm, createIdentity, isValidPayAddress, decodePayAddress,
  encodePayAddress, readAnomaBackendEnv,
} from '../src/anoma-identity.mjs';

await initWasm();
const { publicKeys, payAddress, label } = createIdentity(); // random, ephemeral
console.log('label:', label);
console.log('payAddress:', payAddress);
console.log('isValidPayAddress:', isValidPayAddress(payAddress));
console.log('decode->encode roundtrip:', encodePayAddress(decodePayAddress(payAddress)) === payAddress);
for (const [name, bytes] of Object.entries(publicKeys)) {
  console.log(`${name}: ${bytes.length} bytes, starts ${Buffer.from(bytes).toString('hex').slice(0, 12)}…`);
}
const backend = readAnomaBackendEnv();
console.log('\nbackend env:', backend.label, '| live:', backend.live);
console.log('bsc forwarder:', backend.bsc?.forwarderAddress ?? '(not configured — backend-supplied via env, never hardcoded)');
for (const b of backend.blockers) console.log(' blocker:', b);
