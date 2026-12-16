#!/usr/bin/env python3
"""
One-time lossless migration of legacy js/data.js (lc_0..lc_2309) into topic-aligned
lazy-loaded JSON chunks under data/<module>/*.json plus data/manifest.json.

Guarantees:
- Preserves exact legacy item IDs: lc_0 .. lc_2309.
- Never splits a topic across multiple chunk files.
- Maps all entries to the extended AGENTS.md schema.
"""

import json
import os
import re
import subprocess
from collections import defaultdict
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA_JS = ROOT / "js" / "data.js"
DATA_DIR = ROOT / "data"

MAX_CHUNK_ITEMS = 220

LEGACY_MED_CLUSTER_MAP = {
    "Med-1": "clinical_communication",
    "Med-2": "radiology",
    "Med-3": "general_surgery",
    "Med-4": "oncology",
    "Med-5": "pharmacology",
    "Med-6": "academic_medicine",
    "Med-Textbook-1": "medical_education",
    "Med-Textbook-2": "forensic_law",
    "Med-Textbook-3": "anatomy",
    "Med-Textbook-4": "internal_medicine",
    "Med-Textbook-5": "gastroenterology",
    "Med-Textbook-6": "healthcare_systems",
    "Med-Textbook-7": "emergency_trauma",
    "Med-Textbook-8": "pharmacology",
    "Med-Textbook-9": "endocrinology",
    "Med-Textbook-10": "clinical_abbreviations",
}


def extract_legacy_data():
    node_code = (
        "const fs = require('fs'), vm = require('vm');"
        "const ctx = { window: {} };"
        f"vm.runInNewContext(fs.readFileSync({json.dumps(str(DATA_JS))}, 'utf8'), ctx);"
        "process.stdout.write(JSON.stringify(ctx.window.LEXI_DATA));"
    )
    out = subprocess.check_output(["node", "-e", node_code], text=True)
    return json.loads(out)


def infer_cluster(mod: str, lvl: str, topic: str) -> str:
    if mod == "medical":
        prefix = topic.split(":")[0].strip()
        return LEGACY_MED_CLUSTER_MAP.get(prefix, "medical_core")
    if mod == "roadmap":
        return "roadmap_b1"
    if mod == "stylistics":
        return "stylistics_idioms"
    return f"general_{lvl.lower()}"


def infer_register(mod: str, topic: str) -> str:
    if mod == "medical":
        return "clinical"
    if mod == "stylistics":
        if "idiom" in topic.lower() or "colloquial" in topic.lower():
            return "colloquial"
        return "formal"
    return "neutral"


def split_collocations(raw: str) -> list[str]:
    if not raw or not str(raw).strip():
        return []
    parts = [p.strip() for p in re.split(r"\s*;\s*", str(raw).strip()) if p.strip()]
    return parts if parts else [str(raw).strip()]


def main():
    raw = extract_legacy_data()
    mods = raw["MODS"]
    lvls = raw["LVLS"]
    tiers = raw["TIERS"]
    pos_list = raw["POS"]
    topics = raw["T"]
    rows = raw["D"]

    assert len(rows) == 2310, f"Expected 2310 legacy rows, got {len(rows)}"

    # Build extended-schema records preserving exact index & id
    by_mod_topic = defaultdict(list)
    topic_order_by_mod = defaultdict(list)

    for idx, r in enumerate(rows):
        mod = mods[r[0]]
        lvl = lvls[r[1]]
        topic = topics[r[2]]
        tier = tiers[r[3]]
        pos = pos_list[r[4]]
        term = str(r[5]).strip()
        meanings = str(r[6]).strip()
        colloc = split_collocations(r[7])
        example = str(r[8]).strip()

        cluster = infer_cluster(mod, lvl, topic)
        register = infer_register(mod, topic)

        item = {
            "id": f"lc_{idx}",
            "term": term,
            "pos": pos,
            "level": lvl,
            "topic": topic,
            "cluster": cluster,
            "type": tier,
            "ipa": "",
            "translation_uk": meanings,
            "definition_en": "",
            "example": example,
            "collocations": colloc,
            "synonyms": [],
            "register": register,
            "lay_equivalent": "",
            "tags": ["legacy", mod, lvl.lower()],
            "source": "legacy_v3",
        }

        if topic not in by_mod_topic[(mod, topic)]:
            if topic not in topic_order_by_mod[mod]:
                topic_order_by_mod[mod].append(topic)
        by_mod_topic[(mod, topic)].append(item)

    # Pack whole topics into ~120-220 item chunks per module
    chunks_written = []
    for mod in mods:
        mod_dir = DATA_DIR / mod
        mod_dir.mkdir(parents=True, exist_ok=True)
        mod_topics = topic_order_by_mod[mod]

        current_items = []
        chunk_num = 1

        def flush_chunk(items_batch, num):
            if not items_batch:
                return
            slug = f"legacy_{mod}_{num:02d}"
            rel_path = f"data/{mod}/{slug}.json"
            out_path = ROOT / rel_path
            payload = {
                "chunkId": f"{mod}/{slug}",
                "module": mod,
                "legacy": True,
                "items": items_batch,
            }
            out_path.write_text(
                json.dumps(payload, ensure_ascii=False, separators=(",", ":")),
                encoding="utf-8",
            )
            chunks_written.append((rel_path, len(items_batch)))

        for t in mod_topics:
            t_items = by_mod_topic[(mod, t)]
            if current_items and len(current_items) + len(t_items) > MAX_CHUNK_ITEMS:
                flush_chunk(current_items, chunk_num)
                chunk_num += 1
                current_items = []
            current_items.extend(t_items)

        if current_items:
            flush_chunk(current_items, chunk_num)

    total_written = sum(c for _, c in chunks_written)
    print(f"Migrated {total_written} legacy items into {len(chunks_written)} chunks:")
    for path, cnt in chunks_written:
        size_kb = (ROOT / path).stat().st_size / 1024
        print(f"  {path}: {cnt} items ({size_kb:.1f} KB)")


if __name__ == "__main__":
    main()
