/* ==========================================================================
   LexiClimb Lazy Data Loader — Manifest + On-Demand Topic/Cluster JSON Chunks
   Keeps first render < 2s on mobile even as the dictionary scales to 10,000+.
   ========================================================================== */
(() => {
  "use strict";

  const MODS = ["general", "roadmap", "stylistics", "medical"];
  const LVLS = ["B1", "B2", "C1"];
  const TIERS = ["core", "extension"];
  const POS = ["verb", "noun", "adj", "adv", "phrase"];
  const POS_TO_CODE = { verb: 0, noun: 1, adj: 2, adv: 3, phrase: 4 };

  const REGISTER_LABELS = {
    clinical: "Клінічний",
    formal: "Академічний",
    neutral: "Нейтральний",
    colloquial: "Розмовний",
  };

  let manifest = null;
  let manifestPromise = null;
  const loadedChunks = new Set();
  const inFlight = new Map();
  const items = [];
  const itemById = new Map();
  const listeners = new Set();
  let itemsSorted = true;

  function parseIdx(id) {
    if (typeof id !== "string") return -1;
    const m = /^lc_(\d+)$/.exec(id);
    return m ? Number(m[1]) : -1;
  }

  function normalizeItem(raw, fallbackMod) {
    const idx = parseIdx(raw.id);
    const collArr = Array.isArray(raw.collocations)
      ? raw.collocations.filter((c) => typeof c === "string" && c.trim())
      : raw.collocations
        ? [String(raw.collocations).trim()]
        : [];
    const synArr = Array.isArray(raw.synonyms)
      ? raw.synonyms.filter((s) => typeof s === "string" && s.trim())
      : [];
    const tagsArr = Array.isArray(raw.tags)
      ? raw.tags.filter((t) => typeof t === "string" && t.trim())
      : [];

    const posStr = POS.includes(raw.pos) ? raw.pos : "noun";
    const typeStr = raw.type === "extension" ? "extension" : "core";
    const regStr = raw.register && REGISTER_LABELS[raw.register] ? raw.register : "neutral";
    const translationUk = String(raw.translation_uk || raw.meanings || "").trim();

    const termStr = String(raw.term || "").trim();
    const defStr = String(raw.definition_en || "").trim();
    const layStr = String(raw.lay_equivalent || "").trim();
    const clusStr = String(raw.cluster || "").trim();
    const collStr = collArr.join("; ");
    const searchBlob = [
      termStr,
      translationUk,
      collStr,
      defStr,
      layStr,
      clusStr,
      synArr.join(" "),
      tagsArr.join(" "),
    ]
      .join("\n")
      .toLowerCase();

    return {
      id: raw.id,
      idx: idx >= 0 ? idx : items.length,
      mod: raw.module || fallbackMod || "general",
      lvl: LVLS.includes(raw.level) ? raw.level : "B1",
      top: String(raw.topic || "").trim(),
      cluster: clusStr,
      tier: typeStr === "extension" ? 1 : 0,
      type: typeStr,
      posCode: POS_TO_CODE[posStr] ?? 1,
      pos: posStr,
      term: termStr,
      ipa: String(raw.ipa || "").trim(),
      meanings: translationUk,
      translation_uk: translationUk,
      definition_en: defStr,
      collocationsArr: collArr,
      collocations: collStr,
      synonyms: synArr,
      register: regStr,
      registerLabel: REGISTER_LABELS[regStr],
      lay_equivalent: layStr,
      tags: tagsArr,
      source: String(raw.source || "").trim(),
      example: String(raw.example || "").trim(),
      _search: searchBlob,
    };
  }

  function notify(detail) {
    listeners.forEach((fn) => {
      try {
        fn(detail);
      } catch (_) {}
    });
  }

  async function loadManifest() {
    if (manifest) return manifest;
    if (!manifestPromise) {
      manifestPromise = fetch("data/manifest.json")
        .then((res) => {
          if (!res.ok) throw new Error(`HTTP ${res.status} loading data/manifest.json`);
          return res.json();
        })
        .then((data) => {
          manifest = data;
          return manifest;
        });
    }
    return manifestPromise;
  }

  async function loadChunk(chunkMeta) {
    if (!chunkMeta || loadedChunks.has(chunkMeta.id)) return 0;
    if (inFlight.has(chunkMeta.id)) return inFlight.get(chunkMeta.id);

    const p = fetch(chunkMeta.file)
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status} loading ${chunkMeta.file}`);
        return res.json();
      })
      .then((doc) => {
        const chunkMod = doc.module || chunkMeta.module || "general";
        let added = 0;
        for (const raw of doc.items || []) {
          if (!raw || !raw.id || itemById.has(raw.id)) continue;
          const norm = normalizeItem(raw, chunkMod);
          items.push(norm);
          itemById.set(norm.id, norm);
          added++;
        }
        if (added > 0) itemsSorted = false;
        loadedChunks.add(chunkMeta.id);
        inFlight.delete(chunkMeta.id);
        notify({ type: "chunk", chunkId: chunkMeta.id, added, loadedCount: items.length });
        return added;
      })
      .catch((err) => {
        inFlight.delete(chunkMeta.id);
        console.warn("LexiClimb chunk load error:", chunkMeta.file, err);
        return 0;
      });

    inFlight.set(chunkMeta.id, p);
    return p;
  }

  function getChunksForScope(mod = "all", topic = "all") {
    if (!manifest || !Array.isArray(manifest.chunks)) return [];
    let list = manifest.chunks;
    if (mod && mod !== "all") {
      list = list.filter((c) => c.module === mod);
    }
    if (topic && topic !== "all") {
      list = list.filter((c) => Array.isArray(c.topics) && c.topics.includes(topic));
    }
    return list;
  }

  async function loadChunksPool(chunks, concurrency = 4) {
    const pending = chunks.filter((c) => c && !loadedChunks.has(c.id));
    if (!pending.length) return 0;
    let totalAdded = 0;
    let cursor = 0;

    async function worker() {
      while (cursor < pending.length) {
        const next = pending[cursor++];
        totalAdded += await loadChunk(next);
      }
    }

    const workers = Array.from({ length: Math.min(concurrency, pending.length) }, () => worker());
    await Promise.all(workers);
    return totalAdded;
  }

  async function ensureScopeInitial(mod = "all", topic = "all") {
    await loadManifest();
    const scope = getChunksForScope(mod, topic);
    const unloaded = scope.filter((c) => !loadedChunks.has(c.id));
    if (!unloaded.length) return { immediate: 0, remaining: [] };

    // Load only the first chunk synchronously for sub-second first paint
    const first = unloaded[0];
    const immediate = await loadChunk(first);
    return { immediate, remaining: unloaded.slice(1) };
  }

  async function ensureScopeAll(mod = "all", topic = "all", concurrency = 5) {
    await loadManifest();
    const scope = getChunksForScope(mod, topic);
    return loadChunksPool(scope, concurrency);
  }

  async function ensureAllLoaded(concurrency = 6) {
    await loadManifest();
    return loadChunksPool(manifest.chunks || [], concurrency);
  }

  function scheduleIdleBackgroundLoad(chunks, concurrency = 2) {
    const pending = (chunks || []).filter((c) => c && !loadedChunks.has(c.id));
    if (!pending.length) return;
    const run = () => {
      loadChunksPool(pending, concurrency);
    };
    if (typeof window.requestIdleCallback === "function") {
      window.requestIdleCallback(run, { timeout: 1200 });
    } else {
      setTimeout(run, 180);
    }
  }

  function getLoadedItems() {
    if (!itemsSorted) {
      items.sort((a, b) => a.idx - b.idx);
      itemsSorted = true;
    }
    return items;
  }

  function getItemById(id) {
    return itemById.get(id);
  }

  function isValidItemId(id) {
    return typeof id === "string" && /^lc_\d+$/.test(id);
  }

  function getTotalCount() {
    return manifest ? manifest.totalItems : items.length;
  }

  function getModuleCounts() {
    const out = { all: getTotalCount(), general: 0, roadmap: 0, stylistics: 0, medical: 0 };
    if (manifest && manifest.modules) {
      for (const m of MODS) {
        out[m] = manifest.modules[m]?.count || 0;
      }
    } else {
      for (const it of items) {
        if (out[it.mod] !== undefined) out[it.mod]++;
      }
    }
    return out;
  }

  function isFullyLoaded() {
    return Boolean(manifest && loadedChunks.size >= (manifest.chunks?.length || 0));
  }

  function subscribe(fn) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  }

  window.LexiDataLoader = {
    MODS,
    LVLS,
    TIERS,
    POS,
    REGISTER_LABELS,
    loadManifest,
    getManifest: () => manifest,
    loadChunk,
    getChunksForScope,
    ensureScopeInitial,
    ensureScopeAll,
    ensureAllLoaded,
    scheduleIdleBackgroundLoad,
    getLoadedItems,
    getItemById,
    isValidItemId,
    getTotalCount,
    getModuleCounts,
    isFullyLoaded,
    getLoadedCount: () => items.length,
    subscribe,
  };
})();
