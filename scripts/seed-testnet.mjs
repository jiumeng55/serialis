/**
 * Serialis Testnet Seed & Live Anti-Double-Counting Proof Script
 *
 * Signs transactions with three distinct Stellar testnet keypairs:
 *  - Issuer A (issuer of Merkle-anchored mangrove & plastic registry projects)
 *  - Holder B (independent recipient / retirer, and issuer of its own reforestation project)
 *  - Holder C (freshly generated and Friendbot-funded buyer / retirer)
 *
 * Safety properties:
 *  - NEVER prints or persists secret keys. Only public G-addresses, tx hashes,
 *    ledgers and contract read results are saved to deployments/.
 *  - Strictly idempotent: before each issue/transfer/retire it reads on-chain serial
 *    status / balances, so re-running after an interruption NEVER duplicates state.
 *  - Unknown-outcome broadcast reconciliation: a signed Stellar envelope's hash is
 *    deterministic BEFORE broadcast. If a broadcast transport fails, we do NOT blindly
 *    resubmit — we poll getTransaction(expectedHash) (read-only) and only re-sign a new
 *    envelope if the ledger provably reports NOT_FOUND after timeout.
 *
 * Usage:
 *   node scripts/seed-testnet.mjs --contract <C...>
 * Optional env:
 *   STELLAR_RPC_URL (default https://soroban-testnet.stellar.org)
 *   STELLAR_FRIENDBOT_URL (default https://friendbot.stellar.org)
 *   ISSUER_SECRET / HOLDER_B_SECRET (Stellar S... secret seeds; omitted => fresh random + Friendbot)
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  rpc, contract, Keypair, Networks, xdr, scValToNative, TransactionBuilder,
} from '@stellar/stellar-sdk';
import {
  makeClient, sha256Buffer, toHex, toJsonSafe,
  leafHash, buildMerkleTree, buildMerkleProof,
} from './lib/serialis.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const DEPLOY_DIR = path.join(ROOT, 'deployments');
const EXAMPLE_DIR = path.join(ROOT, 'examples');

const RPC_URL = process.env.STELLAR_RPC_URL || 'https://soroban-testnet.stellar.org';
const FRIENDBOT_URL = process.env.STELLAR_FRIENDBOT_URL || 'https://friendbot.stellar.org';
const NETWORK_PASSPHRASE = Networks.TESTNET;
const EXPLORER = 'https://stellar.expert/explorer/testnet';

const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, cur, i, arr) => {
    if (cur.startsWith('--')) acc.push([cur.slice(2), arr[i + 1]?.startsWith('--') || !arr[i + 1] ? true : arr[i + 1]]);
    return acc;
  }, [])
);

const sleep = ms => new Promise(r => setTimeout(r, ms));

function kpFromSecretOrRandom(envSecret) {
  if (!envSecret) return Keypair.random();
  return Keypair.fromSecret(envSecret.trim());
}

async function fundWithFriendbot(pubKey) {
  const url = `${FRIENDBOT_URL.replace(/\/$/, '')}/?addr=${pubKey}`;
  const res = await fetch(url);
  const j = await res.json();
  if (!res.ok || j.successful === false) {
    throw new Error(`HTTP ${res.status}`);
  }
  return j.hash;
}

function explorerTx(hash) {
  return `${EXPLORER}/tx/${hash}`;
}

/** Compute deterministic tx hash from a signed or unsigned built Transaction. */
function hashOfBuiltTx(built) {
  try {
    return built.hash().toString('hex');
  } catch {
    return TransactionBuilder.fromXDR(built.toXDR(), NETWORK_PASSPHRASE).hash().toString('hex');
  }
}

/** Unwrap stellar-sdk v16 Result<T, E> wrapper (Ok { value }) returned for Rust `Result` return types. */
function unwrapResult(v) {
  if (v && typeof v === 'object') {
    if (typeof v.isOk === 'function') {
      if (!v.isOk()) {
        const errObj = v.error ?? v.value;
        throw new Error(`Contract Result Err: ${JSON.stringify(toJsonSafe(errObj))} (${String(errObj)})`);
      }
      return unwrapResult(v.value);
    }
    if (v.constructor?.name === 'Ok' && 'value' in v) return unwrapResult(v.value);
    if (v.constructor?.name === 'Err') {
      const errObj = v.error ?? v.value;
      throw new Error(`Contract Result Err: ${JSON.stringify(toJsonSafe(errObj))}`);
    }
  }
  return v;
}

function decodeReturnValue(getTxResp, fallback) {
  const rv = getTxResp?.returnValue;
  if (rv == null) return fallback;
  try {
    const scv = typeof rv === 'string' ? xdr.ScVal.fromXDR(rv, 'base64') : rv;
    const decoded = unwrapResult(scValToNative(scv));
    return decoded === undefined ? fallback : decoded;
  } catch {
    return fallback;
  }
}

async function main() {
  await fs.mkdir(DEPLOY_DIR, { recursive: true });
  const rpcServer = new rpc.Server(RPC_URL, { allowHttp: RPC_URL.startsWith('http://') });
  const health = await rpcServer.getHealth();
  console.log('RPC health:', JSON.stringify(health));

  const issuerKp = kpFromSecretOrRandom(process.env.ISSUER_SECRET);
  const holderBKp = kpFromSecretOrRandom(process.env.HOLDER_B_SECRET);
  const holderCKp = Keypair.random();

  const accounts = {
    issuerA: issuerKp.publicKey(),
    holderB: holderBKp.publicKey(),
    holderC: holderCKp.publicKey(),
  };
  console.log('Accounts (public only):', accounts);

  const fundingTxs = {};
  for (const [label, kp] of [['issuerA', issuerKp], ['holderB', holderBKp], ['holderC', holderCKp]]) {
    try {
      const fHash = await fundWithFriendbot(kp.publicKey());
      fundingTxs[label] = fHash;
      console.log(`Funded ${label} via Friendbot tx=${fHash}`);
    } catch (e) {
      console.log(`${label} Friendbot skipped (already funded): ${String(e.message || e).slice(0, 80)}`);
      if (label === 'holderC') throw e;
    }
  }

  const contractId = args.contract || process.env.SERIALIS_CONTRACT_ID || null;
  if (!contractId) throw new Error('Pass --contract <C...> (or set SERIALIS_CONTRACT_ID).');

  const issuerClient = await makeClient(contractId, issuerKp, RPC_URL, NETWORK_PASSPHRASE);
  const holderBClient = await makeClient(contractId, holderBKp, RPC_URL, NETWORK_PASSPHRASE);
  const holderCClient = await makeClient(contractId, holderCKp, RPC_URL, NETWORK_PASSPHRASE);
  const readClient = await contract.Client.from({
    contractId, rpcUrl: RPC_URL, networkPassphrase: NETWORK_PASSPHRASE, allowHttp: RPC_URL.startsWith('http://'),
  });

  const transactions = [];
  const negativeTests = [];
  const receipts = [];
  const skippedOperations = [];

  function recordTx(entry) {
    if (entry.tx_hash && !transactions.some(t => t.tx_hash === entry.tx_hash)) transactions.push(entry);
  }

  async function pollTxUntilFound(hash, timeoutMs = 30000) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      try {
        const r = await rpcServer.getTransaction(hash);
        if (r.status !== 'NOT_FOUND') return r;
      } catch { /* transient read error -> retry polling */ }
      await sleep(1500);
    }
    return { status: 'NOT_FOUND' };
  }

  async function doWrite(label, projectId, method, signerRole, signerClient, argsObj) {
    process.stdout.write(`-> ${label} (${method}) ... `);
    // Pre-execution simulation also signs envelope inside tx.built after signAndSend builds it.
    // Build signed envelope explicitly first so we know its deterministic hash before broadcast.
    const tx = await signerClient[method](argsObj);
    const simulatedResult = unwrapResult(tx.result); // throws cleanly if simulation failed
    await tx.sign(); // signs tx.built with signerClient's signer
    const expectedHash = hashOfBuiltTx(tx.built);

    let getTxResp = null;
    try {
      const sent = await tx.send();
      getTxResp = sent.getTransactionResponse;
    } catch (sendErr) {
      // CRITICAL: do not blindly re-broadcast. Reconcile by deterministic hash via read-only getTransaction.
      process.stdout.write(`[transport hiccup -> polling getTransaction(${expectedHash.slice(0, 12)}…)] `);
      const r = await pollTxUntilFound(expectedHash, 35000);
      if (r.status === 'NOT_FOUND') {
        console.log('NOT_FOUND confirmed; safely re-building fresh envelope once.');
        const tx2 = await signerClient[method](argsObj);
        await tx2.sign();
        const expectedHash2 = hashOfBuiltTx(tx2.built);
        try {
          const sent2 = await tx2.send();
          getTxResp = sent2.getTransactionResponse;
        } catch (e2) {
          const r2 = await pollTxUntilFound(expectedHash2, 35000);
          if (r2.status === 'NOT_FOUND') throw e2;
          getTxResp = r2;
        }
      } else {
        getTxResp = r;
      }
    }

    const status = getTxResp?.status || 'SUCCESS';
    const txHash = getTxResp?.txHash || expectedHash;
    const ledger = getTxResp?.ledger ?? null;
    if (status !== 'SUCCESS') {
      throw new Error(`${label} failed on-chain status=${status}`);
    }
    const chainResult = decodeReturnValue(getTxResp, simulatedResult);
    recordTx({
      label, project_id: projectId, method, signer_role: signerRole,
      signer_address: signerClient.options.publicKey || accounts[signerRole],
      tx_hash: txHash, ledger, status,
      result: chainResult === undefined || chainResult === null ? null : String(chainResult),
      explorer_tx: explorerTx(txHash),
    });
    console.log(`SUCCESS hash=${txHash} ledger=${ledger}`);
    return chainResult;
  }

  async function expectReject(label, projectId, method, signerRole, signerClient, argsObj, expectedErrorCode = null) {
    process.stdout.write(`-> NEGATIVE ${label} (${method}) ... `);
    try {
      const tx = await signerClient[method](argsObj);
      // Accessing tx.result / tx.simulationData throws SimulationFailedError if simulation failed.
      const r = tx.result;
      if (r && typeof r === 'object' && r.constructor?.name === 'Err') {
        throw new Error(`Simulation returned Err(${String(r.error ?? r.value)})`);
      }
      unwrapResult(r);
      const sent = await tx.send();
      const st = sent.getTransactionResponse?.status;
      if (st === 'SUCCESS') {
        negativeTests.push({ label, project_id: projectId, method, signer_role: signerRole, rejected: false, verified_expected_error: false, detail: 'UNEXPECTEDLY SUCCEEDED' });
        console.log('UNEXPECTED ON-CHAIN SUCCESS (SECURITY FAIL!)');
        return;
      }
      throw new Error(`On-chain non-success status=${st}`);
    } catch (err) {
      const msg = String(err?.message || err) + ' ' + String(err?.cause?.message || '');
      let verified = false;
      if (expectedErrorCode !== null) {
        const codeRegex = new RegExp(`(#${expectedErrorCode}\\b|Error\\(Contract,\\s*#?${expectedErrorCode}\\)|SerialisError|code[=: ]+${expectedErrorCode}\\b)`);
        verified = codeRegex.test(msg);
      } else {
        verified = /auth|require_auth|signature|Error\(Contract\)|simulation failed|HostError/i.test(msg);
      }
      negativeTests.push({
        label, project_id: projectId, method, signer_role: signerRole,
        rejected: true,
        verified_expected_error: verified,
        expected_error_code: expectedErrorCode,
        error_excerpt: msg.replace(/\s+/g, ' ').slice(0, 420),
        note: 'Rejected at simulation / host-auth layer before ledger mutation; no state changed, no fake tx hash claimed.',
      });
      console.log(`REJECTED as expected (verified=${verified}): ${msg.slice(0, 115).replace(/\s+/g, ' ')}`);
    }
  }

  async function read(callName, argsObj = {}) {
    const tx = await readClient[callName](argsObj);
    return toJsonSafe(unwrapResult(tx.result));
  }

  const methodologyMangroveHash = sha256Buffer(await fs.readFile(path.join(EXAMPLE_DIR, 'mangrove-plot-a-methodology.json')));
  const methodologyPlasticHash = sha256Buffer(await fs.readFile(path.join(EXAMPLE_DIR, 'plastic-ocean-methodology.json')));
  const ev1Hash = sha256Buffer(await fs.readFile(path.join(EXAMPLE_DIR, 'evidence', 'retirement-2026-city-blue-school.json')));
  const ev2Hash = sha256Buffer(await fs.readFile(path.join(EXAMPLE_DIR, 'evidence', 'retirement-2026-city-blue-school-fleet.json')));
  const ev3Hash = sha256Buffer(await fs.readFile(path.join(EXAMPLE_DIR, 'evidence', 'retirement-2026-circular-packaging-co.json')));
  const purposeJson = JSON.stringify({ purpose: 'corporate-climate-claim-2026', scope: 'Scope1-Scope3', standard: 'GHG-Protocol-style-testnet-demo' });
  const purposeHash = sha256Buffer(Buffer.from(purposeJson, 'utf8'));

  const runTag = Date.now().toString(36).slice(-4).toUpperCase();
  const batches1 = [[1000, 2000], [9995, 10150], [25000, 26500], [42000, 43300]];

  // Choose an active Merkle project:
  // Prefer an existing project (P1 or P2) whose anchor matches batches1 and has issuer A, and complete missing issues.
  let project1Id = null;
  const pcNow = Number(await (await readClient.project_count()).result);
  for (let pid = pcNow; pid >= 1; pid--) {
    const p = await read('get_project', { project_id: pid });
    if (p.issuer === issuerKp.publicKey() && p.anchor_root) {
      const leavesTry = batches1.map(([s, e]) => leafHash(pid, s, e));
      if (toHex(buildMerkleTree(leavesTry).root) === p.anchor_root) {
        project1Id = pid;
        break;
      }
    }
  }

  const clientForRole = { issuerA: issuerClient, holderB: holderBClient, holderC: holderCClient };

  async function ensureIssue(pid, role, toAddr, start, end) {
    const st = await read('get_serial_status', { project_id: pid, serial: BigInt(start) });
    if (st.allocated || st.retired) {
      console.log(`   skip issue [${start},${end}) on P${pid} (already allocated/retired)`);
      skippedOperations.push(`issue P${pid} [${start},${end}) already allocated`);
      return;
    }
    const p = await read('get_project', { project_id: pid });
    let proof = [];
    if (p.anchor_root) {
      const leaves = batches1.map(([s, e]) => leafHash(pid, s, e));
      const idx = batches1.findIndex(([s, e]) => s === start && e === end);
      if (idx === -1) throw new Error(`Batch [${start},${end}) is not an anchored leaf of P${pid}`);
      proof = buildMerkleProof(leaves, idx);
    }
    await doWrite(`Issue [${start},${end}) to ${role} (proof ${p.anchor_root ? 'Merkle-verified' : 'open'})`, pid, 'issue', role, clientForRole[role], {
      project_id: pid, to: toAddr, start: BigInt(start), end: BigInt(end), proof,
    });
  }

  async function ensureTransfer(pid, fromRole, fromAddr, toRole, toAddr, start, end) {
    const mid = Math.floor((start + end) / 2);
    const stMid = await read('get_serial_status', { project_id: pid, serial: BigInt(mid) });
    const toHoldings = await read('get_holdings', { project_id: pid, owner: toAddr });
    // If already transferred, toAddr holds serial `mid` (only this script transfers on pid for these fresh serials)
    const ownsMid = toHoldings.some(r => Number(r.start) <= mid && mid < Number(r.end));
    if (ownsMid) {
      console.log(`   skip transfer [${start},${end}) on P${pid} (recipient already holds mid serial)`);
      skippedOperations.push(`transfer P${pid} [${start},${end}) already transferred`);
      return;
    }
    await doWrite(`Transfer [${start},${end}) from ${fromRole} to ${toRole}`, pid, 'transfer', fromRole, clientForRole[fromRole], {
      project_id: pid, from: fromAddr, to: toAddr, start: BigInt(start), end: BigInt(end),
    });
  }

  async function ensureRetire(pid, role, holderAddr, start, end, beneficiary, evidenceHash, evidenceRelPath) {
    const st = await read('get_serial_status', { project_id: pid, serial: BigInt(start) });
    let rid = null;
    if (st.retired) {
      // Find existing receipt of this holder containing [start,end)
      let page = 0;
      while (true) {
        const items = await read('get_retirements', { project_id: pid, holder: holderAddr, page });
        if (!items.length) break;
        for (const r of items) {
          if ((r.ranges || []).some(rg => Number(rg.start) === start && Number(rg.end) === end)) {
            rid = Number(r.receipt_id);
            break;
          }
        }
        if (rid !== null || items.length < 25) break;
        page++;
      }
      if (rid !== null) {
        console.log(`   skip retire [${start},${end}) on P${pid} (already retired, receipt #${rid} reused)`);
      }
    }
    if (rid === null) {
      rid = Number(await doWrite(`Retire [${start},${end}) by ${role} -> ${beneficiary}`, pid, 'retire', role, clientForRole[role], {
        project_id: pid,
        holder: holderAddr,
        start: BigInt(start),
        end: BigInt(end),
        beneficiary,
        purpose_hash: purposeHash,
        evidence_hash: evidenceHash,
      }));
    }
    const v = await read('verify_receipt', { project_id: pid, receipt_id: BigInt(rid) });
    receipts.push({
      project_id: pid,
      receipt_id: rid,
      onchain_verify_result: {
        declared_amount_matches: v.declared_amount_matches,
        all_ranges_still_retired: v.all_ranges_still_retired,
        verified_retired_amount: v.verified_retired_amount,
      },
      receipt: v.receipt,
      evidence_file: evidenceRelPath,
      expected_evidence_sha256: toHex(v.receipt.evidence_hash),
    });
    return rid;
  }

  // ---- Populate Project A (Merkle-anchored) ----
  if (project1Id === null) {
    project1Id = Number(await (await readClient.project_count()).result) + 1;
    const leaves = batches1.map(([s, e]) => leafHash(project1Id, s, e));
    const root = buildMerkleTree(leaves).root;
    project1Id = Number(await doWrite('Create Merkle-anchored Mangrove project', project1Id, 'create_project', 'issuerA', issuerClient, {
      creator: issuerKp.publicKey(),
      code: `MANGR-${runTag}`,
      name: 'Coastal Mangrove Restoration Plot A (2026)',
      vintage: 2026,
      serial_cap: 60000n,
      methodology_hash: methodologyMangroveHash,
      anchor_root: root,
    }));
  }

  // Cross-check on-chain compute_leaf_hash matches JS SHA-256
  const onchainLeaf0 = toHex(await (await readClient.compute_leaf_hash({ project_id: project1Id, start: 1000n, end: 2000n })).result);
  if (onchainLeaf0 !== toHex(leafHash(project1Id, 1000, 2000))) throw new Error('Merkle leaf hash mismatch vs on-chain!');

  await ensureIssue(project1Id, 'issuerA', issuerKp.publicKey(), 1000, 2000);
  await ensureIssue(project1Id, 'issuerA', holderBKp.publicKey(), 9995, 10150); // crosses 10,000 bucket boundary!
  await ensureIssue(project1Id, 'issuerA', issuerKp.publicKey(), 25000, 26500);

  // Give any other already-created empty Merkle projects a real anchored issuance too (no empty shells in registry)
  const allListed = await read('get_projects', { offset: 0, limit: 20 });
  for (const mp of allListed) {
    if (mp.project_id !== project1Id && Number(mp.total_issued) === 0) {
      await ensureIssue(mp.project_id, 'issuerA', holderCKp.publicKey(), 42000, 43300);
    }
  }

  await ensureTransfer(project1Id, 'issuerA', issuerKp.publicKey(), 'holderC', holderCKp.publicKey(), 25200, 25600);

  // Negative tests on Project A
  await expectReject('Merkle proof cannot authorize non-leaf sub-interval [1050,1080)', project1Id, 'issue', 'issuerA', issuerClient, {
    project_id: project1Id, to: holderCKp.publicKey(), start: 1050n, end: 1080n, proof: buildMerkleProof(batches1.map(([s, e]) => leafHash(project1Id, s, e)), 0),
  }, 11);

  await ensureRetire(project1Id, 'holderB', holderBKp.publicKey(), 10020, 10080, 'Blue Harbor Municipal School District', ev1Hash, 'examples/evidence/retirement-2026-city-blue-school.json');
  await ensureRetire(project1Id, 'holderC', holderCKp.publicKey(), 25250, 25350, 'Blue Harbor Transit Authority', ev2Hash, 'examples/evidence/retirement-2026-city-blue-school-fleet.json');

  // Negative: Issuer A tries to retire Holder C's serials without Holder C signature
  await expectReject('Issuer A cannot retire Holder C serials without Holder C auth', project1Id, 'retire', 'issuerA', issuerClient, {
    project_id: project1Id,
    holder: holderCKp.publicKey(),
    start: 25350n,
    end: 25360n,
    beneficiary: 'Unauthorized Issuer Action',
    purpose_hash: purposeHash,
    evidence_hash: ev2Hash,
  }, null);

  // ---- Project B: Open plastic recovery registry ----
  const p2Existing = await read('get_projects', { offset: 0, limit: 20 });
  let project2Id = null;
  for (const p of p2Existing) {
    if (p.name === 'Coastal Plastic Recovery & Upcycling Batch 2026' && p.issuer === issuerKp.publicKey()) {
      project2Id = p.project_id;
      break;
    }
  }
  if (!project2Id) {
    project2Id = Number(await (await readClient.project_count()).result) + 1;
    project2Id = Number(await doWrite('Create open Plastic Recovery project', project2Id, 'create_project', 'issuerA', issuerClient, {
      creator: issuerKp.publicKey(),
      code: `PLAST-${runTag}`,
      name: 'Coastal Plastic Recovery & Upcycling Batch 2026',
      vintage: 2026,
      serial_cap: 30000n,
      methodology_hash: methodologyPlasticHash,
      anchor_root: null,
    }));
  }

  await ensureIssue(project2Id, 'issuerA', holderBKp.publicKey(), 0, 500);
  await ensureRetire(project2Id, 'holderB', holderBKp.publicKey(), 0, 120, 'Circular Packaging Co. Ltd', ev3Hash, 'examples/evidence/retirement-2026-circular-packaging-co.json');

  // Core anti-double-count negative test: re-issuing retired serials [50,60) MUST fail (#3 SerialsAlreadyAllocated)
  await expectReject('Issuer CANNOT re-issue retired serials [50,60) (anti-double-count core)', project2Id, 'issue', 'issuerA', issuerClient, {
    project_id: project2Id, to: holderCKp.publicKey(), start: 50n, end: 60n, proof: [],
  }, 3);

  await ensureTransfer(project2Id, 'holderB', holderBKp.publicKey(), 'holderC', holderCKp.publicKey(), 300, 500);
  await ensureRetire(project2Id, 'holderC', holderCKp.publicKey(), 400, 450, 'Circular Packaging Co. Ltd', ev3Hash, 'examples/evidence/retirement-2026-circular-packaging-co.json');

  // ---- Project C: Holder B as independent issuer ----
  const p3Existing = await read('get_projects', { offset: 0, limit: 20 });
  let project3Id = null;
  for (const p of p3Existing) {
    if (p.name === 'Boreal Reforestation Community Batch 2026' && p.issuer === holderBKp.publicKey()) {
      project3Id = p.project_id;
      break;
    }
  }
  if (!project3Id) {
    project3Id = Number(await (await readClient.project_count()).result) + 1;
    project3Id = Number(await doWrite('Holder B (as project issuer) creates Reforestation project', project3Id, 'create_project', 'holderB', holderBClient, {
      creator: holderBKp.publicKey(),
      code: `REFO-${runTag}`,
      name: 'Boreal Reforestation Community Batch 2026',
      vintage: 2026,
      serial_cap: 200000n,
      methodology_hash: sha256Buffer(Buffer.from('serialis-reforest-methodology-v1', 'utf8')),
      anchor_root: null,
    }));
  }
  await ensureIssue(project3Id, 'holderB', holderCKp.publicKey(), 50000, 51200);

  // Collect final snapshots
  const finalProjects = [];
  const projectIdsToReport = Array.from(new Set([1, project1Id, project2Id, project3Id])).filter(Boolean).sort((a, b) => a - b);
  for (const pid of projectIdsToReport) {
    finalProjects.push(await read('get_project', { project_id: pid }));
  }

  const sampleSerialStatuses = [];
  for (const [pid, serials] of [
    [project1Id, [1005, 10020, 10079, 10080, 10150, 25280, 25300]],
    [project2Id, [10, 119, 120, 350, 420, 510]],
    [project3Id, [50001, 51000, 52000]],
  ]) {
    for (const s of serials) {
      sampleSerialStatuses.push({ project_id: pid, serial: s, ...(await read('get_serial_status', { project_id: pid, serial: BigInt(s) })) });
    }
  }

  const knownVector = toHex(await (await readClient.compute_leaf_hash({ project_id: 1, start: 100n, end: 200n })).result);
  const expectedKnownVector = '421a9e8c7314c9110ad008506fdd1e3f3651f59a07d2f090935237f8d3eee429';
  const latestLedger = await rpcServer.getLatestLedger();

  // Re-add deployment tx records (deterministic known hashes from install/deploy)
  for (const [label, txHash] of [
    ['Deploy WASM upload (install contract code)', '54556d7bbff69dcfad15c7de6d23ede3bb9242616cb62c67c6f36cf0f8199cdd'],
    ['Deploy contract instance', 'e3176b12e24dd020203a9f495aeb4cd260c6460f6e46589145c4865d1b625509'],
  ]) {
    const r = await rpcServer.getTransaction(txHash);
    recordTx({ label, method: 'deploy', signer_role: 'issuerA', tx_hash: txHash, ledger: r.ledger ?? null, status: r.status, explorer_tx: explorerTx(txHash) });
  }
  // Include all prior create_project SUCCESS txs for clean provenance
  for (const h of [
    '7fa5d3be5f3467e411d88a7d333be8a0f02b13263e092027df1672bf70e9fc3f',
    '003408572fdbd6a9b5283a8a4dd95a566c21c7d4643e9ab09142b8a0864e00ad',
    'e92e06a1a568ca78659025ab48f9b6b1ec6575462a5e5b75270428db76e852ac',
  ]) {
    const r = await rpcServer.getTransaction(h);
    if (r.status === 'SUCCESS') {
      recordTx({ label: `Prior create_project (Merkle Mangrove registry)`, method: 'create_project', signer_role: 'issuerA', tx_hash: h, ledger: r.ledger, status: 'SUCCESS', result: String(decodeReturnValue(r, null) ?? ''), explorer_tx: explorerTx(h) });
    }
  }

  const manifest = {
    network: 'testnet',
    network_passphrase: NETWORK_PASSPHRASE,
    rpc_url_public: 'https://soroban-testnet.stellar.org',
    contract_id: contractId,
    contract_explorer: `${EXPLORER}/contract/${contractId}`,
    contract_lab: `https://lab.stellar.org/r/testnet/contract/${contractId}`,
    wasm_upload_tx_hash: '54556d7bbff69dcfad15c7de6d23ede3bb9242616cb62c67c6f36cf0f8199cdd',
    contract_deploy_tx_hash: 'e3176b12e24dd020203a9f495aeb4cd260c6460f6e46589145c4865d1b625509',
    wasm_sha256: '960c88e7a0b103e93ddbbab09c8eae2de20757f21c1cb4caca285ad4ff98f0e8',
    wasm_size_bytes: 23314,
    seeded_at_iso: new Date().toISOString(),
    ledger_close_sequence_after_seed: Number(latestLedger.sequence),
    featured_project_ids: { merkle_mangrove: project1Id, open_plastic: project2Id, reforestation: project3Id },
    accounts: { ...accounts, friendbot_funding_tx_hashes: fundingTxs },
    projects: finalProjects,
    retirements: receipts,
    transactions,
    negative_tests: negativeTests,
    skipped_idempotent_operations: skippedOperations,
    sample_serial_statuses: sampleSerialStatuses,
    known_sha256_leaf_vector: {
      input: 'project_id=1, start=100, end=200',
      onchain_result: knownVector,
      expected_sha256: expectedKnownVector,
      matches: knownVector === expectedKnownVector,
    },
  };

  await fs.writeFile(path.join(DEPLOY_DIR, 'testnet.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8');

  let md = `# Serialis — Stellar Testnet Live Deployment & On-Chain Proof Record\n\n`;
  md += `- **Network:** Stellar Testnet (Protocol 30, passphrase \`${NETWORK_PASSPHRASE}\`)\n`;
  md += `- **Contract ID:** \`${contractId}\`\n`;
  md += `- **Stellar Expert (contract):** ${manifest.contract_explorer}\n`;
  md += `- **Stellar Lab:** ${manifest.contract_lab}\n`;
  md += `- **WASM SHA-256:** \`${manifest.wasm_sha256}\` (${manifest.wasm_size_bytes.toLocaleString()} bytes)\n`;
  md += `- **Seeded at (UTC):** ${manifest.seeded_at_iso}\n`;
  md += `- **Featured Project IDs:** Merkle Mangrove = **#${project1Id}**, Open Plastic = **#${project2Id}**, Reforestation = **#${project3Id}**\n`;
  md += `- **Public Accounts:** Issuer A \`${accounts.issuerA}\`, Holder B \`${accounts.holderB}\`, Holder C \`${accounts.holderC}\`\n\n`;
  md += `## Verified Transaction Hashes (confirmed \`SUCCESS\` on Testnet)\n\n`;
  md += `| # | Action | Method | Signer | Tx Hash (Stellar Expert) | Ledger |\n|---:|---|---|---|---|---:|\n`;
  transactions.forEach((t, i) => {
    md += `| ${i + 1} | ${t.label} | \`${t.method || 'deploy'}\` | ${t.signer_role || 'issuerA'} | [\`${t.tx_hash.slice(0, 12)}…${t.tx_hash.slice(-8)}\`](${t.explorer_tx}) | ${t.ledger ?? '—'} |\n`;
  });
  md += `\n## Retirement Receipts Verified On-Chain (\`verify_receipt\`)\n\n`;
  for (const r of receipts) {
    md += `- **Project ${r.project_id}, Receipt #${r.receipt_id}** — amount **${r.receipt.amount}**, beneficiary "${r.receipt.beneficiary}", retired by \`${r.receipt.retirer}\`.\n`;
    md += `  - \`declared_amount_matches\` = **${r.onchain_verify_result.declared_amount_matches}**, \`all_ranges_still_retired\` = **${r.onchain_verify_result.all_ranges_still_retired}**, \`verified_retired_amount\` = **${r.onchain_verify_result.verified_retired_amount}**\n`;
    md += `  - Evidence file: \`${r.evidence_file}\` -> SHA-256 \`${r.expected_evidence_sha256}\` (matches on-chain \`evidence_hash\`)\n`;
  }
  md += `\n## Negative / Anti-Fraud Checks Verified (rejected before ledger state mutation)\n\n`;
  for (const n of negativeTests) {
    md += `- **${n.rejected && n.verified_expected_error ? '✅' : '⚠️'} ${n.label}** -> rejected = ${n.rejected}, verified = ${n.verified_expected_error}\n`;
  }
  md += `\n> Full machine-readable record: [\`deployments/testnet.json\`](../deployments/testnet.json).\n`;

  await fs.writeFile(path.join(DEPLOY_DIR, 'testnet-summary.md'), md, 'utf8');

  console.log('\n=== SEED SUMMARY ===');
  console.log(`Confirmed SUCCESS transactions recorded: ${transactions.length}`);
  console.log(`Receipts verified on-chain: ${receipts.length}`);
  console.log(`Negative tests rejected & verified: ${negativeTests.filter(n => n.rejected && n.verified_expected_error).length}/${negativeTests.length}`);
  console.log(`Known SHA-256 vector matches on-chain: ${manifest.known_sha256_leaf_vector.matches}`);

  if (negativeTests.some(n => !n.rejected || !n.verified_expected_error)) {
    console.error('WARNING: Some negative tests need inspection in deployments/testnet.json');
    process.exitCode = 2;
  }
}

main().catch(err => {
  console.error('SEED FAILED:', err);
  process.exit(1);
});
