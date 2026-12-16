# LexiClimb Changelog

Усі суттєві зміни в проєкті фіксуються тут після завершення кожної задачі з [AGENTS.md](../AGENTS.md).

## [4.2.0] — 2026-12-17 — T1 (етап 1): Lazy JSON Chunks & Medical Expansion
- База перенесена з монолітного `js/data.js` у ліниві чанки `data/<module>/*.json` + `data/manifest.json`; перший рендер < 2 с.
- Усі 2 310 старих ID (`lc_0..lc_2309`), ключі сховища, JSON-бекапи та коди `LC4:` повністю сумісні; прогрес по ще не завантажених чанках більше не відкидається.
- Додано 1 639 нових медичних термінів у 10 кластерах: anatomy, pathological_anatomy, pathophysiology, pharmacology (WHO INN), radiology, general_surgery, internal_medicine, endocrinology, ophthalmology, ent. Разом: 3 949 одиниць (медичний блок: 2 189).
- Нові поля схеми у картках і сітці: IPA, register, definition_en, lay_equivalent, synonyms; розширений пошук.
- Скрипти: `scripts/validate_vocab.py` (схема, дублікати, INN, дозування, покриття), `scripts/ingest_batch.py` (глобальна дедуплікація, послідовні ID).
- Залишилось у T1: кластери forensic_law, clinical_communication, субспеціальності, розмовні фрази та General до ~10 000.

**Перевірити вручну:** старий прогрес відображається; перемикання модулів/тем; пошук; експорт бази; імпорт JSON-бекапу; код `LC4:`.

## [4.1.0] — 2026-12-16
- Виправлено гарячі клавіші на розкладках EN / UA / RU (фізичний `e.code`).
- Адаптовано мобільний 5-вкладковий док та компактну теплову карту активності (7×2).
- Додано подвійне збереження прогресу (`localStorage` + `IndexedDB` `LexiClimbDB` + `navigator.storage.persist()`), мультипрофілі та посилання-бекап `#sync=LC4:...`.
- Додано мультидвижкову озвучку (Hybrid / Dictionary API / System TTS / Custom audio pack) і 7 пресетів характеру голосу.

## [4.0.0] — 2026-12-16
- Перероблено інтерфейс у стилі матового скла (Obsidian / Carbon / Frost), 3D/Reveal картки, Smart SRS (Leitner 0..5), тонкі налаштування, діалоги Top Layer та View Transitions.
