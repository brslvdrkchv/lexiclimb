#!/usr/bin/env python3
"""
Local GPU Voice Cloning Pack Generator for LexiClimb (T3).
Uses Coqui XTTS-v2 on CUDA (RTX 3050) with multi-reference speaker conditioning
from /tmp/leha_refs/*.wav to synthesize crisp 32 kbps mono 24 kHz MP3 clips
under audio/leha/<id>.mp3 plus audio/leha/manifest.json (for 0-404 instant lookup).

Privacy guarantee: Raw personal voice references stay in /tmp/leha_refs/ and are
NEVER copied into the git repository.

Usage:
  /home/hammer/.cache/lexiclimb-xtts-venv/bin/python scripts/generate_leha_pack.py --pilot
  /home/hammer/.cache/lexiclimb-xtts-venv/bin/python scripts/generate_leha_pack.py --module medical
"""

import argparse
import glob
import json
import os
import re
import subprocess
import sys
import tempfile
import time
from pathlib import Path

os.environ["COQUI_TOS_AGREED"] = "1"

ROOT = Path(__file__).resolve().parent.parent
AUDIO_DIR = ROOT / "audio" / "leha"
MANIFEST_OUT = AUDIO_DIR / "manifest.json"
REFS_DIR = Path("/tmp/leha_refs")
LATENTS_CACHE = REFS_DIR / "leha_xtts_latents.pt"

PILOT_TERMS = [
    "myocardial infarction",
    "differential diagnosis",
    "stethoscope",
    "pathophysiology",
    "cholecystectomy",
    "paracetamol",
    "amoxicillin",
    "endocrinology",
    "pneumothorax",
    "informed consent",
    "ophthalmoscopy",
    "epistaxis",
    "anaphylaxis",
    "auscultation",
    "memorize",
]


def clean_text_for_tts(term: str) -> str:
    s = re.sub(r"\(.*?\)", "", term).split("/")[0].strip()
    s = re.sub(r"\s+", " ", s)
    return s


def load_vocab_items(module_filter: str | None):
    manifest = json.loads((ROOT / "data" / "manifest.json").read_text(encoding="utf-8"))
    items = []
    for ch in manifest["chunks"]:
        if module_filter and ch["module"] != module_filter:
            continue
        doc = json.loads((ROOT / ch["file"]).read_text(encoding="utf-8"))
        items.extend(doc["items"])
    return items


def encode_mp3(wav_path: Path, mp3_path: Path, max_dur: float = 4.5):
    mp3_path.parent.mkdir(parents=True, exist_ok=True)
    subprocess.run(
        [
            "ffmpeg", "-y", "-hide_banner", "-loglevel", "error",
            "-i", str(wav_path),
            "-af", (
                "silenceremove=start_periods=1:start_silence=0.03:start_threshold=-44dB:"
                "stop_periods=1:stop_duration=0.48:stop_threshold=-42dB,"
                "apad=pad_dur=0.06"
            ),
            "-t", f"{max_dur:.2f}",
            "-ar", "24000", "-ac", "1", "-c:a", "libmp3lame", "-b:a", "32k",
            str(mp3_path),
        ],
        check=True,
    )


def rebuild_audio_manifest():
    AUDIO_DIR.mkdir(parents=True, exist_ok=True)
    ids = []
    total_bytes = 0
    for p in sorted(AUDIO_DIR.glob("lc_*.mp3")):
        m = re.fullmatch(r"lc_(\d+)\.mp3", p.name)
        if m:
            ids.append(int(m.group(1)))
            total_bytes += p.stat().st_size
    ids.sort()
    payload = {
        "voiceId": "leha",
        "label": "Leha (XTTS-v2 Cloned Voice)",
        "format": "mp3",
        "bitrate": "32k",
        "sampleRate": 24000,
        "count": len(ids),
        "totalBytes": total_bytes,
        "ids": ids,
    }
    MANIFEST_OUT.write_text(json.dumps(payload, separators=(",", ":")) + "\n", encoding="utf-8")
    print(f"[AUDIO MANIFEST] {len(ids)} clips, {total_bytes / (1024 * 1024):.2f} MB -> {MANIFEST_OUT.relative_to(ROOT)}")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--pilot", action="store_true", help="Generate 15-word pilot pack first")
    ap.add_argument("--module", default="medical", choices=["medical", "all", "general", "roadmap", "stylistics"])
    ap.add_argument("--limit", type=int, default=0, help="Optional max items to synthesize in this run")
    ap.add_argument("--overwrite", action="store_true")
    args = ap.parse_args()

    import soundfile as sf
    import torch
    from TTS.api import TTS

    clean_refs = sorted(glob.glob(str(REFS_DIR / "clean_*.wav")))
    ref_wavs = clean_refs if clean_refs else sorted(glob.glob(str(REFS_DIR / "ref_*.wav")))
    if not ref_wavs:
        print(f"ERROR: No reference WAVs in {REFS_DIR}", file=sys.stderr)
        sys.exit(1)

    device = "cuda" if torch.cuda.is_available() else "cpu"
    print(f"[XTTS-v2] Loading model on {device} ({torch.cuda.get_device_name(0) if device == 'cuda' else 'CPU'})...")
    t0 = time.time()
    tts = TTS("tts_models/multilingual/multi-dataset/xtts_v2").to(device)
    model = tts.synthesizer.tts_model
    print(f"[XTTS-v2] Loaded in {time.time() - t0:.1f}s")

    if LATENTS_CACHE.exists():
        cached = torch.load(LATENTS_CACHE, map_location=device, weights_only=True)
        gpt_cond_latent = cached["gpt_cond_latent"]
        speaker_embedding = cached["speaker_embedding"]
        print(f"[XTTS-v2] Loaded cached speaker latents from {LATENTS_CACHE}")
    else:
        print(f"[XTTS-v2] Computing multi-ref speaker latents from {len(ref_wavs)} clips...")
        gpt_cond_latent, speaker_embedding = model.get_conditioning_latents(
            audio_path=ref_wavs,
            gpt_cond_len=12,
            gpt_cond_chunk_len=6,
        )
        torch.save({"gpt_cond_latent": gpt_cond_latent, "speaker_embedding": speaker_embedding}, LATENTS_CACHE)
        print(f"[XTTS-v2] Saved speaker latents to {LATENTS_CACHE}")

    if args.pilot:
        all_items = load_vocab_items(None)
        by_term = {it["term"].lower(): it for it in all_items}
        targets = []
        for pt in PILOT_TERMS:
            if pt.lower() in by_term:
                targets.append(by_term[pt.lower()])
        print(f"[PILOT] Synthesizing {len(targets)} matched vocabulary terms...")
    else:
        mod_arg = None if args.module == "all" else args.module
        targets = load_vocab_items(mod_arg)

    AUDIO_DIR.mkdir(parents=True, exist_ok=True)
    todo = []
    for it in targets:
        mp3_out = AUDIO_DIR / f"{it['id']}.mp3"
        if mp3_out.exists() and not args.overwrite:
            continue
        todo.append((it, mp3_out))

    if args.limit > 0:
        todo = todo[: args.limit]

    print(f"[QUEUE] {len(todo)} clips to synthesize (skipping {len(targets) - len(todo)} existing)")
    t_start = time.time()

    with tempfile.TemporaryDirectory() as tmpd:
        tmp_wav = Path(tmpd) / "out.wav"
        for i, (it, mp3_out) in enumerate(todo, 1):
            spoken = clean_text_for_tts(it["term"])
            if not spoken:
                continue
            prompt_text = spoken if spoken.endswith((".", "!", "?")) else f"{spoken}."
            max_dur = max(2.2, min(6.0, 0.13 * len(spoken) + 1.15))
            with torch.inference_mode():
                out = model.inference(
                    text=prompt_text,
                    language="en",
                    gpt_cond_latent=gpt_cond_latent,
                    speaker_embedding=speaker_embedding,
                    temperature=0.15,
                    length_penalty=1.0,
                    repetition_penalty=10.0,
                    top_k=15,
                    top_p=0.55,
                )
            wav = out["wav"]
            sf.write(str(tmp_wav), wav, 24000)
            encode_mp3(tmp_wav, mp3_out, max_dur=max_dur)

            if i % 50 == 0 or i == len(todo) or args.pilot:
                elapsed = time.time() - t_start
                rate = i / max(elapsed, 0.01)
                eta = (len(todo) - i) / max(rate, 0.01)
                kb = mp3_out.stat().st_size / 1024
                print(f"  [{i}/{len(todo)}] {it['id']} '{spoken}' -> {kb:.1f} KB ({rate:.2f} clips/s, ETA {eta:.0f}s)", flush=True)

    rebuild_audio_manifest()


if __name__ == "__main__":
    main()
