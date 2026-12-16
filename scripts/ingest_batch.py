#!/usr/bin/env python3
"""
LexiClimb Batch Ingestion & Deduplication Utility.

Takes a staged JSON array or {"items": [...]} file authored for a specific module/cluster,
validates every item against AGENTS.md §3 quality rules, deduplicates against ALL existing
chunks in data/<module>/*.json (by normalized lemma + pos), assigns sequential lc_<N> IDs,
writes the clean target chunk file, and runs validate_vocab.py --rebuild-manifest.

Usage:
  python3 scripts/ingest_batch.py \
    --input data/_staging/cluster_anatomy.json \
    --module medical \
    --chunk-name cluster_anatomy
"""

import argparse
import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "scripts"))
import validate_vocab as vv  # noqa: E402


def load_existing_index():
    seen_lemma_pos = {}
    max_idx = vv.LEGACY_MAX_IDX
    for mod, path in vv.discover_chunks():
        doc = json.loads(path.read_text(encoding="utf-8"))
        for it in doc.get("items", []):
            num = vv.parse_lc_idx(it.get("id", ""))
            if num is not None and num > max_idx:
                max_idx = num
            lemma = vv.normalize_lemma(str(it.get("term", "")))
            pos = it.get("pos", "")
            seen_lemma_pos.setdefault((lemma, pos), (it.get("id"), path.name))
    return seen_lemma_pos, max_idx + 1


def clean_item(raw: dict, default_cluster: str, default_topic: str) -> tuple[dict | None, str | None]:
    if not isinstance(raw, dict):
        return None, "not a dict"

    term = str(raw.get("term", "")).strip()
    pos = str(raw.get("pos", "noun")).strip().lower()
    if pos == "adjective":
        pos = "adj"
    elif pos == "adverb":
        pos = "adv"
    elif pos in ("idiom", "expression", "phrasal verb", "collocation"):
        pos = "phrase"

    level = str(raw.get("level", "B2")).strip().upper()
    if level not in vv.VALID_LEVELS:
        level = "B2"

    topic = str(raw.get("topic", default_topic)).strip() or default_topic
    cluster = str(raw.get("cluster", default_cluster)).strip() or default_cluster
    item_type = str(raw.get("type", "core")).strip().lower()
    if item_type not in vv.VALID_TYPES:
        item_type = "core"

    ipa = str(raw.get("ipa", "")).strip()
    translation_uk = str(raw.get("translation_uk", raw.get("meanings", ""))).strip()
    definition_en = str(raw.get("definition_en", "")).strip()
    example = str(raw.get("example", "")).strip()
    lay_eq = str(raw.get("lay_equivalent", "")).strip()
    register = str(raw.get("register", "clinical")).strip().lower()
    if register not in vv.VALID_REGISTERS:
        register = "clinical"
    source = str(raw.get("source", "MeSH / ICD-10")).strip() or "MeSH / ICD-10"

    colls = raw.get("collocations", [])
    if isinstance(colls, str):
        colls = [c.strip() for c in re.split(r"[;|]", colls) if c.strip()]
    elif isinstance(colls, list):
        colls = [str(c).strip() for c in colls if str(c).strip()]
    else:
        colls = []

    syns = raw.get("synonyms", [])
    if isinstance(syns, str):
        syns = [s.strip() for s in re.split(r"[,;|]", syns) if s.strip()]
    elif isinstance(syns, list):
        syns = [str(s).strip() for s in syns if str(s).strip()]
    else:
        syns = []

    tags = raw.get("tags", [])
    if isinstance(tags, str):
        tags = [t.strip() for t in re.split(r"[,;|]", tags) if t.strip()]
    elif isinstance(tags, list):
        tags = [str(t).strip() for t in tags if str(t).strip()]
    else:
        tags = []
    if cluster and cluster not in tags:
        tags.insert(0, cluster)

    # Hard quality checks
    if not term:
        return None, "empty term"
    if pos not in vv.VALID_POS:
        return None, f"invalid pos {pos!r}"
    if not ipa:
        return None, f"missing ipa for {term!r}"
    if not translation_uk:
        return None, f"missing translation_uk for {term!r}"
    if len(definition_en) < 12:
        return None, f"too-short definition_en for {term!r}"
    if not colls:
        return None, f"empty collocations for {term!r}"
    if len(example) < 18:
        return None, f"too-short example for {term!r}"
    if vv.TEMPLATE_EXAMPLE_REGEX.search(example):
        return None, f"templated example for {term!r}"
    if vv.BRAND_REGEX.search(term) or vv.BRAND_REGEX.search(example):
        return None, f"brand drug name detected for {term!r}"
    if vv.DOSAGE_REGEX.search(example):
        return None, f"dosage/prescription pattern in example for {term!r}"

    return {
        "term": term,
        "pos": pos,
        "level": level,
        "topic": topic,
        "cluster": cluster,
        "type": item_type,
        "ipa": ipa,
        "translation_uk": translation_uk,
        "definition_en": definition_en,
        "example": example,
        "collocations": colls[:5],
        "synonyms": syns[:5],
        "register": register,
        "lay_equivalent": lay_eq,
        "tags": tags[:6],
        "source": source,
    }, None


def main():
    ap = argparse.ArgumentParser(description="Ingest & deduplicate a staged vocabulary batch")
    ap.add_argument("--input", required=True, help="Path to staged JSON file")
    ap.add_argument("--module", required=True, choices=vv.VALID_MODULES)
    ap.add_argument("--chunk-name", required=True, help="Target filename stem without .json")
    ap.add_argument("--default-cluster", default="")
    ap.add_argument("--default-topic", default="")
    ap.add_argument("--append", action="store_true", help="Append to existing chunk file if present")
    args = ap.parse_args()

    in_path = Path(args.input)
    raw_doc = json.loads(in_path.read_text(encoding="utf-8"))
    raw_items = raw_doc["items"] if isinstance(raw_doc, dict) and "items" in raw_doc else raw_doc
    if not isinstance(raw_items, list):
        print("ERROR: Input JSON must be a list or {\"items\": [...]}", file=sys.stderr)
        sys.exit(1)

    target_dir = ROOT / "data" / args.module
    target_dir.mkdir(parents=True, exist_ok=True)
    target_path = target_dir / f"{args.chunk_name}.json"

    if target_path.exists() and not args.append:
        # Remove previous version of same chunk before indexing so re-ingest is clean
        target_path.unlink()

    seen_lemma_pos, next_id = load_existing_index()

    existing_chunk_items = []
    if target_path.exists() and args.append:
        existing_chunk_items = json.loads(target_path.read_text(encoding="utf-8")).get("items", [])

    accepted = []
    dupes = []
    rejected = []

    for idx, raw in enumerate(raw_items):
        cleaned, err = clean_item(raw, args.default_cluster or args.chunk_name, args.default_topic)
        if err:
            rejected.append((idx, raw.get("term") if isinstance(raw, dict) else "?", err))
            continue

        key = (vv.normalize_lemma(cleaned["term"]), cleaned["pos"])
        if key in seen_lemma_pos:
            dupes.append((cleaned["term"], cleaned["pos"], seen_lemma_pos[key]))
            continue

        item_id = f"lc_{next_id}"
        next_id += 1
        seen_lemma_pos[key] = (item_id, target_path.name)

        full_item = {"id": item_id, **cleaned}
        accepted.append(full_item)

    if not accepted and not existing_chunk_items:
        print("ERROR: Zero items accepted after validation/dedupe!", file=sys.stderr)
        sys.exit(1)

    final_items = existing_chunk_items + accepted
    payload = {
        "chunkId": f"{args.module}/{args.chunk_name}",
        "module": args.module,
        "legacy": False,
        "items": final_items,
    }
    target_path.write_text(
        json.dumps(payload, ensure_ascii=False, separators=(",", ":")),
        encoding="utf-8",
    )

    print(f"[INGEST] {args.input} -> {target_path.relative_to(ROOT)}")
    print(f"  Input rows: {len(raw_items)} | Accepted: {len(accepted)} | Dupes skipped: {len(dupes)} | Rejected: {len(rejected)}")
    if dupes:
        print(f"  Sample dupes skipped: {dupes[:10]}")
    if rejected:
        print(f"  Sample rejected: {rejected[:10]}")

    rc = vv.validate(rebuild_manifest=True, show_coverage_md=False)
    sys.exit(rc)


if __name__ == "__main__":
    main()
