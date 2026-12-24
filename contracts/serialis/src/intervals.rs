use soroban_sdk::{Env, Vec};

use crate::types::{Range, SerialisError};

/// Canonical invariant for interval lists stored on-chain:
/// - every element satisfies `start < end`
/// - elements are strictly ordered and **non-adjacent** (`prev.end < next.start`)
///   (touching intervals are always coalesced into one, so two holders' canonical
///   representations cannot differ only by touching boundaries).
#[cfg(test)]
pub fn is_canonical(list: &Vec<Range>) -> bool {
    let mut prev_end: Option<u64> = None;
    for r in list.iter() {
        if r.start >= r.end {
            return false;
        }
        if let Some(pe) = prev_end {
            if r.start <= pe {
                return false;
            }
        }
        prev_end = Some(r.end);
    }
    true
}

/// Merge `[start, end)` (assumed `start < end`) into a canonical sorted list.
/// Preserves canonical invariant and enforces `max_len` to bound per-entry growth.
pub fn merge_ranges(
    env: &Env,
    list: &Vec<Range>,
    start: u64,
    end: u64,
    max_len: u32,
) -> Result<Vec<Range>, SerialisError> {
    if start >= end {
        return Err(SerialisError::InvalidRange);
    }
    let mut out = Vec::new(env);
    let mut ns = start;
    let mut ne = end;
    let mut placed = false;

    for r in list.iter() {
        if r.end < ns {
            // Strictly before and not touching the merge window.
            out.push_back(r);
        } else if r.start > ne {
            // Strictly after and not touching; emit merged interval once.
            if !placed {
                out.push_back(Range { start: ns, end: ne });
                placed = true;
            }
            out.push_back(r);
        } else {
            // Overlaps or touches on either side -> absorb into window.
            if r.start < ns {
                ns = r.start;
            }
            if r.end > ne {
                ne = r.end;
            }
        }
    }
    if !placed {
        out.push_back(Range { start: ns, end: ne });
    }
    if out.len() > max_len {
        return Err(SerialisError::FragmentationLimitExceeded);
    }
    Ok(out)
}

/// Subtract `[start, end)` from a canonical list. Returns `(remaining, removed_amount)`.
/// Remaining pieces inherit non-adjacency from the canonical input.
pub fn subtract_range(env: &Env, list: &Vec<Range>, start: u64, end: u64) -> (Vec<Range>, u64) {
    let mut out = Vec::new(env);
    let mut removed: u64 = 0;

    for r in list.iter() {
        if r.end <= start || r.start >= end {
            out.push_back(r);
        } else {
            let ov_s = if r.start > start { r.start } else { start };
            let ov_e = if r.end < end { r.end } else { end };
            // Input intervals are mutually disjoint inside `[start, end)`, so the sum
            // of overlaps is at most `end - start` and cannot overflow u64.
            removed += ov_e - ov_s;
            if r.start < start {
                out.push_back(Range { start: r.start, end: start });
            }
            if r.end > end {
                out.push_back(Range { start: end, end: r.end });
            }
        }
    }
    (out, removed)
}

/// Total serial units of a canonical list overlapping `[start, end)`.
/// Because input intervals are pairwise disjoint inside `[start, end)`,
/// this sum is mathematically bounded by `end.saturating_sub(start)` (no overflow).
pub fn overlap_amount(list: &Vec<Range>, start: u64, end: u64) -> u64 {
    if start >= end {
        return 0;
    }
    let mut total: u64 = 0;
    for r in list.iter() {
        if r.end <= start {
            continue;
        }
        if r.start >= end {
            break;
        }
        let s = if r.start > start { r.start } else { start };
        let e = if r.end < end { r.end } else { end };
        total += e - s;
    }
    total
}

/// Sum of lengths of a canonical list (bounded by caller invariants).
pub fn total_len(list: &Vec<Range>) -> u64 {
    let mut sum: u64 = 0;
    for r in list.iter() {
        sum += r.end - r.start;
    }
    sum
}

/// Point membership via binary search on `(start, end)` bounds — O(log n), zero alloc.
pub fn contains_serial(list: &Vec<Range>, serial: u64) -> bool {
    let mut lo: u32 = 0;
    let mut hi: u32 = list.len();
    while lo < hi {
        let mid = lo + (hi - lo) / 2;
        if let Some(r) = list.get(mid) {
            if serial < r.start {
                hi = mid;
            } else if serial >= r.end {
                lo = mid + 1;
            } else {
                return true;
            }
        } else {
            return false;
        }
    }
    false
}
