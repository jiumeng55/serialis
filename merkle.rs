use soroban_sdk::{Bytes, BytesN, Env, Vec};

/// Leaf commitment encoding:
///   SHA-256( 0x00 || project_id(u32 BE) || start(u64 BE) || end(u64 BE) )
/// Prefix `0x00` separates leaves from internal nodes (`0x01`) so an internal
/// node can never be reinterpreted as a leaf (second-preimage protection).
pub fn leaf_hash(env: &Env, project_id: u32, start: u64, end: u64) -> BytesN<32> {
    let mut buf = Bytes::new(env);
    buf.push_back(0x00u8);
    buf.extend_from_slice(&project_id.to_be_bytes());
    buf.extend_from_slice(&start.to_be_bytes());
    buf.extend_from_slice(&end.to_be_bytes());
    env.crypto().sha256(&buf).into()
}

/// Internal node hash: SHA-256( 0x01 || min(a,b) || max(a,b) ).
/// Sorted-pair (commutative) ordering means proofs only carry sibling hashes.
pub fn combine_hashes(env: &Env, a: &BytesN<32>, b: &BytesN<32>) -> BytesN<32> {
    let aa = a.to_array();
    let bb = b.to_array();
    let mut buf = Bytes::new(env);
    buf.push_back(0x01u8);
    if aa <= bb {
        buf.extend_from_slice(&aa);
        buf.extend_from_slice(&bb);
    } else {
        buf.extend_from_slice(&bb);
        buf.extend_from_slice(&aa);
    }
    env.crypto().sha256(&buf).into()
}

/// Standard sorted-pair Merkle inclusion verification.
/// A single-leaf tree has `root == leaf` and an empty proof.
pub fn verify_merkle_proof(
    env: &Env,
    root: &BytesN<32>,
    leaf: &BytesN<32>,
    proof: &Vec<BytesN<32>>,
) -> bool {
    let mut cur = leaf.clone();
    for sibling in proof.iter() {
        cur = combine_hashes(env, &cur, &sibling);
    }
    cur == *root
}
