import crypto from 'node:crypto';
import {
  contract, rpc, Keypair, Networks, xdr, nativeToScVal, TransactionBuilder, authorizeEntry,
} from '@stellar/stellar-sdk';

export function sha256Buffer(input) {
  return crypto.createHash('sha256').update(input).digest();
}

export function sha256Hex(input) {
  return sha256Buffer(input).toString('hex');
}

export function toHex(buf) {
  return Buffer.from(buf).toString('hex');
}

export function fromHex(hex) {
  return Buffer.from(hex, 'hex');
}

/** SHA-256(0x00 || project_id u32 BE || start u64 BE || end u64 BE) */
export function leafHash(projectId, start, end) {
  const pid = Buffer.alloc(4);
  pid.writeUInt32BE(Number(projectId), 0);
  const s = Buffer.alloc(8);
  s.writeBigUInt64BE(BigInt(start), 0);
  const e = Buffer.alloc(8);
  e.writeBigUInt64BE(BigInt(end), 0);
  return sha256Buffer(Buffer.concat([Buffer.from([0x00]), pid, s, e]));
}

/** SHA-256(0x01 || min(a,b) || max(a,b)) */
export function combineHashes(a, b) {
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  const cmp = Buffer.compare(ba, bb);
  return sha256Buffer(Buffer.concat([Buffer.from([0x01]), cmp <= 0 ? ba : bb, cmp <= 0 ? bb : ba]));
}

export function buildMerkleTree(leaves) {
  if (!leaves.length) throw new Error('Merkle tree needs at least one leaf');
  let layer = leaves.map(l => Buffer.from(l));
  const levels = [layer];
  while (layer.length > 1) {
    const next = [];
    for (let i = 0; i < layer.length; i += 2) {
      const a = layer[i];
      const b = i + 1 < layer.length ? layer[i + 1] : a;
      next.push(combineHashes(a, b));
    }
    layer = next;
    levels.push(layer);
  }
  return { root: layer[0], levels };
}

export function buildMerkleProof(leaves, index) {
  const { levels } = buildMerkleTree(leaves);
  const proof = [];
  let idx = index;
  for (let l = 0; l < levels.length - 1; l++) {
    const layer = levels[l];
    const sibIdx = idx % 2 === 0 ? idx + 1 : idx - 1;
    const sib = sibIdx < layer.length ? layer[sibIdx] : layer[idx];
    proof.push(Buffer.from(sib));
    idx = Math.floor(idx / 2);
  }
  return proof;
}

export function verifyMerkleProofLocal(root, leaf, proof) {
  let cur = Buffer.from(leaf);
  for (const sib of proof) cur = combineHashes(cur, sib);
  return Buffer.compare(cur, Buffer.from(root)) === 0;
}

export async function makeClient(contractId, keypair, rpcUrl, networkPassphrase) {
  const { signTransaction, signAuthEntry } = contract.basicNodeSigner(keypair, networkPassphrase);
  return contract.Client.from({
    contractId,
    rpcUrl,
    networkPassphrase,
    publicKey: keypair.publicKey(),
    signTransaction,
    signAuthEntry,
    allowHttp: rpcUrl.startsWith('http://'),
  });
}

/** Convert BigInt / Buffer / nested structs into JSON-safe plain values. */
export function toJsonSafe(v) {
  if (typeof v === 'bigint') return v.toString();
  if (v == null || typeof v === 'number' || typeof v === 'string' || typeof v === 'boolean') return v;
  if (v && v.type === 'Buffer' && Array.isArray(v.data)) return Buffer.from(v.data).toString('hex');
  if (Buffer.isBuffer(v) || v instanceof Uint8Array) return Buffer.from(v).toString('hex');
  if (Array.isArray(v)) return v.map(toJsonSafe);
  if (typeof v === 'object') {
    const out = {};
    for (const [k, val] of Object.entries(v)) out[k] = toJsonSafe(val);
    return out;
  }
  return String(v);
}

export function unwrapContractResult(v) {
  if (v && typeof v === 'object') {
    if (typeof v.isOk === 'function') {
      if (!v.isOk()) throw new Error('Contract returned Err');
      return unwrapContractResult(v.value);
    }
    if (v.constructor?.name === 'Ok' && 'value' in v) return unwrapContractResult(v.value);
    if (v.constructor?.name === 'Err') {
      const errVal = v.error ?? v.value;
      const code = errVal && typeof errVal === 'object' ? JSON.stringify(toJsonSafe(errVal)) : String(errVal);
      throw new Error(`Contract returned Err(${code})`);
    }
  }
  return v;
}

/**
 * Live adversarial test: attacker keypair tries to transfer another holder's serials.
 * We bypass SDK's client-side verify() by passing a `signatureScVal` from an external signer
 * function (attacker's own keypair) to official `authorizeEntry`, then submit to Stellar network.
 * Returns honest, verifiable outcome (RPC rejection OR on-ledger FAILED), never faking a hash.
 */
export async function runForgedAuthTransferAttack({ contractId, projectId, victimAddress, serialStart, serialEnd, rpcUrl }) {
  const networkPassphrase = Networks.TESTNET;
  const server = new rpc.Server(rpcUrl, { allowHttp: rpcUrl.startsWith('http://') });
  const attacker = Keypair.random();
  const fbUrl = (process.env.STELLAR_FRIENDBOT_URL || 'https://friendbot.stellar.org').replace(/\/$/, '');
  let funded = false;
  for (let attempt = 0; attempt < 5 && !funded; attempt++) {
    try {
      await fetch(`${fbUrl}/?addr=${attacker.publicKey()}`);
      await server.getAccount(attacker.publicKey());
      funded = true;
    } catch {
      await new Promise(r => setTimeout(r, 1200 * (attempt + 1)));
    }
  }
  if (!funded) throw new Error('Could not fund fresh attacker test keypair via Friendbot');

  const attackerClient = await contract.Client.from({
    contractId,
    rpcUrl,
    networkPassphrase,
    publicKey: attacker.publicKey(),
    ...contract.basicNodeSigner(attacker, networkPassphrase),
    allowHttp: rpcUrl.startsWith('http://'),
  });
  const readClient = await contract.Client.from({
    contractId, rpcUrl, networkPassphrase, allowHttp: rpcUrl.startsWith('http://'),
  });

  const balBefore = (await (await readClient.balance_of({ project_id: projectId, owner: victimAddress })).result);
  const tx = await attackerClient.transfer({
    project_id: projectId, from: victimAddress, to: attacker.publicKey(), start: BigInt(serialStart), end: BigInt(serialEnd),
  });
  const requiredSigners = tx.needsNonInvokerSigningBy();

  const txObj = TransactionBuilder.fromXDR(tx.built.toXDR(), networkPassphrase);
  const validUntil = (await server.getLatestLedger()).sequence + 120;
  for (const op of txObj.operations) {
    if (!op.auth || !op.auth.length) continue;
    const nextAuth = [];
    for (const entry of op.auth) {
      const signed = await authorizeEntry(entry, async (_preimage, payload) => {
        const sig = attacker.sign(payload);
        const inner = nativeToScVal(
          { public_key: attacker.rawPublicKey(), signature: sig },
          { type: { public_key: ['symbol', null], signature: ['symbol', null] } }
        );
        return { signatureScVal: xdr.ScVal.scvVec([inner]), address: attacker.publicKey() };
      }, validUntil, networkPassphrase, victimAddress);
      nextAuth.push(signed);
    }
    op.auth = nextAuth;
  }
  txObj.sign(attacker);
  const expectedTxHash = txObj.hash().toString('hex');

  let rpcStatus = null;
  let rpcResultExcerpt = null;
  let finalStatus = null;
  let ledger = null;
  let confirmedTxHash = null;

  const sr = await server.sendTransaction(txObj);
  rpcStatus = sr.status;
  confirmedTxHash = sr.hash || expectedTxHash;
  if (sr.status === 'PENDING' || sr.status === 'DUPLICATE') {
    for (let i = 0; i < 15; i++) {
      await new Promise(r => setTimeout(r, 2000));
      try {
        const r = await server.getTransaction(confirmedTxHash);
        if (r.status !== 'NOT_FOUND') {
          finalStatus = r.status;
          ledger = r.ledger || null;
          break;
        }
      } catch { /* continue polling */ }
    }
  } else {
    // Rejected at RPC ingress — never entered a ledger
    finalStatus = `REJECTED_BY_RPC_INGRESS (${rpcStatus})`;
    if (sr.errorResultXdr) {
      const errObj = typeof sr.errorResultXdr === 'string'
        ? xdr.TransactionResult.fromXDR(sr.errorResultXdr, 'base64')
        : sr.errorResultXdr;
      rpcResultExcerpt = errObj.result().switch().name + ' / ' + (errObj.result().results ? 'operation failed' : 'tx-level failure');
    }
  }

  const balAfter = (await (await readClient.balance_of({ project_id: projectId, owner: victimAddress })).result);
  const success = finalStatus === 'SUCCESS';
  return {
    attack: 'Unauthorized transfer signed with attacker keypair instead of victim holder',
    project_id: projectId,
    victim: victimAddress,
    attacker: attacker.publicKey(),
    serial_range_attempted: [serialStart, serialEnd],
    simulation_required_signers: requiredSigners,
    rpc_send_status: rpcStatus,
    final_ledger_status: finalStatus,
    tx_hash: confirmedTxHash,
    on_ledger: finalStatus === 'FAILED' || finalStatus === 'SUCCESS',
    explorer_url: (finalStatus === 'FAILED' || finalStatus === 'SUCCESS') ? `https://stellar.expert/explorer/testnet/tx/${confirmedTxHash}` : null,
    ledger,
    victim_balance_before: String(balBefore),
    victim_balance_after: String(balAfter),
    victim_balance_unchanged: balBefore === balAfter,
    attacker_rejected: !success && balBefore === balAfter,
    rpc_result_detail: rpcResultExcerpt,
  };
}
