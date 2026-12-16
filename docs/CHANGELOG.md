# LexiClimb Changelog

Усі суттєві зміни в проєкті фіксуються тут після завершення кожної задачі з [AGENTS.md](../AGENTS.md).

## [Unreleased] — T1: Lazy JSON Chunks & Dictionary Expansion
- Додано специфікацію [AGENTS.md](../AGENTS.md) у корінь репозиторію, журнал перегляду термінів `data/REVIEW.md` та скрипт валідації `scripts/validate_vocab.py`.
- Заплановано міграцію 2 310 базових термінів (`lc_0..lc_2309`) із монолітного `js/data.js` у ліниві `data/*.json` чанки + `data/manifest.json` та пакетне розширення медичної, околомедичної та розмовної лексики.

## [4.1.0] — 2026-12-16
- Виправлено гарячі клавіші на розкладках EN / UA / RU (фізичний `e.code`).
- Адаптовано мобільний 5-вкладковий док та компактну теплову карту активності (7×2).
- Додано подвійне збереження прогресу (`localStorage` + `IndexedDB` `LexiClimbDB` + `navigator.storage.persist()`), мультипрофілі та посилання-бекап `#sync=LC4:...`.
- Додано мультидвижкову озвучку (Hybrid / Dictionary API / System TTS / Custom audio pack) і 7 пресетів характеру голосу.

## [4.0.0] — 2026-12-16
- Перероблено інтерфейс у стилі матового скла (Obsidian / Carbon / Frost), 3D/Reveal картки, Smart SRS (Leitner 0..5), тонкі налаштування, діалоги Top Layer та View Transitions.
