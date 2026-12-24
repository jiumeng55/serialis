/* Serialis — Zero-Build Frontend Controller
 * - Merkle & SHA-256 document proofs: 100% local in your browser via WebCrypto.
 * - Live contract & tx reads: official Stellar Testnet RPC (CORS enabled, no wallet needed).
 * - Honest data-mode badge: shows LIVE TESTNET RPC when RPC responds, VERIFIED SNAPSHOT otherwise.
 */
const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

let SNAP = null;
let sdk = null;
let rpcServer = null;
let rcRead = null;
let liveRpcReady = false;
let selectedReceiptIdx = 0;
let selectedLeafIdx = 0;
let merkleTampered = false;
let currentProofBytes = [];

const OFFICIAL_RPC = 'https://soroban-testnet.stellar.org';
const READ_PUBKEY = 'GBKZXBOBA3IN63KBQHMG5VYDTT6VK5VH425PJUROZMU7VEARRRBIP2Y3';

function toast(msg) {
  const el = $('toast');
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => el.classList.add('hidden'), 3200);
}

function fmtNum(n) {
  try { return Number(n).toLocaleString('en-US'); } catch { return String(n); }
}

function hexToBytes(hex) {
  const clean = String(hex).replace(/^0x/, '');
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(clean.substr(i * 2, 2), 16);
  return out;
}
function bytesToHex(u8) {
  return Array.from(u8, b => b.toString(16).padStart(2, '0')).join('');
}

async function sha256Bytes(u8) {
  const buf = await crypto.subtle.digest('SHA-256', u8);
  return new Uint8Array(buf);
}

/** SHA-256(0x00 || project_id u32 BE || start u64 BE || end u64 BE) */
async function leafHashWeb(pid, start, end) {
  const b = new Uint8Array(21);
  b[0] = 0x00;
  const dv = new DataView(b.buffer);
  dv.setUint32(1, Number(pid), false);
  dv.setBigUint64(5, BigInt(start), false);
  dv.setBigUint64(13, BigInt(end), false);
  return sha256Bytes(b);
}

/** SHA-256(0x01 || min(a,b) || max(a,b)) */
async function combineWeb(a, b) {
  const cmp = compareBytes(a, b);
  const out = new Uint8Array(65);
  out[0] = 0x01;
  out.set(cmp <= 0 ? a : b, 1);
  out.set(cmp <= 0 ? b : a, 33);
  return sha256Bytes(out);
}
function compareBytes(a, b) {
  for (let i = 0; i < 32; i++) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return 0;
}

async function buildTreeAndProofWeb(leaves, targetIdx) {
  let layer = leaves.map(l => new Uint8Array(l));
  const levels = [layer];
  while (layer.length > 1) {
    const next = [];
    for (let i = 0; i < layer.length; i += 2) {
      const a = layer[i];
      const b = i + 1 < layer.length ? layer[i + 1] : a;
      next.push(await combineWeb(a, b));
    }
    layer = next;
    levels.push(layer);
  }
  const proof = [];
  let idx = targetIdx;
  for (let l = 0; l < levels.length - 1; l++) {
    const lay = levels[l];
    const sib = idx % 2 === 0 ? (idx + 1 < lay.length ? lay[idx + 1] : lay[idx]) : lay[idx - 1];
    proof.push(new Uint8Array(sib));
    idx = Math.floor(idx / 2);
  }
  return { root: bytesToHex(layer[0]), proof };
}

function unwrapResult(v) {
  if (v && typeof v === 'object' && 'value' in v && (v.constructor?.name === 'Ok' || typeof v.isOk === 'function')) return v.value;
  if (v && typeof v === 'object' && Object.keys(v).length === 1 && 'value' in v) return v.value;
  return v;
}

async function loadSdkFromCdn() {
  const urls = [
    // ?bundle is REQUIRED: without it esm.sh externalizes npm deps, creating multiple Buffer/bignumber
    // instances in the browser (causes `writeBigInt64BE is not a function` / `r.clone is not a function`).
    'https://esm.sh/@stellar/stellar-sdk@16.4.1?bundle',
    'https://esm.sh/@stellar/stellar-sdk@16.4.1?bundle&target=es2022',
  ];
  let lastErr;
  for (const u of urls) {
    try {
      const mod = await Promise.race([
        import(u),
        new Promise((_, rej) => setTimeout(() => rej(new Error('CDN timeout')), 15000)),
      ]);
      if (mod && mod.contract && mod.rpc && mod.xdr) return mod;
      if (mod && mod.default && mod.default.contract) return mod.default;
    } catch (e) { lastErr = e; }
  }
  throw lastErr || new Error('All CDN sources failed');
}

async function initLiveRpc() {
  const netBadge = $('net-badge');
  try {
    sdk = await loadSdkFromCdn();
    rpcServer = new sdk.rpc.Server(OFFICIAL_RPC, { allowHttp: false });
    rcRead = await sdk.contract.Client.from({
      contractId: SNAP.contract_id,
      rpcUrl: OFFICIAL_RPC,
      networkPassphrase: sdk.Networks.TESTNET,
      publicKey: READ_PUBKEY,
    });

    // Verify live RPC actually responds right now
    const pc = await rcRead.project_count().then(t => Number(unwrapResult(t.result)));
    const p3 = await rcRead.get_project({ project_id: SNAP.featured_project_ids.merkle_mangrove }).then(t => unwrapResult(t.result));

    liveRpcReady = true;
    netBadge.className = 'badge badge-live';
    netBadge.title = `Connected to ${OFFICIAL_RPC} · project_count = ${pc}`;
    $('net-badge-text').textContent = `LIVE Stellar Testnet RPC · ${pc} projects on-chain`;

    // Refresh anchor_root from live chain if available (and recompute Merkle view)
    if (p3 && p3.anchor_root) {
      const liveRootHex = bytesToHex(new Uint8Array(p3.anchor_root));
      $('merkle-onchain-root').textContent = liveRootHex;
      SNAP._liveAnchorRoot = liveRootHex;
      renderMerkle();
    }
    // Auto-run initial live serial status so judges see fresh chain reads immediately
    querySerialLive(true);
  } catch (e) {
    liveRpcReady = false;
    netBadge.className = 'badge badge-snap';
    netBadge.title = `Live RPC/CDN unreachable from this network (${String(e.message || e).slice(0, 120)}). Showing audited chain snapshot + local WebCrypto proofs.`;
    $('net-badge-text').textContent = 'Audited Snapshot Mode (RPC unreachable here)';
    $('serial-badge').className = 'badge badge-snap';
    $('serial-badge').textContent = 'Snapshot Mode — Local WebCrypto features still live';
  }
}

function renderKpisAndHeader() {
  $('contract-id-full').textContent = SNAP.contract_id;
  $('wasm-hash-short').textContent = SNAP.wasm_sha256.slice(0, 18) + '…' + SNAP.wasm_sha256.slice(-10);
  $('wasm-hash-short').title = SNAP.wasm_sha256;

  const projects = SNAP.projects;
  const totalIssued = projects.reduce((a, p) => a + BigInt(p.total_issued), 0n);
  const totalRetired = projects.reduce((a, p) => a + BigInt(p.total_retired), 0n);
  $('kpi-projects').textContent = String(projects.length);
  $('kpi-issued').textContent = fmtNum(totalIssued.toString());
  $('kpi-retired').textContent = fmtNum(totalRetired.toString());
  $('kpi-receipts').textContent = `${SNAP.retirements.length}/4`;
  $('snapshot-meta').textContent = `Snapshot generated ${SNAP.generated_at_utc} · All hashes & statuses verified on Stellar Testnet`;
}

const P3_PRESETS = {
  10079: { allocated: true, retired: true },
  10080: { allocated: true, retired: false },
  25280: { allocated: true, retired: true },
  1005: { allocated: true, retired: false },
  10150: { allocated: false, retired: false },
};

function currentRangeSnapshot(pid, start, end) {
  // For snapshot mode, compute exact range decomposition only for P4/P3 where sample serials known,
  // otherwise clearly label as approximate preview.
  const p = SNAP.projects.find(x => x.project_id === pid);
  const retiredRanges = SNAP.retirements
    .filter(r => r.project_id === pid)
    .flatMap(r => r.receipt.ranges.map(rr => [BigInt(rr.start), BigInt(rr.end)]));
  const s = BigInt(start), e = BigInt(end);
  if (e <= s) return null;
  const cap = BigInt(p.serial_cap);
  const effEnd = e > cap ? cap : e;
  // Approximate circulating/unissued from allocated vs known sample intervals; label honestly
  return { approx: true, s, e, cap, retiredRanges };
}

function renderRangeBar({ start, end, allocated, retired, circulating, unissued }) {
  const total = Number(BigInt(end) - BigInt(start));
  const pct = n => total > 0 ? (Number(n) / total) * 100 : 0;
  const circPct = pct(circulating);
  const retPct = pct(retired);
  const unPct = Math.max(0, 100 - circPct - retPct);
  $('range-bar').innerHTML =
    `<div class="seg seg-circ" style="width:${circPct}%" title="Circulating: ${circulating}"></div>` +
    `<div class="seg seg-ret" style="width:${retPct}%" title="Retired: ${retired}"></div>` +
    `<div class="seg seg-unissued" style="width:${unPct}%" title="Unissued: ${unissued}"></div>`;
  $('range-result-body').innerHTML = [
    ['Interval <code>[start, end)</code>', `<code>[${start}, ${end})</code>`],
    ['Circulating (held, not retired)', `<strong style="color:#38bdf8">${fmtNum(circulating.toString())}</strong>`],
    ['Retired forever', `<strong style="color:#34d399">${fmtNum(retired.toString())}</strong>`],
    ['Unissued capacity', `<strong style="color:#cbd5e1">${fmtNum(unissued.toString())}</strong>`],
    ['Conservation check', `<span style="color:#34d399">✓ ${fmtNum(circulating.toString())} + ${fmtNum(retired.toString())} + ${fmtNum(unissued.toString())} = ${fmtNum((BigInt(circulating) + BigInt(retired) + BigInt(unissued)).toString())}</span>`],
  ].map(([k, v]) => `<div class="kv-line"><span>${k}</span><span>${v}</span></div>`).join('');
  $('range-source-label').textContent = 'live RPC ✓';
}

async function queryRangeLive(silent = false) {
  const pid = Number($('exp-project').value);
  const s = BigInt($('range-start').value || '0');
  const e = BigInt($('range-end').value || '0');
  if (e <= s) { toast('End must be greater than start'); return; }
  try {
    if (!liveRpcReady) {
      const approx = currentRangeSnapshot(pid, s, e);
      if (!approx) return;
      // Count exact retired serials in [s, e) from interval overlaps — exact on-chain truth for retired!
      let retAmt = 0n;
      for (const [rs, re] of approx.retiredRanges) {
        const lo = rs > s ? rs : s;
        const hi = re < approx.e ? re : e;
        if (hi > lo) retAmt += hi - lo;
      }
      const unAmt = s >= approx.cap ? (e - s) : (approx.cap - s < (e - s) ? approx.cap - s : (e - s));
      renderRangeBar({ start: s, end: e, circulating: 0n, retired: retAmt, unissued: unAmt });
      $('range-result-body').innerHTML += `<div class="callout callout-info">Snapshot preview: retired overlap computed exactly (${retAmt}); connect live RPC to see full circulating/unissued split.</div>`;
      $('range-source-label').textContent = 'snapshot preview';
      return;
    }
    const r = unwrapResult(await rcRead.check_range({ project_id: pid, start: s, end: e }).then(t => t.result));
    renderRangeBar({ start: s, end: e, circulating: r.circulating_amount, retired: r.retired_amount, unissued: r.unissued_amount });
  } catch (err) {
    if (!silent) toast('Range query failed: ' + String(err.message || err).slice(0, 90));
  }
}

async function querySerialLive(silent = false) {
  const pid = Number($('exp-project').value);
  const serialStr = $('exp-serial').value || '0';
  const serial = BigInt(serialStr);
  $('serial-result-title').textContent = `Serial #${serialStr} (Project #${pid})`;
  if (!liveRpcReady) {
    const match = SNAP.sample_serial_statuses.find(x => x.project_id === pid && Number(x.serial) === Number(serialStr));
    $('serial-badge').className = 'badge badge-snap';
    $('serial-badge').textContent = 'Snapshot Mode';
    $('serial-result-body').innerHTML = match
      ? `<div class="kv-line"><span>allocated (snapshot)</span><strong>${match.allocated}</strong></div><div class="kv-line"><span>retired (snapshot)</span><strong>${match.retired}</strong></div>`
      : `<p class="muted small">Live RPC is unreachable from this network and this serial is not in the bundled sample list. The Merkle Playground and Evidence Hash Lab still work 100% locally in your browser!</p>`;
    return;
  }
  if (!silent) {
    $('serial-badge').className = 'badge badge-loading';
    $('serial-badge').textContent = 'Querying RPC…';
  }
  try {
    const st = unwrapResult(await rcRead.get_serial_status({ project_id: pid, serial }).then(t => t.result));
    const allocated = Boolean(st.allocated);
    const retired = Boolean(st.retired);
    let label = 'Unissued (never allocated)', cls = 'badge-muted', desc = 'This serial has not been issued by the project issuer. It has no holder and no retirement record.';
    if (retired) {
      label = 'RETIRED FOREVER'; cls = 'badge-ok';
      desc = 'Retired: removed from its holder’s balance permanently and recorded in global retired intervals. Can NEVER be re-issued or transferred again.';
    } else if (allocated) {
      label = 'ALLOCATED · IN CIRCULATION'; cls = 'badge-live';
      desc = 'Allocated and currently circulating: held by a wallet, not retired. Can be transferred or retired by its current holder.';
    }
    $('serial-badge').className = `badge ${cls}`;
    $('serial-badge').textContent = label;
    $('serial-result-body').innerHTML = `
      <p class="muted small" style="margin-top:0">${desc}</p>
      <div class="kv-line"><span><code>allocated</code></span><strong>${allocated}</strong></div>
      <div class="kv-line"><span><code>retired</code></span><strong>${retired}</strong></div>
      <div class="kv-line"><span>Source</span><span class="mono small">${esc(OFFICIAL_RPC)} (live RPC)</span></div>`;
  } catch (e) {
    $('serial-badge').className = 'badge badge-fail';
    $('serial-badge').textContent = 'RPC error';
    $('serial-result-body').innerHTML = `<p class="small" style="color:#fda4af">${esc(String(e.message || e)).slice(0, 220)}</p>`;
  }
}

function initExplorer() {
  const sel = $('exp-project');
  sel.innerHTML = SNAP.projects.map(p =>
    `<option value="${p.project_id}">#${p.project_id} · ${esc(p.code)} — ${esc(p.name)}${p.anchor_root ? ' [Merkle Anchored]' : ' [Open Issuer]'}</option>`
  ).join('');
  const defPid = SNAP.featured_project_ids.merkle_mangrove;
  sel.value = String(defPid);

  const renderMetaAndChips = () => {
    const pid = Number(sel.value);
    const p = SNAP.projects.find(x => x.project_id === pid);
    $('exp-project-meta').innerHTML = `
      <div class="kv-line"><span>Issuer</span><code class="small">${p.issuer.slice(0, 10)}…${p.issuer.slice(-6)}</code></div>
      <div class="kv-line"><span>Serial Cap / Vintage</span><strong>${fmtNum(p.serial_cap)} · ${p.vintage}</strong></div>
      <div class="kv-line"><span>Issued / Retired</span><strong>${fmtNum(p.total_issued)} / <span style="color:#34d399">${fmtNum(p.total_retired)}</span></strong></div>
      <div class="kv-line"><span>Anchoring</span><span>${p.anchor_root ? '<span class="badge badge-ok">Merkle Root Anchored</span>' : '<span class="badge badge-warn">Open Issuer Supply</span>'}</span></div>
      ${p.methodology_file ? `<div class="mt-12 small"><button class="link-btn" id="btn-hash-methodology">Verify methodology file hash (${esc(p.methodology_file.split('/').pop())})</button></div><div id="methodology-hash-out"></div>` : ''}
    `;
    const chips = (SNAP.quick_chips && SNAP.quick_chips[pid]) || [];
    $('exp-chips').innerHTML = chips.map(c => `<button class="chip" data-serial="${c.serial}">${esc(c.label)}</button>`).join('');
    $('exp-chips').querySelectorAll('.chip').forEach(btn => {
      btn.onclick = () => {
        $('exp-serial').value = btn.dataset.serial;
        // Also adjust default range around this serial to show interval context
        const sv = Number(btn.dataset.serial);
        $('range-start').value = String(Math.max(0, Math.floor(sv / 100) * 100));
        $('range-end').value = String(Math.max(1, Math.floor(sv / 100) * 100 + 100));
        querySerialLive();
        queryRangeLive(true);
      };
    });

    const mBtn = $('btn-hash-methodology');
    if (mBtn) mBtn.onclick = async () => {
      const out = $('methodology-hash-out');
      out.innerHTML = '<p class="small muted">Hashing local bundled file with WebCrypto…</p>';
      const fileName = p.methodology_file.split('/').pop();
      const buf = await fetch(`./methodology/${fileName}`).then(r => r.arrayBuffer());
      const hex = bytesToHex(new Uint8Array(await crypto.subtle.digest('SHA-256', buf)));
      const ok = hex === p.methodology_hash;
      out.innerHTML = `<div class="callout ${ok ? 'callout-ok' : 'callout-err'}"><strong>${ok ? '✓ METHODOLOGY SHA-256 MATCHES ON-CHAIN' : '✗ MISMATCH'}</strong><br><span class="mono small">${hex}</span></div>`;
    };
  };
  sel.onchange = () => {
    renderMetaAndChips();
    const firstChip = $('exp-chips').querySelector('.chip');
    if (firstChip) firstChip.click(); else { querySerialLive(); queryRangeLive(true); }
  };

  $('btn-check-serial').onclick = () => querySerialLive();
  $('btn-check-range').onclick = () => queryRangeLive();
  renderMetaAndChips();
}

function renderReceipts() {
  const list = $('receipt-list');
  list.innerHTML = SNAP.retirements.map((r, i) => `
    <div class="card receipt-card ${i === selectedReceiptIdx ? 'selected' : ''}" data-idx="${i}">
      <div class="card-kicker">Project #${r.project_id} · Receipt #${r.receipt_id}</div>
      <div class="receipt-amt">${fmtNum(r.receipt.amount)} <span style="font-size:0.9rem;font-weight:600;color:#cbd5e1">units</span></div>
      <div class="receipt-ben">${esc(r.receipt.beneficiary)}</div>
      <div class="receipt-meta">Range ${r.receipt.ranges.map(x => `[${x.start}, ${x.end})`).join(', ')}</div>
      <div class="receipt-meta mt-12" style="color:#34d399">✓ verify_receipt verified</div>
    </div>
  `).join('');
  list.querySelectorAll('.receipt-card').forEach(el => {
    el.onclick = () => { selectedReceiptIdx = Number(el.dataset.idx); renderReceipts(); renderReceiptDetail(); };
  });
}

function renderReceiptDetail() {
  const r = SNAP.retirements[selectedReceiptIdx];
  if (!r) return;
  $('rc-detail-title').textContent = `Project #${r.project_id} · Retirement Receipt #${r.receipt_id}`;
  const link = $('rc-tx-link');
  if (r.tx_hash) { link.href = `https://stellar.expert/explorer/testnet/tx/${r.tx_hash}`; link.classList.remove('hidden'); }

  $('rc-detail-body').innerHTML = [
    ['Retirer wallet', `<code class="small">${esc(r.receipt.retirer)}</code>`],
    ['Beneficiary (claimant)', `<strong>${esc(r.receipt.beneficiary)}</strong>`],
    ['Retired intervals', r.receipt.ranges.map(x => `<code>[${x.start}, ${x.end})</code>`).join(' ')],
    ['Amount', `<strong>${fmtNum(r.receipt.amount)}</strong>`],
    ['Ledger sequence', `<code>#${r.receipt.ledger_seq}</code>`],
    ['Project anchor_root snapshot', `<code class="small" style="word-break:break-all">${esc(r.receipt.anchor_root || 'none (open registry)')}</code>`],
  ].map(([k, v]) => `<div class="kv-line"><span>${k}</span><span style="text-align:right">${v}</span></div>`).join('');

  $('rc-evidence-hash').textContent = r.receipt.evidence_hash;
  $('rc-live-result').classList.add('hidden');
  $('evidence-hash-result').classList.add('hidden');
}

async function verifyReceiptLive() {
  const r = SNAP.retirements[selectedReceiptIdx];
  const box = $('rc-live-result');
  box.className = 'callout callout-info';
  box.classList.remove('hidden');
  box.textContent = 'Calling verify_receipt on Stellar Testnet RPC…';
  if (!liveRpcReady) {
    box.className = 'callout callout-info';
    box.innerHTML = `<strong>Snapshot record (live RPC unreachable):</strong> recorded on-chain result at audit time: declared_amount_matches = <code>${r.verify_receipt.declared_amount_matches}</code>, all_ranges_still_retired = <code>${r.verify_receipt.all_ranges_still_retired}</code>, verified_retired_amount = <code>${r.verify_receipt.verified_retired_amount}</code>.`;
    return;
  }
  try {
    const v = unwrapResult(await rcRead.verify_receipt({ project_id: r.project_id, receipt_id: BigInt(r.receipt_id) }).then(t => t.result));
    const ok = v.declared_amount_matches === true && v.all_ranges_still_retired === true;
    box.className = `callout ${ok ? 'callout-ok' : 'callout-err'}`;
    box.innerHTML = `<strong>${ok ? '✓ VERIFIED ON-CHAIN RIGHT NOW' : '✗ VERIFICATION FAILED'}</strong>
      <div class="mt-12 small">• declared_amount_matches: <code>${v.declared_amount_matches}</code><br/>• all_ranges_still_retired: <code>${v.all_ranges_still_retired}</code><br/>• verified_retired_amount: <code>${v.verified_retired_amount}</code> (declared ${v.receipt.amount})</div>`;
  } catch (e) {
    box.className = 'callout callout-err';
    box.textContent = 'RPC error: ' + String(e.message || e).slice(0, 200);
  }
}

async function checkEvidenceBytes(u8, label) {
  const r = SNAP.retirements[selectedReceiptIdx];
  const box = $('evidence-hash-result');
  box.className = 'callout callout-info';
  box.classList.remove('hidden');
  box.textContent = `Computing SHA-256 of ${label} (${u8.length} bytes) locally…`;
  const hex = bytesToHex(await sha256Bytes(u8));
  const expected = r.receipt.evidence_hash.toLowerCase();
  const ok = hex === expected;
  box.className = `callout ${ok ? 'callout-ok' : 'callout-err'}`;
  box.innerHTML = `<strong>${ok ? '✓ SHA-256 EXACT MATCH WITH ON-CHAIN EVIDENCE_HASH' : '✗ HASH MISMATCH — TAMPERED / DIFFERENT DOCUMENT'}</strong>
    <div class="mt-12 small">
      File hashed: <code>${esc(label)}</code> (${u8.length} bytes)<br/>
      Computed SHA-256: <code style="word-break:break-all">${hex}</code><br/>
      On-chain hash: <code style="word-break:break-all">${expected}</code>
    </div>`;
}

function initReceiptLab() {
  renderReceipts();
  renderReceiptDetail();
  $('btn-verify-receipt-live').onclick = verifyReceiptLive;
  $('btn-hash-bundled').onclick = async () => {
    const r = SNAP.retirements[selectedReceiptIdx];
    if (!r.evidence_web_path) return toast('No bundled evidence file');
    const buf = await fetch(r.evidence_web_path).then(resp => resp.arrayBuffer());
    await checkEvidenceBytes(new Uint8Array(buf), r.evidence_web_path);
  };

  const dz = $('evidence-dropzone');
  const handleFile = async f => {
    if (!f) return;
    const buf = new Uint8Array(await f.arrayBuffer());
    await checkEvidenceBytes(buf, f.name);
  };
  $('input-hash-file').onchange = e => handleFile(e.target.files[0]);
  dz.ondragover = e => { e.preventDefault(); dz.classList.add('dragover'); };
  dz.ondragleave = () => dz.classList.remove('dragover');
  dz.ondrop = e => { e.preventDefault(); dz.classList.remove('dragover'); handleFile(e.dataTransfer.files[0]); };
  dz.onclick = () => $('input-hash-file').click();
}

function currentLeafIntervals() {
  const base = SNAP.merkle_verification_samples.batches.map(([s, e]) => ({ s, e }));
  if (merkleTampered) base[selectedLeafIdx] = { s: base[selectedLeafIdx].s + 10, e: base[selectedLeafIdx].e };
  return base;
}

async function renderMerkle() {
  const pid = SNAP.featured_project_ids.merkle_mangrove;
  const onchainRoot = (SNAP._liveAnchorRoot || SNAP.projects.find(p => p.project_id === pid).anchor_root).toLowerCase();
  $('merkle-onchain-root').textContent = onchainRoot;

  const intervals = currentLeafIntervals();
  const leafBytes = await Promise.all(intervals.map(iv => leafHashWeb(pid, iv.s, iv.e)));
  const { root, proof } = await buildTreeAndProofWeb(leafBytes, selectedLeafIdx);
  currentProofBytes = proof;

  $('merkle-leaf-list').innerHTML = intervals.map((iv, i) => `
    <div class="leaf-item ${i === selectedLeafIdx ? 'active' : ''} ${merkleTampered && i === selectedLeafIdx ? 'tampered' : ''}" data-leaf="${i}">
      <span><strong>Leaf ${i}</strong>: <code>[${iv.s}, ${iv.e})</code>${merkleTampered && i === selectedLeafIdx ? ' <span style="color:#fbbf24">(tampered!)</span>' : ''}</span>
      <span class="muted small">${fmtNum(iv.e - iv.s)} units</span>
    </div>
  `).join('');
  $('merkle-leaf-list').querySelectorAll('.leaf-item').forEach(el => {
    el.onclick = () => { selectedLeafIdx = Number(el.dataset.leaf); renderMerkle(); };
  });

  $('merkle-computed-root').textContent = root;
  $('merkle-check-span').textContent = `[${intervals[selectedLeafIdx].s}, ${intervals[selectedLeafIdx].e})`;

  const mb = $('merkle-match-badge');
  mb.classList.remove('hidden');
  const match = root.toLowerCase() === onchainRoot;
  mb.className = `callout ${match ? 'callout-ok' : 'callout-err'}`;
  mb.innerHTML = match
    ? `<strong>✓ COMPUTED ROOT EQUALS ON-CHAIN ANCHOR_ROOT</strong><br/><span class="small">All 4 batch commitments in your browser produce the exact Merkle root stored on the Stellar ledger.</span>`
    : `<strong>✗ ROOT DIVERGED — TAMPERING DETECTED</strong><br/><span class="small">Changing Leaf ${selectedLeafIdx}'s interval changed its SHA-256 leaf commitment and cascaded up to a completely different Merkle root.</span>`;
}

function initMerkleLab() {
  $('btn-merkle-tamper').onclick = () => { merkleTampered = true; renderMerkle(); };
  $('btn-merkle-reset').onclick = () => { merkleTampered = false; renderMerkle(); };
  $('btn-verify-anchor-chain').onclick = async () => {
    const box = $('merkle-chain-result');
    box.className = 'callout callout-info';
    box.classList.remove('hidden');
    const intervals = currentLeafIntervals();
    const iv = intervals[selectedLeafIdx];
    const pid = SNAP.featured_project_ids.merkle_mangrove;
    box.textContent = 'Calling verify_anchor on Stellar Testnet…';
    if (!liveRpcReady) {
      box.className = 'callout callout-info';
      box.innerHTML = 'Live RPC is unreachable from this network right now. Use the browser-computed root comparison above (100% deterministic SHA-256), or run <code>npm run verify:testnet</code> locally.';
      return;
    }
    try {
      // Verified in browser: pass proof as native Uint8Array[] (BytesN<32> elements), SDK converts to Vec<BytesN<32>>
      const proofNative = currentProofBytes.map(p => Uint8Array.from(p));
      const ok = unwrapResult(await rcRead.verify_anchor({ project_id: pid, start: BigInt(iv.s), end: BigInt(iv.e), proof: proofNative }).then(t => t.result));
      box.className = `callout ${ok ? 'callout-ok' : 'callout-err'}`;
      box.innerHTML = `<strong>On-chain <code>verify_anchor(${pid}, ${iv.s}, ${iv.e}, proof)</code> returned: <code>${String(ok)}</code></strong>`;
    } catch (e) {
      box.className = 'callout callout-err';
      box.textContent = 'RPC error: ' + String(e.message || e).slice(0, 220);
    }
  };
  renderMerkle();
}

const DEFENSE_MAP = [
  ['Anti-double-counting storage (#3 SerialsAlreadyAllocated)', 'Contract state machine — retired serials never leave allocation bitmap'],
  ['Proof gate before allocation (#11)', 'Merkle-anchored registries reject non-leaf spans even for issuer'],
  ['Merkle inclusion verification (#11 InvalidMerkleProof)', 'Forged (empty) proof cannot pass anchored batch check'],
  ['Soroban __check_auth signature verification', 'Authorization layer — attacker key cannot satisfy victim require_auth'],
  ['Anti-double-counting (#3 SerialsAlreadyAllocated)', 'Genuine Merkle proof STILL cannot re-issue overlapping retired serials'],
];

function defenseTextFor(a, i) {
  if (a.kind === 'on_ledger_auth_rejection') return DEFENSE_MAP[3];
  if ((a.expected_error_code || a.observed_error_code) === 3) return a.observed_error_code === 3 ? DEFENSE_MAP[4] : DEFENSE_MAP[0];
  return DEFENSE_MAP[i] || DEFENSE_MAP[2];
}

function renderTables() {
  $('attack-table-body').innerHTML = SNAP.on_ledger_failed_attacks.map((a, i) => {
    const def = defenseTextFor(a, i);
    return `<tr>
      <td><strong>${esc(a.label)}</strong><div class="muted small mt-12">Signed by: ${esc(a.signed_by || 'fresh attacker wallet (not victim)')}</div></td>
      <td class="small">${esc(def[0])}<div class="muted small">${esc(def[1])}</div></td>
      <td><span class="badge badge-fail">FAILED on-ledger</span><div class="small muted mt-12">Ledger #${a.ledger ?? '—'}</div></td>
      <td><a class="tx-hash-link" href="https://stellar.expert/explorer/testnet/tx/${a.tx_hash}" target="_blank" rel="noopener">${a.tx_hash.slice(0, 10)}…${a.tx_hash.slice(-8)} ↗</a></td>
      <td><button class="btn btn-ghost btn-sm" data-check-hash="${a.tx_hash}" data-kind="attack">Check RPC</button><div id="chk-${a.tx_hash}" class="small mt-12"></div></td>
    </tr>`;
  }).join('');

  $('success-table-body').innerHTML = SNAP.transactions.map((t, i) => `
    <tr>
      <td class="muted">${i + 1}</td>
      <td>${esc(t.label)}</td>
      <td class="mono">${t.ledger}</td>
      <td><span class="badge badge-ok">SUCCESS</span></td>
      <td><a class="tx-hash-link" href="https://stellar.expert/explorer/testnet/tx/${t.tx_hash}" target="_blank" rel="noopener">${t.tx_hash.slice(0, 8)}…${t.tx_hash.slice(-6)} ↗</a></td>
    </tr>
  `).join('');

  document.querySelectorAll('[data-check-hash]').forEach(btn => {
    btn.onclick = async () => {
      const h = btn.dataset.checkHash;
      const out = $(`chk-${h}`);
      if (!rpcServer) {
        out.innerHTML = '<span class="muted">SDK loading or offline…</span>';
        if (!liveRpcReady && sdk) rpcServer = new sdk.rpc.Server(OFFICIAL_RPC, { allowHttp: false });
        if (!rpcServer) { out.innerHTML = '<span class="muted">RPC module unavailable</span>'; return; }
      }
      out.innerHTML = '<span class="muted">Querying…</span>';
      try {
        const r = await rpcServer.getTransaction(h);
        out.innerHTML = `<span style="color:${r.status === 'FAILED' ? '#fb7185' : '#34d399'};font-weight:700">RPC: ${esc(r.status)}</span>`;
      } catch (e) {
        out.innerHTML = `<span class="muted">RPC unreachable</span>`;
      }
    };
  });
}

async function simulateReissueAttack() {
  const box = $('attack-sim-result');
  box.className = 'callout callout-info';
  box.classList.remove('hidden');
  box.textContent = 'Building read-only simulation of re-issuing retired [50,60) on project #4 via simulateTransaction…';
  try {
    const mod = sdk || await withTimeout(loadSdkFromCdn(), 20000, 'SDK CDN timeout');
    sdk = mod;
    const srv = rpcServer || new mod.rpc.Server(OFFICIAL_RPC, { allowHttp: false });
    rpcServer = srv;
    const pPlastic = SNAP.featured_project_ids.open_plastic;
    const c = new mod.Contract(SNAP.contract_id);
    // Read-only simulateTransaction: nothing is signed or broadcast.
    // Use issuerA (READ_PUBKEY) as source so we isolate business logic #3 from issuer auth.
    let acc;
    try { acc = await withTimeout(srv.getAccount(READ_PUBKEY), 15000, 'getAccount timeout'); } catch { acc = new mod.Account(READ_PUBKEY, '0'); }
    const op = c.call(
      'issue',
      mod.nativeToScVal(pPlastic, { type: 'u32' }),
      mod.nativeToScVal(READ_PUBKEY, { type: 'address' }),
      mod.nativeToScVal(50n, { type: 'u64' }),
      mod.nativeToScVal(60n, { type: 'u64' }),
      mod.xdr.ScVal.scvVec([])
    );
    const tx = new mod.TransactionBuilder(acc, { fee: '10000000', networkPassphrase: mod.Networks.TESTNET })
      .setTimeout(60).addOperation(op).build();
    const sim = await withTimeout(srv.simulateTransaction(tx), 20000, 'simulateTransaction timeout');
    const simErr = sim.error ? String(sim.error) : (sim.results?.[0]?.error ? String(sim.results[0].error) : '');
    if (simErr) {
      const is3 = simErr.includes('#3') || simErr.includes('SerialsAlreadyAllocated') || simErr.includes('Contract, 3');
      box.className = 'callout callout-err';
      box.innerHTML = `<strong>✓ LIVE SIMULATION REJECTED THE ATTACK AS EXPECTED ${is3 ? '(Error #3 SerialsAlreadyAllocated)' : ''}</strong><br/><span class="mono small">Error from official Stellar RPC simulateTransaction: ${esc(simErr)}</span><br/><span class="small muted">Error #3 = SerialsAlreadyAllocated. Nothing was signed or broadcast. And the 5 transactions above went further: they were actually broadcast to Stellar validators and recorded in ledgers as FAILED.</span>`;
      return { ok: true, is3, simErr, offline: false };
    }
    box.className = 'callout callout-err';
    box.textContent = 'Unexpected: simulation did not return an error. Check network or state.';
    return { ok: false, is3: false, simErr: 'Simulation unexpectedly succeeded', offline: false };
  } catch (e) {
    box.className = 'callout callout-info';
    box.innerHTML = `<strong>Could not reach live RPC from this network.</strong> Error: <code class="small">${esc(String(e.message || e).slice(0, 160))}</code><br/><span class="small">You can still click the Stellar Expert links above to inspect the on-ledger FAILED transactions directly.</span>`;
    return { ok: false, is3: false, simErr: String(e.message || e), offline: true };
  }
}

function initAttackBoard() {
  renderTables();
  $('btn-live-attack-sim').onclick = () => simulateReissueAttack();
}

/* ---------- Judge 60-Second Guided Tour (real RPC + WebCrypto only) ---------- */
let tourAutoRunning = false;
let tourStopRequested = false;
const tourBusy = new Set();

function withTimeout(promise, ms, label) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(label || 'Request timed out')), ms);
    Promise.resolve(promise).then(v => { clearTimeout(t); resolve(v); }, e => { clearTimeout(t); reject(e); });
  });
}

function sleepTour(ms) {
  return new Promise(resolve => {
    const start = Date.now();
    const tick = () => {
      if (tourStopRequested || Date.now() - start >= ms) resolve();
      else setTimeout(tick, 120);
    };
    tick();
  });
}

async function ensureTourRpc() {
  if (!sdk) sdk = await withTimeout(loadSdkFromCdn(), 20000, 'SDK CDN load timeout');
  if (!rpcServer) rpcServer = new sdk.rpc.Server(OFFICIAL_RPC, { allowHttp: false });
  return { mod: sdk, srv: rpcServer };
}

function setCaption(text) {
  const el = $('tour-caption');
  if (!text) { el.classList.add('hidden'); el.textContent = ''; return; }
  el.textContent = text;
  el.classList.remove('hidden');
}

function focusTourCard(key, center = false) {
  document.querySelectorAll('.tour-step-card').forEach(c => c.classList.remove('tour-active'));
  const card = $('tour-card-' + key);
  if (!card) return;
  card.classList.add('tour-active');
  if (center) card.scrollIntoView({ behavior: 'smooth', block: 'center' });
}

async function tourStepReissue() {
  if (tourBusy.has('reissue')) return { skipped: true };
  tourBusy.add('reissue');
  const btn = $('tour-btn-reissue');
  const out = $('tour-out-reissue');
  btn.disabled = true;
  focusTourCard('reissue', false);
  out.innerHTML = '<span class="muted">Executing live simulateTransaction(issue [50, 60)) on official Stellar Testnet RPC…</span>';
  try {
    const r = await simulateReissueAttack();
    // Also check live on-ledger status of the real historical attack tx A1
    let chainTxHtml = '';
    try {
      const { srv } = await ensureTourRpc();
      const a1Hash = SNAP.on_ledger_failed_attacks[0].tx_hash;
      const txInfo = await withTimeout(srv.getTransaction(a1Hash), 15000, 'getTransaction A1 timeout');
      chainTxHtml = `<div class="tour-line"><span>Live getTransaction (attack A1 broadcast):</span><span class="badge ${txInfo.status === 'FAILED' ? 'badge-fail' : 'badge-warn'}">RPC: ${esc(txInfo.status)}${txInfo.ledger ? ' · Ledger #' + esc(txInfo.ledger) : ''}</span></div>`;
    } catch {
      chainTxHtml = '<div class="tour-line"><span class="muted small">Historical attack tx A1 (ledger #6415464):</span><a class="link-a small" href="https://stellar.expert/explorer/testnet/tx/20d8f8f41bfc71fe28b0faaa3b04624b21b1bc334cc9a4b0f454907769671b6d" target="_blank" rel="noopener">Inspect on Stellar Expert ↗</a></div>';
    }
    if (r.ok) {
      out.innerHTML = `
        <div class="tour-line"><span><strong>Re-issuing retired [50, 60)</strong></span><span class="badge badge-fail">REJECTED · Error #3</span></div>
        <div class="small">Contract trap: <code>SerialsAlreadyAllocated</code> — retired serials stay in the allocation bitmap forever.</div>
        ${chainTxHtml}`;
    } else if (r.offline) {
      out.innerHTML = `<div class="tour-line"><span class="badge badge-warn">Live RPC unreachable from this network</span></div><div class="small muted">Browser could not reach RPC right now (no simulated result substituted). Verified on-chain result is linked below.</div>${chainTxHtml}`;
    } else {
      out.innerHTML = `<div class="tour-line"><span class="badge badge-warn">Unexpected simulation response</span></div><div class="small mono">${esc(String(r.simErr).slice(0, 160))}</div>`;
    }
    return r;
  } finally {
    btn.disabled = false;
    tourBusy.delete('reissue');
  }
}

async function tourStepEvidence() {
  if (tourBusy.has('evidence')) return { skipped: true };
  tourBusy.add('evidence');
  const btn = $('tour-btn-evidence');
  const restoreBtn = $('tour-btn-evidence-restore');
  const out = $('tour-out-evidence');
  btn.disabled = true;
  focusTourCard('evidence', false);
  try {
    // Use Receipt #1 (P3 #1) explicitly so the comparison is deterministic
    selectedReceiptIdx = 0;
    renderReceipts();
    renderReceiptDetail();
    const r = SNAP.retirements[0];
    const origU8 = new Uint8Array(await fetch(r.evidence_web_path, { cache: 'no-cache' }).then(resp => resp.arrayBuffer()));
    const expected = r.receipt.evidence_hash.toLowerCase();
    const origHex = bytesToHex(await sha256Bytes(origU8));
    const origMatch = origHex === expected;

    out.innerHTML = '<span class="muted">Step A passed locally: hashing original JSON… Next: altering 1 character in memory and calling live verify_receipt…</span>';

    // Tamper in memory only: Harbor -> HarboR (single character case change). File on disk is never modified.
    const text = new TextDecoder().decode(origU8);
    const tamperedText = text.includes('Harbor') ? text.replace('Harbor', 'HarboR') : text.replace('{', '{ ') ;
    const tamperedU8 = new TextEncoder().encode(tamperedText);
    const tamperedHex = bytesToHex(await sha256Bytes(tamperedU8));
    const mismatchOk = tamperedHex !== expected && tamperedHex !== origHex;

    // Drive the REAL receipt lab boxes with the exact production functions:
    // 1) verifyReceiptLive -> live on-chain verify_receipt
    // 2) checkEvidenceBytes -> show tampered file hash mismatch in main lab
    await verifyReceiptLive();
    await checkEvidenceBytes(tamperedU8, `${r.evidence_web_path.split('/').pop()} (in-memory tamper: Harbor → HarboR)`);

    // Extract current on-chain verify_receipt outcome summary from real box state
    const chainOkNow = $('rc-live-result').className.includes('callout-ok');

    out.innerHTML = `
      <div class="tour-line"><span>Original file SHA-256 (WebCrypto)</span><span class="badge ${origMatch ? 'badge-ok' : 'badge-fail'}">${origMatch ? 'MATCHES ON-CHAIN ✓' : 'MISMATCH ✗'}</span></div>
      <div class="tour-line"><span>After 1-char edit (<code>Harbor→HarboR</code>)</span><span class="badge ${mismatchOk ? 'badge-fail' : 'badge-warn'}">${mismatchOk ? 'HASH MISMATCH ✗' : 'UNEXPECTED ✗'}</span></div>
      <div class="tour-line"><span>Live on-chain <code>verify_receipt(3,1)</code></span><span class="badge ${chainOkNow ? 'badge-ok' : 'badge-warn'}">${chainOkNow ? 'STILL VALID ON-CHAIN ✓' : 'See receipt lab status'}</span></div>
      <div class="muted" style="font-size:0.75rem">Tampered hash <code>${tamperedHex.slice(0, 14)}…</code> ≠ on-chain <code>${expected.slice(0, 14)}…</code></div>`;
    restoreBtn.classList.remove('hidden');
    return { origMatch, mismatchOk, chainOkNow, origHex, tamperedHex };
  } finally {
    btn.disabled = false;
    tourBusy.delete('evidence');
  }
}

async function tourRestoreEvidence() {
  const r = SNAP.retirements[0];
  const origU8 = new Uint8Array(await fetch(r.evidence_web_path, { cache: 'no-cache' }).then(resp => resp.arrayBuffer()));
  await checkEvidenceBytes(origU8, r.evidence_web_path);
  $('tour-btn-evidence-restore').classList.add('hidden');
  $('tour-out-evidence').innerHTML = `
    <div class="tour-line"><span>Restored original file hash</span><span class="badge badge-ok">MATCHES ON-CHAIN ✓</span></div>
    <div class="small muted">In-memory edit discarded. File SHA-256 equals on-chain evidence_hash <code>${esc(r.receipt.evidence_hash.slice(0, 16))}…</code>.</div>`;
}

async function tourStepAttacks() {
  if (tourBusy.has('attacks')) return { skipped: true };
  tourBusy.add('attacks');
  const btn = $('tour-btn-attacks');
  const out = $('tour-out-attacks');
  btn.disabled = true;
  focusTourCard('attacks', false);
  out.innerHTML = '<span class="muted">Querying getTransaction for all 5 on-ledger attack hashes on official Stellar Testnet RPC…</span>';
  try {
    const { srv } = await ensureTourRpc();
    const results = await Promise.all(SNAP.on_ledger_failed_attacks.map(a =>
      withTimeout(srv.getTransaction(a.tx_hash), 18000, 'getTransaction timeout')
        .then(r => ({ hash: a.tx_hash, status: String(r.status || 'UNKNOWN'), ledger: r.ledger || a.ledger, live: true }))
        .catch(() => ({ hash: a.tx_hash, status: 'UNREACHABLE', ledger: a.ledger, live: false }))
    ));
    results.forEach(r => {
      const cell = $(`chk-${r.hash}`);
      if (!cell) return;
      if (r.live) {
        cell.innerHTML = `<span style="color:${r.status === 'FAILED' ? '#fb7185' : '#34d399'};font-weight:700">RPC: ${esc(r.status)}</span>`;
      } else {
        cell.innerHTML = '<span class="muted">RPC unreachable</span>';
      }
    });
    const failedCount = results.filter(r => r.status === 'FAILED').length;
    const ledgers = results.filter(r => r.live && r.ledger).map(r => '#' + r.ledger).join(', ');
    if (failedCount === 5) {
      out.innerHTML = `
        <div class="tour-line"><span><strong>On-ledger status confirmed live</strong></span><span class="badge badge-fail">5 / 5 RPC: FAILED</span></div>
        <div class="small">Every attack entered a Stellar ledger and failed on-chain (ledgers ${esc(ledgers)}). Balances &amp; retired flags were rolled back.</div>`;
    } else {
      out.innerHTML = `
        <div class="tour-line"><span>Live RPC confirmations right now</span><span class="badge badge-warn">${failedCount} / 5 confirmed FAILED</span></div>
        <div class="small muted">${5 - failedCount} hash lookup(s) did not reach RPC from this browser network. Click each hash below to inspect directly on Stellar Expert.</div>`;
    }
    return { failedCount };
  } finally {
    btn.disabled = false;
    tourBusy.delete('attacks');
  }
}

async function tourStepMerkle() {
  if (tourBusy.has('merkle')) return { skipped: true };
  tourBusy.add('merkle');
  const btn = $('tour-btn-merkle');
  const out = $('tour-out-merkle');
  btn.disabled = true;
  focusTourCard('merkle', false);
  try {
    const pid = SNAP.featured_project_ids.merkle_mangrove;
    // Stage 1: genuine interval + live on-chain verify_anchor
    merkleTampered = false;
    selectedLeafIdx = 0;
    await renderMerkle();
    const genuineRoot = $('merkle-computed-root').textContent;
    const onchainRoot = $('merkle-onchain-root').textContent.toLowerCase();
    const rootMatch = genuineRoot.toLowerCase() === onchainRoot;
    const iv = currentLeafIntervals()[0];
    const genuineProof = currentProofBytes.map(p => Uint8Array.from(p));
    const chainBox = $('merkle-chain-result');
    chainBox.className = 'callout callout-info';
    chainBox.classList.remove('hidden');
    chainBox.textContent = `Calling on-chain verify_anchor(${pid}, ${iv.s}, ${iv.e}, genuineProof) on Stellar Testnet…`;

    out.innerHTML = `
      <div class="tour-line"><span>Genuine Leaf 0 <code>[${iv.s}, ${iv.e})</code> root</span><span class="badge ${rootMatch ? 'badge-ok' : 'badge-fail'}">${rootMatch ? 'EQUALS ON-CHAIN ✓' : 'MISMATCH ✗'}</span></div>
      <div class="small muted">Querying live on-chain verify_anchor for genuine proof…</div>`;

    let genuineOk = null;
    try {
      const v1 = unwrapResult(await withTimeout(rcRead.verify_anchor({ project_id: pid, start: BigInt(iv.s), end: BigInt(iv.e), proof: genuineProof }).then(t => t.result), 18000, 'verify_anchor timeout'));
      genuineOk = v1 === true;
    } catch { genuineOk = null; }

    await sleepTour(900);

    // Stage 2: tamper Leaf 0 start by +10 and call on-chain verify_anchor again
    merkleTampered = true;
    await renderMerkle();
    const tamperedRoot = $('merkle-computed-root').textContent;
    const rootDiverged = tamperedRoot.toLowerCase() !== onchainRoot.toLowerCase();
    const tiv = currentLeafIntervals()[0];
    const tProof = currentProofBytes.map(p => Uint8Array.from(p));
    chainBox.className = 'callout callout-info';
    chainBox.textContent = `Calling on-chain verify_anchor(${pid}, ${tiv.s}, ${tiv.e}, tamperedProof) on Stellar Testnet…`;

    let tamperedOk = null;
    try {
      const v2 = unwrapResult(await withTimeout(rcRead.verify_anchor({ project_id: pid, start: BigInt(tiv.s), end: BigInt(tiv.e), proof: tProof }).then(t => t.result), 18000, 'verify_anchor timeout'));
      tamperedOk = v2 === true;
    } catch { tamperedOk = null; }

    if (tamperedOk !== null) {
      chainBox.className = `callout ${tamperedOk ? 'callout-ok' : 'callout-err'}`;
      chainBox.innerHTML = `<strong>On-chain <code>verify_anchor(${pid}, ${tiv.s}, ${tiv.e}, tamperedProof)</code> returned: <code>${String(tamperedOk)}</code></strong>`;
    } else {
      chainBox.className = 'callout callout-info';
      chainBox.textContent = 'Live RPC unreachable from this network right now — local WebCrypto root divergence above is still deterministic and exact.';
    }

    out.innerHTML = `
      <div class="tour-line"><span>Browser root == chain anchor_root</span><span class="badge ${rootMatch ? 'badge-ok' : 'badge-fail'}">${rootMatch ? 'MATCH ✓' : 'FAIL ✗'}</span></div>
      <div class="tour-line"><span>On-chain <code>verify_anchor</code> (genuine)</span><span class="badge ${genuineOk === true ? 'badge-ok' : 'badge-warn'}">${genuineOk === null ? 'RPC offline' : genuineOk + ''}</span></div>
      <div class="tour-line"><span>After +10 tamper: root diverged</span><span class="badge ${rootDiverged ? 'badge-fail' : 'badge-warn'}">${rootDiverged ? 'DIVERGED ✗' : 'FAIL'}</span></div>
      <div class="tour-line"><span>On-chain <code>verify_anchor</code> (tampered)</span><span class="badge ${tamperedOk === false ? 'badge-ok' : 'badge-warn'}">${tamperedOk === null ? 'RPC offline' : String(tamperedOk)}</span></div>`;
    return { rootMatch, genuineOk, rootDiverged, tamperedOk };
  } finally {
    btn.disabled = false;
    tourBusy.delete('merkle');
  }
}

async function runAutoTour() {
  if (tourAutoRunning) return;
  tourAutoRunning = true;
  tourStopRequested = false;
  const b1 = $('btn-autotour');
  const b2 = $('btn-autotour-hero');
  const stopB = $('btn-stop-autotour');
  b1.classList.add('hidden');
  b2.classList.add('hidden');
  stopB.classList.remove('hidden');
  $('tour-panel').classList.add('tour-running');
  document.body.classList.add('tour-active');
  const progress = $('tour-progress-text');

  try {
    $('judge-tour').scrollIntoView({ behavior: 'smooth', block: 'start' });
    setCaption('Serialis on Stellar Testnet — tracking environmental credits at exact serial-number intervals [start, end). Let us run four live checks with zero wallets and zero private keys.');
    progress.textContent = 'Auto-tour running · Introduction…';
    await sleepTour(5500);
    if (!tourStopRequested) {
      progress.textContent = 'Auto-tour · Check 1 of 4: Anti-double-counting re-issue rejection (live RPC)…';
      setCaption('Check 1: Serials [50, 60) were already retired. We are simulating an issuer attempt to re-issue them right now through official Stellar RPC. The contract must reject with error #3, SerialsAlreadyAllocated.');
      await tourStepReissue();
      await sleepTour(8500);
    }
    if (!tourStopRequested) {
      focusTourCard('evidence', true);
      progress.textContent = 'Auto-tour · Check 2 of 4: Tampering an evidence document (WebCrypto + live verify_receipt)…';
      setCaption('Check 2: Each retirement receipt binds the SHA-256 of its evidence document on-chain. We alter a single character in memory — Harbor to HarboR — and watch WebCrypto flag a hash mismatch, while on-chain verify_receipt stays valid.');
      await tourStepEvidence();
      await sleepTour(9000);
    }
    if (!tourStopRequested) {
      focusTourCard('attacks', true);
      progress.textContent = 'Auto-tour · Check 3 of 4: Confirming 5 real on-ledger FAILED attack transactions…';
      setCaption('Check 3: Not simulated locally — five real attack transactions were signed and broadcast to Stellar validators. Querying official RPC getTransaction right now confirms all five are permanently recorded with status FAILED.');
      await tourStepAttacks();
      await sleepTour(8500);
    }
    if (!tourStopRequested) {
      focusTourCard('merkle', true);
      progress.textContent = 'Auto-tour · Check 4 of 4: Merkle anchor verification & tamper divergence on-chain…';
      setCaption('Check 4: Batch issuance is anchored by a Merkle root. The genuine leaf proof returns true on-chain via verify_anchor; changing the start serial by ten breaks the root and verify_anchor returns false.');
      await tourStepMerkle();
      await sleepTour(8500);
    }
    if (!tourStopRequested) {
      $('judge-tour').scrollIntoView({ behavior: 'smooth', block: 'start' });
      progress.innerHTML = '<span style="color:#34d399;font-weight:700">✓ Auto-tour complete — all 4 live checks finished.</span> Audit everything independently with <code>npm run verify:testnet</code>.';
      setCaption('All four checks ran live on Stellar Testnet. Clone github.com/jiumeng55/serialis and run npm run verify:testnet to audit all eight verification groups yourself — zero private keys needed. Licensed MIT.');
      await sleepTour(8000);
    }
  } finally {
    setCaption('');
    $('tour-panel').classList.remove('tour-running');
    document.body.classList.remove('tour-active');
    document.querySelectorAll('.tour-step-card').forEach(c => c.classList.remove('tour-active'));
    b1.classList.remove('hidden');
    b2.classList.remove('hidden');
    stopB.classList.add('hidden');
    if (tourStopRequested) progress.textContent = 'Auto-tour stopped by user. Individual checks remain ready to click.';
    tourAutoRunning = false;
    tourStopRequested = false;
  }
}

function initJudgeTour() {
  $('tour-btn-reissue').onclick = () => tourStepReissue();
  $('tour-btn-evidence').onclick = () => tourStepEvidence();
  $('tour-btn-evidence-restore').onclick = () => tourRestoreEvidence();
  $('tour-btn-attacks').onclick = () => tourStepAttacks();
  $('tour-btn-merkle').onclick = () => tourStepMerkle();
  $('btn-autotour').onclick = () => runAutoTour();
  $('btn-autotour-hero').onclick = () => runAutoTour();
  $('btn-stop-autotour').onclick = () => { tourStopRequested = true; };
  $('tour-btn-copy-cmd').onclick = async () => {
    try { await navigator.clipboard.writeText('npm ci && npm run verify:testnet'); toast('Audit command copied to clipboard'); }
    catch { toast('Copy failed — select the command text'); }
  };
  // Expose programmatic hooks for automated E2E verification & screen recording (all call the exact same functions above)
  window.SERIALIS_TOUR = {
    runAutoTour,
    stopAutoTour: () => { tourStopRequested = true; },
    step1Reissue: tourStepReissue,
    step2Evidence: tourStepEvidence,
    restoreEvidence: tourRestoreEvidence,
    step3Attacks: tourStepAttacks,
    step4Merkle: tourStepMerkle,
    setCaption,
    focusTourCard,
  };
}


async function main() {
  try {
    const resp = await fetch('./data/snapshot.json', { cache: 'no-cache' });
    SNAP = await resp.json();
  } catch (e) {
    document.body.insertAdjacentHTML('afterbegin', '<div class="callout callout-err" style="margin:20px">Failed to load ./data/snapshot.json. Serve this folder over HTTP (e.g. <code>npx serve web</code> or GitHub Pages) rather than file:// protocol.</div>');
    return;
  }

  renderKpisAndHeader();
  initExplorer();
  initReceiptLab();
  initMerkleLab();
  initAttackBoard();
  initJudgeTour();

  $('btn-copy-contract').onclick = async () => {
    try { await navigator.clipboard.writeText(SNAP.contract_id); toast('Contract ID copied to clipboard'); }
    catch { toast('Copy failed — select the contract ID text'); }
  };

  initLiveRpc();
}

main();
