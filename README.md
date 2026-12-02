# SeismicSum

**A GenLayer Merkle-sum index for querying verified day-range counts from a USGS earthquake catalog snapshot.**

[![GenVM checks](https://github.com/mohammadisina1988-jpg/seismic-sum/actions/workflows/checks.yml/badge.svg)](https://github.com/mohammadisina1988-jpg/seismic-sum/actions/workflows/checks.yml)
[Contract](contracts/seismic_sum.py) · [Direct tests](tests/direct) · [Submission](SUBMISSION.md)

[StudioNet contract](https://explorer-studio.genlayer.com/address/0xdC46288b09CBEB0217289A07C84400ACc25e2261) · [Proof journal](proofs/studionet.json) · [Verification run](https://github.com/mohammadisina1988-jpg/seismic-sum/actions/runs/46938717736)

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
| `get_snapshot(id)` | Read the stored root, total, window, and evidence URLs. |
| `verify_range(id, first, end, claimed, witness)` | Verify the count for zero-based half-open day indexes `[first, end)`. `witness` is a JSON string of `[hash, count]` pairs. |

## Witness format

The witness lists maximal aligned tree nodes for the prefix, selected range, and suffix in left-to-right order. The verifier infers each node's span from the requested range, rebuilds the root, and sums the authenticated counts inside the range. The parent encoding commits to each child's count alongside its digest.

| Node | SHA-256 input bytes |
| --- | --- |
| Daily evidence digest | Compact ASCII JSON array of sorted `[event_id, timestamp_ms]` pairs |
| Leaf | `0x00` followed by the one-byte day index, four-byte big-endian count, and 32-byte daily evidence digest |
| Parent | `0x01` followed by left hash, four-byte left count, right hash, and four-byte right count |

The January 2025 demonstration covers January 1 through 16. Range `[3, 12)` covers January 4 through 12 inclusive. A snapshot is a commitment to the catalog observed at sealing time. Later USGS revisions can produce a different root for the same dates. Counts reflect matching catalog reports.

## StudioNet proof

The finalized deployment received 5 of 5 agree votes. The sealing transaction received 3 of 5 agree votes and recorded 85 events at root `06934bbd8d92e674c7b94ef7e28dc98fdb5527c43b8012d23c1288db67e5fd48`. [Deployment transaction](https://explorer-studio.genlayer.com/tx/0xb03deb830506b69394c6095527aabf2880a4f606147bb0da4488c7c2bf33d106) · [Sealing transaction](https://explorer-studio.genlayer.com/tx/0xb32b20e34907f242c3c55484865a75e61cf6fd67f7134db7a4dc9afff2e14f25)

| Day range | Verified count | Witness nodes |
| --- | ---: | ---: |
| `[3, 12)` | 40 | 6 |
| `[7, 8)` | 5 | 5 |
| `[0, 16)` | 85 | 1 |

The proof run rebuilt the snapshot from USGS, checked the exact deployed source, and called `verify_range` with valid and altered witnesses for all three examples. Replay checks the finalized transactions, current catalog, and onchain reads. Witness generation uses the sealed receipt data offline.

```sh
npm ci
npm run verify
npm run witness -- 3 12
```

## Checks

```sh
python -m pip install -r requirements-dev.txt
genvm-lint download --version v0.2.16
genvm-lint check contracts/seismic_sum.py
python -m pytest tests/direct -q
```
