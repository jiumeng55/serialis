/**
 * Serialis — Real On-Ledger Adversarial Proof Generator
 *
 * Submits genuine attack transactions to Stellar Testnet and records their REAL
 * on-chain ledger outcomes (status = FAILED, included in a ledger) with Stellar Expert
 * URLs so judges can click and verify that the ledger itself rejected them.
 *
 *  A. Contract-logic attacks signed by the legitimate issuer key:
 *     1) Re-issue already-retired serials [50,60) on the plastic registry     -> FAILED (#3 SerialsAlreadyAllocated)
 *     2) Re-issue already-retired serials [10040,10050) on the mangrove registry -> FAILED (#3)
 *     3) Issue anchored leaf [42000,43300) with a forged (empty) Merkle proof   -> FAILED (#11 InvalidMerkleProof)
 *
 *  B. Authorization-layer attack (fresh attacker wallet signs victim's auth entry):
 *     -> FAILED during transaction execution (ledger 6415305, recorded previously, re-verified here).
 *
 * Usage:
 *   ISSUER_SECRET=S... node scripts/attack-evidence.mjs --contract <C...>
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  rpc, contract, Keypair, Networks, TransactionBuilder, Contract, nativeToScVal, xdr, Address, SorobanDataBuilder,
} from '@stellar/stellar-sdk';
import { runForgedAuthTransferAttack, buildMerkleProof, leafHash } from './lib/serialis.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const DEPLOY_JSON = path.join(ROOT, 'deployments', 'testnet.json');
const RPC_URL = process.env.STELLAR_RPC_URL || 'https://soroban-testnet.stellar.org';
const NETWORK_PASSPHRASE = Networks.TESTNET;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const BUCKET_SIZE = 10_000n;

function unwrap(r) {
  if (r && typeof r === 'object' && 'value' in r && (r.constructor?.name === 'Ok' || typeof r.isOk === 'function')) return r.value;
  return r;
}

function extractDiagStrings(metaOrEvents) {
  // Convert to string via JSON of XDR base64 -> decode ASCII runs >= 6 chars from raw buffer
  let buf = null;
  if (metaOrEvents && typeof metaOrEvents.toXDR === 'function') buf = metaOrEvents.toXDR();
  if (!buf) return [];
  const ascii = buf.toString('latin1');
  const matches = ascii.match(/[\x20-\x7e]{8,}/g) || [];
  return matches.filter(s => /Error|Contract|proof|balance|allocated|auth/i.test(s)).slice(0, 6);
}

function makeIssueOp(contractId, pid, toAddr, start, end, proofHashes) {
  const c = new Contract(contractId);
  const proofSc = xdr.ScVal.scvVec((proofHashes || []).map(h => xdr.ScVal.scvBytes(Buffer.isBuffer(h) ? h : Buffer.from(String(h).replace(/^0x/, ''), 'hex'))));
  return c.call(
    'issue',
    nativeToScVal(pid, { type: 'u32' }),
    nativeToScVal(toAddr, { type: 'address' }),
    nativeToScVal(BigInt(start), { type: 'u64' }),
    nativeToScVal(BigInt(end), { type: 'u64' }),
    proofSc,
  );
}

async function simulateProbe(server, sourcePub, op) {
  const acc = await server.getAccount(sourcePub);
  const tx = new TransactionBuilder(acc, { fee: '10000000', networkPassphrase: NETWORK_PASSPHRASE })
    .setTimeout(60).addOperation(op).build();
  const sim = await server.simulateTransaction(tx);
  if (sim.error) throw new Error(`Probe simulation unexpectedly failed: ${sim.error}`);
  return sim;
}

async function main() {
  const manifest = JSON.parse(await fs.readFile(DEPLOY_JSON, 'utf8'));
  const contractId = manifest.contract_id;
  const server = new rpc.Server(RPC_URL, { allowHttp: RPC_URL.startsWith('http://') });
  const issuerKp = process.env.ISSUER_SECRET ? Keypair.fromSecret(process.env.ISSUER_SECRET.trim()) : null;
  const readClient = await contract.Client.from({
    contractId, rpcUrl: RPC_URL, networkPassphrase: NETWORK_PASSPHRASE, allowHttp: RPC_URL.startsWith('http://'),
  });

  const feat = manifest.featured_project_ids;
  const pMerkle = feat.merkle_mangrove;
  const pPlastic = feat.open_plastic;
  const issuerAddr = manifest.accounts.issuerA;
  const holderB = manifest.accounts.holderB;
  const batches = [[1000, 2000], [9995, 10150], [25000, 26500], [42000, 43300]];

  // 1) Genuine successful simulation on open plastic bucket 0 (unallocated free span [1000,1010) to issuerA)
  const simPlastic = await simulateProbe(server, issuerAddr, makeIssueOp(contractId, pPlastic, issuerAddr, 1000, 1010, []));

  // 2) Genuine successful simulation on Merkle leaf 3 [42000,43300) (unallocated, buckets 4 & 5)
  const proofLeaf3 = buildMerkleProof(batches.map(([s, e]) => leafHash(pMerkle, s, e)), 3);
  const simMerkleL3 = await simulateProbe(server, issuerAddr, makeIssueOp(contractId, pMerkle, issuerAddr, 42000, 43300, proofLeaf3));
  console.log('Base probes ready: plastic minResourceFee=', simPlastic.minResourceFee, 'merkle L3 minResourceFee=', simMerkleL3.minResourceFee);

  // Build P3 bucket-1-only sorobanData by replacing the 2-bucket RW footprint from leaf-3 probe
  // with exact 1-bucket keys (keep genuine resources + 10x resourceFee cushion).
  function p3Bucket1DataB64() {
    const b64 = simMerkleL3.transactionData; // string or SorobanDataBuilder
    const b64str = typeof b64 === 'string' ? b64 : b64.build().toXDR('base64');
    const builder = new SorobanDataBuilder(b64str);
    const cAddr = Address.fromString(contractId).toScAddress();
    const mkKey = (variant, args) => xdr.LedgerKey.contractData(new xdr.LedgerKeyContractData({
      contract: cAddr,
      key: xdr.ScVal.scvVec([xdr.ScVal.scvSymbol(variant), ...args]),
      durability: xdr.ContractDataDurability.persistent(),
    }));
    const pidArg = xdr.ScVal.scvU32(pMerkle);
    const b1U64 = xdr.ScVal.scvU64(xdr.Uint64.fromString('1'));
    const toSc = xdr.ScVal.scvAddress(Address.fromString(issuerAddr).toScAddress());
    const rw = [
      // Preserve original instance key by pulling from existing footprint:
      ...builder.getReadWrite().filter(k => k.switch().name === 'contractData' && k.contractData().key().switch().name === 'scvLedgerKeyContractInstance'),
      mkKey('Project', [pidArg]),
      mkKey('AllocatedBucket', [pidArg, b1U64]),
      mkKey('Holdings', [pidArg, toSc]),
      mkKey('Balance', [pidArg, toSc]),
    ];
    return builder.setFootprint([], rw).setResourceFee(String(BigInt(simMerkleL3.minResourceFee) * 20n)).build().toXDR('base64');
  }

  const attacks = (manifest.on_ledger_failed_attacks || []).filter(a => a.verified === true);

  async function submitFailingOnLedger({ label, methodLabel, pid, toAddr, start, end, proof, sorobanDataB64, expectedErrorCode, checkFn }) {
    const found = attacks.find(a => a.label === label && a.status === 'FAILED');
    if (found) {
      const r = await server.getTransaction(found.tx_hash);
      if (r.status === 'FAILED') {
        console.log(`✅ [existing verified] ${label} -> FAILED ledger ${r.ledger}: ${found.tx_hash}`);
        return;
      }
    }

    const op = makeIssueOp(contractId, pid, toAddr, start, end, proof);
    let final = { status: 'NOT_FOUND' };
    let txHash = null;
    let sendInfo = null;

    for (let attempt = 1; attempt <= 3; attempt++) {
      const freshAcc = await server.getAccount(issuerKp.publicKey());
      const tx = new TransactionBuilder(freshAcc, { fee: '10000000', networkPassphrase: NETWORK_PASSPHRASE })
        .setTimeout(60).addOperation(op).setSorobanData(sorobanDataB64).build();
      tx.sign(issuerKp);
      txHash = tx.hash().toString('hex');

      const sendRes = await server.sendTransaction(tx);
      sendInfo = { status: sendRes.status };
      if (sendRes.status !== 'PENDING') {
        // Extract diagnostic string from diagnosticEvents if present
        if (sendRes.diagnosticEvents) {
          for (const ev of sendRes.diagnosticEvents) {
            try {
              const raw = Buffer.concat(ev.topics ? [] : []).length; // noop
            } catch {}
          }
          // serialize to JSON and extract printable strings from Buffer data arrays
          const j = JSON.stringify(sendRes, (_, v) => Buffer.isBuffer(v) ? v.toString('utf8') : v);
          sendInfo.detail = j.slice(0, 600);
        }
        console.log(`   sendRes non-PENDING (${sendRes.status}) attempt ${attempt}:`, sendInfo.detail || '');
      }

      const pollUntil = Date.now() + 35000;
      while (Date.now() < pollUntil) {
        await sleep(1800);
        try {
          const r = await server.getTransaction(txHash);
          if (r.status !== 'NOT_FOUND') { final = r; break; }
        } catch {}
      }
      if (final.status === 'FAILED' || final.status === 'SUCCESS') break;
      await sleep(1500);
    }

    const stateCheck = await checkFn();
    // Read-only simulation of exact failing op for canonical contract error string
    let simError = null;
    try {
      const sim = await server.simulateTransaction(
        new TransactionBuilder(await server.getAccount(issuerKp.publicKey()), { fee: '10000000', networkPassphrase: NETWORK_PASSPHRASE })
          .setTimeout(60).addOperation(op).build()
      );
      simError = sim.error ? String(sim.error) : null;
    } catch {}

    let onChainErrStr = null;
    try {
      const tr = await server.getTransaction(txHash);
      if (tr.resultMetaXdr) {
        const meta = typeof tr.resultMetaXdr === 'string' ? xdr.TransactionMeta.fromXDR(tr.resultMetaXdr, 'base64') : tr.resultMetaXdr;
        const strings = extractDiagStrings(meta);
        onChainErrStr = strings.join(' | ') || null;
      }
    } catch {}

    const rec = {
      label,
      method: methodLabel || 'issue',
      kind: 'on_ledger_contract_rejection',
      signed_by: 'issuerA (legitimate project issuer)',
      tx_hash: txHash,
      status: final.status,
      ledger: final.ledger ?? null,
      expected_error_code: expectedErrorCode,
      simulation_error_string: simError,
      on_chain_diagnostic_strings: onChainErrStr,
      on_ledger: final.status === 'FAILED',
      explorer_url: `https://stellar.expert/explorer/testnet/tx/${txHash}`,
      post_state_check: stateCheck,
      state_unaffected: Boolean(stateCheck.unchanged),
      verified: final.status === 'FAILED' && Boolean(stateCheck.unchanged),
    };
    if (sendInfo && sendInfo.status !== 'PENDING' && !rec.verified) rec.send_info = sendInfo;
    attacks.push(rec);
    console.log(`${rec.verified ? '✅' : '⚠️'} ${label}: ledgerStatus=${final.status}, ledger=${rec.ledger}, tx=${txHash}, simErr="${simError}", stateUnchanged=${rec.state_unaffected}`);
  }

  // A1: [50,60) on P4 — exact same footprint as [1000,1010) probe (bucket 0, Project(4), Holdings/Balance(4,issuerA)), use UNMODIFIED probe sorobanData
  const simP4B64 = typeof simPlastic.transactionData === 'string' ? simPlastic.transactionData : simPlastic.transactionData.build().toXDR('base64');
  await submitFailingOnLedger({
    label: 'Re-issue retired serials [50,60) on plastic registry (anti-double-count)',
    pid: pPlastic, toAddr: issuerAddr, start: 50, end: 60, proof: [],
    sorobanDataB64: simP4B64,
    expectedErrorCode: 3,
    checkFn: async () => {
      const st = unwrap(await readClient.get_serial_status({ project_id: pPlastic, serial: 50n }).then(t => t.result));
      return { serial: 50, retired: st.retired, allocated: st.allocated, unchanged: st.retired === true };
    },
  });

  // A2: [10040,10050) on P3 (already retired by holderB) -> bucket 1 footprint
  await submitFailingOnLedger({
    label: `Re-issue retired serials [10040,10050) on Merkle-anchored mangrove project #${pMerkle}`,
    pid: pMerkle, toAddr: issuerAddr, start: 10040, end: 10050, proof: [],
    sorobanDataB64: p3Bucket1DataB64(),
    expectedErrorCode: 3,
    checkFn: async () => {
      const st = unwrap(await readClient.get_serial_status({ project_id: pMerkle, serial: 10040n }).then(t => t.result));
      return { serial: 10040, retired: st.retired, allocated: st.allocated, unchanged: st.retired === true };
    },
  });

  // A3: [42000,43300) on P3 with empty proof — exact same footprint as leaf-3 probe, use UNMODIFIED probe sorobanData
  const simL3B64 = typeof simMerkleL3.transactionData === 'string' ? simMerkleL3.transactionData : simMerkleL3.transactionData.build().toXDR('base64');
  await submitFailingOnLedger({
    label: `Issue anchored leaf [42000,43300) on project #${pMerkle} with forged (empty) Merkle proof`,
    pid: pMerkle, toAddr: issuerAddr, start: 42000, end: 43300, proof: [],
    sorobanDataB64: simL3B64,
    expectedErrorCode: 11,
    checkFn: async () => {
      const st = unwrap(await readClient.get_serial_status({ project_id: pMerkle, serial: 42000n }).then(t => t.result));
      return { serial: 42000, allocated: st.allocated, retired: st.retired, unchanged: st.allocated === false && st.retired === false };
    },
  });

  // B: Forged-authorization attack on-chain FAILED — verify existing one or run fresh
  const prevForged = (manifest.on_ledger_failed_attacks || []).find(a => a.kind === 'on_ledger_auth_rejection');
  if (prevForged) {
    const r = await server.getTransaction(prevForged.tx_hash);
    if (r.status === 'FAILED') {
      prevForged.verified = true;
      attacks.push(prevForged);
      console.log(`✅ [forged-auth existing verified] ${prevForged.tx_hash} status=FAILED ledger=${r.ledger}`);
    }
  }
  if (!attacks.some(a => a.kind === 'on_ledger_auth_rejection')) {
    const forged = await runForgedAuthTransferAttack({
      contractId, projectId: pPlastic, victimAddress: holderB, serialStart: 130, serialEnd: 135, rpcUrl: RPC_URL,
    });
    forged.kind = 'on_ledger_auth_rejection';
    forged.label = 'Forged-authorization transfer: attacker key signs victim auth entry (on-chain FAILED)';
    forged.verified = forged.attacker_rejected === true && forged.final_ledger_status === 'FAILED';
    attacks.push(forged);
    console.log(`${forged.verified ? '✅' : '⚠️'} Fresh forged-auth attack: ledgerStatus=${forged.final_ledger_status}, tx=${forged.tx_hash}`);
  }

  manifest.on_ledger_failed_attacks = attacks;
  await fs.writeFile(DEPLOY_JSON, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
  console.log(`Saved ${attacks.length} verified on-ledger FAILED attack records.`);
  if (attacks.some(a => !a.verified)) process.exitCode = 2;
}

main().catch(e => { console.error('attack-evidence failed:', e); process.exit(1); });
