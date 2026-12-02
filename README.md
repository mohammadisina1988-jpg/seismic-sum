# SeismicSum

**A GenLayer Merkle-sum index for querying verified day-range counts from a USGS earthquake catalog snapshot.**

[![GenVM checks](https://github.com/mohammadisina1988-jpg/seismic-sum/actions/workflows/checks.yml/badge.svg)](https://github.com/mohammadisina1988-jpg/seismic-sum/actions/workflows/checks.yml)
[Contract](contracts/seismic_sum.py) · [Direct tests](tests/direct) · [Submission](SUBMISSION.md)

A single snapshot can serve many retrospective catalog queries. Anyone can seal a completed 16-day UTC window of USGS reports for earthquakes of magnitude 5 and above. The contract stores the root, total, and source metadata. The sealing transaction returns the daily counts and evidence digests that clients use to build witnesses. A caller can then verify any contiguous subrange against that root with a deterministic onchain view.

```mermaid
flowchart LR
  U[USGS catalog] --> L[Leader fetches and normalizes events]
  U --> V[Each validator independently fetches and normalizes events]
  L --> E{Exact snapshot agreement}
  V --> E
  E --> R[Store root and total]
  E --> D[Publish daily witness data in receipt]
  D --> W[Build range witness]
  W --> Q[Verify range count against root]
  R --> Q
```

## Snapshot consensus

Each validator independently fetches the USGS FeatureCollection and the matching `/count` response inside GenVM. It reconciles the number of events, rejects results at the query limit, and checks event type, ID uniqueness, timestamp boundaries, and magnitude. Each day commits a sorted list of `(event_id, UTC_milliseconds)` pairs. An event at the final midnight belongs to the next window. Validators compare all daily counts and evidence digests, the window, and the resulting root exactly. An event replacement can change the root even when every day has the same count. [USGS FDSN API](https://earthquake.usgs.gov/fdsnws/event/1/) · [GenLayer equivalence](https://docs.genlayer.com/developers/intelligent-contracts/equivalence-principle)

| Method | Behavior |
| --- | --- |
| `seal(start)` | Read and seal 16 completed days beginning at the ISO UTC date. Return daily witness data and `start:root`. |
| `get_snapshot(id)` | Read the stored root, total, window, and source URL. |
| `verify_range(id, first, end, claimed, witness)` | Verify the count for zero-based half-open day indexes `[first, end)`. `witness` is a JSON string of `[hash, count]` pairs. |

## Witness format

The witness lists maximal aligned tree nodes for the prefix, selected range, and suffix in left-to-right order. The verifier infers each node's span from the requested range, rebuilds the root, and sums the authenticated counts inside the range. The parent encoding commits to each child's count alongside its digest.

| Node | SHA-256 input bytes |
| --- | --- |
| Daily evidence digest | Compact ASCII JSON array of sorted `[event_id, timestamp_ms]` pairs |
| Leaf | `0x00` followed by the one-byte day index, four-byte big-endian count, and 32-byte daily evidence digest |
| Parent | `0x01` followed by left hash, four-byte left count, right hash, and four-byte right count |

The January 2025 demonstration covers January 1 through 16. Range `[3, 12)` covers January 4 through 12 inclusive. A snapshot is a commitment to the catalog observed at sealing time. Later USGS revisions can produce a different root for the same dates. Counts reflect matching catalog reports.

## Checks

```sh
python -m pip install -r requirements-dev.txt
genvm-lint download --version v0.2.16
genvm-lint check contracts/seismic_sum.py
python -m pytest tests/direct -q
```
