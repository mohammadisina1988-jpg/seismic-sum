# SeismicSum

**Category** · Intelligent Contracts

SeismicSum turns a USGS earthquake catalog window into an onchain Merkle-sum index. It commits sixteen UTC daily counts and the event identities underlying them. Downstream contracts can verify any contiguous day-range count using a compact witness and the stored root.

The leader and each validator independently fetch the full public catalog and a matching USGS count inside the nondeterministic block. They reconcile the event count and validate event identities, timestamps, and magnitudes. Each recomputes the ordered daily digests and authenticated subtree sums. Exact equivalence covers the complete snapshot and the root used by the range verifier.

The contract keeps root metadata in state and emits the data needed to generate witnesses in the sealing receipt. The direct tests exercise all 136 valid subranges, changed catalogs with identical counts, truncated responses, and witnesses with forged counts, hashes, or node lists.

The finalized StudioNet snapshot contains 85 earthquakes for January 1–16, 2025 UTC. The proof run verified counts of 40 for `[3, 12)`, 5 for `[7, 8)`, and 85 for `[0, 16)`. The contract rejected altered witnesses for all three ranges.

- [Repository](https://github.com/mohammadisina1988-jpg/seismic-sum) · [GenVM checks](https://github.com/mohammadisina1988-jpg/seismic-sum/actions/runs/46931814085)
- [StudioNet contract](https://explorer-studio.genlayer.com/address/0xdC46288b09CBEB0217289A07C84400ACc25e2261) · [Deployment](https://explorer-studio.genlayer.com/tx/0xb03deb830506b69394c6095527aabf2880a4f606147bb0da4488c7c2bf33d106) · [Sealing transaction](https://explorer-studio.genlayer.com/tx/0xb32b20e34907f242c3c55484865a75e61cf6fd67f7134db7a4dc9afff2e14f25)
- [Proof journal](https://github.com/mohammadisina1988-jpg/seismic-sum/blob/main/proofs/studionet.json) · [Verification run](https://github.com/mohammadisina1988-jpg/seismic-sum/actions/runs/46938717736)
