import assert from "node:assert/strict";
import { createHash } from "node:crypto";

export const sha256 = value => createHash("sha256").update(value).digest();

function u32(value) {
  const out = Buffer.alloc(4);
  out.writeUInt32BE(value);
  return out;
}

export function treeFor(counts, dailyDigests) {
  assert.equal(counts.length, 16);
  assert.equal(dailyDigests.length, 16);
  const leaves = counts.map((total, index) => ({
    total,
    hash: sha256(Buffer.concat([Buffer.from([0, index]), u32(total), Buffer.from(dailyDigests[index], "hex")])),
  }));
  const levels = [leaves];
  while (levels.at(-1).length > 1) {
    const children = levels.at(-1);
    const parents = [];
    for (let index = 0; index < children.length; index += 2) {
      const left = children[index];
      const right = children[index + 1];
      parents.push({ total: left.total + right.total, hash: sha256(Buffer.concat([
        Buffer.from([1]), left.hash, u32(left.total), right.hash, u32(right.total),
      ])) });
    }
    levels.push(parents);
  }
  return levels;
}

export function rangeWitness(levels, first, end) {
  assert(Number.isInteger(first) && Number.isInteger(end) && 0 <= first && first < end && end <= 16);
  const witness = [];
  let claimed = 0;
  // Tile the prefix, covered range and suffix with maximal aligned tree nodes.
  for (const [start, limit, inside] of [[0, first, false], [first, end, true], [end, 16, false]]) {
    for (let cursor = start; cursor < limit;) {
      const level = [4, 3, 2, 1, 0].find(i => cursor % 2**i === 0 && cursor + 2**i <= limit);
      const node = levels[level][cursor / 2**level];
      witness.push([node.hash.toString("hex"), node.total]);
      if (inside) claimed += node.total;
      cursor += 2**level;
    }
  }
  return { first, end, claimed, witness };
}
