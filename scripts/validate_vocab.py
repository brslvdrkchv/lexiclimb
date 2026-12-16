#!/usr/bin/env python3
"""
LexiClimb Vocabulary Validator & Manifest Builder (AGENTS.md §3).

Checks enforced across all data/<module>/*.json chunks:
1. Schema compliance & required fields (stricter for new items idx >= 2310).
2. Zero duplicate IDs globally; valid lc_<n> ID format.
3. Deduplication check by normalized (lemma + pos + sense):
   - Legacy baseline (lc_0..lc_2309) overlaps are reported transparently.
   - Any new item duplicating a legacy or new lemma+sense FAILS validation.
4. Medical safety rules:
   - Rejects brand drug names (WHO INN only).
   - Rejects dosages / prescribing directives inside example sentences.
   - Rejects templated placeholder examples in new items.
5. Rebuilds or verifies data/manifest.json and prints a full coverage table.

Usage:
  python3 scripts/validate_vocab.py
  python3 scripts/validate_vocab.py --rebuild-manifest
  python3 scripts/validate_vocab.py --coverage-md
"""

import argparse
import json
import re
import sys
from collections import Counter, defaultdict
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = ROOT / "data"
MANIFEST_PATH = DATA_DIR / "manifest.json"

VALID_MODULES = ("general", "roadmap", "stylistics", "medical")
VALID_POS = {"verb", "noun", "adj", "adv", "phrase"}
VALID_LEVELS = {"B1", "B2", "C1"}
VALID_TYPES = {"core", "extension"}
VALID_REGISTERS = {"clinical", "formal", "neutral", "colloquial"}

MODULE_LABELS = {
    "general": "General B1–C1",
    "roadmap": "B1 Roadmap",
    "stylistics": "Стилістика та Ідіоми",
    "medical": "Medical & Clinical",
}

LEGACY_MAX_IDX = 2309

# Brand drug names forbidden per AGENTS.md §3 (must use WHO INN instead)
BRAND_DRUG_NAMES = {
    "advil", "motrin", "nurofen", "tylenol", "panadol", "efferalgan",
    "lipitor", "crestor", "zocor", "plavix", "eliquis", "xarelto", "pradaxa",
    "coumadin", "lovenox", "clexane", "lasix", "norvasc", "concor", "betaloc",
    "augmentin", "amoxil", "zithromax", "sumamed", "cipro", "rocephin", "meronem",
    "ozempic", "wegovy", "mounjaro", "saxenda", "victoza", "jardiance", "forxiga",
    "glucophage", "siofor", "lantus", "humalog", "novorapid", "tresiba",
    "xanax", "valium", "ativan", "zoloft", "prozac", "lexapro", "cipralex",
    "seroquel", "zyprexa", "risperdal", "haldol", "lyrica", "neurontin",
    "humira", "keytruda", "opdivo", "herceptin", "avastin", "mabthera",
    "nexium", "prilosec", "losec", "nolpaza", "omep", "maalox", "gaviscon",
    "voltaren", "diclak", "ketanov", "ketorol", "nimesil", "celebrex",
    "viagra", "cialis", "levitra", "no-spa", "spasmalgon", "corvalol",
    "validol", "actovegin", "cerebrolysin", "mexidol", "mildronate",
    "ventolin", "symbicort", "seretide", "spiriva", "singulair",
    "claritin", "zyrtec", "allegra", "benadryl", "suprastin", "tavegyl",
    "euthyrox", "l-thyrox", "tyrozol", "mercazolil", "prednisone-brand",
    "zofran", "cerucal", "imodium", "smecta", "enterosgel", "duphalac",
    "bepanthen", "miramistin", "chlorhexidine-brand",
}

BRAND_REGEX = re.compile(
    r"\b(" + "|".join(re.escape(b) for b in sorted(BRAND_DRUG_NAMES)) + r")\b",
    re.IGNORECASE,
)

# Dosage & prescribing patterns forbidden in example sentences per AGENTS.md §3
DOSAGE_REGEX = re.compile(
    r"(\b\d+(?:[.,]\d+)?\s*(?:mg|mcg|µg|ug|ml|mL|L|g|kg|IU|units?|mmol|mEq|%|tablets?|tabs?|capsules?|caps?|pills?|drops?|puffs?)\b"
    r"|\b(?:q\d+h|q\.?\d+h|b\.?i\.?d\.?|t\.?i\.?d\.?|q\.?i\.?d\.?|o\.?d\.?|p\.?r\.?n\.?)\b"
    r"|\b(?:take|administer|give|prescribe)\s+\d+\b)",
    re.IGNORECASE,
)

TEMPLATE_EXAMPLE_REGEX = re.compile(
    r"In clinical practice,\s*physicians frequently use",
    re.IGNORECASE,
)


def parse_lc_idx(item_id: str):
    m = re.fullmatch(r"lc_(\d+)", str(item_id))
    return int(m.group(1)) if m else None


def normalize_lemma(term: str) -> str:
    s = term.lower().strip()
    s = re.sub(r"\(.*?\)", "", s)
    s = re.sub(r"[^a-z0-9\s'-]", " ", s)
    s = re.sub(r"\s+", " ", s).strip()
    return s


def primary_sense_token(translation_uk: str) -> str:
    s = translation_uk.lower().strip()
    s = re.sub(r"^\d+\)\s*", "", s)
    first = re.split(r"[;,/]", s)[0].strip()
    return first[:48]


def discover_chunks():
    chunk_files = []
    for mod in VALID_MODULES:
        mod_dir = DATA_DIR / mod
        if not mod_dir.exists():
            continue
        for p in sorted(mod_dir.glob("*.json")):
            chunk_files.append((mod, p))
    return chunk_files


def validate(rebuild_manifest: bool = False, show_coverage_md: bool = False) -> int:
    chunk_files = discover_chunks()
    if not chunk_files:
        print("ERROR: No chunk files found under data/<module>/*.json", file=sys.stderr)
        return 1

    errors = []
    warnings = []

    seen_ids = {}
    legacy_lemmas = defaultdict(list)       # lemma -> [(id, pos, sense, file)]
    new_lemma_pos = {}                      # (lemma, pos) -> (id, file)
    new_lemmas_any_pos = defaultdict(list)  # lemma -> [(id, pos, sense, file)]

    manifest_chunks = []
    mod_counts = Counter()
    mod_level_counts = defaultdict(Counter)
    cluster_counts = Counter()
    topic_counts = defaultdict(Counter)
    level_counts = Counter()
    pos_counts = Counter()
    register_counts = Counter()

    all_items_count = 0
    max_numeric_id = -1
    legacy_overlap_count = 0
    new_vs_legacy_exact_lemma = 0

    for mod, path in chunk_files:
        rel_path = path.relative_to(ROOT).as_posix()
        try:
            doc = json.loads(path.read_text(encoding="utf-8"))
        except Exception as exc:
            errors.append(f"{rel_path}: Invalid JSON ({exc})")
            continue

        if not isinstance(doc, dict) or not isinstance(doc.get("items"), list):
            errors.append(f"{rel_path}: Root must be object with 'items' array")
            continue

        chunk_mod = doc.get("module")
        if chunk_mod != mod:
            errors.append(f"{rel_path}: module '{chunk_mod}' does not match directory '{mod}'")

        items = doc["items"]
        if not items:
            errors.append(f"{rel_path}: Chunk has 0 items")
            continue

        chunk_topics = []
        chunk_clusters = []
        chunk_levels = []
        chunk_ids = []

        for idx_in_file, item in enumerate(items):
            loc = f"{rel_path}[{idx_in_file}]"
            if not isinstance(item, dict):
                errors.append(f"{loc}: Item is not an object")
                continue

            item_id = item.get("id")
            if not isinstance(item_id, str) or not item_id.strip():
                errors.append(f"{loc}: Missing/empty 'id'")
                continue

            num_idx = parse_lc_idx(item_id)
            if num_idx is None:
                errors.append(f"{loc}: ID '{item_id}' must follow 'lc_<integer>' format")
                continue

            if num_idx > max_numeric_id:
                max_numeric_id = num_idx

            if item_id in seen_ids:
                errors.append(f"{loc}: Duplicate ID '{item_id}' (already in {seen_ids[item_id]})")
            else:
                seen_ids[item_id] = rel_path

            is_legacy = num_idx <= LEGACY_MAX_IDX

            # Required core fields for ALL items
            term = str(item.get("term", "")).strip()
            pos = item.get("pos")
            level = item.get("level")
            topic = str(item.get("topic", "")).strip()
            cluster = str(item.get("cluster", "")).strip()
            item_type = item.get("type")
            translation_uk = str(item.get("translation_uk", "")).strip()
            example = str(item.get("example", "")).strip()
            collocations = item.get("collocations")
            synonyms = item.get("synonyms")
            register = item.get("register")
            tags = item.get("tags")
            source = str(item.get("source", "")).strip()
            ipa = str(item.get("ipa", "")).strip()
            definition_en = str(item.get("definition_en", "")).strip()
            lay_eq = str(item.get("lay_equivalent", "")).strip()

            if not term:
                errors.append(f"{loc} ({item_id}): Empty 'term'")
            if pos not in VALID_POS:
                errors.append(f"{loc} ({item_id}): Invalid pos '{pos}'")
            if level not in VALID_LEVELS:
                errors.append(f"{loc} ({item_id}): Invalid level '{level}'")
            if not topic:
                errors.append(f"{loc} ({item_id}): Empty 'topic'")
            if not cluster:
                errors.append(f"{loc} ({item_id}): Empty 'cluster'")
            if item_type not in VALID_TYPES:
                errors.append(f"{loc} ({item_id}): Invalid type '{item_type}'")
            if not translation_uk:
                errors.append(f"{loc} ({item_id}): Empty 'translation_uk'")
            if not example:
                errors.append(f"{loc} ({item_id}): Empty 'example'")
            if not isinstance(collocations, list):
                errors.append(f"{loc} ({item_id}): 'collocations' must be array")
            if not isinstance(synonyms, list):
                errors.append(f"{loc} ({item_id}): 'synonyms' must be array")
            if register not in VALID_REGISTERS:
                errors.append(f"{loc} ({item_id}): Invalid register '{register}'")
            if not isinstance(tags, list):
                errors.append(f"{loc} ({item_id}): 'tags' must be array")
            if not source:
                errors.append(f"{loc} ({item_id}): Empty 'source'")

            # Strict quality gates for NEW items (idx >= 2310)
            if not is_legacy:
                if not ipa:
                    errors.append(f"{loc} ({item_id} '{term}'): Missing 'ipa'")
                if not definition_en or len(definition_en) < 12:
                    errors.append(f"{loc} ({item_id} '{term}'): Missing/too-short 'definition_en'")
                if not collocations or not any(str(c).strip() for c in collocations):
                    errors.append(f"{loc} ({item_id} '{term}'): Must have >= 1 collocation")
                if TEMPLATE_EXAMPLE_REGEX.search(example):
                    errors.append(f"{loc} ({item_id} '{term}'): Templated example sentence forbidden")
                if len(example) < 18:
                    errors.append(f"{loc} ({item_id} '{term}'): Example sentence too short")

                # Brand drug name check (WHO INN only)
                bm_term = BRAND_REGEX.search(term)
                bm_ex = BRAND_REGEX.search(example)
                if bm_term:
                    errors.append(f"{loc} ({item_id} '{term}'): Forbidden brand drug name '{bm_term.group(0)}' in term (use WHO INN)")
                if bm_ex:
                    errors.append(f"{loc} ({item_id} '{term}'): Forbidden brand drug name '{bm_ex.group(0)}' in example (use WHO INN)")

                # Dosage / medical advice check in example
                dm = DOSAGE_REGEX.search(example)
                if dm:
                    errors.append(f"{loc} ({item_id} '{term}'): Forbidden dosage/prescription pattern '{dm.group(0)}' in example")

            # Lemma + sense deduplication
            lemma = normalize_lemma(term)
            sense = primary_sense_token(translation_uk)
            if is_legacy:
                if lemma in legacy_lemmas:
                    legacy_overlap_count += 1
                legacy_lemmas[lemma].append((item_id, pos, sense, rel_path))
            else:
                # 1. Exact (lemma, pos) duplicate among NEW items is always an error
                if (lemma, pos) in new_lemma_pos:
                    prev_id, prev_file = new_lemma_pos[(lemma, pos)]
                    errors.append(
                        f"{loc} ({item_id} '{term}'): Duplicate new (lemma, pos)=({lemma!r}, {pos!r}) already in {prev_id} ({prev_file})"
                    )
                else:
                    new_lemma_pos[(lemma, pos)] = (item_id, rel_path)

                # 2. Check collision against legacy items (same lemma + pos)
                if lemma in legacy_lemmas:
                    for leg_id, leg_pos, leg_sense, leg_file in legacy_lemmas[lemma]:
                        if leg_pos == pos:
                            new_vs_legacy_exact_lemma += 1
                            errors.append(
                                f"{loc} ({item_id} '{term}'): Duplicates legacy {leg_id} ({leg_file}) with same lemma+pos ({lemma!r}, {pos!r})"
                            )
                            break
                        else:
                            warnings.append(
                                f"{loc} ({item_id} '{term}'): Shares lemma {lemma!r} with legacy {leg_id} (different pos: {pos} vs {leg_pos})"
                            )

                new_lemmas_any_pos[lemma].append((item_id, pos, sense, rel_path))

            # Collect coverage metrics
            all_items_count += 1
            mod_counts[mod] += 1
            mod_level_counts[mod][level] += 1
            cluster_counts[(mod, cluster)] += 1
            topic_counts[(mod, topic)][level] += 1
            level_counts[level] += 1
            pos_counts[pos] += 1
            register_counts[register] += 1

            if topic not in chunk_topics:
                chunk_topics.append(topic)
            if cluster not in chunk_clusters:
                chunk_clusters.append(cluster)
            if level not in chunk_levels:
                chunk_levels.append(level)
            chunk_ids.append(num_idx)

        chunk_ids.sort()
        manifest_chunks.append({
            "id": doc.get("chunkId", f"{mod}/{path.stem}"),
            "module": mod,
            "file": rel_path,
            "legacy": bool(doc.get("legacy", False)),
            "count": len(items),
            "topics": chunk_topics,
            "clusters": chunk_clusters,
            "levels": sorted(chunk_levels, key=lambda lv: ["B1", "B2", "C1"].index(lv) if lv in VALID_LEVELS else 9),
            "idRange": [chunk_ids[0], chunk_ids[-1]] if chunk_ids else [0, 0],
            "bytes": path.stat().st_size,
        })

    # Verify legacy IDs lc_0..lc_2309 are 100% intact
    missing_legacy = [f"lc_{i}" for i in range(LEGACY_MAX_IDX + 1) if f"lc_{i}" not in seen_ids]
    if missing_legacy:
        errors.append(
            f"Backward compatibility BROKEN: {len(missing_legacy)} legacy IDs missing (e.g. {missing_legacy[:5]})"
        )

    # Build manifest payload
    modules_summary = {}
    for mod in VALID_MODULES:
        m_chunks = [c for c in manifest_chunks if c["module"] == mod]
        m_topics = []
        m_clusters = []
        m_levels = set()
        for c in m_chunks:
            for t in c["topics"]:
                if t not in m_topics:
                    m_topics.append(t)
            for cl in c["clusters"]:
                if cl not in m_clusters:
                    m_clusters.append(cl)
            m_levels.update(c["levels"])
        modules_summary[mod] = {
            "label": MODULE_LABELS[mod],
            "count": mod_counts[mod],
            "chunkCount": len(m_chunks),
            "topics": m_topics,
            "clusters": m_clusters,
            "levels": [lv for lv in ("B1", "B2", "C1") if lv in m_levels],
        }

    # Topic counts summary (so Stats tab can render totals instantly before all chunks load!)
    topics_index = []
    for (mod, topic), lv_counter in sorted(topic_counts.items(), key=lambda kv: (VALID_MODULES.index(kv[0][0]), kv[0][1])):
        topics_index.append({
            "module": mod,
            "topic": topic,
            "count": sum(lv_counter.values()),
            "levels": dict(lv_counter),
        })

    manifest = {
        "schemaVersion": 2,
        "generatedAt": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "totalItems": all_items_count,
        "nextNumericId": max_numeric_id + 1,
        "modules": modules_summary,
        "chunks": manifest_chunks,
        "topicsIndex": topics_index,
    }

    if rebuild_manifest and not errors:
        MANIFEST_PATH.write_text(
            json.dumps(manifest, ensure_ascii=False, indent=2) + "\n",
            encoding="utf-8",
        )
        print(f"[MANIFEST] Rebuilt {MANIFEST_PATH.relative_to(ROOT)} ({MANIFEST_PATH.stat().st_size / 1024:.1f} KB)")
    elif not rebuild_manifest:
        if not MANIFEST_PATH.exists():
            errors.append("data/manifest.json does not exist (run with --rebuild-manifest)")
        else:
            existing = json.loads(MANIFEST_PATH.read_text(encoding="utf-8"))
            if existing.get("totalItems") != all_items_count:
                errors.append(
                    f"Manifest totalItems mismatch: manifest={existing.get('totalItems')} vs chunks={all_items_count}"
                )

    # Print validation summary
    print("=" * 72)
    print(f"LexiClimb Vocabulary Validation Report")
    print("=" * 72)
    print(f"Total items:        {all_items_count} across {len(manifest_chunks)} chunks")
    print(f"Legacy baseline:    {LEGACY_MAX_IDX + 1} (intact: {not missing_legacy}; legacy lemma overlaps: {legacy_overlap_count})")
    print(f"New items added:    {all_items_count - (LEGACY_MAX_IDX + 1)}")
    print(f"Next available ID:  lc_{max_numeric_id + 1}")
    print(f"By Level:           B1={level_counts['B1']} | B2={level_counts['B2']} | C1={level_counts['C1']}")
    print(f"By POS:             " + " | ".join(f"{k}={v}" for k, v in sorted(pos_counts.items())))
    print(f"By Register:        " + " | ".join(f"{k}={v}" for k, v in sorted(register_counts.items())))
    print("-" * 72)
    print("Coverage by Module x Level:")
    print(f"  {'Module':<14} {'Total':>7} {'B1':>6} {'B2':>6} {'C1':>6} {'Chunks':>7}")
    for mod in VALID_MODULES:
        c = mod_level_counts[mod]
        print(
            f"  {mod:<14} {mod_counts[mod]:>7} {c['B1']:>6} {c['B2']:>6} {c['C1']:>6} {modules_summary[mod]['chunkCount']:>7}"
        )

    if show_coverage_md:
        print("\n### Coverage by Cluster")
        print("| Module | Cluster | Items |")
        print("|---|---|---:|")
        for (mod, cl), cnt in sorted(cluster_counts.items(), key=lambda kv: (VALID_MODULES.index(kv[0][0]), -kv[1], kv[0][1])):
            print(f"| `{mod}` | `{cl}` | {cnt} |")

    if warnings:
        print(f"\nWarnings ({len(warnings)}):")
        for w in warnings[:25]:
            print(f"  WARN: {w}")
        if len(warnings) > 25:
            print(f"  ... and {len(warnings) - 25} more warnings")

    if errors:
        print(f"\nERRORS ({len(errors)}):", file=sys.stderr)
        for e in errors[:50]:
            print(f"  FAIL: {e}", file=sys.stderr)
        if len(errors) > 50:
            print(f"  ... and {len(errors) - 50} more errors", file=sys.stderr)
        return 1

    print("\nSTATUS: PASS (0 errors)")
    return 0


def main():
    parser = argparse.ArgumentParser(description="Validate LexiClimb vocabulary chunks & manifest")
    parser.add_argument("--rebuild-manifest", action="store_true", help="Rebuild data/manifest.json if validation passes")
    parser.add_argument("--coverage-md", action="store_true", help="Print Markdown cluster coverage table")
    args = parser.parse_args()
    sys.exit(validate(rebuild_manifest=args.rebuild_manifest, show_coverage_md=args.coverage_md))


if __name__ == "__main__":
    main()
