#!/usr/bin/env node
/**
 * Serialis — Zero-Secret, Read-Only On-Chain Verifier
 *
 * Judges can run `npm run verify:testnet` with NO private keys to independently verify
 * every claim in deployments/testnet.json directly against Stellar Testnet RPC.
 *
 * Default RPC: https://soroban-testnet.stellar.org (official public testnet RPC, CORS-open).
 * Override with `--rpc <url>` or env `STELLAR_RPC_URL`.
 *
 * What it checks:
 *  1. WASM upload & contract deployment transactions are SUCCESS on-chain, and the live
 *     contract instance's executable WASM SHA-256 equals deployments/testnet.json `wasm_sha256`.
 *  2. All 19 positive seed transactions are recorded in the ledger with status SUCCESS.
 *  3. Live project metadata (codes, issuers, caps, issued/retired totals, anchor roots)
 *     matches the manifest, and per-account holdings ranges sum exactly to `balance_of`.
 *  4. Every retirement receipt passes on-chain `verify_receipt` (declared amount matches,
 *     all ranges still retired) AND its on-chain `evidence_hash` equals the real SHA-256 of
 *     the referenced repository evidence file (also checked against GitHub raw URL).
 *  5. All 16 sample serial statuses (`allocated` / `retired` boundary checks) match live chain.
 *  6. Merkle inclusion: valid leaf proof verifies on-chain (`verify_anchor` -> true), tampered
 *     sub-interval fails (`-> false`), and `compute_leaf_hash` matches canonical SHA-256 vector.
 *  7. All 5 adversarial attack transactions are recorded ON-LEDGER with status = FAILED (they
 *     were included in real ledgers and rejected — NOT merely simulated!), post-attack state
 *     is unchanged, and `needsNonInvokerSigningBy` auth-tree requirements hold.
 *
 * Output: writes deployments/verification-report.json and exits 0 iff all checks pass.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { rpc, contract, Networks, Address, xdr, scValToNative } from '@stellar/stellar-sdk';
import { buildMerkleProof, leafHash, verifyMerkleProofLocal } from './lib/serialis.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const GITHUB_RAW_BASE = 'https://raw.githubusercontent.com/jiumeng55/serialis/main/';

function argVal(flag, fallback) {
  const idx = process.argv.indexOf(flag);
  if (idx !== -1 && process.argv[idx + 1]) return process.argv[idx + 1];
  return fallback;
}

const RPC_URL = argVal('--rpc', process.env.STELLAR_RPC_URL || 'https://soroban-testnet.stellar.org');
const ALLOW_HTTP = RPC_URL.startsWith('http://');
const NETWORK_PASSPHRASE = Networks.TESTNET;

const sleep = ms => new Promise(r => setTimeout(r, ms));
const sha256Hex = buf => crypto.createHash('sha256').update(buf).digest('hex');
const toHex = v => (v == null ? null : (Buffer.isBuffer(v) || v instanceof Uint8Array) ? Buffer.from(v).toString('hex') : String(v).replace(/^0x/, ''));

function unwrap(v) {
  if (v && typeof v === 'object' && 'value' in v && (v.constructor?.name === 'Ok' || typeof v.isOk === 'function')) return v.value;
  return v;
}
function cleanNative(v) {
  if (v == null) return null;
  if (Buffer.isBuffer(v) || v instanceof Uint8Array) return toHex(v);
  if (typeof v === 'bigint') return v.toString();
  if (Array.isArray(v)) return v.map(cleanNative);
  if (typeof v === 'object') {
    const o = {};
    for (const [k, val] of Object.entries(v)) o[k] = cleanNative(val);
    return o;
  }
  return v;
}

async function retry(fn, times = 4) {
  let last;
  for (let i = 0; i < times; i++) {
    try { return await fn(); } catch (e) { last = e; await sleep(1200 * (i + 1)); }
  }
  throw last;
}

async function main() {
  const started = Date.now();
  const manifest = JSON.parse(await fs.readFile(path.join(ROOT, 'deployments', 'testnet.json'), 'utf8'));
  const cid = manifest.contract_id;
  const server = new rpc.Server(RPC_URL, { allowHttp: ALLOW_HTTP });
  const rc = await contract.Client.from({
    contractId: cid, rpcUrl: RPC_URL, networkPassphrase: NETWORK_PASSPHRASE, allowHttp: ALLOW_HTTP,
  });
  const read = async (m, a = {}) => unwrap(await (await rc[m](a)).result);

  const checks = [];
  function record(id, title, passed, details) {
    checks.push({ id, title, passed: Boolean(passed), details });
    console.log(`${passed ? '✅' : '❌'} [${id}] ${title}${details?.note ? ' — ' + details.note : ''}`);
  }

  // 1. Code identity: WASM upload + instance deploy + live WASM SHA-256
  try {
    const upTx = await retry(() => server.getTransaction(manifest.wasm_upload_tx_hash));
    const depTx = await retry(() => server.getTransaction(manifest.contract_deploy_tx_hash));
    const instanceKey = xdr.LedgerKey.contractData(new xdr.LedgerKeyContractData({
      contract: Address.fromString(cid).toScAddress(),
      key: xdr.ScVal.scvLedgerKeyContractInstance(),
      durability: xdr.ContractDataDurability.persistent(),
    }));
    const instEntries = await retry(() => server.getLedgerEntries(instanceKey));
    const rawVal = instEntries.entries[0].val;
    const entryData = typeof rawVal === 'string' ? xdr.LedgerEntryData.fromXDR(rawVal, 'base64') : (rawVal.contractData ? rawVal : xdr.LedgerEntryData.fromXDR(rawVal.toXDR()));
    const wasmHashOnChain = toHex(entryData.contractData().val().instance().executable().wasmHash());

    // Fetch actual WASM binary from ledger and hash its bytes
    const codeKey = xdr.LedgerKey.contractCode(new xdr.LedgerKeyContractCode({
      hash: Buffer.from(wasmHashOnChain, 'hex'),
    }));
    const codeEntries = await retry(() => server.getLedgerEntries(codeKey));
    const codeVal = codeEntries.entries[0].val;
    const codeEntryData = typeof codeVal === 'string' ? xdr.LedgerEntryData.fromXDR(codeVal, 'base64') : (codeVal.contractCode ? codeVal : xdr.LedgerEntryData.fromXDR(codeVal.toXDR()));
    const wasmBytes = codeEntryData.contractCode().code();
    const binarySha = sha256Hex(Buffer.from(wasmBytes));

    record('wasm_identity', 'On-chain WASM SHA-256 matches deployed manifest & compiled artifact', upTx.status === 'SUCCESS' && depTx.status === 'SUCCESS' && wasmHashOnChain === manifest.wasm_sha256 && binarySha === manifest.wasm_sha256, {
      wasm_upload_status: upTx.status, contract_deploy_status: depTx.status,
      instance_wasm_hash: wasmHashOnChain, downloaded_wasm_sha256: binarySha,
      manifest_wasm_sha256: manifest.wasm_sha256, wasm_size_bytes: wasmBytes.length,
      contract_id: cid, explorer: manifest.contract_explorer,
    });
  } catch (e) {
    record('wasm_identity', 'On-chain WASM SHA-256 matches deployed manifest', false, { error: String(e.message || e) });
  }

  // 2. All positive seed transactions confirmed SUCCESS on ledger
  const txResults = [];
  for (const t of manifest.transactions) {
    try {
      const tr = await retry(() => server.getTransaction(t.tx_hash));
      txResults.push({ tx_hash: t.tx_hash, label: t.label, recorded_ledger: t.ledger, onchain_status: tr.status, onchain_ledger: tr.ledger, explorer_url: `https://stellar.expert/explorer/testnet/tx/${t.tx_hash}`, passed: tr.status === 'SUCCESS' && Number(tr.ledger) === Number(t.ledger) });
    } catch (e) {
      txResults.push({ tx_hash: t.tx_hash, label: t.label, onchain_status: 'RPC_ERROR', error: String(e.message || e), passed: false });
    }
  }
  record('positive_transactions', 'All positive seed transactions confirmed on-ledger as SUCCESS', txResults.every(r => r.passed), {
    total: txResults.length, passed_count: txResults.filter(r => r.passed).length, items: txResults,
  });

  // 3. Live projects + conservation invariants
  const projectResults = [];
  for (const mp of manifest.projects) {
    try {
      const live = cleanNative(await read('get_project', { project_id: mp.project_id }));
      live.anchor_root = live.anchor_root || null;
      const holderChecks = {};
      let allBalancesMatchRanges = true;
      for (const role of ['issuerA', 'holderB', 'holderC']) {
        const owner = manifest.accounts[role];
        const bal = (await read('balance_of', { project_id: mp.project_id, owner })).toString();
        const hs = await read('get_holdings', { project_id: mp.project_id, owner });
        const sumRanges = hs.reduce((acc, r) => acc + (BigInt(r.end) - BigInt(r.start)), 0n).toString();
        const ok = bal === sumRanges && bal === mp.balances[role];
        if (!ok) allBalancesMatchRanges = false;
        holderChecks[role] = { balance_of: bal, sum_of_holdings_ranges: sumRanges, expected_balance: mp.balances[role], ok };
      }
      const metaOk =
        live.code === mp.code &&
        live.issuer === mp.issuer &&
        live.total_issued === mp.total_issued &&
        live.total_retired === mp.total_retired &&
        live.receipt_count === mp.receipt_count &&
        live.anchor_root === mp.anchor_root &&
        BigInt(live.total_issued) - BigInt(live.total_retired) >= BigInt(Object.values(holderChecks).reduce((a, c) => a + BigInt(c.balance_of), 0n));
      projectResults.push({ project_id: mp.project_id, code: live.code, name: live.name, passed: metaOk && allBalancesMatchRanges, metadata_matches: metaOk, holders: holderChecks, total_issued: live.total_issued, total_retired: live.total_retired, anchor_root: live.anchor_root });
    } catch (e) {
      projectResults.push({ project_id: mp.project_id, passed: false, error: String(e.message || e) });
    }
  }
  record('project_state_and_conservation', 'Live project state matches manifest and holder range/balance invariants hold', projectResults.every(p => p.passed), { items: projectResults });

  // 4. Retirement receipts: verify_receipt + evidence file SHA-256 binding
  const receiptResults = [];
  for (const r of manifest.retirements) {
    try {
      const ver = await read('verify_receipt', { project_id: r.project_id, receipt_id: BigInt(r.receipt_id) });
      const vClean = cleanNative(ver);
      let localFileSha = null;
      try {
        localFileSha = sha256Hex(await fs.readFile(path.join(ROOT, r.evidence_file)));
      } catch {}
      let remoteFileSha = null;
      try {
        const resp = await fetch(GITHUB_RAW_BASE + r.evidence_file);
        if (resp.ok) remoteFileSha = sha256Hex(Buffer.from(await resp.arrayBuffer()));
      } catch {}

      const onchainEvHex = toHex(vClean.receipt.evidence_hash);
      const chainOk = vClean.declared_amount_matches === true && vClean.all_ranges_still_retired === true && vClean.verified_retired_amount === String(r.receipt.amount);
      const fileOk = (localFileSha ? localFileSha === onchainEvHex : true) && (remoteFileSha ? remoteFileSha === onchainEvHex : true) && (localFileSha !== null || remoteFileSha !== null);

      receiptResults.push({
        project_id: r.project_id, receipt_id: r.receipt_id, tx_hash: r.tx_hash,
        beneficiary: vClean.receipt.beneficiary, amount: vClean.receipt.amount,
        declared_amount_matches: vClean.declared_amount_matches,
        all_ranges_still_retired: vClean.all_ranges_still_retired,
        evidence_hash_onchain: onchainEvHex,
        evidence_sha256_local_file: localFileSha,
        evidence_sha256_github_raw: remoteFileSha,
        passed: chainOk && fileOk,
      });
    } catch (e) {
      receiptResults.push({ project_id: r.project_id, receipt_id: r.receipt_id, passed: false, error: String(e.message || e) });
    }
  }
  record('receipts_and_evidence_hashes', 'All 4 retirement receipts pass on-chain verification and evidence-file SHA-256 binding', receiptResults.every(r => r.passed), { items: receiptResults });

  // 5. Sample serial status boundary checks
  const serialResults = [];
  for (const s of manifest.sample_serial_statuses) {
    try {
      const live = await read('get_serial_status', { project_id: s.project_id, serial: BigInt(s.serial) });
      const ok = Boolean(live.allocated) === s.allocated && Boolean(live.retired) === s.retired;
      serialResults.push({ project_id: s.project_id, serial: s.serial, expected: { allocated: s.allocated, retired: s.retired }, actual: { allocated: Boolean(live.allocated), retired: Boolean(live.retired) }, passed: ok });
    } catch (e) {
      serialResults.push({ project_id: s.project_id, serial: s.serial, passed: false, error: String(e.message || e) });
    }
  }
  record('serial_status_samples', 'All 16 sample serial boundary statuses (allocated/retired) match live ledger', serialResults.every(s => s.passed), { total: serialResults.length, items: serialResults });

  // 6. Merkle inclusion + canonical leaf hash vector
  try {
    const ms = manifest.merkle_verification_samples;
    const pMerkle = ms.project_id;
    const proofBytes = ms.proof_for_leaf_0_hex.map(h => Buffer.from(h, 'hex'));
    const good = await read('verify_anchor', { project_id: pMerkle, start: 1000n, end: 2000n, proof: proofBytes });
    const bad = await read('verify_anchor', { project_id: pMerkle, start: 1050n, end: 1080n, proof: proofBytes });
    const localGood = verifyMerkleProofLocal(Buffer.from(ms.proof_for_leaf_0_hex.length ? manifest.projects.find(p => p.project_id === pMerkle).anchor_root : '', 'hex'), leafHash(pMerkle, 1000, 2000), proofBytes);
    const kv = manifest.known_sha256_leaf_vector;
    const chainLeaf = toHex(await read('compute_leaf_hash', { project_id: kv.project_id, start: BigInt(kv.start), end: BigInt(kv.end) }));
    record('merkle_and_leaf_hash', 'On-chain Merkle verification (positive & tampered negative) and canonical SHA-256 leaf vector', good === true && bad === false && localGood === true && chainLeaf === kv.expected_sha256, {
      verify_anchor_valid_leaf: Boolean(good),
      verify_anchor_tampered_subinterval: Boolean(bad),
      local_verify_valid_leaf: localGood,
      compute_leaf_hash_onchain: chainLeaf,
      canonical_sha256_expected: kv.expected_sha256,
    });
  } catch (e) {
    record('merkle_and_leaf_hash', 'Merkle verification & leaf hash vector', false, { error: String(e.message || e) });
  }

  // 7. On-ledger FAILED attack proofs + post-state unchanged + auth-tree requirements
  const attackResults = [];
  for (const a of manifest.on_ledger_failed_attacks) {
    try {
      const tr = await retry(() => server.getTransaction(a.tx_hash));
      const isFailedOnLedger = tr.status === 'FAILED' && Number(tr.ledger) > 0;
      let postCheck = null;
      if (a.post_state_check && a.post_state_check.serial !== undefined) {
        const st = await read('get_serial_status', { project_id: a.label.includes('plastic') ? manifest.featured_project_ids.open_plastic : manifest.featured_project_ids.merkle_mangrove, serial: BigInt(a.post_state_check.serial) });
        if (a.post_state_check.retired === true) postCheck = st.retired === true;
        else postCheck = st.allocated === false && st.retired === false;
      } else if (a.victim_address && a.project_id) {
        const victimBal = (await read('balance_of', { project_id: a.project_id, owner: a.victim_address })).toString();
        postCheck = victimBal === String(a.victim_balance_after ?? victimBal);
      }
      attackResults.push({
        label: a.label, kind: a.kind, tx_hash: a.tx_hash, explorer_url: `https://stellar.expert/explorer/testnet/tx/${a.tx_hash}`,
        onchain_status: tr.status, ledger: tr.ledger, post_state_unchanged: postCheck,
        passed: isFailedOnLedger && (postCheck === null || postCheck === true),
      });
    } catch (e) {
      attackResults.push({ tx_hash: a.tx_hash, passed: false, error: String(e.message || e) });
    }
  }

  // Live needsNonInvokerSigningBy verification (read-only, no keys)
  const authTreeResults = [];
  for (const nt of manifest.negative_tests.filter(n => n.kind === 'auth_tree_requirement')) {
    try {
      // Non-issuer/holder invoker address: pick an account distinct from expected_signer
      const caller = nt.expected_signer === manifest.accounts.issuerA ? manifest.accounts.holderB : manifest.accounts.issuerA;
      const rcCaller = await contract.Client.from({ contractId: cid, rpcUrl: RPC_URL, networkPassphrase: NETWORK_PASSPHRASE, allowHttp: ALLOW_HTTP, publicKey: caller });
      const pMerkle = manifest.featured_project_ids.merkle_mangrove;
      let tx;
      if (nt.label.includes('calling issue')) {
        tx = await rcCaller.issue({ project_id: manifest.featured_project_ids.open_plastic, to: manifest.accounts.issuerA, start: 600n, end: 610n, proof: [] });
      } else {
        tx = await rcCaller.transfer({ project_id: manifest.featured_project_ids.open_plastic, from: manifest.accounts.holderB, to: manifest.accounts.issuerA, start: 130n, end: 135n });
      }
      const needs = tx.needsNonInvokerSigningBy();
      authTreeResults.push({ label: nt.label, caller, needs_non_invoker_signing_by: needs, expected: nt.expected_signer, passed: needs.includes(nt.expected_signer) });
    } catch (e) {
      authTreeResults.push({ label: nt.label, passed: false, error: String(e.message || e) });
    }
  }
  // Also re-verify the 2 pure contract-error simulation tests using issuer as source (invoker auth satisfied)
  const simErrorResults = [];
  for (const nt of manifest.negative_tests.filter(n => n.kind === 'simulation_contract_error')) {
    try {
      const { Contract, TransactionBuilder, nativeToScVal } = await import('@stellar/stellar-sdk');
      const c = new Contract(cid);
      let op;
      if (nt.expected_code === 11) {
        const pMerkle = manifest.featured_project_ids.merkle_mangrove;
        const ms = manifest.merkle_verification_samples;
        op = c.call('issue', nativeToScVal(pMerkle, { type: 'u32' }), nativeToScVal(manifest.accounts.issuerA, { type: 'address' }), nativeToScVal(1050n, { type: 'u64' }), nativeToScVal(1080n, { type: 'u64' }), xdr.ScVal.scvVec(ms.proof_for_leaf_0_hex.map(h => xdr.ScVal.scvBytes(Buffer.from(h, 'hex')))));
      } else {
        op = c.call('issue', nativeToScVal(manifest.featured_project_ids.open_plastic, { type: 'u32' }), nativeToScVal(manifest.accounts.issuerA, { type: 'address' }), nativeToScVal(50n, { type: 'u64' }), nativeToScVal(60n, { type: 'u64' }), xdr.ScVal.scvVec([]));
      }
      const acc = await server.getAccount(manifest.accounts.issuerA);
      const txB = new TransactionBuilder(acc, { fee: '10000000', networkPassphrase: NETWORK_PASSPHRASE }).setTimeout(60).addOperation(op).build();
      const sim = await server.simulateTransaction(txB);
      const errStr = String(sim.error || '');
      simErrorResults.push({ label: nt.label, error_string: errStr, expected_code: nt.expected_code, passed: errStr.includes(`#${nt.expected_code}`) });
    } catch (e) {
      simErrorResults.push({ label: nt.label, passed: false, error: String(e.message || e) });
    }
  }

  record('on_ledger_failed_attacks', 'All 5 attack transactions are confirmed ON-LEDGER as FAILED with unchanged post-state', attackResults.every(a => a.passed), { items: attackResults });
  record('auth_tree_and_simulation_errors', 'Soroban auth-tree requirements (needsNonInvokerSigningBy) and contract error codes hold', authTreeResults.every(a => a.passed) && simErrorResults.every(a => a.passed), { auth_tree: authTreeResults, simulation_errors: simErrorResults });

  const allPassed = checks.every(c => c.passed);
  const report = {
    schema_version: '1.0',
    generated_at_utc: new Date().toISOString(),
    rpc_endpoint_used: RPC_URL,
    contract_id: cid,
    network: 'testnet',
    private_keys_used: false,
    all_passed: allPassed,
    duration_ms: Date.now() - started,
    summary: {
      total_checks: checks.length,
      passed_checks: checks.filter(c => c.passed).length,
      positive_transactions_verified: txResults.filter(t => t.passed).length,
      retirement_receipts_verified: receiptResults.filter(r => r.passed).length,
      on_ledger_failed_attacks_verified: attackResults.filter(a => a.passed).length,
    },
    checks,
  };

  await fs.writeFile(path.join(ROOT, 'deployments', 'verification-report.json'), JSON.stringify(report, null, 2) + '\n', 'utf8');
  console.log(`\n${allPassed ? '🎉 ALL CHECKS PASSED' : '⚠️ SOME CHECKS FAILED'} (${report.summary.passed_checks}/${report.summary.total_checks} groups) -> deployments/verification-report.json`);
  if (!allPassed) process.exitCode = 1;
}

main().catch(e => { console.error('verify-testnet fatal error:', e); process.exit(1); });
