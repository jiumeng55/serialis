use soroban_sdk::{contracterror, contracttype, contractevent, Address, BytesN, String, Vec};

/// Half-open serial interval `[start, end)`. Half-open bounds make interval
/// splitting, concatenation and non-adjacency checks exact without `+1` overflow.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Range {
    pub start: u64,
    pub end: u64,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Project {
    pub project_id: u32,
    pub code: String,
    pub name: String,
    pub vintage: u32,
    pub serial_cap: u64,
    pub methodology_hash: BytesN<32>,
    /// Optional Merkle root of externally registered serial batches.
    /// When set, `issue` requires a valid Merkle inclusion proof for `[start, end)`.
    pub anchor_root: Option<BytesN<32>>,
    pub issuer: Address,
    pub created_at: u64,
    pub receipt_count: u64,
    pub total_issued: u64,
    pub total_retired: u64,
}

/// Immutable, persistent retirement certificate stored by `(project_id, receipt_id)`.
/// Stored in persistent ledger state (not only in events) so verification links keep
/// working long after RPC event retention windows expire.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RetirementReceipt {
    pub receipt_id: u64,
    pub project_id: u32,
    pub retirer: Address,
    pub ranges: Vec<Range>,
    pub amount: u64,
    pub beneficiary: String,
    pub purpose_hash: BytesN<32>,
    pub evidence_hash: BytesN<32>,
    pub anchor_root: Option<BytesN<32>>,
    pub ledger_seq: u32,
    pub timestamp: u64,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SerialStatus {
    pub serial: u64,
    pub allocated: bool,
    pub retired: bool,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RangeCheck {
    pub start: u64,
    pub end: u64,
    pub allocated_amount: u64,
    pub retired_amount: u64,
    pub circulating_amount: u64,
    pub unissued_amount: u64,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ReceiptVerification {
    pub receipt: RetirementReceipt,
    pub declared_amount_matches: bool,
    pub all_ranges_still_retired: bool,
    pub verified_retired_amount: u64,
}

/// Single storage-key enum for the whole contract (avoids key collisions).
#[contracttype]
#[derive(Clone)]
pub enum DataKey {
    NextProjectId,
    Project(u32),
    ProjectCode(String),
    AllocatedBucket(u32, u64),
    RetiredBucket(u32, u64),
    Holdings(u32, Address),
    Balance(u32, Address),
    Receipt(u32, u64),
    /// Pages of 25 receipt IDs per holder: (project_id, holder, page_index).
    HolderReceiptPage(u32, Address, u32),
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum SerialisError {
    InvalidRange = 1,
    SpanTooLarge = 2,
    SerialsAlreadyAllocated = 3,
    InsufficientSerialBalance = 4,
    FragmentationLimitExceeded = 5,
    SelfTransfer = 6,
    CodeAlreadyTaken = 7,
    InvalidMetadataLength = 8,
    ProjectNotFound = 9,
    ReceiptNotFound = 10,
    InvalidMerkleProof = 11,
    ProofTooLong = 12,
    SerialOutOfBounds = 13,
    ArithmeticOverflow = 14,
}

#[contractevent]
pub struct ProjectCreated {
    #[topic]
    pub project_id: u32,
    #[topic]
    pub issuer: Address,
    pub code: String,
    pub serial_cap: u64,
    pub anchor_root: Option<BytesN<32>>,
}

#[contractevent]
pub struct Issued {
    #[topic]
    pub project_id: u32,
    #[topic]
    pub to: Address,
    pub start: u64,
    pub end: u64,
    pub amount: u64,
    pub anchored: bool,
}

#[contractevent]
pub struct Transferred {
    #[topic]
    pub project_id: u32,
    #[topic]
    pub from: Address,
    pub to: Address,
    pub start: u64,
    pub end: u64,
    pub amount: u64,
}

#[contractevent]
pub struct Retired {
    #[topic]
    pub project_id: u32,
    #[topic]
    pub retirer: Address,
    pub receipt_id: u64,
    pub amount: u64,
    pub beneficiary: String,
}

#[contractevent]
pub struct AnchorUpdated {
    #[topic]
    pub project_id: u32,
    #[topic]
    pub issuer: Address,
    pub anchor_root: Option<BytesN<32>>,
}

#[contractevent]
pub struct IssuerRotated {
    #[topic]
    pub project_id: u32,
    #[topic]
    pub new_issuer: Address,
}
