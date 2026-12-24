#![cfg(test)]

extern crate std;

use crate::intervals::{contains_serial, is_canonical, merge_ranges, overlap_amount, subtract_range, total_len};
use crate::types::{DataKey, Range, SerialisError};
use crate::{SerialisContract, SerialisContractClient, BUCKET_SIZE, MAX_BUCKETS_PER_CALL};
use soroban_sdk::testutils::storage::Persistent as _;
use soroban_sdk::testutils::{Address as _, Events as _, Ledger as _, MockAuth, MockAuthInvoke};
use soroban_sdk::{Address, Bytes, BytesN, Env, Event as _, IntoVal, String, Vec};

use std::collections::BTreeSet;

fn hex32(s: &str) -> [u8; 32] {
    assert_eq!(s.len(), 64);
    let mut out = [0u8; 32];
    for i in 0..32 {
        out[i] = u8::from_str_radix(&s[2 * i..2 * i + 2], 16).unwrap();
    }
    out
}

fn hash32(env: &Env, byte: u8) -> BytesN<32> {
    BytesN::from_array(env, &[byte; 32])
}

fn s(env: &Env, text: &str) -> String {
    String::from_str(env, text)
}

struct Setup {
    env: Env,
    id: Address,
    client: SerialisContractClient<'static>,
    issuer: Address,
    a: Address,
    b: Address,
    c: Address,
}

fn setup() -> Setup {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_timestamp(1_800_000_000);
    let issuer = Address::generate(&env);
    let id = env.register(SerialisContract, ());
    let client = SerialisContractClient::new(&env, &id);
    Setup {
        a: Address::generate(&env),
        b: Address::generate(&env),
        c: Address::generate(&env),
        issuer,
        env,
        id,
        client,
    }
}

fn create_basic(t: &Setup, code: &str, cap: u64) -> u32 {
    t.client.create_project(
        &t.issuer,
        &s(&t.env, code),
        &s(&t.env, "Mangrove Restoration 2026"),
        &2026u32,
        &cap,
        &hash32(&t.env, 0x11),
        &None,
    )
}

fn empty_proof(env: &Env) -> Vec<BytesN<32>> {
    Vec::new(env)
}

// ---------------- Pure interval algebra vs BTreeSet oracle ----------------

#[test]
fn pure_interval_merge_and_subtract_edge_cases() {
    let env = Env::default();
    let mut l = Vec::new(&env);
    l = merge_ranges(&env, &l, 100, 200, 64).unwrap();
    l = merge_ranges(&env, &l, 200, 300, 64).unwrap(); // touching -> coalesce
    l = merge_ranges(&env, &l, 350, 400, 64).unwrap();
    l = merge_ranges(&env, &l, 290, 360, 64).unwrap(); // bridges both
    assert_eq!(l, soroban_sdk::vec![&env, Range { start: 100, end: 400 }]);
    assert!(is_canonical(&l));

    let (after_split, removed) = subtract_range(&env, &l, 150, 350);
    assert_eq!(removed, 200);
    assert_eq!(
        after_split,
        soroban_sdk::vec![&env, Range { start: 100, end: 150 }, Range { start: 350, end: 400 }]
    );
    assert!(is_canonical(&after_split));

    assert!(contains_serial(&after_split, 100));
    assert!(!contains_serial(&after_split, 150));
    assert!(!contains_serial(&after_split, 349));
    assert!(contains_serial(&after_split, 399));
    assert!(!contains_serial(&after_split, 400));

    // Fragmentation cap enforced
    assert_eq!(
        merge_ranges(&env, &after_split, 500, 501, 2).err(),
        Some(SerialisError::FragmentationLimitExceeded)
    );
}

#[test]
fn pure_interval_fuzz_against_btreeset_oracle() {
    let env = Env::default();
    let universe: u64 = 600;
    for seed in [1u64, 42, 2026, 999_983] {
        let mut rng = seed;
        let mut next = || {
            rng ^= rng << 13;
            rng ^= rng >> 7;
            rng ^= rng << 17;
            rng
        };

        let mut list = Vec::new(&env);
        let mut model: BTreeSet<u64> = BTreeSet::new();

        for step in 0..5_000u32 {
            env.cost_estimate().budget().reset_unlimited();
            let a = next() % universe;
            let b = a + 1 + (next() % 40).min(universe - a - 1);
            if next() % 2 == 0 {
                list = merge_ranges(&env, &list, a, b, 512).unwrap();
                for x in a..b {
                    model.insert(x);
                }
            } else {
                let (new_list, removed) = subtract_range(&env, &list, a, b);
                list = new_list;
                let mut model_removed: u64 = 0;
                for x in a..b {
                    if model.remove(&x) {
                        model_removed += 1;
                    }
                }
                assert_eq!(removed, model_removed, "step {step}");
            }
            assert!(is_canonical(&list));
            assert_eq!(total_len(&list), model.len() as u64);
            if step % 50 == 0 {
                for x in 0..universe {
                    assert_eq!(contains_serial(&list, x), model.contains(&x), "x={x}");
                }
                assert_eq!(overlap_amount(&list, 10, 590), {
                    let mut c = 0u64;
                    for x in 10..590 {
                        if model.contains(&x) {
                            c += 1;
                        }
                    }
                    c
                });
            }
        }
    }
}

// ---------------- Contract lifecycle & domain rules ----------------

#[test]
fn project_creation_validation_and_auth() {
    let t = setup();
    assert_eq!(t.client.project_count(), 0);
    let pid = create_basic(&t, "MANGROVE-VN-26", 50_000);
    assert_eq!(pid, 1);
    assert_eq!(t.client.project_count(), 1);
    assert_eq!(t.client.get_project(&1).issuer, t.issuer);

    // Duplicate code rejected
    assert_eq!(
        t.client.try_create_project(
            &t.issuer,
            &s(&t.env, "MANGROVE-VN-26"),
            &s(&t.env, "Other name"),
            &2026u32,
            &100u64,
            &hash32(&t.env, 0x22),
            &None,
        ),
        Err(Ok(SerialisError::CodeAlreadyTaken))
    );

    // Invalid metadata / caps rejected
    assert_eq!(
        t.client.try_create_project(
            &t.issuer,
            &s(&t.env, ""),
            &s(&t.env, "Name"),
            &2026u32,
            &100u64,
            &hash32(&t.env, 0x22),
            &None,
        ),
        Err(Ok(SerialisError::InvalidMetadataLength))
    );
    assert_eq!(
        t.client.try_create_project(
            &t.issuer,
            &s(&t.env, "CAP-0"),
            &s(&t.env, "Name"),
            &2026u32,
            &0u64,
            &hash32(&t.env, 0x22),
            &None,
        ),
        Err(Ok(SerialisError::InvalidRange))
    );

    // Non-creator cannot forge creation without creator signature (auth checked below in auth test)
    let projects = t.client.get_projects(&0, &20);
    assert_eq!(projects.len(), 1);
    assert_eq!(projects.get(0).unwrap().code, s(&t.env, "MANGROVE-VN-26"));
}

#[test]
fn issue_transfer_retire_full_lifecycle_and_permanence() {
    let t = setup();
    create_basic(&t, "WETLAND-26", 30_000);

    // Issue across bucket boundary: [9990, 10020) touches buckets 0 and 1
    t.client.issue(&1, &t.a, &9_990, &10_020, &empty_proof(&t.env));
    assert_eq!(t.client.balance_of(&1, &t.a), 30);
    assert_eq!(
        t.client.get_holdings(&1, &t.a),
        soroban_sdk::vec![&t.env, Range { start: 9_990, end: 10_020 }]
    );
    assert_eq!(
        t.client.get_serial_status(&1, &10_000),
        crate::types::SerialStatus { serial: 10_000, allocated: true, retired: false }
    );
    assert!(!t.client.get_serial_status(&1, &9_989).allocated);

    // Overlapping issue rejected (both partial and contained)
    assert_eq!(
        t.client.try_issue(&1, &t.b, &10_000, &10_050, &empty_proof(&t.env)),
        Err(Ok(SerialisError::SerialsAlreadyAllocated))
    );
    // Adjacent non-overlapping issue to another holder allowed
    t.client.issue(&1, &t.b, &10_020, &10_050, &empty_proof(&t.env));

    // Partial transfer from A to B crossing bucket boundary
    t.client.transfer(&1, &t.a, &t.b, &9_995, &10_010);
    assert_eq!(t.client.balance_of(&1, &t.a), 15);
    assert_eq!(t.client.balance_of(&1, &t.b), 45); // 30 + 15
    assert_eq!(
        t.client.get_holdings(&1, &t.a),
        soroban_sdk::vec![&t.env, Range { start: 9_990, end: 9_995 }, Range { start: 10_010, end: 10_020 }]
    );
    // B's holdings coalesce into one contiguous interval [10_000? no: B had 10020..10050 + 9995..10010 -> two ranges]
    assert_eq!(
        t.client.get_holdings(&1, &t.b),
        soroban_sdk::vec![&t.env, Range { start: 9_995, end: 10_010 }, Range { start: 10_020, end: 10_050 }]
    );

    // Transferring a span across a gap fails (A lacks 9995..10010? A lacks 9995..10010? A has 9990..9995 + 10010..10020)
    assert_eq!(
        t.client.try_transfer(&1, &t.a, &t.c, &9_990, &10_020),
        Err(Ok(SerialisError::InsufficientSerialBalance))
    );

    // Retire A's second piece partially
    let ev_hash = hash32(&t.env, 0xAA);
    let p_hash = hash32(&t.env, 0xBB);
    let rid = t.client.retire(
        &1,
        &t.a,
        &10_012,
        &10_018,
        &s(&t.env, "Acme Corp FY2026 Scope 2"),
        &p_hash,
        &ev_hash,
    );
    assert_eq!(rid, 1);
    assert_eq!(t.client.balance_of(&1, &t.a), 9); // 15 - 6

    let v = t.client.verify_receipt(&1, &1);
    assert!(v.declared_amount_matches);
    assert!(v.all_ranges_still_retired);
    assert_eq!(v.verified_retired_amount, 6);
    assert_eq!(v.receipt.beneficiary, s(&t.env, "Acme Corp FY2026 Scope 2"));
    assert_eq!(v.receipt.purpose_hash, p_hash);
    assert_eq!(v.receipt.evidence_hash, ev_hash);

    // Retired serials cannot be retired again or transferred
    assert_eq!(
        t.client.try_retire(
            &1,
            &t.a,
            &10_012,
            &10_013,
            &s(&t.env, "Someone else"),
            &p_hash,
            &ev_hash,
        ),
        Err(Ok(SerialisError::InsufficientSerialBalance))
    );
    // And cannot be re-issued by the project issuer (permanent anti-double-count)
    assert_eq!(
        t.client.try_issue(&1, &t.c, &10_012, &10_013, &empty_proof(&t.env)),
        Err(Ok(SerialisError::SerialsAlreadyAllocated))
    );
    assert_eq!(
        t.client.get_serial_status(&1, &10_012),
        crate::types::SerialStatus { serial: 10_012, allocated: true, retired: true }
    );

    // Retired serials in holder's list are removed from holdings
    assert_eq!(
        t.client.get_holdings(&1, &t.a),
        soroban_sdk::vec![&t.env, Range { start: 9_990, end: 9_995 }, Range { start: 10_010, end: 10_012 }, Range { start: 10_018, end: 10_020 }]
    );

    let p = t.client.get_project(&1);
    assert_eq!(p.total_issued, 60);
    assert_eq!(p.total_retired, 6);
    assert_eq!(p.receipt_count, 1);
    assert_eq!(
        t.client.balance_of(&1, &t.a) + t.client.balance_of(&1, &t.b) + t.client.balance_of(&1, &t.c),
        p.total_issued - p.total_retired
    );

    let rc = t.client.check_range(&1, &9_990, &10_050);
    assert_eq!(rc.allocated_amount, 60);
    assert_eq!(rc.retired_amount, 6);
    assert_eq!(rc.circulating_amount, 54);
    assert_eq!(rc.unissued_amount, 0);

    // Holder receipt pagination returns the receipt
    let rs = t.client.get_retirements(&1, &t.a, &0);
    assert_eq!(rs.len(), 1);
    assert_eq!(rs.get(0).unwrap().receipt_id, 1);
    assert_eq!(t.client.get_retirements(&1, &t.b, &0).len(), 0);
}

#[test]
fn separate_retirements_strict_ownership_and_retired_bucket_coalescing() {
    let t = setup();
    create_basic(&t, "RETIRE-TEST", 20_000);
    // Interleave ownership: A owns [0,10) [20,30) [40,50), B owns [10,20) [30,40)
    for i in 0..2u64 {
        let base = i * 20;
        t.client.issue(&1, &t.a, &base, &(base + 10), &empty_proof(&t.env));
        t.client.issue(&1, &t.b, &(base + 10), &(base + 20), &empty_proof(&t.env));
    }

    // A cannot retire a span covering B's interleaved serials.
    assert_eq!(
        t.client.try_retire(&1, &t.a, &5, &25, &s(&t.env, "Overlaps B"), &hash32(&t.env, 1), &hash32(&t.env, 2)),
        Err(Ok(SerialisError::InsufficientSerialBalance))
    );

    // A retires [0,10) for Beneficiary One; B then retires adjacent [10,20) for Beneficiary Two.
    let r1 = t.client.retire(&1, &t.a, &0, &10, &s(&t.env, "Beneficiary One"), &hash32(&t.env, 1), &hash32(&t.env, 2));
    let r2 = t.client.retire(&1, &t.b, &10, &20, &s(&t.env, "Beneficiary Two"), &hash32(&t.env, 3), &hash32(&t.env, 4));
    assert_eq!((r1, r2), (1, 2));

    let v1 = t.client.verify_receipt(&1, &r1);
    let v2 = t.client.verify_receipt(&1, &r2);
    assert!(v1.declared_amount_matches && v1.all_ranges_still_retired && v1.receipt.amount == 10);
    assert!(v2.declared_amount_matches && v2.all_ranges_still_retired && v2.receipt.amount == 10);
    assert_ne!(v1.receipt.retirer, v2.receipt.retirer);

    // Global RetiredBucket coalesces [0,20) so check_range reports exactly 20 retired (no double count).
    let rc = t.client.check_range(&1, &0, &20);
    assert_eq!(rc.allocated_amount, 20);
    assert_eq!(rc.retired_amount, 20);
    assert_eq!(rc.circulating_amount, 0);
    assert_eq!(t.client.check_range(&1, &0, &40).retired_amount, 20);

    // Adjacent retired serials cannot be retired or moved again by either party.
    assert_eq!(
        t.client.try_retire(&1, &t.b, &0, &5, &s(&t.env, "Try re-retire"), &hash32(&t.env, 5), &hash32(&t.env, 6)),
        Err(Ok(SerialisError::InsufficientSerialBalance))
    );
    assert_eq!(
        t.client.try_transfer(&1, &t.a, &t.c, &5, &12),
        Err(Ok(SerialisError::InsufficientSerialBalance))
    );
}

#[test]
fn span_and_bounds_validation() {
    let t = setup();
    create_basic(&t, "BOUND-26", 200_000);
    let max_span = MAX_BUCKETS_PER_CALL * BUCKET_SIZE;

    // Reversed & zero-length & over-cap rejected
    assert_eq!(
        t.client.try_issue(&1, &t.a, &100, &100, &empty_proof(&t.env)),
        Err(Ok(SerialisError::InvalidRange))
    );
    assert_eq!(
        t.client.try_issue(&1, &t.a, &200, &100, &empty_proof(&t.env)),
        Err(Ok(SerialisError::InvalidRange))
    );
    assert_eq!(
        t.client.try_issue(&1, &t.a, &199_990, &200_001, &empty_proof(&t.env)),
        Err(Ok(SerialisError::InvalidRange))
    );
    assert_eq!(
        t.client.try_get_serial_status(&1, &200_000),
        Err(Ok(SerialisError::SerialOutOfBounds))
    );

    // Span touching 9 buckets (> MAX_BUCKETS_PER_CALL=8) rejected:
    // start=9_999 (bucket 0), end=89_999 -> (end-1)/10000 = 8 -> 9 buckets
    assert_eq!(
        t.client.try_issue(&1, &t.a, &9_999, &89_999, &empty_proof(&t.env)),
        Err(Ok(SerialisError::SpanTooLarge))
    );
    assert_eq!(
        t.client.try_issue(&1, &t.a, &0, &(max_span + 50_000), &empty_proof(&t.env)),
        Err(Ok(SerialisError::SpanTooLarge))
    );

    // Self transfer rejected
    t.client.issue(&1, &t.a, &10, &20, &empty_proof(&t.env));
    assert_eq!(
        t.client.try_transfer(&1, &t.a, &t.a, &10, &11),
        Err(Ok(SerialisError::SelfTransfer))
    );

    // Long beneficiary string rejected
    let long = s(&t.env, "BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB"); // 65 chars
    assert_eq!(
        t.client.try_retire(&1, &t.a, &10, &11, &long, &hash32(&t.env, 1), &hash32(&t.env, 1)),
        Err(Ok(SerialisError::InvalidMetadataLength))
    );

    // Non-existent project / receipt
    assert_eq!(t.client.try_get_project(&999), Err(Ok(SerialisError::ProjectNotFound)));
    assert_eq!(t.client.try_get_receipt(&1, &999), Err(Ok(SerialisError::ReceiptNotFound)));
}

// ---------------- Authorization & isolation (NO mock_all_auths) ----------------

#[test]
fn strict_authorization_and_auth_trees() {
    // Each Env gets its own freshly generated addresses (Address is bound to its Env).
    let env = Env::default();
    let id = env.register(SerialisContract, ());
    let issuer = Address::generate(&env);
    let outsider = Address::generate(&env);
    let holder = Address::generate(&env);
    let buyer = Address::generate(&env);
    let client = SerialisContractClient::new(&env, &id);

    // create_project requires creator auth; MockAuth tree verifies exact contract & args.
    env.mock_auths(&[MockAuth {
        address: &issuer,
        invoke: &MockAuthInvoke {
            contract: &id,
            fn_name: "create_project",
            args: (
                &issuer,
                s(&env, "AUTH-PROJ"),
                s(&env, "Auth Test Project"),
                2026u32,
                10_000u64,
                hash32(&env, 1),
                None::<BytesN<32>>,
            )
                .into_val(&env),
            sub_invokes: &[],
        },
    }]);
    let pid = client.create_project(
        &issuer,
        &s(&env, "AUTH-PROJ"),
        &s(&env, "Auth Test Project"),
        &2026u32,
        &10_000u64,
        &hash32(&env, 1),
        &None,
    );
    assert_eq!(pid, 1);

    // Exact auth tree helper: set ONLY `who` authorized for this exact invocation on this env.
    fn only_auth(env: &Env, id: &Address, who: &Address, fn_name: &str, args: soroban_sdk::Vec<soroban_sdk::Val>) {
        env.mock_auths(&[MockAuth {
            address: who,
            invoke: &MockAuthInvoke {
                contract: id,
                fn_name: fn_name,
                args: args,
                sub_invokes: &[],
            },
        }]);
    }

    // Issue with ONLY issuer auth -> succeeds (recipient does not sign).
    only_auth(
        &env,
        &id,
        &issuer,
        "issue",
        soroban_sdk::vec![&env, 1u32.into_val(&env), holder.into_val(&env), 0u64.into_val(&env), 1_000u64.into_val(&env), empty_proof(&env).into_val(&env)],
    );
    client.issue(&1, &holder, &0, &1_000, &empty_proof(&env));
    assert_eq!(client.balance_of(&1, &holder), 1_000);

    // Outsider cannot issue when authorized address is outsider instead of issuer.
    only_auth(
        &env,
        &id,
        &outsider,
        "issue",
        soroban_sdk::vec![&env, 1u32.into_val(&env), outsider.into_val(&env), 5_000u64.into_val(&env), 5_010u64.into_val(&env), empty_proof(&env).into_val(&env)],
    );
    assert!(client.try_issue(&1, &outsider, &5_000, &5_010, &empty_proof(&env)).is_err());

    // Even with ISSUER's auth provided, issuer cannot transfer FROM holder (`from` = holder).
    only_auth(
        &env,
        &id,
        &issuer,
        "transfer",
        soroban_sdk::vec![&env, 1u32.into_val(&env), holder.into_val(&env), buyer.into_val(&env), 0u64.into_val(&env), 10u64.into_val(&env)],
    );
    assert!(client.try_transfer(&1, &holder, &buyer, &0, &10).is_err());
    assert_eq!(client.balance_of(&1, &holder), 1_000);

    // Issuer auth also cannot retire FROM holder.
    only_auth(
        &env,
        &id,
        &issuer,
        "retire",
        soroban_sdk::vec![&env, 1u32.into_val(&env), holder.into_val(&env), 0u64.into_val(&env), 10u64.into_val(&env), s(&env, "Fake").into_val(&env), hash32(&env, 3).into_val(&env), hash32(&env, 4).into_val(&env)],
    );
    assert!(client
        .try_retire(&1, &holder, &0, &10, &s(&env, "Fake"), &hash32(&env, 3), &hash32(&env, 4))
        .is_err());
    assert_eq!(client.balance_of(&1, &holder), 1_000);

    // Auth on a DIFFERENT function does not authorize `transfer` (sub_invokes empty, wrong fn_name).
    only_auth(
        &env,
        &id,
        &holder,
        "set_anchor_root",
        soroban_sdk::vec![&env, 1u32.into_val(&env), Option::<BytesN<32>>::None.into_val(&env)],
    );
    assert!(client.try_transfer(&1, &holder, &buyer, &0, &10).is_err());

    // Holder CAN transfer their own exact serials when `holder` signs `transfer` with exact args.
    only_auth(
        &env,
        &id,
        &holder,
        "transfer",
        soroban_sdk::vec![&env, 1u32.into_val(&env), holder.into_val(&env), buyer.into_val(&env), 100u64.into_val(&env), 150u64.into_val(&env)],
    );
    client.transfer(&1, &holder, &buyer, &100, &150);
    assert_eq!(client.balance_of(&1, &holder), 950);
    assert_eq!(client.balance_of(&1, &buyer), 50);

    // Holder CAN retire with their own auth.
    only_auth(
        &env,
        &id,
        &holder,
        "retire",
        soroban_sdk::vec![&env, 1u32.into_val(&env), holder.into_val(&env), 200u64.into_val(&env), 260u64.into_val(&env), s(&env, "Buyer Claim").into_val(&env), hash32(&env, 3).into_val(&env), hash32(&env, 4).into_val(&env)],
    );
    let rid = client.retire(&1, &holder, &200, &260, &s(&env, "Buyer Claim"), &hash32(&env, 3), &hash32(&env, 4));
    assert_eq!(rid, 1);
    assert_eq!(client.balance_of(&1, &holder), 890);

    // Non-issuer auth on rotate_issuer fails; issuer auth succeeds.
    only_auth(
        &env,
        &id,
        &outsider,
        "rotate_issuer",
        soroban_sdk::vec![&env, 1u32.into_val(&env), buyer.into_val(&env)],
    );
    assert!(client.try_rotate_issuer(&1, &buyer).is_err());

    only_auth(
        &env,
        &id,
        &issuer,
        "rotate_issuer",
        soroban_sdk::vec![&env, 1u32.into_val(&env), buyer.into_val(&env)],
    );
    client.rotate_issuer(&1, &buyer);
    assert_eq!(client.get_project(&1).issuer, buyer);

    // Old issuer no longer has privileges after rotation; new issuer does.
    only_auth(
        &env,
        &id,
        &issuer,
        "issue",
        soroban_sdk::vec![&env, 1u32.into_val(&env), holder.into_val(&env), 9_000u64.into_val(&env), 9_010u64.into_val(&env), empty_proof(&env).into_val(&env)],
    );
    assert!(client.try_issue(&1, &holder, &9_000, &9_010, &empty_proof(&env)).is_err());
}

// ---------------- Merkle-anchored external registry batches ----------------

fn sha256_domained(env: &Env, prefix: u8, parts: &[&[u8]]) -> BytesN<32> {
    let mut bytes = Bytes::new(env);
    bytes.push_back(prefix);
    for p in parts {
        bytes.extend_from_slice(p);
    }
    env.crypto().sha256(&bytes).into()
}

fn test_leaf(env: &Env, pid: u32, s_val: u64, e_val: u64) -> BytesN<32> {
    // Independent leaf encoding in tests (same wire spec, separate construction)
    let pb = pid.to_be_bytes();
    let sb = s_val.to_be_bytes();
    let eb = e_val.to_be_bytes();
    sha256_domained(env, 0x00, &[&pb, &sb, &eb])
}

fn test_pair(env: &Env, a: &BytesN<32>, b: &BytesN<32>) -> BytesN<32> {
    let aa = a.to_array();
    let bb = b.to_array();
    if aa <= bb {
        sha256_domained(env, 0x01, &[&aa, &bb])
    } else {
        sha256_domained(env, 0x01, &[&bb, &aa])
    }
}

fn build_root(env: &Env, leaves: &[BytesN<32>]) -> BytesN<32> {
    let mut layer: std::vec::Vec<BytesN<32>> = leaves.to_vec();
    while layer.len() > 1 {
        let mut next_layer: std::vec::Vec<BytesN<32>> = std::vec::Vec::new();
        let mut i = 0;
        while i < layer.len() {
            if i + 1 < layer.len() {
                next_layer.push(test_pair(env, &layer[i], &layer[i + 1]));
            } else {
                // Duplicate odd node (matches build_proof sibling for unpaired node).
                next_layer.push(test_pair(env, &layer[i], &layer[i]));
            }
            i += 2;
        }
        layer = next_layer;
    }
    layer[0].clone()
}

/// Proof builder using sorted-pair ordering (matches contract's commutative combine).
/// Standard binary Merkle path indexed by leaf position `idx`.
fn build_proof(env: &Env, leaves: &[BytesN<32>], mut idx: usize) -> Vec<BytesN<32>> {
    let mut proof = Vec::new(env);
    let mut layer: std::vec::Vec<BytesN<32>> = leaves.to_vec();
    while layer.len() > 1 {
        let sibling_idx = if idx % 2 == 0 { idx + 1 } else { idx - 1 };
        if sibling_idx < layer.len() {
            proof.push_back(layer[sibling_idx].clone());
        } else {
            proof.push_back(layer[idx].clone());
        }
        let mut next_layer: std::vec::Vec<BytesN<32>> = std::vec::Vec::new();
        let mut i = 0;
        while i < layer.len() {
            if i + 1 < layer.len() {
                next_layer.push(test_pair(env, &layer[i], &layer[i + 1]));
            } else {
                // Duplicate odd node (matches build_proof sibling for unpaired node).
                next_layer.push(test_pair(env, &layer[i], &layer[i]));
            }
            i += 2;
        }
        idx /= 2;
        layer = next_layer;
    }
    proof
}

#[test]
fn known_sha256_test_vector_matches_onchain_hash() {
    let env = Env::default();
    let id = env.register(SerialisContract, ());
    let client = SerialisContractClient::new(&env, &id);
    let got = client.compute_leaf_hash(&1u32, &100u64, &200u64);
    let expected = BytesN::from_array(&env, &hex32("421a9e8c7314c9110ad008506fdd1e3f3651f59a07d2f090935237f8d3eee429"));
    assert_eq!(got, expected);
}

#[test]
fn merkle_anchored_issuance_enforces_inclusion_proofs() {
    let t = setup();
    let batches = [
        (0u64, 500u64),
        (500u64, 1_200u64),
        (1_200u64, 2_000u64),
        (5_000u64, 5_750u64),
        (20_000u64, 21_500u64), // outside first bucket
    ];
    let leaves: std::vec::Vec<BytesN<32>> = batches
        .iter()
        .map(|(s_v, e_v)| test_leaf(&t.env, 1u32, *s_v, *e_v))
        .collect();
    let root = build_root(&t.env, &leaves);

    // Project_id will be 1 (fresh deployment)
    let pid = t.client.create_project(
        &t.issuer,
        &s(&t.env, "VERRA-BATCH-2026"),
        &s(&t.env, "Anchored External Registry Batch"),
        &2026u32,
        &50_000u64,
        &hash32(&t.env, 0x99),
        &Some(root.clone()),
    );
    assert_eq!(pid, 1);
    assert_eq!(t.client.get_project(&1).anchor_root, Some(root));

    // Issue with valid proofs succeeds
    for (i, (s_v, e_v)) in batches.iter().enumerate() {
        let proof = build_proof(&t.env, &leaves, i);
        assert!(t.client.verify_anchor(&1, s_v, e_v, &proof));
        t.client.issue(&1, &t.a, s_v, e_v, &proof);
    }

    // Sub-interval of an anchored leaf fails (leaf commits to exact [start,end))
    assert_eq!(
        t.client.try_issue(&1, &t.a, &100, &120, &build_proof(&t.env, &leaves, 0)),
        Err(Ok(SerialisError::InvalidMerkleProof))
    );
    // Proof for leaf 0 cannot be used to issue leaf 1
    assert_eq!(
        t.client.try_issue(&1, &t.b, &9_000, &9_100, &build_proof(&t.env, &leaves, 0)),
        Err(Ok(SerialisError::InvalidMerkleProof))
    );
    // Invalid proof against `verify_anchor` view returns false (not panic)
    assert!(!t.client.verify_anchor(&1, &999, &1000, &build_proof(&t.env, &leaves, 0)));

    // Unanchored project does not require proofs
    create_basic(&t, "OPEN-REG", 10_000);
    t.client.issue(&2, &t.c, &50, &100, &empty_proof(&t.env));
}

#[test]
fn storage_ttl_is_extended_and_receipt_events_emitted() {
    let t = setup();
    create_basic(&t, "TTL-TEST", 10_000);
    t.client.issue(&1, &t.a, &0, &100, &empty_proof(&t.env));

    let ttl = t.env.as_contract(&t.id, || {
        t.env.storage().persistent().get_ttl(&DataKey::Project(1))
    });
    assert!(ttl > 30 * 17_280, "project TTL should be bumped, got {ttl}");

    // Set ledger sequence and verify ledger_seq recorded on receipt
    t.env.ledger().set_sequence_number(12_345);
    t.client.retire(
        &1,
        &t.a,
        &10,
        &40,
        &s(&t.env, "Event Check Co"),
        &hash32(&t.env, 7),
        &hash32(&t.env, 8),
    );
    let rec = t.client.get_receipt(&1, &1);
    assert_eq!(rec.ledger_seq, 12_345);

    // Check events from a fresh invocation directly via contract event struct XDR
    t.client.retire(
        &1,
        &t.a,
        &50,
        &60,
        &s(&t.env, "Event Co Two"),
        &hash32(&t.env, 9),
        &hash32(&t.env, 10),
    );
    let expected = crate::types::Retired {
        project_id: 1,
        retirer: t.a.clone(),
        receipt_id: 2,
        amount: 10,
        beneficiary: s(&t.env, "Event Co Two"),
    };
    assert_eq!(
        t.env.events().all(),
        std::vec![expected.to_xdr(&t.env, &t.id)]
    );
}

// ---------------- Model-based randomized contract simulation ----------------

struct XorShift(u64);
impl XorShift {
    fn next(&mut self) -> u64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        self.0
    }
    fn below(&mut self, n: u64) -> u64 {
        self.next() % n
    }
}

/// Model per serial: -1 = unissued, -2 = retired, >= 0 = holder index.
fn model_ranges(env: &Env, model: &[i64], holder_idx: i64) -> Vec<Range> {
    let mut out = Vec::new(env);
    let mut cur_start: Option<u64> = None;
    for (i, &v) in model.iter().enumerate() {
        let pos = i as u64;
        if v == holder_idx {
            if cur_start.is_none() {
                cur_start = Some(pos);
            }
        } else if let Some(st) = cur_start {
            out.push_back(Range { start: st, end: pos });
            cur_start = None;
        }
    }
    if let Some(st) = cur_start {
        out.push_back(Range { start: st, end: model.len() as u64 });
    }
    out
}

#[test]
fn model_based_randomized_invariants_across_buckets() {
    let cap: u64 = 23_000; // spans buckets 0, 1, 2 (includes bucket boundaries)
    for seed in [7u64, 12345, 987_654_321] {
        let t = setup();
        create_basic(&t, &std::format!("SIM-{seed}"), cap);
        let holders = [t.issuer.clone(), t.a.clone(), t.b.clone(), t.c.clone()];
        let mut model = std::vec![-1i64; cap as usize];
        let mut rng = XorShift(seed);

        for step in 0..450u32 {
            let op = rng.below(3);
            if op == 0 {
                // issuer issues
                let s0 = rng.below(cap - 2);
                let span = 1 + rng.below(900); // up to ~1k span, may cross boundaries
                let e0 = (s0 + span).min(cap);
                let mut free = true;
                for x in s0..e0 {
                    if model[x as usize] != -1 {
                        free = false;
                        break;
                    }
                }
                let to_idx = rng.below(4) as usize;
                let res = t.client.try_issue(&1, &holders[to_idx], &s0, &e0, &empty_proof(&t.env));
                if free {
                    assert!(res.is_ok(), "expected issue success at step {step} [{s0},{e0})");
                    for x in s0..e0 {
                        model[x as usize] = to_idx as i64;
                    }
                } else {
                    assert_eq!(res, Err(Ok(SerialisError::SerialsAlreadyAllocated)));
                }
            } else if op == 1 {
                // transfer between holders
                let from_idx = rng.below(4) as usize;
                let mut to_idx = rng.below(4) as usize;
                if to_idx == from_idx {
                    to_idx = (to_idx + 1) % 4;
                }
                let s0 = rng.below(cap - 2);
                let e0 = (s0 + 1 + rng.below(500)).min(cap);
                let mut owns_all = true;
                for x in s0..e0 {
                    if model[x as usize] != from_idx as i64 {
                        owns_all = false;
                        break;
                    }
                }
                let res = t.client.try_transfer(&1, &holders[from_idx], &holders[to_idx], &s0, &e0);
                if owns_all {
                    assert!(res.is_ok(), "expected transfer success at step {step}");
                    for x in s0..e0 {
                        model[x as usize] = to_idx as i64;
                    }
                } else {
                    assert_eq!(res, Err(Ok(SerialisError::InsufficientSerialBalance)));
                }
            } else {
                // retire from holder
                let h_idx = rng.below(4) as usize;
                let s0 = rng.below(cap - 2);
                let e0 = (s0 + 1 + rng.below(400)).min(cap);
                let mut owns_all = true;
                for x in s0..e0 {
                    if model[x as usize] != h_idx as i64 {
                        owns_all = false;
                        break;
                    }
                }
                let res = t.client.try_retire(
                    &1,
                    &holders[h_idx],
                    &s0,
                    &e0,
                    &s(&t.env, "Model Audit Beneficiary"),
                    &hash32(&t.env, 21),
                    &hash32(&t.env, 22),
                );
                if owns_all {
                    assert!(res.is_ok(), "expected retire success at step {step}");
                    for x in s0..e0 {
                        model[x as usize] = -2;
                    }
                    let rid = res.unwrap().unwrap();
                    let v = t.client.verify_receipt(&1, &rid);
                    assert!(v.declared_amount_matches && v.all_ranges_still_retired);
                    assert_eq!(v.receipt.amount, e0 - s0);
                } else {
                    assert_eq!(res, Err(Ok(SerialisError::InsufficientSerialBalance)));
                }
            }

            // Invariant checks after every few operations and at end
            if step % 15 == 0 || step == 449 {
                let p = t.client.get_project(&1);
                let mut model_issued: u64 = 0;
                let mut model_retired: u64 = 0;
                for &v in &model {
                    if v == -2 {
                        model_issued += 1;
                        model_retired += 1;
                    } else if v >= 0 {
                        model_issued += 1;
                    }
                }
                assert_eq!(p.total_issued, model_issued, "total_issued mismatch");
                assert_eq!(p.total_retired, model_retired, "total_retired mismatch");

                let mut sum_bal = 0u64;
                for (idx, h) in holders.iter().enumerate() {
                    let bal = t.client.balance_of(&1, h);
                    let holdings = t.client.get_holdings(&1, h);
                    assert_eq!(bal, total_len(&holdings));
                    assert!(is_canonical(&holdings));
                    assert_eq!(holdings, model_ranges(&t.env, &model, idx as i64), "holder {idx} ranges mismatch at step {step}");
                    sum_bal += bal;
                }
                assert_eq!(sum_bal, model_issued - model_retired);

                // Sample serial statuses including exact bucket boundaries
                for probe in [0u64, 9_999, 10_000, 19_999, 20_000, cap - 1, rng.below(cap), rng.below(cap)] {
                    let st = t.client.get_serial_status(&1, &probe);
                    let m = model[probe as usize];
                    assert_eq!(st.allocated, m != -1, "allocated flag mismatch at serial {probe}");
                    assert_eq!(st.retired, m == -2, "retired flag mismatch at serial {probe}");
                }
            }
        }
    }
}

#[test]
fn receipt_pagination_pages_beyond_25_entries() {
    let t = setup();
    create_basic(&t, "PAGINATION-26", 5_000);
    t.client.issue(&1, &t.a, &0, &1_000, &empty_proof(&t.env));
    for i in 0..30u64 {
        t.client.retire(
            &1,
            &t.a,
            &(i * 10),
            &(i * 10 + 5),
            &s(&t.env, "Page Beneficiary"),
            &hash32(&t.env, 1),
            &hash32(&t.env, 2),
        );
    }
    let p0 = t.client.get_retirements(&1, &t.a, &0);
    let p1 = t.client.get_retirements(&1, &t.a, &1);
    let p2 = t.client.get_retirements(&1, &t.a, &2);
    assert_eq!(p0.len(), 25);
    assert_eq!(p1.len(), 5);
    assert_eq!(p2.len(), 0);
    assert_eq!(p0.get(0).unwrap().receipt_id, 1);
    assert_eq!(p0.get(24).unwrap().receipt_id, 25);
    assert_eq!(p1.get(0).unwrap().receipt_id, 26);
    assert_eq!(p1.get(4).unwrap().receipt_id, 30);
}

