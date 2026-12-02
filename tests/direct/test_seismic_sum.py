import hashlib
import json
import re

import pytest


START = "2025-01-01"
END = "2025-01-17"
DAY = 86_400_000
START_MS = 1_735_689_600_000
SOURCE = ("https://earthquake.usgs.gov/fdsnws/event/1/query?format=geojson&starttime=2025-01-01"
          "&endtime=2025-01-17&minmagnitude=5&eventtype=earthquake&orderby=time-asc&limit=500")
COUNT_SOURCE = ("https://earthquake.usgs.gov/fdsnws/event/1/count?starttime=2025-01-01"
                "&endtime=2025-01-17&minmagnitude=5&eventtype=earthquake")


@pytest.fixture
def contract(direct_deploy):
    return direct_deploy("contracts/seismic_sum.py", sdk_version="v0.2.16")


def event(key, day, *, offset=0, mag=5.15):
    return {"type": "Feature", "id": key, "properties": {
        "time": START_MS + DAY * day + offset, "mag": mag, "type": "earthquake",
    }}


def provide(vm, events, count=None):
    vm.clear_mocks()
    raw = {"type": "FeatureCollection", "features": events}
    vm.mock_web(re.escape(SOURCE), {"status": 200, "body": json.dumps(raw).encode()})
    vm.mock_web(re.escape(COUNT_SOURCE), {"status": 200, "body": str(len(events) if count is None else count).encode()})


def frontier(sealed, first, end):
    # Build every level independently, then emit maximal node intervals in order.
    counts = sealed["counts"]
    leaves = [[hashlib.sha256(bytes([0, index]) + count.to_bytes(4, "big") + bytes.fromhex(digest)).digest(), count]
              for index, (count, digest) in enumerate(zip(counts, sealed["daily_evidence_sha256"], strict=True))]
    levels = [leaves]
    while len(levels[-1]) > 1:
        level = iter(levels[-1])
        parents = []
        for (a, x), (b, y) in zip(level, level, strict=True):
            parents.append([hashlib.sha256(b"\x01" + a + x.to_bytes(4, "big") + b + y.to_bytes(4, "big")).digest(), x + y])
        levels.append(parents)
    assert levels[-1][0][0].hex() == sealed["root"]
    result = []
    cursor = 0
    while cursor < 16:
        boundary = first if cursor < first else end if cursor < end else 16
        width = max(width for width in (1, 2, 4, 8, 16) if cursor % width == 0 and cursor + width <= boundary)
        digest, total = levels[width.bit_length() - 1][cursor // width]
        result.append([digest.hex(), total])
        cursor += width
    return result


def test_seal_and_prove_all_ranges(direct_vm, contract, direct_bob):
    provide(direct_vm, [event("a", 0), event("b", 3), event("c", 3, offset=2), event("d", 15), event("excluded", 16)])
    with direct_vm.prank(direct_bob):
        sealed = contract.seal(START)
    assert direct_vm.run_validator() is True
    assert sealed["end_exclusive"] == END and sealed["total"] == 4
    assert sealed["counts"] == [1, 0, 0, 2] + [0] * 11 + [1]
    assert set(contract.get_snapshot(sealed["id"])) == {"start", "end_exclusive", "source", "count_source", "root", "total"}
    direct_vm.clear_mocks()
    for first in range(16):
        for end in range(first + 1, 17):
            count = sum(sealed["counts"][first:end])
            assert contract.verify_range(sealed["id"], first, end, count, json.dumps(frontier(sealed, first, end))) is True


def test_wrong_sum_hash_and_frontier_shape_fail(direct_vm, contract):
    provide(direct_vm, [event("a", 0), event("b", 3), event("c", 14)])
    sealed = contract.seal(START)
    key = sealed["id"]
    witness = frontier(sealed, 2, 12)
    assert contract.verify_range(key, 2, 12, 1, json.dumps(witness))
    assert not contract.verify_range(key, 2, 12, 2, json.dumps(witness))
    assert not contract.verify_range(key, 2, 12, 1, json.dumps(witness[:-1]))
    assert not contract.verify_range(key, 2, 12, 1, json.dumps(witness + [witness[0]]))
    assert not contract.verify_range(key, 0, 0, 0, json.dumps(witness))
    assert not contract.verify_range(key, 2, 17, 1, json.dumps(witness))
    witness[0][1] -= 1
    assert not contract.verify_range(key, 2, 12, 1, json.dumps(witness))
    witness[0] = ["0" * 64, 1]
    assert not contract.verify_range(key, 2, 12, 1, json.dumps(witness))


def test_same_count_different_catalog_does_not_validate(direct_vm, contract):
    events = [event("a", 1), event("b", 1, offset=1)]
    provide(direct_vm, events)
    first = contract.seal(START)
    provide(direct_vm, list(reversed(events)))
    assert direct_vm.run_validator() is True
    provide(direct_vm, [event("c", 1), events[1]])
    assert direct_vm.run_validator() is False
    second = contract.seal(START)
    assert first["counts"] == second["counts"] and first["id"] != second["id"]
    assert contract.get_snapshot(first["id"])["root"] == first["root"]


@pytest.mark.parametrize("events,count", [
    ([event("a", 0), event("a", 1)], None),
    ([event("a", 0, mag=4.99)], None),
    ([event("a", -1)], None),
    ([event("a", 0)], 2),
    ([event(f"e{i}", 0) for i in range(500)], None),
])
def test_rejects_invalid_or_potentially_truncated_catalog(direct_vm, contract, events, count):
    provide(direct_vm, events, count)
    with direct_vm.expect_revert("Invalid or incomplete USGS catalog"):
        contract.seal(START)
