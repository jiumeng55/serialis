#![no_std]

mod intervals;
mod merkle;
mod types;

#[cfg(test)]
mod test;

use soroban_sdk::{contract, contractimpl, Address, BytesN, Env, String, Vec};

use crate::intervals::{
    contains_serial, merge_ranges, overlap_amount, subtract_range, total_len,
};
use crate::merkle::{leaf_hash, verify_merkle_proof};
use crate::types::{
    AnchorUpdated, DataKey, Issued, IssuerRotated, Project, ProjectCreated, Range, RangeCheck,
    ReceiptVerification, Retired, RetirementReceipt, SerialStatus, SerialisError, Transferred,
};

/// Serial space is sharded into fixed 10,000-serial buckets so every lookup and
/// every mutation touches a strictly bounded number of ledger entries.
pub const BUCKET_SIZE: u64 = 10_000;
/// Hard cap on how many distinct serial buckets a single call may touch.
pub const MAX_BUCKETS_PER_CALL: u64 = 8;
pub const MAX_BUCKET_RANGES: u32 = 64;
pub const MAX_HOLDER_RANGES: u32 = 64;
pub const MAX_RECEIPT_RANGES: u32 = 16;
pub const MAX_MERKLE_PROOF: u32 = 16;
pub const RECEIPT_PAGE_SIZE: u32 = 25;

const DAY_IN_LEDGERS: u32 = 17_280;
const TTL_THRESHOLD: u32 = 30 * DAY_IN_LEDGERS;
const TTL_EXTEND_TO: u32 = 60 * DAY_IN_LEDGERS;

const MAX_CODE_BYTES: u32 = 32;
const MAX_NAME_BYTES: u32 = 96;
const MAX_BENEFICIARY_BYTES: u32 = 64;

#[contract]
pub struct SerialisContract;

fn load_project(env: &Env, project_id: u32) -> Result<Project, SerialisError> {
    env.storage()
        .persistent()
        .get(&DataKey::Project(project_id))
        .ok_or(SerialisError::ProjectNotFound)
}

fn save_project(env: &Env, p: &Project) {
    let key = DataKey::Project(p.project_id);
    env.storage().persistent().set(&key, p);
    env.storage()
        .persistent()
        .extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND_TO);
}

fn read_ranges(env: &Env, key: &DataKey) -> Vec<Range> {
    env.storage()
        .persistent()
        .get(key)
        .unwrap_or_else(|| Vec::new(env))
}

fn write_ranges(env: &Env, key: &DataKey, list: &Vec<Range>) {
    if list.len() == 0 {
        env.storage().persistent().remove(key);
    } else {
        env.storage().persistent().set(key, list);
        env.storage()
            .persistent()
            .extend_ttl(key, TTL_THRESHOLD, TTL_EXTEND_TO);
    }
}

/// Persist holder ranges and derive cached `Balance` from the ranges themselves,
/// so the aggregate balance can never diverge from the interval set.
fn write_holdings(env: &Env, project_id: u32, owner: &Address, list: &Vec<Range>) {
    let rkey = DataKey::Holdings(project_id, owner.clone());
    write_ranges(env, &rkey, list);
    let bkey = DataKey::Balance(project_id, owner.clone());
    let bal = total_len(list);
    if bal == 0 {
        env.storage().persistent().remove(&bkey);
    } else {
        env.storage().persistent().set(&bkey, &bal);
        env.storage()
            .persistent()
            .extend_ttl(&bkey, TTL_THRESHOLD, TTL_EXTEND_TO);
    }
}

fn bucket_slice(start: u64, end: u64, bucket: u64) -> (u64, u64) {
    let bs = bucket.saturating_mul(BUCKET_SIZE);
    let be = bs.saturating_add(BUCKET_SIZE);
    let s = if start > bs { start } else { bs };
    let e = if end < be { end } else { be };
    (s, e)
}

fn validate_span(serial_cap: u64, start: u64, end: u64) -> Result<(u64, u64), SerialisError> {
    if start >= end || end > serial_cap {
        return Err(SerialisError::InvalidRange);
    }
    let b0 = start / BUCKET_SIZE;
    let b1 = (end - 1) / BUCKET_SIZE;
    if b1 - b0 + 1 > MAX_BUCKETS_PER_CALL {
        return Err(SerialisError::SpanTooLarge);
    }
    Ok((b0, b1))
}

#[contractimpl]
impl SerialisContract {
    pub fn __constructor(env: Env) {
        env.storage().instance().set(&DataKey::NextProjectId, &1u32);
        env.storage()
            .instance()
            .extend_ttl(TTL_THRESHOLD, TTL_EXTEND_TO);
    }

    /// Permissionless project registration. The creator becomes the project's
    /// issuer and can only issue serial ranges — never transfer or retire on
    /// behalf of holders without their signatures.
    pub fn create_project(
        env: Env,
        creator: Address,
        code: String,
        name: String,
        vintage: u32,
        serial_cap: u64,
        methodology_hash: BytesN<32>,
        anchor_root: Option<BytesN<32>>,
    ) -> Result<u32, SerialisError> {
        creator.require_auth();
        if code.len() == 0
            || code.len() > MAX_CODE_BYTES
            || name.len() == 0
            || name.len() > MAX_NAME_BYTES
        {
            return Err(SerialisError::InvalidMetadataLength);
        }
        if serial_cap == 0 {
            return Err(SerialisError::InvalidRange);
        }
        if env
            .storage()
            .persistent()
            .has(&DataKey::ProjectCode(code.clone()))
        {
            return Err(SerialisError::CodeAlreadyTaken);
        }

        let next_id: u32 = env
            .storage()
            .instance()
            .get(&DataKey::NextProjectId)
            .unwrap_or(1);
        let new_next = next_id
            .checked_add(1)
            .ok_or(SerialisError::ArithmeticOverflow)?;

        let p = Project {
            project_id: next_id,
            code: code.clone(),
            name,
            vintage,
            serial_cap,
            methodology_hash,
            anchor_root: anchor_root.clone(),
            issuer: creator.clone(),
            created_at: env.ledger().timestamp(),
            receipt_count: 0,
            total_issued: 0,
            total_retired: 0,
        };

        env.storage()
            .instance()
            .set(&DataKey::NextProjectId, &new_next);
        env.storage()
            .instance()
            .extend_ttl(TTL_THRESHOLD, TTL_EXTEND_TO);

        save_project(&env, &p);
        let ckey = DataKey::ProjectCode(code.clone());
        env.storage().persistent().set(&ckey, &next_id);
        env.storage()
            .persistent()
            .extend_ttl(&ckey, TTL_THRESHOLD, TTL_EXTEND_TO);

        ProjectCreated {
            project_id: next_id,
            issuer: creator,
            code,
            serial_cap,
            anchor_root,
        }
        .publish(&env);

        Ok(next_id)
    }

    pub fn set_anchor_root(
        env: Env,
        project_id: u32,
        anchor_root: Option<BytesN<32>>,
    ) -> Result<(), SerialisError> {
        let mut p = load_project(&env, project_id)?;
        p.issuer.require_auth();
        p.anchor_root = anchor_root.clone();
        save_project(&env, &p);
        AnchorUpdated {
            project_id,
            issuer: p.issuer,
            anchor_root,
        }
        .publish(&env);
        Ok(())
    }

    pub fn rotate_issuer(
        env: Env,
        project_id: u32,
        new_issuer: Address,
    ) -> Result<(), SerialisError> {
        let mut p = load_project(&env, project_id)?;
        p.issuer.require_auth();
        p.issuer = new_issuer.clone();
        save_project(&env, &p);
        IssuerRotated {
            project_id,
            new_issuer,
        }
        .publish(&env);
        Ok(())
    }

    /// Issue unallocated serial interval `[start, end)` to `to`.
    /// Only the project's stored `issuer` can sign. Serials that are currently
    /// held OR previously retired are permanently allocated and rejected.
    pub fn issue(
        env: Env,
        project_id: u32,
        to: Address,
        start: u64,
        end: u64,
        proof: Vec<BytesN<32>>,
    ) -> Result<(), SerialisError> {
        let mut p = load_project(&env, project_id)?;
        p.issuer.require_auth();

        let (b0, b1) = validate_span(p.serial_cap, start, end)?;
        if proof.len() > MAX_MERKLE_PROOF {
            return Err(SerialisError::ProofTooLong);
        }
        let anchored = p.anchor_root.is_some();
        if let Some(root) = p.anchor_root.clone() {
            let lh = leaf_hash(&env, project_id, start, end);
            if !verify_merkle_proof(&env, &root, &lh, &proof) {
                return Err(SerialisError::InvalidMerkleProof);
            }
        }

        // Phase 1: read-only validation (fail before touching any write entry).
        let mut bucket_cur: Vec<(u64, Vec<Range>)> = Vec::new(&env);
        let mut b = b0;
        loop {
            let cur = read_ranges(&env, &DataKey::AllocatedBucket(project_id, b));
            let (s, e) = bucket_slice(start, end, b);
            if overlap_amount(&cur, s, e) > 0 {
                return Err(SerialisError::SerialsAlreadyAllocated);
            }
            bucket_cur.push_back((b, cur));
            if b == b1 {
                break;
            }
            b += 1;
        }

        let to_holdings = read_ranges(&env, &DataKey::Holdings(project_id, to.clone()));
        let new_holdings = merge_ranges(&env, &to_holdings, start, end, MAX_HOLDER_RANGES)?;

        let mut merged_buckets: Vec<(u64, Vec<Range>)> = Vec::new(&env);
        for item in bucket_cur.iter() {
            let (s, e) = bucket_slice(start, end, item.0);
            let merged = merge_ranges(&env, &item.1, s, e, MAX_BUCKET_RANGES)?;
            merged_buckets.push_back((item.0, merged));
        }

        // Phase 2: atomic writes.
        for item in merged_buckets.iter() {
            write_ranges(
                &env,
                &DataKey::AllocatedBucket(project_id, item.0),
                &item.1,
            );
        }
        write_holdings(&env, project_id, &to, &new_holdings);

        let amount = end - start;
        p.total_issued = p
            .total_issued
            .checked_add(amount)
            .ok_or(SerialisError::ArithmeticOverflow)?;
        save_project(&env, &p);

        Issued {
            project_id,
            to,
            start,
            end,
            amount,
            anchored,
        }
        .publish(&env);
        Ok(())
    }

    /// Transfer exact serial interval `[start, end)` from `from` to `to`.
    /// Splits and coalesces interval lists so serial-level provenance survives.
    pub fn transfer(
        env: Env,
        project_id: u32,
        from: Address,
        to: Address,
        start: u64,
        end: u64,
    ) -> Result<(), SerialisError> {
        let p = load_project(&env, project_id)?;
        from.require_auth();
        if from == to {
            return Err(SerialisError::SelfTransfer);
        }
        let _b = validate_span(p.serial_cap, start, end)?;

        let from_list = read_ranges(&env, &DataKey::Holdings(project_id, from.clone()));
        let amount = end - start;
        if overlap_amount(&from_list, start, end) != amount {
            return Err(SerialisError::InsufficientSerialBalance);
        }

        let (from_new, removed) = subtract_range(&env, &from_list, start, end);
        let to_list = read_ranges(&env, &DataKey::Holdings(project_id, to.clone()));
        let to_new = merge_ranges(&env, &to_list, start, end, MAX_HOLDER_RANGES)?;

        write_holdings(&env, project_id, &from, &from_new);
        write_holdings(&env, project_id, &to, &to_new);

        Transferred {
            project_id,
            from,
            to,
            start,
            end,
            amount: removed,
        }
        .publish(&env);
        Ok(())
    }

    /// Permanently retire exact serials `[start, end)` from `holder` for a named
    /// beneficiary and purpose, producing an immutable on-chain receipt.
    /// Retired serials can never be transferred, retired again, or re-issued.
    pub fn retire(
        env: Env,
        project_id: u32,
        holder: Address,
        start: u64,
        end: u64,
        beneficiary: String,
        purpose_hash: BytesN<32>,
        evidence_hash: BytesN<32>,
    ) -> Result<u64, SerialisError> {
        let mut p = load_project(&env, project_id)?;
        holder.require_auth();

        if beneficiary.len() == 0 || beneficiary.len() > MAX_BENEFICIARY_BYTES {
            return Err(SerialisError::InvalidMetadataLength);
        }
        let (b0, b1) = validate_span(p.serial_cap, start, end)?;
        let amount = end - start;

        let holder_list = read_ranges(&env, &DataKey::Holdings(project_id, holder.clone()));
        if overlap_amount(&holder_list, start, end) != amount {
            return Err(SerialisError::InsufficientSerialBalance);
        }

        // Collect exact contiguous retired pieces (at most 16 per receipt).
        let mut pieces: Vec<Range> = Vec::new(&env);
        for r in holder_list.iter() {
            if r.end <= start {
                continue;
            }
            if r.start >= end {
                break;
            }
            let s = if r.start > start { r.start } else { start };
            let e = if r.end < end { r.end } else { end };
            if pieces.len() >= MAX_RECEIPT_RANGES {
                return Err(SerialisError::FragmentationLimitExceeded);
            }
            pieces.push_back(Range { start: s, end: e });
        }

        let (holder_new, _removed) = subtract_range(&env, &holder_list, start, end);

        // Precompute bucket retired-set merges before any write.
        let mut retired_merges: Vec<(u64, Vec<Range>)> = Vec::new(&env);
        let mut b = b0;
        loop {
            let rkey = DataKey::RetiredBucket(project_id, b);
            let cur = read_ranges(&env, &rkey);
            let (s, e) = bucket_slice(start, end, b);
            let merged = merge_ranges(&env, &cur, s, e, MAX_BUCKET_RANGES)?;
            retired_merges.push_back((b, merged));
            if b == b1 {
                break;
            }
            b += 1;
        }

        for item in retired_merges.iter() {
            write_ranges(&env, &DataKey::RetiredBucket(project_id, item.0), &item.1);
        }
        write_holdings(&env, project_id, &holder, &holder_new);

        let receipt_id = p
            .receipt_count
            .checked_add(1)
            .ok_or(SerialisError::ArithmeticOverflow)?;
        p.receipt_count = receipt_id;
        p.total_retired = p
            .total_retired
            .checked_add(amount)
            .ok_or(SerialisError::ArithmeticOverflow)?;
        save_project(&env, &p);

        let page_size_u64 = RECEIPT_PAGE_SIZE as u64;
        let page_index = u32::try_from((receipt_id - 1) / page_size_u64)
            .map_err(|_| SerialisError::ArithmeticOverflow)?;
        let page_key = DataKey::HolderReceiptPage(project_id, holder.clone(), page_index);
        let mut page_ids: Vec<u64> = env
            .storage()
            .persistent()
            .get(&page_key)
            .unwrap_or_else(|| Vec::new(&env));
        page_ids.push_back(receipt_id);
        env.storage().persistent().set(&page_key, &page_ids);
        env.storage()
            .persistent()
            .extend_ttl(&page_key, TTL_THRESHOLD, TTL_EXTEND_TO);

        let receipt = RetirementReceipt {
            receipt_id,
            project_id,
            retirer: holder.clone(),
            ranges: pieces,
            amount,
            beneficiary: beneficiary.clone(),
            purpose_hash,
            evidence_hash,
            anchor_root: p.anchor_root.clone(),
            ledger_seq: env.ledger().sequence(),
            timestamp: env.ledger().timestamp(),
        };
        let rec_key = DataKey::Receipt(project_id, receipt_id);
        env.storage().persistent().set(&rec_key, &receipt);
        env.storage()
            .persistent()
            .extend_ttl(&rec_key, TTL_THRESHOLD, TTL_EXTEND_TO);

        Retired {
            project_id,
            retirer: holder,
            receipt_id,
            amount,
            beneficiary,
        }
        .publish(&env);

        Ok(receipt_id)
    }

    // ---------------- View functions (no auth, read-only) ----------------

    pub fn get_project(env: Env, project_id: u32) -> Result<Project, SerialisError> {
        load_project(&env, project_id)
    }

    pub fn project_count(env: Env) -> u32 {
        let next: u32 = env
            .storage()
            .instance()
            .get(&DataKey::NextProjectId)
            .unwrap_or(1);
        next.saturating_sub(1)
    }

    /// Bounded page read over contiguous project IDs (max 20 per call).
    pub fn get_projects(env: Env, offset: u32, limit: u32) -> Vec<Project> {
        let count = Self::project_count(env.clone());
        let cap = if limit > 20 { 20 } else { limit };
        let mut out = Vec::new(&env);
        let mut id = offset.saturating_add(1);
        while id <= count && out.len() < cap {
            if let Ok(p) = load_project(&env, id) {
                out.push_back(p);
            }
            id += 1;
        }
        out
    }

    pub fn balance_of(env: Env, project_id: u32, owner: Address) -> u64 {
        env.storage()
            .persistent()
            .get(&DataKey::Balance(project_id, owner))
            .unwrap_or(0)
    }

    pub fn get_holdings(env: Env, project_id: u32, owner: Address) -> Vec<Range> {
        read_ranges(&env, &DataKey::Holdings(project_id, owner))
    }

    pub fn get_receipt(
        env: Env,
        project_id: u32,
        receipt_id: u64,
    ) -> Result<RetirementReceipt, SerialisError> {
        env.storage()
            .persistent()
            .get(&DataKey::Receipt(project_id, receipt_id))
            .ok_or(SerialisError::ReceiptNotFound)
    }

    /// One bounded page read returning up to 25 full retirement receipts of a holder.
    pub fn get_retirements(
        env: Env,
        project_id: u32,
        holder: Address,
        page: u32,
    ) -> Vec<RetirementReceipt> {
        let ids: Vec<u64> = env
            .storage()
            .persistent()
            .get(&DataKey::HolderReceiptPage(project_id, holder, page))
            .unwrap_or_else(|| Vec::new(&env));
        let mut out = Vec::new(&env);
        for id in ids.iter() {
            if let Ok(r) = Self::get_receipt(env.clone(), project_id, id) {
                out.push_back(r);
            }
        }
        out
    }

    pub fn get_serial_status(
        env: Env,
        project_id: u32,
        serial: u64,
    ) -> Result<SerialStatus, SerialisError> {
        let p = load_project(&env, project_id)?;
        if serial >= p.serial_cap {
            return Err(SerialisError::SerialOutOfBounds);
        }
        let bucket = serial / BUCKET_SIZE;
        let alloc = read_ranges(&env, &DataKey::AllocatedBucket(project_id, bucket));
        let allocated = contains_serial(&alloc, serial);
        let retired = if allocated {
            let ret = read_ranges(&env, &DataKey::RetiredBucket(project_id, bucket));
            contains_serial(&ret, serial)
        } else {
            false
        };
        Ok(SerialStatus {
            serial,
            allocated,
            retired,
        })
    }

    pub fn check_range(
        env: Env,
        project_id: u32,
        start: u64,
        end: u64,
    ) -> Result<RangeCheck, SerialisError> {
        let p = load_project(&env, project_id)?;
        let (b0, b1) = validate_span(p.serial_cap, start, end)?;
        let mut allocated_amount: u64 = 0;
        let mut retired_amount: u64 = 0;
        let mut b = b0;
        loop {
            let (s, e) = bucket_slice(start, end, b);
            let alloc = read_ranges(&env, &DataKey::AllocatedBucket(project_id, b));
            let ret = read_ranges(&env, &DataKey::RetiredBucket(project_id, b));
            allocated_amount += overlap_amount(&alloc, s, e);
            retired_amount += overlap_amount(&ret, s, e);
            if b == b1 {
                break;
            }
            b += 1;
        }
        let span_total = end - start;
        let circulating_amount = allocated_amount - retired_amount;
        let unissued_amount = span_total - allocated_amount;
        Ok(RangeCheck {
            start,
            end,
            allocated_amount,
            retired_amount,
            circulating_amount,
            unissued_amount,
        })
    }

    /// Verify that a specific on-chain receipt's declared amount equals the sum
    /// of its intervals, and that **every serial** in those intervals is still
    /// recorded as retired in the project's retired buckets. Bounded to <= 8 buckets.
    pub fn verify_receipt(
        env: Env,
        project_id: u32,
        receipt_id: u64,
    ) -> Result<ReceiptVerification, SerialisError> {
        let receipt = Self::get_receipt(env.clone(), project_id, receipt_id)?;
        let declared_sum = total_len(&receipt.ranges);
        let declared_amount_matches = declared_sum == receipt.amount;

        let mut first_s = u64::MAX;
        let mut last_e: u64 = 0;
        for r in receipt.ranges.iter() {
            if r.start < first_s {
                first_s = r.start;
            }
            if r.end > last_e {
                last_e = r.end;
            }
        }

        let mut verified_retired_amount: u64 = 0;
        if last_e > first_s {
            let b0 = first_s / BUCKET_SIZE;
            let b1 = (last_e - 1) / BUCKET_SIZE;
            // Retire guarantees <= MAX_BUCKETS_PER_CALL for a single receipt's span.
            let max_b = if b1 - b0 + 1 > MAX_BUCKETS_PER_CALL {
                b0 + MAX_BUCKETS_PER_CALL - 1
            } else {
                b1
            };
            let mut b = b0;
            loop {
                let ret = read_ranges(&env, &DataKey::RetiredBucket(project_id, b));
                let (bs, be) = bucket_slice(first_s, last_e, b);
                for r in receipt.ranges.iter() {
                    let s = if r.start > bs { r.start } else { bs };
                    let e = if r.end < be { r.end } else { be };
                    if s < e {
                        verified_retired_amount += overlap_amount(&ret, s, e);
                    }
                }
                if b == max_b {
                    break;
                }
                b += 1;
            }
        }

        Ok(ReceiptVerification {
            receipt: receipt.clone(),
            declared_amount_matches,
            all_ranges_still_retired: declared_amount_matches
                && verified_retired_amount == receipt.amount,
            verified_retired_amount,
        })
    }

    pub fn compute_leaf_hash(env: Env, project_id: u32, start: u64, end: u64) -> BytesN<32> {
        leaf_hash(&env, project_id, start, end)
    }

    /// Public read-only Merkle inclusion check against a project's current anchor root.
    pub fn verify_anchor(
        env: Env,
        project_id: u32,
        start: u64,
        end: u64,
        proof: Vec<BytesN<32>>,
    ) -> Result<bool, SerialisError> {
        let p = load_project(&env, project_id)?;
        if proof.len() > MAX_MERKLE_PROOF {
            return Err(SerialisError::ProofTooLong);
        }
        match p.anchor_root {
            None => Ok(true),
            Some(root) => {
                let lh = leaf_hash(&env, project_id, start, end);
                Ok(verify_merkle_proof(&env, &root, &lh, &proof))
            }
        }
    }
}
