/**
 * Serialis — Build Web Snapshot & Bundle Static Evidence for the Zero-Build Frontend
 *
 * Generates `web/data/snapshot.json` (so the site renders real on-chain data instantly,
 * even before live RPC calls complete or from networks where RPC is unreachable) and
 * copies evidence / methodology JSON files into `web/evidence/` & `web/methodology/`
 * for in-browser WebCrypto SHA-256 verification.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const WEB = path.join(ROOT, 'web');

const sha256Hex = b => crypto.createHash('sha256').update(b).digest('hex');

async function main() {
  const manifest = JSON.parse(await fs.readFile(path.join(ROOT, 'deployments', 'testnet.json'), 'utf8'));

  await fs.mkdir(path.join(WEB, 'data'), { recursive: true });
  await fs.mkdir(path.join(WEB, 'evidence'), { recursive: true });
  await fs.mkdir(path.join(WEB, 'methodology'), { recursive: true });

  const evidenceBundles = {};
  for (const r of manifest.retirements) {
    const fileName = path.basename(r.evidence_file);
    const bytes = await fs.readFile(path.join(ROOT, r.evidence_file));
    await fs.writeFile(path.join(WEB, 'evidence', fileName), bytes);
    evidenceBundles[r.evidence_file] = {
      bundled_path: `./evidence/${fileName}`,
      sha256: sha256Hex(bytes),
    };
  }

  const methodologyBundles = {};
  for (const rel of ['examples/mangrove-plot-a-methodology.json', 'examples/plastic-ocean-methodology.json']) {
    const bytes = await fs.readFile(path.join(ROOT, rel));
    const fileName = path.basename(rel);
    await fs.writeFile(path.join(WEB, 'methodology', fileName), bytes);
    methodologyBundles[rel] = { bundled_path: `./methodology/${fileName}`, sha256: sha256Hex(bytes) };
  }

  // Curated quick-query serials per project with expected status from live reads
  const quickChips = {
    3: [
      { label: '10079 (retired end-1)', serial: 10079 },
      { label: '10080 (circulating boundary)', serial: 10080 },
      { label: '25280 (retired #2)', serial: 25280 },
      { label: '1005 (circulating)', serial: 1005 },
      { label: '10150 (unissued boundary)', serial: 10150 },
      { label: '42010 (unissued leaf 3)', serial: 42010 },
    ],
    4: [
      { label: '10 (retired P4#1)', serial: 10 },
      { label: '120 (circulating)', serial: 120 },
      { label: '350 (circulating)', serial: 350 },
      { label: '420 (retired P4#2)', serial: 420 },
      { label: '510 (unissued)', serial: 510 },
    ],
    5: [
      { label: '50001 (circulating)', serial: 50001 },
      { label: '51000 (circulating)', serial: 51000 },
      { label: '52000 (unissued)', serial: 52000 },
    ],
  };

  const snapshot = {
    generated_at_utc: new Date().toISOString(),
    network: manifest.network,
    network_passphrase: manifest.network_passphrase,
    rpc_url_public: manifest.rpc_url_public,
    contract_id: manifest.contract_id,
    contract_explorer: manifest.contract_explorer,
    contract_lab: manifest.contract_lab,
    wasm_sha256: manifest.wasm_sha256,
    wasm_size_bytes: manifest.wasm_size_bytes,
    wasm_upload_tx_hash: manifest.wasm_upload_tx_hash,
    contract_deploy_tx_hash: manifest.contract_deploy_tx_hash,
    featured_project_ids: manifest.featured_project_ids,
    accounts: manifest.accounts,
    projects: manifest.projects,
    retirements: manifest.retirements.map(r => ({
      ...r,
      evidence_web_path: evidenceBundles[r.evidence_file]?.bundled_path || null,
      evidence_sha256_local: evidenceBundles[r.evidence_file]?.sha256 || null,
    })),
    transactions: manifest.transactions,
    on_ledger_failed_attacks: manifest.on_ledger_failed_attacks,
    negative_tests: manifest.negative_tests,
    sample_serial_statuses: manifest.sample_serial_statuses,
    merkle_verification_samples: manifest.merkle_verification_samples,
    known_sha256_leaf_vector: manifest.known_sha256_leaf_vector,
    quick_chips: quickChips,
    methodology_bundles: methodologyBundles,
  };

  await fs.writeFile(path.join(WEB, 'data', 'snapshot.json'), JSON.stringify(snapshot, null, 2) + '\n', 'utf8');
  console.log('Built web/data/snapshot.json and copied', Object.keys(evidenceBundles).length, 'evidence files +', Object.keys(methodologyBundles).length, 'methodology files.');
}

main().catch(e => { console.error(e); process.exit(1); });
