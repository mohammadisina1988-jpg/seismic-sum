# { "Depends": "py-genlayer:1jb45aa8ynh2a9c9xn3b7qqh8sm5q93hwfp7jqmwsfhh8jpz09h6" }

import hashlib
import json
import re
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal

from genlayer import *


DAYS = 16
DAY_MS = 86_400_000
LIMIT = 500
EPOCH = date(1970, 1, 1)
SOURCE = "https://earthquake.usgs.gov/fdsnws/event/1/query?format=geojson&starttime={}&endtime={}&minmagnitude=5&eventtype=earthquake&orderby=time-asc&limit=500"
COUNT_SOURCE = "https://earthquake.usgs.gov/fdsnws/event/1/count?starttime={}&endtime={}&minmagnitude=5&eventtype=earthquake"


def _encode(value) -> str:
    return json.dumps(value, sort_keys=True, separators=(",", ":"))


def _hash(value: bytes) -> bytes:
    return hashlib.sha256(value).digest()


def _merge(left: tuple[bytes, int], right: tuple[bytes, int]) -> tuple[bytes, int]:
    left_hash, left_count = left
    right_hash, right_count = right
    digest = _hash(b"\x01" + left_hash + left_count.to_bytes(4, "big") + right_hash + right_count.to_bytes(4, "big"))
    return digest, left_count + right_count


def _start(value: str) -> date:
    if len(value) == 10:
        try:
            parsed = date.fromisoformat(value)
            if EPOCH <= parsed and parsed.isoformat() == value:
                return parsed
        except ValueError:
            pass
    raise gl.vm.UserError("Expected an ISO UTC start date")


def _catalog(source: str, count_source: str, start: int) -> list[list]:
    response = gl.nondet.web.get(source)
    if response.status != 200 or len(response.body) > 786_432:
        raise gl.vm.UserError("USGS catalog unavailable")
    days = [[] for _ in range(DAYS)]
    seen = set()
    try:
        feed = json.loads(response.body.decode("utf-8"), parse_float=Decimal)
        features = feed["features"]
        if feed["type"] != "FeatureCollection" or not isinstance(features, list) or len(features) >= LIMIT:
            raise ValueError("Invalid or potentially truncated catalog")
        count_response = gl.nondet.web.get(count_source)
        if count_response.status != 200 or len(count_response.body) > 32:
            raise gl.vm.UserError("USGS catalog count unavailable")
        reported_count = count_response.body.decode("ascii").strip()
        if re.fullmatch(r"[0-9]{1,3}", reported_count) is None or int(reported_count) != len(features):
            raise ValueError("Catalog count mismatch")
        end = start + DAYS * DAY_MS
        for feature in features:
            key, properties = feature["id"], feature["properties"]
            if feature["type"] != "Feature" or properties["type"] != "earthquake":
                raise ValueError("Unexpected catalog entry type")
            if not isinstance(key, str) or re.fullmatch(r"[A-Za-z0-9_-]{1,64}", key) is None or key in seen:
                raise ValueError("Invalid or repeated event ID")
            seen.add(key)
            timestamp, magnitude = properties["time"], properties["mag"]
            if type(timestamp) is not int or not start <= timestamp <= end:
                raise ValueError("Invalid event time")
            if type(magnitude) not in (int, Decimal) or not 5 <= magnitude <= 20:
                raise ValueError("Invalid magnitude")
            if timestamp < end:
                days[(timestamp - start) // DAY_MS].append([key, timestamp])
    except (KeyError, TypeError, ValueError, RecursionError):
        raise gl.vm.UserError("Invalid or incomplete USGS catalog")
    return days


def _snapshot(start: str, end: str, source: str, count_source: str, days: list[list]) -> dict:
    counts = [len(events) for events in days]
    daily_hashes = [_hash(_encode(sorted(events)).encode("ascii")) for events in days]
    nodes = [(_hash(b"\x00" + bytes([index]) + count.to_bytes(4, "big") + digest), count)
             for index, (count, digest) in enumerate(zip(counts, daily_hashes, strict=True))]
    while len(nodes) > 1:
        nodes = [_merge(nodes[index], nodes[index + 1]) for index in range(0, len(nodes), 2)]
    root, total = nodes[0]
    return {"id": start + ":" + root.hex(), "start": start, "end_exclusive": end, "source": source, "count_source": count_source,
            "root": root.hex(), "total": total, "counts": counts,
            "daily_evidence_sha256": [digest.hex() for digest in daily_hashes]}


class SeismicSum(gl.Contract):
    snapshots: TreeMap[str, str]

    def __init__(self):
        pass

    @gl.public.write
    def seal(self, start: str) -> dict:
        first = _start(start)
        today = datetime.now(timezone.utc).date()
        if first > today - timedelta(days=DAYS):
            raise gl.vm.UserError("Expected sixteen completed UTC days")
        end = (first + timedelta(days=DAYS)).isoformat()
        source = SOURCE.format(start, end)
        count_source = COUNT_SOURCE.format(start, end)
        start_ms = (first - EPOCH).days * DAY_MS

        def observe():
            return _encode(_snapshot(start, end, source, count_source, _catalog(source, count_source, start_ms)))

        def validate(leader):
            if not isinstance(leader, gl.vm.Return):
                return False
            try:
                return observe() == leader.calldata
            except gl.vm.UserError:
                return False

        result = json.loads(gl.vm.run_nondet_unsafe(observe, validate))
        metadata = {field: result[field] for field in ("start", "end_exclusive", "source", "count_source", "root", "total")}
        self.snapshots[result["id"]] = _encode(metadata)
        return result

    @gl.public.view
    def get_snapshot(self, key: str) -> dict | None:
        return json.loads(self.snapshots[key]) if len(key) == 75 and key in self.snapshots else None

    @gl.public.view
    def verify_range(self, key: str, first: u32, end: u32, claimed: u32, witness: str) -> bool:
        snapshot = self.get_snapshot(key)
        if snapshot is None or not 0 <= first < end <= DAYS or claimed > snapshot["total"] or len(witness) > 1800:
            return False
        try:
            raw = json.loads(witness)
            if not isinstance(raw, list) or not 1 <= len(raw) <= DAYS:
                return False
            proof = []
            for entry in raw:
                if not isinstance(entry, list) or len(entry) != 2:
                    return False
                digest, count = entry
                if not isinstance(digest, str) or re.fullmatch(r"[0-9a-f]{64}", digest) is None:
                    return False
                if type(count) is not int or not 0 <= count <= snapshot["total"]:
                    return False
                proof.append((bytes.fromhex(digest), count))
            nodes = iter(proof)

            def rebuild(low: int, high: int) -> tuple[tuple[bytes, int], int]:
                if high <= first or end <= low:
                    return next(nodes), 0
                if first <= low and high <= end:
                    node = next(nodes)
                    return node, node[1]
                middle = (low + high) // 2
                left, left_sum = rebuild(low, middle)
                right, right_sum = rebuild(middle, high)
                return _merge(left, right), left_sum + right_sum

            (root, total), selected = rebuild(0, DAYS)
            return (next(nodes, None) is None and root.hex() == snapshot["root"]
                    and total == snapshot["total"] and selected == int(claimed))
        except (StopIteration, ValueError, RecursionError):
            return False
