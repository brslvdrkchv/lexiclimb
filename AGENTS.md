# LexiClimb — agent instructions

## 1. Project
LexiClimb is a static, client-side English vocabulary trainer (B1 → C1 + medical English),
hosted on GitHub Pages: https://brslvdrkchv.github.io/lexiclimb/
UI language: Ukrainian. Learner: a Ukrainian-speaking medical student.

Existing features (do NOT rebuild, extend them):
- Modes: Cards (SRS), Grid/clusters, Synonym Contrast, Cloze, Progress/Base
- Topics: General B1–C1, B1 Roadmap, Stylistics & Idioms, Medical & Clinical (4197 items; 12 medical clusters)
- Voices: Standard, Female warm/clear, Male warm/deep, Clinical, Random mix; UK/US/AU accents;
  engines: studio MP3 → system TTS hybrid, custom audio pack
- Progress: LocalStorage + IndexedDB, profiles, JSON backup, sync code
- Themes: Obsidian / Carbon / Frost; fine-grained settings panel

## 2. Hard constraints (never violate)
1. Static site only: no backend, no build step required to deploy, works on GitHub Pages.
2. Backward compatibility of saved progress: keep existing item IDs and storage keys stable.
   Any schema change needs a migration; old backups (JSON) must still import.
3. Work from the existing code first: before changing anything, audit the current data schema,
   file layout and storage keys, and write the findings into the plan.
4. Keep all hotkeys working on EN/UA/RU layouts.
5. Performance: first render < 2 s on a mid-range phone; load large data lazily (split by topic).
6. Small, reviewable commits: one task = one branch/commit series. Do not touch unrelated code.

## 3. Content policy (vocabulary base)
Target profile: **narrow medical terminology + plain conversational English**, not generic textbook words.

| Block | Target size | Notes |
|---|---|---|
| Medical & Clinical | 1000–1500 items | by specialty clusters (see below) |
| Conversational phrases / idioms / set expressions | as needed | doctor–patient talk, small talk, speech-building frames |
| General B1–C1 | remainder up to ~10 000 total | high-frequency, useful for speaking and reading papers |

Assumption: "1000–1500" refers to items in the medical block. Total goal is ~10 000 items.

Medical clusters (match the learner's coursework): anatomy, pathological anatomy, pathophysiology,
pharmacology, radiology/imaging, general surgery, internal medicine (propedeutics), endocrinology,
ophthalmology, otolaryngology (ENT), forensic medicine/medical law, clinical communication.

Per-item fields (extend the existing schema, do not break it):
`id, term, pos, level, topic, cluster, type (core|extension), ipa, translation_uk, definition_en,
example, collocations[], synonyms[], register (clinical|formal|neutral|colloquial),
lay_equivalent (e.g. myocardial infarction ↔ heart attack), tags[], source`

Quality rules:
- Drugs: use INN (international nonproprietary names), never brand names.
- Anatomy/pathology terms: standard English medical usage (cross-check against MeSH / ICD-10 / WHO INN).
- No invented terms. If unsure, omit the item and list it in `data/REVIEW.md` for human review.
- No duplicates (check by lemma + sense). Report dedupe results.
- Every example sentence must be natural and clinically plausible; no medical advice, no dosages.
- Add data in batches of 100–200, run a validation script after each batch (schema, duplicates,
  empty fields, ID collisions), and commit.
- If the base is embedded in HTML, move it to `data/*.json` chunks (per topic) with lazy loading.

## 4. Tasks (do one at a time, plan first)
For each task: produce an Implementation Plan artifact, wait for approval, implement,
then verify (screenshots in the browser agent for UI tasks) and summarize.

### T1. Expand the dictionary
Grow the base toward ~10 000 items following section 3. Start with the Medical block, then phrases,
then General. Provide the validation script and a coverage table by topic/level.
Done when: all items pass validation, old progress still loads, filters/counters show the new totals.

### T2. Idioms, set phrases and speech-building constructions
Add a "Speech frames" layer: sentence starters and constructions the learner can reuse
(e.g. "The patient presents with…", "I'd say that…", "As far as I can tell…"),
each with slots, 2–3 examples (clinical + everyday) and a register tag.
Add a practice mode: fill the slot / build a sentence from a frame.
Done when: ≥ 300 frames/idioms, searchable and filterable, with a working practice mode.

### T3. Voices and sound
Audit the current audio pipeline and propose options that work on static hosting
(pre-generated MP3/OGG packs for medical terms; system TTS fallback for the rest;
more voice characters; per-term voice override; preloading/caching; offline behaviour).
Pay attention to repository/site size limits and propose a size budget before generating anything.
Done when: at least one new high-quality voice path works end-to-end, with fallback and no regression.

### T4. Mobile-first layout
Test at 360×800, 390×844, 412×915 and tablet portrait. Requirements: no horizontal scroll,
touch targets ≥ 44 px, safe-area insets, thumb-reachable primary actions (bottom bar),
usable filters/settings as bottom sheets, swipe gestures preserved, readable font scaling,
smooth animations with reduced-motion support.
Done when: screenshots at all sizes are attached to the walkthrough and no layout bugs remain.

### T5. Fun layer (optional, toggleable in settings)
Playful features that fit the "climb" theme: XP/altitude progression, achievements,
mini-games (speed match, hangman for terms, "symptoms → term"), small Easter eggs.
Must be lightweight and can be turned off. Do not clutter the study flow.

### T6. Synonym and register drills
Extend "Synonym Contrast": synonym/antonym sets, nuance explanations, register switching
(clinical ↔ lay ↔ colloquial), "which word fits this context", and spaced repetition for confusing pairs.
Done when: drills use the new `synonyms`, `register` and `lay_equivalent` fields and feed SRS.

## 5. Working style
- Plan first, code second. Ask before large refactors.
- Prefer small diffs; explain trade-offs briefly.
- After each task: update `docs/CHANGELOG.md` and list what to test manually.
