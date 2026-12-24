# Serialis — Serial-Interval Anti-Double-Counting Registry on Stellar

[![CI](https://github.com/jiumeng55/serialis/actions/workflows/ci.yml/badge.svg)](https://github.com/jiumeng55/serialis/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](./LICENSE)
[![Stellar Testnet](https://img.shields.io/badge/Network-Stellar%20Testnet%20(Protocol%2030)-38bdf8)](https://stellar.expert/explorer/testnet/contract/CCKCDDVIDEWPMTBMYWUO7JAVXFF2H7TVTILAF2NUT2BORMEBJN6OQVJW)
[![Soroban SDK](https://img.shields.io/badge/Soroban%20SDK-30.1.0-blue)](./contracts/serialis/Cargo.toml)

**Every credit has a serial number. Every retirement leaves a permanent, unreissuable scar.**

Serialis is a Soroban smart contract and zero-backend web verifier that tracks environmental attributes (carbon credits, plastic-recovery credits, renewable-energy certificates, biodiversity units) at the **exact serial-number interval** `[start, end)` — not merely as fungible token balances. It anchors certified supply batches with Merkle roots, moves intervals between wallets under strict holder authorization, and writes **immutable, evidence-bound retirement receipts** whose serials can **never be re-issued again — not even by the project issuer with a valid Merkle proof**.

Built for **Stellar Hacks: Full Orbit** (DoraHacks).

---

## 🔗 Live Links & One-Minute Verification

| Resource | Link |
|---|---|
| **Live Interactive Demo (GitHub Pages)** | **https://jiumeng55.github.io/serialis/** *(auto-deployed from `/web` by `.github/workflows/pages.yml` — includes a built-in **60-second Judge Guided Tour**; append `?clean=1` for pure-English technical UI without browser auto-translation)* |
| **Demo Video (80s Live Walkthrough)** | **[▶ Watch Online — Click Play](https://github.com/jiumeng55/serialis/releases/tag/v1.0.0)** · [Download MP4](https://github.com/jiumeng55/serialis/releases/download/v1.0.0/Serialis-Stellar-Live-Demo.mp4) *(79.6s · 1600×900 · recorded live in a real browser against official Stellar Testnet RPC — click-to-play inline on the [Release v1.0.0](https://github.com/jiumeng55/serialis/releases/tag/v1.0.0) page, no login required)* |
| **Contract on Stellar Expert** | [CCKCDDVIDEWPMTBMYWUO7JAVXFF2H7TVTILAF2NUT2BORMEBJN6OQVJW](https://stellar.expert/explorer/testnet/contract/CCKCDDVIDEWPMTBMYWUO7JAVXFF2H7TVTILAF2NUT2BORMEBJN6OQVJW) |
| **Interact in Stellar Lab** | [Open Contract in Stellar Lab](https://lab.stellar.org/r/testnet/contract/CCKCDDVIDEWPMTBMYWUO7JAVXFF2H7TVTILAF2NUT2BORMEBJN6OQVJW) |
| **Zero-Secret Verification Report** | [`deployments/verification-report.json`](./deployments/verification-report.json) |
| **Human-Readable Evidence Summary** | [`deployments/testnet-summary.md`](./deployments/testnet-summary.md) |
| **Machine-Readable Chain Manifest** | [`deployments/testnet.json`](./deployments/testnet.json) |

### ⚡ Built-In 60-Second Judge Guided Tour (One Click Each, Real RPC + WebCrypto)

> 🎥 **Recorded live demo video (80s):** **[▶ Watch inline on Release v1.0.0](https://github.com/jiumeng55/serialis/releases/tag/v1.0.0)** (or [direct MP4 download](https://github.com/jiumeng55/serialis/releases/download/v1.0.0/Serialis-Stellar-Live-Demo.mp4) · also in [`docs/Serialis-Stellar-Live-Demo.mp4`](./docs/Serialis-Stellar-Live-Demo.mp4)) — end-to-end real-browser walkthrough of all four live checks, cursor clicks, and WebCrypto proofs (SHA-256 `5ffe69f6…a31d`).

Open the demo and press **▶ Auto-Play All 4 Checks**, or click any of the four cards individually. Nothing is pre-rendered on click: each check runs against live Stellar Testnet RPC or computes WebCrypto SHA-256 on the actual bundled files in real time, with honest fallback messaging if RPC is unreachable.

| # | One-Click Check | What Actually Executes Live |
|---|---|---|
| **01** | **Re-issue retired serials `[50, 60)`** | Live `simulateTransaction` of `issue` on Project #4 → official RPC returns contract trap **`Error(Contract, #3)` (`SerialsAlreadyAllocated`)** — plus live `getTransaction` check of historical on-ledger attack A1 (`RPC: FAILED`, ledger `6415464`). Nothing signed or broadcast. |
| **02** | **Tamper evidence (`Harbor → HarboR`)** | Hashes the real bundled retirement JSON via WebCrypto (`MATCHES ON-CHAIN`), alters **one character in memory only** (`HASH MISMATCH`), and runs live `verify_receipt(3, 1)` on-chain (`STILL VALID ON-CHAIN`). Includes one-click restore. |
| **03** | **Query all 5 on-ledger attacks live** | Calls official RPC `getTransaction` on all 5 adversarial transaction hashes in parallel and confirms **`5 / 5 RPC: FAILED`** on ledgers `6415464`–`6415500`. |
| **04** | **Merkle proof & `+10` tamper on-chain** | Computes domain-separated SHA-256 Merkle root in browser, calls live on-chain `verify_anchor` for the genuine leaf (`true`), then shifts Leaf 0 start by `+10` and calls `verify_anchor` again (`false`). |

| Guided Tour Panel (Checks 01–02 Completed Live) | Live Proof Results (5/5 `RPC: FAILED` & `verify_anchor` `true → false`) |
|---|---|
| ![Judge guided tour panel with live RPC results](./docs/screenshots/06-judge-tour.png) | ![Four completed live checks showing on-ledger FAILED and verify_anchor results](./docs/screenshots/07-judge-tour-results.png) |

### 📸 Live Frontend Screenshots (Verified in Real Browser with `LIVE Stellar Testnet RPC`)

| Live Serial Boundary & Interval Conservation (`[10000, 10100)`: 40 circulating + 60 retired + 0 unissued = 100) | Adversarial Evidence: On-Ledger `FAILED` Badges + Live `simulateTransaction` Rejection (`#3`) |
|---|---|
| ![Serial boundary and live RPC range breakdown](./docs/screenshots/05-explorer-range.png) | ![Attack board with live RPC FAILED statuses and rejected simulation](./docs/screenshots/04-attack-board.png) |

| On-Chain `verify_receipt` + Local WebCrypto Evidence SHA-256 Binding | Merkle Tamper Test: Changing Leaf Start by `+10` Diverges Root Instantly |
|---|---|
| ![Receipt verification and evidence hash match](./docs/screenshots/02-receipt-evidence.png) | ![Merkle tamper playground diverging root](./docs/screenshots/03-merkle-tamper.png) |

**Verify everything yourself in 20 seconds (no wallet, no secret keys):**

```bash
git clone https://github.com/jiumeng55/serialis.git
cd serialis
npm ci
npm run verify:testnet
```

`verify-testnet.mjs` talks directly to the official public Stellar Testnet RPC (`https://soroban-testnet.stellar.org`, CORS-enabled) and checks **8 verification groups**: deployed WASM binary SHA-256, all **19 on-ledger `SUCCESS` transactions**, project conservation invariants, all **4 retirement receipts + evidence file SHA-256 hashes**, 16 serial boundary statuses, Merkle inclusion & tamper rejection, all **5 real on-ledger `FAILED` attack transactions** (plus unchanged post-state), and Soroban `require_auth` trees (`needsNonInvokerSigningBy`).

> **Behind a corporate / local HTTP proxy?** Node's `fetch` only uses a proxy when explicitly enabled. On Node 22+, prefix with `HTTP_PROXY=http://127.0.0.1:7890 HTTPS_PROXY=http://127.0.0.1:7890 NODE_USE_ENV_PROXY=1` (verified to produce `8/8` groups passing, exit code `0` against the default official RPC), or point at any alternative Soroban RPC endpoint with `node scripts/verify-testnet.mjs --rpc <rpc-url>`.

---

## Why Serial Numbers? The Double-Counting Problem

Environmental credits are **serial-bounded instruments** in the real world: a methodology registry allocates contiguous serial blocks such as `[10,000, 11,000)` for a specific project vintage. Double-counting happens when:

1. A batch is wrapped into fungible tokens; burning 10 tokens in Pool A doesn't prove *which* underlying serials were retired, while overlapping serial ranges are still claimed elsewhere.
2. An issuer or intermediary **re-issues overlapping serial ranges** after earlier units were already transferred or retired.
3. Off-chain retirement certificates claim quantities or beneficiaries that don't match on-chain state, or cannot be cryptographically tied to the exact file an auditor reviewed.

**Serialis solves this at the contract layer:**

- Every unit of supply is an index in `[0, serial_cap)`, tracked as **disjoint, sorted half-open intervals `[start, end)`**.
- **Retirement is a one-way transition.** Retired serials are removed from the holder's liquid `Holdings` and `Balance`, recorded in global `RetiredBucket` intervals, and **never removed from `AllocatedBucket`**. Because `issue()` rejects *any* overlap with `AllocatedBucket` (`SerialsAlreadyAllocated`, error `#3`), a retired serial can never return to circulation.
- **Merkle-anchored registries** bind issuance to externally committed serial batches: `issue` requires a valid Merkle inclusion proof for the **exact interval `[start, end)`**. A proof for `[9995, 10150)` cannot authorize sub-range `[10040, 10050)` (`InvalidMerkleProof`, `#11`).
- **Retirement receipts freeze commitments on-chain**: retirer wallet, exact intervals, amount, beneficiary string, SHA-256 of off-chain evidence file (`evidence_hash`), SHA-256 of purpose/claim statement (`purpose_hash`), project `anchor_root` **snapshot at retirement time**, ledger sequence, and timestamp.

---

## System Architecture

```mermaid
flowchart LR
    subgraph OffChain["Off-Chain Methodology / Registry"]
        B[Serial Batch Intervals<br/>e.g. 4 certified ranges]
        L[SHA-256 Leaf Hashes<br/>0x00 || pid || start || end]
        R[Merkle Root<br/>anchor_root]
        B --> L --> R
        E[Evidence Document<br/>retirement JSON / PDF bytes]
    end

    subgraph Chain["Serialis Soroban Contract (Rust, no_std)"]
        P[(Project Store<br/>issuer, code, serial_cap,<br/>anchor_root, totals)]
        A[(AllocatedBucket<br/>10,000-serial bitmap buckets<br/>NEVER cleared on retire)]
        X[(RetiredBucket<br/>global merged retired spans)]
        H[(Holdings + Balance<br/>per-holder canonical ranges)]
        RC[(Receipts<br/>immutable by project_id, id)]
    end

    subgraph Wallets["Wallets (Soroban require_auth)"]
        I[Issuer]
        H1[Holder A]
        H2[Holder B]
        AT[Attacker Wallet]
    end

    R -->|set_anchor_root / create_project| P
    I -->|issue + Merkle proof| Chain
    H1 -->|transfer from/to<br/>holder auth required| H2
    H1 -->|retire holder auth| RC
    RC --> X
    E -->|SHA-256 evidence_hash| RC
    AT -.->|re-issue retired span -> #3<br/>forged proof -> #11<br/>forged signature -> auth reject| Chain
```

### Lifecycle of a Serial

```mermaid
sequenceDiagram
    participant Issuer
    participant Contract as Serialis Contract
    participant HolderA as Holder A
    participant HolderB as Holder B
    participant Judge as Anyone (verify_receipt)

    Issuer->>Contract: create_project(..., anchor_root = root)
    Issuer->>Contract: issue(pid, HolderA, [1000, 2000), merkleProof)
    Contract->>Contract: check_anchor(proof) ✓ & AllocatedBucket[0] has no overlap ✓
    Note over Contract: Marks [1000,2000) allocated in AllocatedBucket + HolderA Holdings

    HolderA->>Contract: transfer(pid, HolderA -> HolderB, [1200, 1300)) [HolderA signs]
    HolderB->>Contract: retire(pid, HolderB, [1220, 1250), beneficiary, purpose_hash, evidence_hash) [HolderB signs]
    Contract->>Contract: Checks HolderB owns [1220,1250) ✓<br/>Removes from HolderB balance<br/>Writes RetiredBucket[1220,1250)<br/>KEEPS AllocatedBucket[1220,1250) SET
    Contract-->>HolderB: Returns receipt_id = 1

    Issuer->>Contract: Attempt re-issue of [1230,1240) (even with valid issuer key!)
    Contract--xIssuer: REVERTS with SerialsAlreadyAllocated (#3) -> ledger status = FAILED

    Judge->>Contract: verify_receipt(pid, 1) + SHA256(evidence file) + get_serial_status(1230)
    Judge-->>Judge: declared_amount_matches = true, all_ranges_still_retired = true, serial 1230 retired = true
```

---

## Live Testnet Deployment & Verified On-Chain Evidence

All data below was read back from Stellar Testnet via Soroban RPC and is re-checked automatically by `npm run verify:testnet`.

### 1. Contract Identity

| Field | Value |
|---|---|
| **Contract ID** | `CCKCDDVIDEWPMTBMYWUO7JAVXFF2H7TVTILAF2NUT2BORMEBJN6OQVJW` |
| **Network / Passphrase** | Stellar Testnet · `Test SDF Network ; September 2015` |
| **WASM SHA-256** | `960c88e7a0b103e93ddbbab09c8eae2de20757f21c1cb4caca285ad4ff98f0e8` (23,314 bytes) |
| **WASM Upload Tx** | [`54556d7bbff69dcfad15c7de6d23ede3bb9242616cb62c67c6f36cf0f8199cdd`](https://stellar.expert/explorer/testnet/tx/54556d7bbff69dcfad15c7de6d23ede3bb9242616cb62c67c6f36cf0f8199cdd) |
| **Instance Deploy Tx** | [`e3176b12e24dd020203a9f495aeb4cd260c6460f6e46589145c4865d1b625509`](https://stellar.expert/explorer/testnet/tx/e3176b12e24dd020203a9f495aeb4cd260c6460f6e46589145c4865d1b625509) |

### 2. Live Project Registries (5 projects)

| ID | Code | Name | Issuer Role | Anchoring | Issued | Retired | Receipts |
|---|---|---|---|---|---|---|---|
| 1 | `MANGR-SW-2026` | Coastal Mangrove Restoration Plot A (2026) | `issuerA` | Merkle Root | 1,300 | 0 | 0 |
| 2 | `MANGR-OG2Q` | Coastal Mangrove Restoration Plot A (2026) | `issuerA` | Merkle Root | 2,655 | 0 | 0 |
| **3** | **`MANGR-SSO1`** | **Coastal Mangrove Restoration Plot A (2026)** | **`issuerA`** | **Merkle Root (4 leaves)** | **2,655** | **160** | **2** |
| **4** | **`PLAST-WOTA`** | **Coastal Plastic Recovery & Upcycling Batch 2026** | **`issuerA`** | Open issuer supply | **500** | **170** | **2** |
| 5 | `REFO-WOTA` | Boreal Reforestation Community Batch 2026 | `holderB` *(independent issuer)* | Open issuer supply | 1,200 | 0 | 0 |

**Featured registries:** Project **#3 (`merkle_mangrove`)** and Project **#4 (`open_plastic`)** and Project **#5 (`reforestation`)**. Project #5 was created by `holderB` (`GBBGMCZ2QLCQNXJZ3IQZ6LXHQVEMM35SSKTAWF4L557F5F75PMVRK443`) to demonstrate permissionless per-project issuer sovereignty (no global admin needed).

**Live conservation audit on Project #3:**
- Total issued = `1,000 + 155 + 1,500 = 2,655`
- Total retired = `60 + 100 = 160` (receipt #1 and #2)
- Circulating balances (`issuerA = 2,100`, `holderB = 95`, `holderC = 300`) sum to `2,495 = 2,655 − 160` ✓

### 3. Verified Retirement Receipts (4/4 on-chain `verify_receipt` + evidence file SHA-256 match)

| Receipt | Beneficiary | Amount | Retired Ranges | Retirer | Transaction | Evidence File |
|---|---|---|---|---|---|---|
| **P3 #1** | Blue Harbor Municipal School District | 60 | `[10020, 10080)` | `holderB` | [`806777fff894…`](https://stellar.expert/explorer/testnet/tx/806777fff89441110dd5f7b86671f9d9aee286a2b785a75c5948c7dc539f1069) | [`retirement-2026-city-blue-school.json`](./examples/evidence/retirement-2026-city-blue-school.json) |
| **P3 #2** | Blue Harbor Transit Authority | 100 | `[25250, 25350)` | `holderC` | [`6777e1132c41…`](https://stellar.expert/explorer/testnet/tx/6777e1132c4121130c7942538613a6705f6586977cee8d21b459b0f196d4d9b9) | [`retirement-2026-city-blue-school-fleet.json`](./examples/evidence/retirement-2026-city-blue-school-fleet.json) |
| **P4 #1** | Circular Packaging Co. Ltd | 120 | `[0, 120)` | `holderB` | [`45e66c4c2ed3…`](https://stellar.expert/explorer/testnet/tx/45e66c4c2ed30383132a36663d3b8a0d746d1aceb362415c62bc88356b9591ab) | [`retirement-2026-circular-packaging-co.json`](./examples/evidence/retirement-2026-circular-packaging-co.json) |
| **P4 #2** | Circular Packaging Co. Ltd | 50 | `[400, 450)` | `holderC` | [`0a505749a2f6…`](https://stellar.expert/explorer/testnet/tx/0a505749a2f6f22ba7ec05d3b93e95ef976fbe0454fe2fa9c8194a87ec5d011b) | [`retirement-2026-circular-packaging-co.json`](./examples/evidence/retirement-2026-circular-packaging-co.json) |

For all four receipts:
- `verify_receipt(project_id, receipt_id)` returns `declared_amount_matches = true`, `all_ranges_still_retired = true`, `verified_retired_amount == amount`.
- On-chain `evidence_hash` **equals the exact SHA-256 of the corresponding JSON file committed in this repo** (`verify-testnet.mjs` checks both the local file and the GitHub Raw URL).
- On the live web demo, judges can click **"Hash Bundled Evidence File"** (or drag in an edited copy) to watch WebCrypto confirm or reject the file byte-for-byte against the ledger.

### 4. Adversarial Evidence: 5 Real On-Ledger `status = FAILED` Transactions

These are **not local simulations or mocked errors**. Each transaction below was **signed, broadcast to Stellar Testnet validators, included in a ledger, and marked `FAILED`**, consuming real testnet fees while rolling back all state changes. Post-ledger state checks confirmed that balances and `retired` flags were unchanged.

Click any hash to inspect the failed transaction envelope and ledger result on Stellar Expert (or click **"Check RPC"** next to it on the live demo to query `getTransaction` live from your browser).

| # | Attack Attempt (broadcast on-chain) | Ledger | Result | Transaction Hash |
|---|---|---|---|---|
| **A1** | Re-issue already-retired serials `[50, 60)` on plastic registry (signed by legitimate `issuerA` key) | `6415464` | `FAILED` — `Error(Contract, #3)` `SerialsAlreadyAllocated` | [`20d8f8f41bfc71fe28b0faaa3b04624b21b1bc334cc9a4b0f454907769671b6d`](https://stellar.expert/explorer/testnet/tx/20d8f8f41bfc71fe28b0faaa3b04624b21b1bc334cc9a4b0f454907769671b6d) |
| **A2** | Re-issue retired span `[10040, 10050)` on Merkle project #3 (sub-interval without exact leaf proof) | `6415468` | `FAILED` — `Error(Contract, #11)` `InvalidMerkleProof` | [`b5ab3221268ea9c53e300fe52c0056d0ca8c4b0a343c3bdede66b86d6015085e`](https://stellar.expert/explorer/testnet/tx/b5ab3221268ea9c53e300fe52c0056d0ca8c4b0a343c3bdede66b86d6015085e) |
| **A3** | Issue unallocated anchored leaf `[42000, 43300)` with a **forged (empty) Merkle proof** | `6415472` | `FAILED` — `Error(Contract, #11)` `InvalidMerkleProof` | [`d15c919170556b5af4aa2e2cf3fde5bffbec31199b14ed64d3adaf15bf885dc5`](https://stellar.expert/explorer/testnet/tx/d15c919170556b5af4aa2e2cf3fde5bffbec31199b14ed64d3adaf15bf885dc5) |
| **B1** | **Forged-authorization transfer**: fresh attacker wallet supplies *its own signature* for `holderB`'s `transfer` auth entry on `[130, 135)` | `6415481` | `FAILED` — Soroban authorization verification rejected | [`b39f6749528260e11ced91625dacc522221a09c7df138b069c3fae7576bd0cfe`](https://stellar.expert/explorer/testnet/tx/b39f6749528260e11ced91625dacc522221a09c7df138b069c3fae7576bd0cfe) |
| **A2′** | **Strongest anti-double-count proof**: re-issue full anchored leaf `[9995, 10150)` on #3 with its **genuine, valid Merkle proof**, overlapping retired sub-range `[10020, 10080)` | `6415500` | `FAILED` — `Error(Contract, #3)` `SerialsAlreadyAllocated` | [`a29095f35aa77a5dd6a8e72fdfe2628d8bbef0e404773c57a33caf147767da1c`](https://stellar.expert/explorer/testnet/tx/a29095f35aa77a5dd6a8e72fdfe2628d8bbef0e404773c57a33caf147767da1c) |

**What attack A2′ proves:** Even when the caller is the legitimate project issuer, holds the private key, and presents a **mathematically valid Merkle proof**, overlap with a retired interval is **permanently blocked**. Retirement is irreversible at the state-machine level.

**How B1 was constructed:** Using the official `@stellar/stellar-sdk` `authorizeEntry` external-signature callback branch, the attacker pre-populated `signatureScVal` with an ED25519 signature made by the *attacker's* keypair over the victim's authorization preimage and supplied `nonce`/`publicKey` fields accordingly. Simulation reported `needsNonInvokerSigningBy = [holderB]`. We broadcast the signed envelope anyway; Stellar validators executed `__check_auth`, rejected the signature, and recorded the transaction in ledger `6415481` as `FAILED`. `holderB`'s balance before and after stayed exactly **180**.

### 5. Simulation-Layer & Authorization-Tree Proofs (read-only)

In addition to on-ledger `FAILED` transactions, read-only simulations provide crisp, repeatable contract error codes:

- Sub-interval `[1050, 1080)` reusing parent leaf `[1000, 2000)` proof → `HostError: Error(Contract, #11)` (`InvalidMerkleProof`).
- Re-issuing retired `[50, 60)` → `HostError: Error(Contract, #3)` (`SerialsAlreadyAllocated`).
- `needsNonInvokerSigningBy()` when non-issuer `holderB` builds `issue(...)` → returns `["GBKZXBOBA3IN63KBQHMG5VYDTT6VK5VH425PJUROZMU7VEARRRBIP2Y3"]` (requires `issuerA`'s signature, enforced on-chain).
- `needsNonInvokerSigningBy()` when non-holder `issuerA` builds `transfer` of `holderB`'s serials → returns `["GBBGMCZ2QLCQNXJZ3IQZ6LXHQVEMM35SSKTAWF4L557F5F75PMVRK443"]` (requires `holderB`'s signature).

<details>
<summary><strong>📋 Expand full list of 19 positive SUCCESS transactions (all verified on-ledger)</strong></summary>

| # | Ledger | Action | Transaction |
|---|---|---|---|
| 1 | 6415135 | Create & issue leaf 0 `[1000, 2000)` on project #3 (Merkle proof verified, to `issuerA`) | [`eb8a38a4b3e4…`](https://stellar.expert/explorer/testnet/tx/eb8a38a4b3e4a475e620d49608630ba8f5cb6ac762366d9ef33e8eb1692cf99e) |
| 2 | 6415138 | Issue cross-bucket leaf 1 `[9995, 10150)` on project #3 (to `holderB` — crosses 10,000 bucket boundary!) | [`ddaaa999ed89…`](https://stellar.expert/explorer/testnet/tx/ddaaa999ed896a76ab4de2390193451c3c09f943aac03118ac17f7e622458a38) |
| 3 | 6415141 | Issue leaf 2 `[25000, 26500)` on project #3 (to `issuerA`) | [`6f96222ffbf5…`](https://stellar.expert/explorer/testnet/tx/6f96222ffbf5c40498a9649225c06d8c8b0b3feab46508e0a05b70acf4d1deda) |
| 4 | 6415144 | Issue leaf `[42000, 43300)` on project #1 (to `holderC`) | [`b4b623e9b37f…`](https://stellar.expert/explorer/testnet/tx/b4b623e9b37f28235eeba118362c5d6f2ce9b335c49589f4724eb9000b92bee0) |
| 5 | 6415148 | `issuerA` transfers `[25200, 25600)` to `holderC` on project #3 | [`2e19cac3f094…`](https://stellar.expert/explorer/testnet/tx/2e19cac3f0941af70e535f37b59773070076ba711791bef4612da9aa6076e097) |
| 6 | 6415151 | `holderB` retires `[10020, 10080)` (60 units) for Blue Harbor Municipal School District → receipt #1 | [`806777fff894…`](https://stellar.expert/explorer/testnet/tx/806777fff89441110dd5f7b86671f9d9aee286a2b785a75c5948c7dc539f1069) |
| 7 | 6415154 | `holderC` retires `[25250, 25350)` (100 units) for Blue Harbor Transit Authority → receipt #2 | [`6777e1132c41…`](https://stellar.expert/explorer/testnet/tx/6777e1132c4121130c7942538613a6705f6586977cee8d21b459b0f196d4d9b9) |
| 8 | 6415158 | Create open Plastic Recovery project #4 (`PLAST-WOTA`, cap 30,000) | [`1bea9fdc83f7…`](https://stellar.expert/explorer/testnet/tx/1bea9fdc83f73bdba4be8036987cbcf9a346c29c5845bff7e6b0cc089b2d834d) |
| 9 | 6415162 | Issue `[0, 500)` on project #4 to `holderB` | [`2b831853c6d5…`](https://stellar.expert/explorer/testnet/tx/2b831853c6d5f9f13c8992b88f5ffe4ab35d666090bed3a88d6c38e011894ebe) |
| 10 | 6415164 | `holderB` retires `[0, 120)` (120 units) for Circular Packaging Co. Ltd → receipt #1 | [`45e66c4c2ed3…`](https://stellar.expert/explorer/testnet/tx/45e66c4c2ed30383132a36663d3b8a0d746d1aceb362415c62bc88356b9591ab) |
| 11 | 6415169 | `holderB` transfers `[300, 500)` to `holderC` on project #4 | [`a2ecc9317061…`](https://stellar.expert/explorer/testnet/tx/a2ecc9317061b25779add8c56d70dcab8e21b6e6a6d56db7e27ba359ed72042d) |
| 12 | 6415173 | `holderC` retires `[400, 450)` (50 units) for Circular Packaging Co. Ltd → receipt #2 | [`0a505749a2f6…`](https://stellar.expert/explorer/testnet/tx/0a505749a2f6f22ba7ec05d3b93e95ef976fbe0454fe2fa9c8194a87ec5d011b) |
| 13 | 6415176 | `holderB` (as issuer) creates Reforestation project #5 (`REFO-WOTA`, cap 200,000) | [`58b1decce923…`](https://stellar.expert/explorer/testnet/tx/58b1decce923160965a79f2414438454b95eb2b24846645de5e9ba3b08ec5fa9) |
| 14 | 6415179 | Project #5 issuer issues `[50000, 51200)` to `holderC` | [`30b796101630…`](https://stellar.expert/explorer/testnet/tx/30b7961016302f720464e1be5a6f24d990b22e3eadabab63efe84a4c5ae80ce9) |
| 15 | 6414802 | WASM code upload (contract install) | [`54556d7bbff6…`](https://stellar.expert/explorer/testnet/tx/54556d7bbff69dcfad15c7de6d23ede3bb9242616cb62c67c6f36cf0f8199cdd) |
| 16 | 6414806 | Contract instance deployment | [`e3176b12e24d…`](https://stellar.expert/explorer/testnet/tx/e3176b12e24dd020203a9f495aeb4cd260c6460f6e46589145c4865d1b625509) |
| 17 | 6415005 | Create project #1 (`MANGR-SW-2026`) | [`7fa5d3be5f34…`](https://stellar.expert/explorer/testnet/tx/7fa5d3be5f3467e411d88a7d333be8a0f02b13263e092027df1672bf70e9fc3f) |
| 18 | 6415057 | Create project #2 (`MANGR-OG2Q`) | [`003408572fdb…`](https://stellar.expert/explorer/testnet/tx/003408572fdbd6a9b5283a8a4dd95a566c21c7d4643e9ab09142b8a0864e00ad) |
| 19 | 6415099 | Create project #3 (`MANGR-SSO1`) | [`e92e06a1a568…`](https://stellar.expert/explorer/testnet/tx/e92e06a1a568ca78659025ab48f9b6b1ec6575462a5e5b75270428db76e852ac) |

</details>

---

## Merkle Encoding Specification

Designed to be domain-separated and deterministic across Rust and JavaScript:

- **Leaf hash:** `SHA-256(0x00 || project_id:u32be || start:u64be || end:u64be)` — 21-byte preimage. The `0x00` prefix prevents second-preimage attacks where an internal node is passed off as a leaf.
- **Internal node:** `SHA-256(0x01 || min(a, b) || max(a, b))` — sorted lexicographic pair ordering, so callers don't need positional left/right flags.
- **Odd layer handling:** The last unpaired node on an odd-sized layer is paired with itself (`combine(a, a)`), and its proof includes itself as the sibling hash.
- **Single-leaf tree:** `root == leaf`, proof = `[]`.
- **Max proof depth:** 16 levels (`ProofTooLong = #12`).

**Canonical test vector (verified both locally and on-chain via `compute_leaf_hash`):**

| Input | Expected SHA-256 |
|---|---|
| `project_id = 1, start = 100, end = 200` | `421a9e8c7314c9110ad008506fdd1e3f3651f59a07d2f090935237f8d3eee429` |

Project #3's on-chain `anchor_root` commits to 4 batch leaves:
`[1000, 2000)` · `[9995, 10150)` (crosses the 10,000 bucket boundary) · `[25000, 26500)` · `[42000, 43300)`.

---

## Contract Interface & Security Parameters

### Write Functions (Soroban `require_auth` enforced from stored project state)

| Function | Required Signer | Behavior |
|---|---|---|
| `create_project(params)` → `Result<u32>` | `params.creator` | Registers unique `code` (≤32 bytes), `name` (≤96 bytes), `serial_cap`, `methodology_hash`, optional `anchor_root`; creator becomes project `issuer`. |
| `issue({ project_id, to, start, end, proof })` | Project `issuer` (from storage, never caller-supplied address trust) | Validates bounds `[0, serial_cap)`, non-overlap with `AllocatedBucket`, Merkle proof if `anchor_root` is set; updates `AllocatedBucket`, `Holdings[to]`, `Balance[to]`; emits `Issued`. |
| `transfer({ project_id, from, to, start, end })` | `from` | Rejects self-transfer (`#6`) and insufficient exact-interval ownership (`#4`); moves sub-ranges, coalescing and splitting canonical ranges. |
| `retire({ project_id, holder, start, end, beneficiary, purpose_hash, evidence_hash })` → `Result<u64>` | `holder` | Verifies ownership of `[start, end)`, subtracts from `Holdings`/`Balance`, merges into global `RetiredBucket` (≤16 intervals per receipt, `#5`), snapshots `anchor_root` and `ledger_seq`, emits `Retired`, returns `receipt_id`. |
| `set_anchor_root({ project_id, anchor_root })` | Project `issuer` | Updates anchor for **future** batch issuances. Existing receipts keep their frozen `anchor_root` snapshot. |
| `rotate_issuer({ project_id, new_issuer })` | Current project `issuer` | Transfers project issuance authority without touching holders' existing serials. |

### Read Functions (permissionless, wallet-free)

`project_count`, `get_projects`, `get_project`, `balance_of(project_id, owner)`, `get_holdings(project_id, owner)`, `get_serial_status(project_id, serial)`, `check_range(project_id, start, end)`, `get_receipt`, `get_retirements(project_id, holder, page)` (25 receipts per page), `verify_receipt(project_id, receipt_id)`, `verify_anchor(project_id, start, end, proof)`, `compute_leaf_hash(project_id, start, end)`.

### Error Codes (`SerialisError`)

| Code | Variant | Meaning |
|---|---|---|
| 1 | `InvalidRange` | `start >= end` or invalid interval ordering |
| 2 | `SpanTooLarge` | Requested span exceeds per-call bucket limit (8 buckets = 80,000 serials) |
| 3 | `SerialsAlreadyAllocated` | Overlap with already-allocated or previously-retired serials (**anti-double-counting**) |
| 4 | `InsufficientSerialBalance` | Caller attempts to transfer/retire serials not owned in that exact interval |
| 5 | `FragmentationLimitExceeded` | Exceeds 64 holder ranges, 64 ranges per bucket, or 16 ranges per receipt |
| 6 | `SelfTransfer` | `from == to` in transfer |
| 7 | `CodeAlreadyTaken` | Duplicate project `code` |
| 8 | `InvalidMetadataLength` | Exceeds string/bytes bounds (`code` 32, `name` 96, `beneficiary` 64) |
| 9 | `ProjectNotFound` | Unknown `project_id` |
| 10 | `ReceiptNotFound` | Unknown `(project_id, receipt_id)` |
| 11 | `InvalidMerkleProof` | Proof fails SHA-256 anchor check (including forged sub-interval proofs) |
| 12 | `ProofTooLong` | Merkle proof exceeds 16 levels |
| 13 | `SerialOutOfBounds` | Serial index outside `[0, serial_cap)` |
| 14 | `ArithmeticOverflow` | Checked arithmetic guard (`overflow-checks = true` in release profile) |

### Resource & TTL Hygiene

- **Storage bucket size:** 10,000 serials per persistent `AllocatedBucket` key; **max 8 buckets per call**.
- **Canonical range merging:** Adjacent/overlapping intervals are normalized on write, bounding storage size and keeping binary-search lookups O(log n).
- **Persistent TTL extension:** Every write path calls `extend_ttl` with threshold **30 days** (`518,400` ledgers at 5s ledger close) and extend-to **60 days** (`1,036,800` ledgers), ensuring receipts and retired intervals do not expire.

---

## Build, Test & Reproduce

### Prerequisites
- Rust `stable` (built & tested with Rust **1.100.1**) with target `wasm32v1-none` (`rustup target add wasm32v1-none` — configured automatically via `rust-toolchain.toml`).
- Node.js **20+ / 22** (tested on Node 22.23).
- Optional: Stellar CLI (`stellar-cli` v23+) for interactive contract inspection/deploy.

### 1. Run Rust Unit Tests (12 deterministic tests)

```bash
cargo test --workspace --locked
```

Test coverage includes: Merkle leaf/domain separation and valid proofs, re-issue of overlapping and retired serials (`#3`), forged & sub-interval proofs (`#11`), unauthorized non-issuer issue attempts, cross-holder transfer conservation, partial retirement boundaries (`[10020, 10080)` leaves `10019` and `10080` untouched), cross-bucket spans across the 10,000 boundary, fragmentation limits, issuer rotation, and anchor rotation preserving frozen historical receipts.

### 2. Build Release Soroban WASM

Soroban SDK 30 intentionally requires `stellar contract build` (it strips unreachable spec entries and optimizes the WASM; a plain `cargo build` aborts with `soroban-sdk requires stellar-cli v30.0.0+`):

```bash
# Requires stellar-cli 30.1.0 (stellar 30.1.0 (91ab0ef...)) and Rust 1.100.1 (wasm32v1-none target)
stellar contract build --meta source_repo=github:jiumeng55/serialis
```

Output binary: `target/wasm32v1-none/release/serialis_contract.wasm`.

> **Bit-for-bit reproducible build (verified 2026-12-24):** Building this exact source tree with `stellar 30.1.0 (91ab0ef30cfe5c01264433970f496d54fac70b7a)` and `rustc 1.100.1` produces a **23,314-byte** WASM with SHA-256 **`960c88e7a0b103e93ddbbab09c8eae2de20757f21c1cb4caca285ad4ff98f0e8`** — **byte-for-byte identical** to the WASM binary stored on-chain at contract instance `CCKCDDVIDEWPMTBMYWUO7JAVXFF2H7TVTILAF2NUT2BORMEBJN6OQVJW` (and to upload tx `54556d7b…`). The `--meta source_repo=github:jiumeng55/serialis` flag is required for byte-identical output because it embeds the `source_repo` provenance key inside the `contractmetav0` custom section. Omitting `--meta` yields the same bytecode (`code`, `data`, `type`, `export` sections identical) differing only in that provenance metadata section. `scripts/verify-testnet.mjs` independently downloads the actual WASM binary stored on-chain and verifies its SHA-256 equals `960c88e7…`. Different compiler versions may change byte layout.

### 3. Run the Interactive Frontend Locally

Zero build step, zero bundler — pure ES modules + WebCrypto:

```bash
npm run web:snapshot   # regenerates web/data/snapshot.json & copies evidence JSON files
npm run web:serve      # serves http://127.0.0.1:4173
```

Open `http://127.0.0.1:4173` in your browser. The page first renders the audited snapshot, then upgrades to **LIVE Stellar Testnet RPC** (via `@stellar/stellar-sdk` ESM CDN and official RPC) once connected. If a network blocks public RPC, the badge honestly switches to *Audited Snapshot Mode* while local WebCrypto Merkle and SHA-256 evidence verification remain fully interactive.

### 4. Re-Running Seed & Attack Scripts (Requires Testnet Keys)

> **Honest idempotency note:** `scripts/seed-testnet.mjs` was written for a fresh contract deployment (creates unique project codes and issues specific serial ranges to fresh test wallets). Re-running it against an already-populated contract or with new random holder addresses for previously-transferred ranges will encounter `CodeAlreadyTaken (#7)` or `SerialsAlreadyAllocated (#3)`. To verify existing deployed state deterministically, always use `npm run verify:testnet`. `scripts/attack-evidence.mjs` supports `--contract <C...>` and expects `ISSUER_SECRET=S...` in the environment (never committed to git) and deduplicates already-verified failed transactions.

---

## Repository Layout

```text
serialis/
├── contracts/serialis/
│   ├── Cargo.toml              # soroban-sdk 30.1.0 (no_std)
│   └── src/
│       ├── lib.rs              # Contract entrypoints, interval algebra, storage & TTL logic
│       ├── types.rs            # Structs, DataKey enum, SerialisError, 6 contract events
│       ├── merkle.rs           # SHA-256 domain-separated leaf & sorted-pair proof verification
│       └── test.rs             # 12 unit tests
├── scripts/
│   ├── lib/serialis.mjs        # Shared Merkle & Stellar client helpers (SDK 16.4.1)
│   ├── seed-testnet.mjs        # Testnet seed & deployment recorder
│   ├── attack-evidence.mjs     # Broadcasts real attack txs and records on-ledger FAILED outcomes
│   ├── verify-testnet.mjs      # Zero-secret, read-only verifier (8 verification groups)
│   ├── build-web-snapshot.mjs  # Syncs verified chain manifest into web/data + static evidence
│   ├── render-summary.mjs      # Generates deployments/testnet-summary.md
│   └── serve-web.mjs           # Local static server for web/
├── web/                        # Zero-build frontend (GitHub Pages ready)
│   ├── index.html
│   ├── styles.css
│   ├── app.js                  # WebCrypto Merkle + SHA-256 + live RPC reads via Stellar SDK ESM
│   ├── data/snapshot.json
│   ├── evidence/               # Bundled evidence files for in-browser hashing
│   └── methodology/            # Bundled methodology files for SHA-256 verification
├── examples/                   # Canonical methodology & retirement evidence documents
├── deployments/
│   ├── testnet.json            # Full manifest of contract, projects, receipts, and tx hashes
│   ├── testnet-summary.md      # Human-readable tables with Stellar Expert links
│   └── verification-report.json# Latest zero-secret verification run output
└── .github/workflows/
    ├── ci.yml                  # Rust tests, WASM build, JS syntax checks
    └── pages.yml               # Auto-enables & deploys GitHub Pages from /web
```

---

## Honest Disclosures, Known Limitations & AI-Assisted Development

### Testnet & Real-World Scope
- **Stellar Testnet resets:** This contract is deployed on Stellar Testnet (Protocol 30), which Stellar Development Foundation periodically resets without notice. Testnet XLM has zero monetary value. If a future testnet reset clears the instance, all source code and scripts in this repository are provided to re-deploy cleanly.
- **Demonstration data, not certified offsets:** Project names, beneficiaries (`Blue Harbor Municipal School District`, `Blue Harbor Transit Authority`, `Circular Packaging Co. Ltd`), and attached methodology/evidence JSON files are realistic **demonstration fixtures** created for this hackathon. Serialis does **not** claim these are audited, Verra/Gold-Standard-certified carbon offsets.
- **Off-chain truth boundary:** Blockchains guarantee state transition integrity, conservation, and hash binding — they cannot, by themselves, prove that an off-chain carbon reduction physically happened or that a methodology PDF is accurate. Production adoption requires pairing Serialis with real registry governance, accredited auditors, and transparent `anchor_root` publishing. Here, Serialis eliminates **on-chain double issuance, unauthorized transfer, and post-retirement re-claiming**.

### Protocol Limitations & Design Trade-offs
- **Issuer authority over `anchor_root`:** The project issuer can rotate `anchor_root` via `set_anchor_root` to publish new certified batches. Serialis mitigates retroactive tampering in three ways: (1) `anchor_root` updates emit on-chain events and are publicly auditable in ledger history; (2) every retirement receipt freezes the `anchor_root` snapshot active at retirement; (3) already-allocated/retired serial intervals remain permanently locked in `AllocatedBucket` regardless of later `anchor_root` changes. For trust-minimized registries, issuers can publish batch roots across public channels and treat contract `anchor_root` history as append-only evidence.
- **Not a transferable fungible token (by design):** Serial intervals are deliberately non-fungible at the serial level and do not implement SEP-41 token interface; this preserves exact serial provenance at the cost of pool-based DeFi composability. Interval bundles can be traded OTC or wrapped at the application layer with full serial disclosure.
- **Seed script idempotency:** As noted above, `seed-testnet.mjs` targets fresh registries; deterministic verification is handled by `verify-testnet.mjs`.

### AI-Assisted Development & Reference Skills Disclosure
In compliance with hackathon transparency expectations, this project **was developed with substantial AI-agent assistance** (architecture drafting, Rust Soroban implementation, JavaScript verification/attack scripts, static frontend, and documentation), directed and reviewed under human project supervision. We used and drew directly from the following public GitHub skills and references:

- **[`stellar/stellar-dev-skill`](https://github.com/stellar/stellar-dev-skill)** — Official Stellar skills repository:
  - `stellar-smart-contracts` (development, security, testing references — guided `no_std`, `__constructor`, storage-scoped `require_auth` reads from `Project.issuer`, bucket storage limits, TTL extension, `#[contractevent]` design, and domain-separated SHA-256 Merkle hashing).
  - `stellar-dapp` (client integration and data-fetching patterns adapted to `@stellar/stellar-sdk` 16.4.1).
- **[`briwylde08/stellar-hackathon-faq`](https://github.com/briwylde08/stellar-hackathon-faq)** — Stellar hackathon FAQ reference for testnet tooling, Stellar Lab, and common Soroban deployment questions.
- **[`lumenloop/stellar-ecosystem-db`](https://github.com/lumenloop/stellar-ecosystem-db)** — Ecosystem landscape research to check existing environmental-asset projects on Stellar and confirm our serial-interval anti-double-counting angle is differentiated.

We made **zero** claims of fake users, fake community votes, or simulated transactions disguised as real ones. Every on-ledger `SUCCESS` and `FAILED` hash listed above is independently queryable on Stellar Testnet via public RPC and Stellar Expert.

---

## License

[MIT](./LICENSE) © 2026 Serialis Contributors.
