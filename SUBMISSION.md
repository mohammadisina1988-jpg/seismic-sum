# SeismicSum

**Category** · Intelligent Contracts

SeismicSum turns a USGS earthquake catalog window into an onchain Merkle-sum index. It commits sixteen UTC daily counts and the event identities underlying them. Downstream contracts can verify any contiguous day-range count using a compact witness and the stored root.

The leader and each validator independently fetch the full public catalog and a matching USGS count inside the nondeterministic block. They reconcile the event count and validate event identities, timestamps, and magnitudes. Each recomputes the ordered daily digests and authenticated subtree sums. Exact equivalence covers the complete snapshot and the root used by the range verifier.

The contract keeps root metadata in state and emits the data needed to generate witnesses in the sealing receipt. The direct tests exercise all 136 valid subranges, changed catalogs with identical counts, truncated responses, and witnesses with forged counts, hashes, or node lists.
