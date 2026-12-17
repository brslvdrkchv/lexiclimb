# LexiClimb Changelog

Усі суттєві зміни в проєкті фіксуються тут після завершення кожної задачі з [AGENTS.md](../AGENTS.md).

## [4.2.1] — 2026-12-17 — T1-A complete: Forensic Law & Clinical Communication
- Закрито два кластери, які Antigravity залишив після етапу 1: **forensic_law** (+119) і **clinical_communication** (+129).
- Медичний блок тепер покриває всі 12 профільних кластерів з AGENTS.md. Разом: **4 197** одиниць (медичний: **2 437**).
- Валідатор: 0 помилок; legacy ID `lc_0..lc_2309` цілі; 5 лем уже були в інших чанках і не дублювались.

**Перевірити вручну:** фільтр Medical → теми Med-Cluster 11/12; картка з IPA/register; пошук `livor mortis`, `SPIKES protocol`.

## [4.2.0] — 2026-12-17 — T1 (етап 1): Lazy JSON Chunks & Medical Expansion
- База перенесена з монолітного `js/data.js` у ліниві чанки `data/<module>/*.json` + `data/manifest.json`; перший рендер < 2 с.
- Усі 2 310 старих ID (`lc_0..lc_2309`), ключі сховища, JSON-бекапи та коди `LC4:` повністю сумісні; прогрес по ще не завантажених чанках більше не відкидається.
- Додано 1 639 нових медичних термінів у 10 кластерах: anatomy, pathological_anatomy, pathophysiology, pharmacology (WHO INN), radiology, general_surgery, internal_medicine, endocrinology, ophthalmology, ent.
- Нові поля схеми у картках і сітці: IPA, register, definition_en, lay_equivalent, synonyms; розширений пошук.
- Скрипти: `scripts/validate_vocab.py` (схема, дублікати, INN, дозування, покриття), `scripts/ingest_batch.py` (глобальна дедуплікація, послідовні ID).
- Далі в T1 (не блокер T1-A): розмовні фрази (T1-B) і General до ~10 000 (T1-C); задачі T2–T6 за дорожньою картою.

**Перевірити вручну:** старий прогрес відображається; перемикання модулів/тем; пошук; експорт бази; імпорт JSON-бекапу; код `LC4:`.

## [4.1.0] — 2026-12-16
- Виправлено гарячі клавіші на розкладках EN / UA / RU (фізичний `e.code`).
- Адаптовано мобільний 5-вкладковий док та компактну теплову карту активності (7×2).
- Додано подвійне збереження прогресу (`localStorage` + `IndexedDB` `LexiClimbDB` + `navigator.storage.persist()`), мультипрофілі та посилання-бекап `#sync=LC4:...`.
- Додано мультидвижкову озвучку (Hybrid / Dictionary API / System TTS / Custom audio pack) і 7 пресетів характеру голосу.

## [4.0.0] — 2026-12-16
- Перероблено інтерфейс у стилі матового скла (Obsidian / Carbon / Frost), 3D/Reveal картки, Smart SRS (Leitner 0..5), тонкі налаштування, діалоги Top Layer та View Transitions.
