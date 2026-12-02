import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { abi, createAccount, createClient } from "genlayer-js";
import { studionet } from "genlayer-js/chains";
import { keccak256 } from "viem";
import { rangeWitness, sha256, treeFor } from "./range-proof.mjs";

const verify = process.argv.includes("--verify");
const resume = process.argv.includes("--resume");
const journal = verify ? "proofs/studionet.json" : "proofs/work/proof.json";
const endpoint = "https://studio.genlayer.com/api";
const client = createClient({ chain: studionet });
const contractCode = await readFile("contracts/seismic_sum.py");
const sourceHash = createHash("sha256").update(contractCode).digest("hex");
const start = "2025-01-01";
const end = "2025-01-17";
const source = `https://earthquake.usgs.gov/fdsnws/event/1/query?format=geojson&starttime=${start}&endtime=${end}&minmagnitude=5&eventtype=earthquake&orderby=time-asc&limit=500`;
const count_source = `https://earthquake.usgs.gov/fdsnws/event/1/count?starttime=${start}&endtime=${end}&minmagnitude=5&eventtype=earthquake`;
const txPlan = [
  { label: "deploy" },
  { label: "seal-usgs-window", method: "seal" },
];

if (process.argv[2] === "--witness") {
  const proof = JSON.parse(await readFile("proofs/studionet.json", "utf8"));
  const { id, counts, daily_evidence_sha256 } = proof.transactions.at(-1).record;
  const range = rangeWitness(treeFor(counts, daily_evidence_sha256), Number(process.argv[3]), Number(process.argv[4]));
  console.log(JSON.stringify({ id, ...range }));
  process.exit(0);
}

async function rpc(method, params = []) {
  const response = await fetch(endpoint, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    signal: AbortSignal.timeout(25_000),
  });
  assert(response.ok, `RPC HTTP ${response.status}`);
  const result = await response.json();
  assert(!result.error, result.error?.message);
  return result.result;
}

async function read(operation) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await operation();
    } catch (error) {
      if (attempt === 3 || !/429|50[0234]|internal|timeout|fetch failed|temporarily|abort/i.test(String(error))) throw error;
      await sleep(3000 * (attempt + 1));
    }
  }
}

function canonical(value) {
  if (typeof value === "bigint") return Number(value);
  if (Array.isArray(value)) return value.map(canonical);
  if (value instanceof Map) return canonical(Object.fromEntries(value));
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
  }
  return value;
}

async function verifySnapshot() {
  const [catalog, count] = await Promise.all([source, count_source].map((url, index) => read(async () => {
    const result = await fetch(url, { signal: AbortSignal.timeout(20_000) });
    assert(result.ok, `USGS HTTP ${result.status}`);
    return index === 0 ? result.json() : result.text();
  })));
  assert.equal(catalog.type, "FeatureCollection");
  assert.match(count.trim(), /^\d{1,3}$/);
  assert.equal(catalog.features.length, Number(count.trim()));
  assert(catalog.features.length < 500);
  const daily = Array.from({ length: 16 }, () => []);
  const startMs = Date.parse(start);
  const endMs = Date.parse(end);
  const seen = new Set();
  for (const event of catalog.features) {
    const { time, mag, type } = event.properties;
    assert(event.type === "Feature" && type === "earthquake" && typeof mag === "number" && mag >= 5 && mag <= 20);
    assert.match(event.id, /^[A-Za-z0-9_-]{1,64}$/);
    assert(!seen.has(event.id) && Number.isInteger(time) && time >= startMs && time <= endMs);
    seen.add(event.id);
    if (time < endMs) daily[Math.floor((time - startMs) / 86_400_000)].push([event.id, time]);
  }
  const counts = daily.map(events => events.length);
  const daily_evidence_sha256 = daily.map(events => sha256(JSON.stringify(events.sort((a, b) => a[0] < b[0] ? -1 : 1))).toString("hex"));
  const levels = treeFor(counts, daily_evidence_sha256);
  const root = levels.at(-1)[0].hash.toString("hex");
  const total = levels.at(-1)[0].total;
  const metadata = { start, end_exclusive: end, source, count_source, root, total };
  const id = start + ":" + root;
  assert.deepEqual(ledger.transactions.at(-1).record, canonical({ id, ...metadata, counts, daily_evidence_sha256 }));
  assert.deepEqual(await view("get_snapshot", [id]), canonical(metadata));
  assert(total > 0);
  const ranges = [];
  for (const [first, last] of [[3, 12], [7, 8], [0, 16]]) {
    const range = rangeWitness(levels, first, last);
    assert.equal(range.claimed, counts.slice(first, last).reduce((a, b) => a + b, 0));
    const args = [id, BigInt(first), BigInt(last), BigInt(range.claimed)];
    assert.equal(await view("verify_range", [...args, JSON.stringify(range.witness)]), true);
    const tampered = structuredClone(range.witness);
    tampered[0][0] = "0".repeat(64);
    assert.equal(await view("verify_range", [...args, JSON.stringify(tampered)]), false);
    ranges.push(range);
  }
  return canonical({ snapshot: metadata, ranges });
}

async function finalized(hash) {
  for (let attempt = 0; attempt < 95; attempt++) {
    let receipt;
    try {
      receipt = await rpc("eth_getTransactionByHash", [hash]);
    } catch (error) {
      if (attempt === 94) throw error;
    }
    const status = receipt?.status_name ?? receipt?.status;
    if (status === "FINALIZED") return receipt;
    assert.notEqual(status, "CANCELED");
    await sleep(5000);
  }
  throw new Error(`Finalization timed out for ${hash}`);
}

function checkReceipt(receipt, entry, address) {
  assert.equal(receipt.hash ?? receipt.tx_id, entry.hash);
  assert.equal((receipt.to_address ?? receipt.recipient).toLowerCase(), address.toLowerCase());
  assert.equal((receipt.from_address ?? receipt.sender).toLowerCase(), entry.sender.toLowerCase());
  assert.equal(receipt.result_name ?? receipt.result, "MAJORITY_AGREE");
  const leader = receipt.consensus_data.leader_receipt[0];
  const votes = Object.values(receipt.consensus_data.votes);
  const agree = votes.filter(vote => vote === "agree").length;
  assert(agree > votes.length / 2);
  assert(["SUCCESS", "FINISHED_WITH_RETURN"].includes(leader.execution_result));
  return { status: "FINALIZED", execution: leader.execution_result, agree, votes: votes.length };
}

assert.equal(await read(() => rpc("eth_chainId")), "0xf22f", "StudioNet only");
if (!verify) assert.equal(BigInt(await read(() => rpc("eth_gasPrice"))), 0n);
const prior = verify || resume ? JSON.parse(await readFile(journal, "utf8")) : null;
const revision = prior?.revision ?? process.env.SEISMIC_SUM_REVISION;
assert.match(revision, /^[a-f0-9]{40}$/);
const ledger = prior ?? { network: "studionet", revision, source_sha256: sourceHash, source, start, transactions: [] };
assert.equal(ledger.source_sha256, sourceHash);
assert.equal(ledger.start, start);
assert.equal(ledger.source, source);
const save = () => writeFile(journal, JSON.stringify(ledger, null, 2) + "\n");
if (!prior) {
  await mkdir("proofs/work", { recursive: true });
  await writeFile(journal, JSON.stringify(ledger, null, 2) + "\n", { flag: "wx" });
}
if (verify) assert.deepEqual(ledger.transactions.map(entry => entry.label), txPlan.map(step => step.label));

async function verifyStep(step, entry) {
  const receipt = await finalized(entry.hash);
  if (!step.method) {
    const deployed = receipt.to_address ?? receipt.recipient;
    if (ledger.contract) assert.equal(ledger.contract, deployed);
    ledger.contract = deployed;
    assert.deepEqual(Buffer.from(receipt.data.contract_code, "base64"), contractCode);
    assert.equal(await read(() => client.getContractCode(deployed)), contractCode.toString("utf8"));
  }
  const checked = checkReceipt(receipt, entry, ledger.contract);
  if (step.method) {
    const returned = Buffer.from(receipt.consensus_data.leader_receipt[0].result, "base64");
    assert.equal(returned[0], 0);
    checked.record = canonical(abi.calldata.decode(returned.subarray(1)));
    assert.equal(checked.record.start, start);
  }
  if (verify) {
    for (const [key, value] of Object.entries(checked)) assert.deepEqual(entry[key], value);
  } else {
    Object.assign(entry, checked);
    await save();
  }
  console.log("Finalized", step.label, checked.execution, `${checked.agree}/${checked.votes}`);
}

for (const step of txPlan) {
  let entry = ledger.transactions.find(item => item.label === step.label);
  if (entry?.evm_hash && !entry.hash) {
    const receipt = await read(() => rpc("eth_getTransactionReceipt", [entry.evm_hash]));
    assert.equal(receipt?.status, "0x1", `Inspect the previously signed transaction ${entry.evm_hash}`);
    entry.hash = entry.evm_hash;
  }
  if (!entry?.hash) {
    assert(!verify, "Proof is missing a transaction");
    const account = createAccount();
    const balance = async () => BigInt(await rpc("eth_getBalance", [account.address, "latest"]));
    const minimumBalance = 1_000_000_000_000_000_000n;
    await read(async () => {
      if (await balance() < minimumBalance) await rpc("sim_fundAccount", [account.address, 1e18]);
    });
    assert(await read(balance) >= minimumBalance);
    if (!entry) {
      entry = { label: step.label };
      ledger.transactions.push(entry);
    }
    entry.sender = account.address;
    const signer = {
      ...account,
      async signTransaction(transaction) {
        assert.equal(transaction.chainId, studionet.id);
        assert(BigInt(transaction.value ?? 0) <= 250_000_000_000_000_000n);
        const signed = await account.signTransaction(transaction);
        entry.evm_hash = keccak256(signed);
        await save();
        return signed;
      },
    };
    const sender = createClient({ chain: studionet, account: signer });
    const budget = step.method ? { executionBudgetPerRound: 125_000_000_000_000_000n } : {};
    const quote = await read(() => sender.estimateTransactionFees({
      leaderTimeunitsAllocation: 100n, validatorTimeunitsAllocation: 200n, rotations: [0], ...budget,
    }));
    assert(quote.feeValue <= 250_000_000_000_000_000n);
    entry.test_fee_deposit_wei = quote.feeValue.toString();
    await save();
    const options = { fees: { distribution: quote.distribution, feeValue: quote.feeValue }, consensusMaxRotations: 0 };
    const submit = () => step.method
      ? sender.writeContract({
        ...options, address: ledger.contract, functionName: step.method, args: [start],
        value: 0n,
      })
      : sender.deployContract({ ...options, code: contractCode, args: [] });
    entry.hash = await read(async () => {
      assert(!entry.evm_hash, `Inspect the previously signed transaction ${entry.evm_hash}`);
      return submit();
    });
    assert.match(entry.hash, /^0x[\da-f]{64}$/i);
    await save();
    console.log("Submitted", step.label, entry.hash);
  }
  await verifyStep(step, entry);
}

const view = (functionName, args) => read(() => client.readContract({ address: ledger.contract, functionName, args })).then(canonical);
const readback = await verifySnapshot();
if (verify) {
  assert.deepEqual(canonical(ledger.readback), canonical(readback));
} else {
  ledger.readback = readback;
  await save();
}
console.log("Verified", ledger.contract, readback.snapshot.root, readback.snapshot.total,
  readback.ranges.map(range => [range.first, range.end, range.claimed, range.witness.length]));
