/* ==========================================================================
   LexiClimb OS — Core Engine, Smart SRS, Persistence, Speech & Motion
   ========================================================================== */
(() => {
  "use strict";

  const { MODS, LVLS, TIERS, POS, T, D } = window.LEXI_DATA;
  const STORAGE_KEY = "lexiclimb_v4_state";
  const LEGACY_KEY = "lexiclimb_2310_complete_progress";
  const DAY_MS = 86400000;
  const SRS_INTERVAL_DAYS = [0, 1, 3, 7, 16, 35];

  const DEFAULT_SETTINGS = {
    theme: "obsidian",
    blur: 20,
    alpha: 56,
    motion: "full",
    flipMode: "3d",
    fontScale: 100,
    ambient: true,
    sheen: true,
    deckOrder: "srs",
    dailyGoal: 20,
    quizSync: true,
    autoNext: 0,
    hideHint: false,
    showDetails: true,
    lenientCloze: true,
    accent: "en-GB",
    voice: "auto",
    rate: 95,
    autoSpeak: false,
    uiSfx: false,
  };

  // Build normalized items array (2310 terms)
  const ITEMS = D.map((r, i) => ({
    id: "lc_" + i,
    idx: i,
    mod: MODS[r[0]] || "general",
    lvl: LVLS[r[1]] || "B1",
    top: T[r[2]] || "",
    tier: r[3],
    posCode: r[4],
    pos: POS[r[4]] || "noun",
    term: r[5],
    meanings: r[6],
    collocations: r[7],
    example: r[8],
  }));
  const ITEM_BY_ID = new Map(ITEMS.map((x) => [x.id, x]));

  // Application State
  let state = loadState();
  let gridLimit = 60;
  let qzDeck = [];
  let qzIndex = 0;
  let qzFlipped = false;
  let scScore = 0;
  let scStreak = 0;
  let scCurrent = null;
  let scAnswered = false;
  let scAutoTimer = null;
  let clScore = 0;
  let clCurrent = null;
  let clChecked = false;
  let clHintLen = 0;
  let audioCtx = null;
  let voicesCache = [];

  // =========================================================================
  // Helpers: Dates, Escaping, Toasts, Web Audio Micro-SFX
  // =========================================================================
  function todayKey(offsetDays = 0) {
    const d = new Date(Date.now() + offsetDays * DAY_MS);
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    return `${y}-${m}-${day}`;
  }

  function escHtml(str) {
    return String(str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function showToast(msg, duration = 2600) {
    const stack = document.getElementById("toast-stack");
    const el = document.createElement("div");
    el.className = "toast";
    el.textContent = msg;
    stack.appendChild(el);
    setTimeout(() => {
      el.style.transition = "opacity 0.22s ease, transform 0.22s ease";
      el.style.opacity = "0";
      el.style.transform = "translateY(8px)";
      setTimeout(() => el.remove(), 240);
    }, duration);
  }

  function playSfx(type) {
    if (!state.settings.uiSfx) return;
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      if (!audioCtx) audioCtx = new AC();
      if (audioCtx.state === "suspended") audioCtx.resume();
      const now = audioCtx.currentTime;
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      osc.connect(gain);
      gain.connect(audioCtx.destination);
      if (type === "flip") {
        osc.type = "sine";
        osc.frequency.setValueAtTime(520, now);
        osc.frequency.exponentialRampToValueAtTime(680, now + 0.045);
        gain.gain.setValueAtTime(0.035, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.055);
        osc.start(now);
        osc.stop(now + 0.06);
      } else if (type === "ok") {
        osc.type = "triangle";
        osc.frequency.setValueAtTime(587.3, now);
        osc.frequency.setValueAtTime(880, now + 0.065);
        gain.gain.setValueAtTime(0.045, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.16);
        osc.start(now);
        osc.stop(now + 0.17);
      } else if (type === "err") {
        osc.type = "sine";
        osc.frequency.setValueAtTime(240, now);
        osc.frequency.exponentialRampToValueAtTime(170, now + 0.12);
        gain.gain.setValueAtTime(0.045, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.13);
        osc.start(now);
        osc.stop(now + 0.14);
      }
    } catch (_) {}
  }

  // =========================================================================
  // Persistence, Legacy Auto-Migration & Sync Code
  // =========================================================================
  function createEmptyState() {
    return {
      version: 4,
      progress: {},
      settings: { ...DEFAULT_SETTINGS },
      daily: {},
      stats: {
        scBestStreak: 0,
        scTotalRight: 0,
        scTotalAsked: 0,
        clTotalRight: 0,
        clTotalAsked: 0,
      },
      ui: {
        module: "all",
        tab: "quizlet",
        filtersOpen: window.innerWidth >= 640,
        unmastered: false,
        gridSort: "default",
        filters: { level: "all", topic: "all", tier: "all", pos: "all", status: "all", search: "" },
      },
    };
  }

  function loadState() {
    const base = createEmptyState();
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === "object") {
          base.progress = parsed.progress || {};
          base.settings = { ...DEFAULT_SETTINGS, ...(parsed.settings || {}) };
          base.daily = parsed.daily || {};
          base.stats = { ...base.stats, ...(parsed.stats || {}) };
          if (parsed.ui) {
            base.ui = {
              ...base.ui,
              ...parsed.ui,
              filters: { ...base.ui.filters, ...(parsed.ui.filters || {}) },
            };
          }
        }
      }
      // Seamless migration from legacy LexiClimb v3 progress key
      const legacyRaw = localStorage.getItem(LEGACY_KEY);
      if (legacyRaw) {
        const legacy = JSON.parse(legacyRaw);
        let migrated = 0;
        for (const [id, st] of Object.entries(legacy || {})) {
          if (!ITEM_BY_ID.has(id)) continue;
          if (!base.progress[id] && (st === "mastered" || st === "learning")) {
            base.progress[id] = {
              s: st,
              box: st === "mastered" ? 3 : 1,
              due: st === "mastered" ? Date.now() + 7 * DAY_MS : Date.now(),
              reps: 1,
              lapses: st === "learning" ? 1 : 0,
              star: false,
              updated: Date.now(),
            };
            migrated++;
          }
        }
        if (migrated > 0) {
          localStorage.setItem(STORAGE_KEY, JSON.stringify(base));
        }
      }
    } catch (e) {
      console.warn("LexiClimb storage read warning:", e);
    }
    return base;
  }

  let saveTimer = null;
  function saveState(immediate = false) {
    const commit = () => {
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
        // Mirror basic status map to legacy key for backward compatibility
        const legacyMap = {};
        for (const [id, rec] of Object.entries(state.progress)) {
          if (rec && (rec.s === "mastered" || rec.s === "learning")) {
            legacyMap[id] = rec.s;
          }
        }
        localStorage.setItem(LEGACY_KEY, JSON.stringify(legacyMap));
      } catch (e) {
        showToast("⚠️ Не вдалося зберегти в localStorage (перевір режим інкогніто)");
      }
    };
    if (immediate) {
      clearTimeout(saveTimer);
      commit();
    } else {
      clearTimeout(saveTimer);
      saveTimer = setTimeout(commit, 120);
    }
    updateTelemetry();
  }

  function getRec(id) {
    return state.progress[id] || { s: "new", box: 0, due: 0, reps: 0, lapses: 0, star: false, updated: 0 };
  }

  function recordDailyActivity() {
    const k = todayKey();
    state.daily[k] = (state.daily[k] || 0) + 1;
    // Prune entries older than 90 days to keep storage super lean
    const keys = Object.keys(state.daily).sort();
    if (keys.length > 90) {
      keys.slice(0, keys.length - 90).forEach((old) => delete state.daily[old]);
    }
  }

  function computeStreak() {
    let streak = 0;
    const today = todayKey(0);
    const yest = todayKey(-1);
    let offset = (state.daily[today] || 0) > 0 ? 0 : (state.daily[yest] || 0) > 0 ? -1 : null;
    if (offset === null) return 0;
    while ((state.daily[todayKey(offset)] || 0) > 0) {
      streak++;
      offset--;
    }
    return streak;
  }

  function rateWord(id, status, bumpDaily = true) {
    const cur = getRec(id);
    const now = Date.now();
    let nextBox = cur.box || 0;
    let lapses = cur.lapses || 0;
    if (status === "mastered") {
      nextBox = Math.min(5, Math.max(1, nextBox + 1));
    } else if (status === "learning") {
      nextBox = 0;
      lapses += 1;
    } else {
      nextBox = 0;
    }
    const intervalDays = status === "mastered" ? SRS_INTERVAL_DAYS[nextBox] : 0;
    state.progress[id] = {
      s: status,
      box: nextBox,
      due: status === "new" ? 0 : now + intervalDays * DAY_MS,
      reps: (cur.reps || 0) + 1,
      lapses,
      star: !!cur.star,
      updated: now,
    };
    if (bumpDaily) recordDailyActivity();
    saveState();
  }

  function toggleStar(id) {
    const cur = getRec(id);
    state.progress[id] = { ...cur, star: !cur.star, updated: Date.now() };
    saveState();
    return state.progress[id].star;
  }

  function isDue(rec) {
    if (rec.s === "learning") return true;
    if (rec.s === "mastered" && rec.due && rec.due <= Date.now()) return true;
    return false;
  }

  // Compact Sync Code (UTF-8 safe Base64)
  function encodeSyncCode() {
    const compactProg = [];
    for (const [id, rec] of Object.entries(state.progress)) {
      if (!rec) continue;
      const idx = Number(id.slice(3));
      const sCode = rec.s === "mastered" ? 2 : rec.s === "learning" ? 1 : 0;
      if (sCode === 0 && !rec.star) continue;
      const dueDays = rec.due ? Math.round((rec.due - 1700000000000) / DAY_MS) : 0;
      compactProg.push([idx, sCode, rec.box || 0, dueDays, rec.star ? 1 : 0]);
    }
    const payload = {
      v: 4,
      p: compactProg,
      d: state.daily,
      st: state.stats,
      cfg: state.settings,
    };
    const json = JSON.stringify(payload);
    const bytes = new TextEncoder().encode(json);
    let bin = "";
    bytes.forEach((b) => (bin += String.fromCharCode(b)));
    return "LC4:" + btoa(bin);
  }

  function applySyncCode(code) {
    const trimmed = code.trim();
    if (!trimmed.startsWith("LC4:")) throw new Error("Невірний формат коду (має починатися з LC4:)");
    const bin = atob(trimmed.slice(4));
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const payload = JSON.parse(new TextDecoder().decode(bytes));
    if (!payload || payload.v !== 4 || !Array.isArray(payload.p)) throw new Error("Пошкоджений код синхронізації");

    const now = Date.now();
    const newProg = {};
    for (const row of payload.p) {
      const [idx, sCode, box, dueDays, star] = row;
      const id = "lc_" + idx;
      if (!ITEM_BY_ID.has(id)) continue;
      newProg[id] = {
        s: sCode === 2 ? "mastered" : sCode === 1 ? "learning" : "new",
        box: Number(box) || 0,
        due: dueDays ? 1700000000000 + dueDays * DAY_MS : 0,
        reps: 1,
        lapses: sCode === 1 ? 1 : 0,
        star: !!star,
        updated: now,
      };
    }
    state.progress = newProg;
    if (payload.d) state.daily = payload.d;
    if (payload.st) state.stats = { ...state.stats, ...payload.st };
    if (payload.cfg) state.settings = { ...DEFAULT_SETTINGS, ...payload.cfg };
    applySettingsToDOM();
    syncSettingsControls();
    saveState(true);
    refreshAllViews();
  }

  // =========================================================================
  // Modern Web Guidance: Top-Layer Dialog Exit Fallback & Light Dismiss
  // =========================================================================
  let supportsDisplayTransition;
  function canTransitionDisplay() {
    if (supportsDisplayTransition !== undefined) return supportsDisplayTransition;
    if (!window.CSS?.supports?.("transition-behavior", "allow-discrete") || !document.body) {
      return false;
    }
    const probe = document.createElement("div");
    probe.style.cssText = "transition: display 1s allow-discrete !important; display: block;";
    document.body.appendChild(probe);
    getComputedStyle(probe).display;
    probe.style.display = "none";
    supportsDisplayTransition = getComputedStyle(probe).display === "block";
    probe.remove();
    return supportsDisplayTransition;
  }

  function supportsTopLayerExit() {
    return Boolean(window.CSS?.supports?.("overlay", "auto") && canTransitionDisplay());
  }

  async function closeTopLayer(dialog) {
    if (!dialog || !dialog.open) return;
    if (!supportsTopLayerExit()) {
      dialog.setAttribute("data-closing", "");
      const anims = dialog.getAnimations({ subtree: true });
      if (anims.length > 0) {
        await Promise.race([
          Promise.allSettled(anims.map((a) => a.finished)),
          new Promise((r) => setTimeout(r, 400)),
        ]);
      }
      if (!dialog.hasAttribute("data-closing")) return;
      dialog.removeAttribute("data-closing");
    }
    dialog.close();
  }

  function initDialogs() {
    const dialogs = document.querySelectorAll("dialog.glass-dialog");
    const hasClosedBy = "closedBy" in HTMLDialogElement.prototype;

    const isOutside = (e, dlg) => {
      const r = dlg.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };

    dialogs.forEach((dlg) => {
      dlg.addEventListener("cancel", (e) => {
        e.preventDefault();
        closeTopLayer(dlg);
      });
      dlg.addEventListener("close", () => {
        dlg.returnValue = "";
      });
      if (!hasClosedBy && dlg.getAttribute("closedby") === "any") {
        let pressedOutside = false;
        dlg.addEventListener("pointerdown", (e) => {
          pressedOutside = isOutside(e, dlg);
        });
        dlg.addEventListener("pointerup", (e) => {
          if (pressedOutside && isOutside(e, dlg)) closeTopLayer(dlg);
        });
      }
    });

    document.querySelectorAll("[data-close-dialog]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const dlg = document.getElementById(btn.dataset.closeDialog);
        if (dlg) closeTopLayer(dlg);
      });
    });
  }

  // View Transitions helper
  const reducedMotionQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
  function withViewTransition(fn) {
    if (
      typeof document.startViewTransition === "function" &&
      !reducedMotionQuery.matches &&
      state.settings.motion !== "none"
    ) {
      document.startViewTransition(fn);
    } else {
      fn();
    }
  }

  // =========================================================================
  // Speech Synthesis Engine
  // =========================================================================
  function populateVoices() {
    if (!("speechSynthesis" in window)) return;
    const all = window.speechSynthesis.getVoices();
    if (!all.length) return;
    voicesCache = all.filter((v) => v.lang && v.lang.toLowerCase().startsWith("en"));
    const sel = document.getElementById("set-voice");
    if (!sel) return;
    const cur = state.settings.voice;
    sel.innerHTML =
      '<option value="auto">Автопідбір за акцентом</option>' +
      voicesCache
        .map((v) => `<option value="${escHtml(v.name)}">${escHtml(v.name)} (${escHtml(v.lang)})</option>`)
        .join("");
    if (cur === "auto" || voicesCache.some((v) => v.name === cur)) sel.value = cur;
  }

  function speakTerm(text) {
    if (!("speechSynthesis" in window) || !text) return;
    window.speechSynthesis.cancel();
    const clean = text.replace(/\(.*?\)/g, "").split("/")[0].trim();
    const u = new SpeechSynthesisUtterance(clean);
    u.lang = state.settings.accent || "en-GB";
    u.rate = (state.settings.rate || 95) / 100;
    if (state.settings.voice && state.settings.voice !== "auto") {
      const match = voicesCache.find((v) => v.name === state.settings.voice);
      if (match) u.voice = match;
    } else {
      const langPref = voicesCache.find((v) => v.lang.toLowerCase() === u.lang.toLowerCase());
      if (langPref) u.voice = langPref;
    }
    window.speechSynthesis.speak(u);
  }

  // =========================================================================
  // Apply Visual & Fine Settings to DOM
  // =========================================================================
  function applySettingsToDOM() {
    const s = state.settings;
    const root = document.documentElement;
    root.dataset.theme = s.theme;
    root.dataset.module = state.ui.module;
    root.dataset.motion = s.motion;
    root.dataset.ambient = s.ambient ? "on" : "off";
    root.dataset.sheen = s.sheen ? "on" : "off";
    root.dataset.flipMode = s.flipMode;

    root.style.setProperty("--glass-blur", `${s.blur}px`);
    root.style.setProperty("--glass-alpha", (s.alpha / 100).toFixed(2));
    root.style.setProperty("--font-scale", (s.fontScale / 100).toFixed(2));

    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) {
      metaTheme.content = s.theme === "frost" ? "#e8eef7" : s.theme === "carbon" ? "#050608" : "#050811";
    }

    const ambBtn = document.getElementById("btn-toggle-ambient");
    if (ambBtn) {
      ambBtn.classList.toggle("active", s.ambient);
      document.getElementById("ambient-icon").textContent = s.ambient ? "✦" : "✧";
    }

    const accentLabel = { "en-GB": "UK", "en-US": "US", "en-AU": "AU" }[s.accent] || "UK";
    const lblEl = document.getElementById("qz-accent-lbl");
    if (lblEl) lblEl.textContent = accentLabel;

    const srsPill = document.getElementById("qz-srs-pill");
    if (srsPill) {
      srsPill.textContent = { srs: "Smart SRS", seq: "По порядку", random: "Випадково" }[s.deckOrder] || "Smart SRS";
    }
  }

  function syncSettingsControls() {
    const s = state.settings;
    document.querySelectorAll("#set-theme-group .seg-btn").forEach((b) => b.classList.toggle("active", b.dataset.val === s.theme));
    document.querySelectorAll("#set-motion-group .seg-btn").forEach((b) => b.classList.toggle("active", b.dataset.val === s.motion));
    document.querySelectorAll("#set-flip-group .seg-btn").forEach((b) => b.classList.toggle("active", b.dataset.val === s.flipMode));
    document.querySelectorAll("#set-accent-group .seg-btn").forEach((b) => b.classList.toggle("active", b.dataset.val === s.accent));

    document.getElementById("set-blur").value = s.blur;
    document.getElementById("val-blur").textContent = `${s.blur}px`;
    document.getElementById("set-alpha").value = s.alpha;
    document.getElementById("val-alpha").textContent = `${s.alpha}%`;
    document.getElementById("set-font-scale").value = s.fontScale;
    document.getElementById("val-font-scale").textContent = `${s.fontScale}%`;
    document.getElementById("set-ambient").checked = !!s.ambient;
    document.getElementById("set-sheen").checked = !!s.sheen;
    document.getElementById("set-deck-order").value = s.deckOrder;
    document.getElementById("set-daily-goal").value = String(s.dailyGoal);
    document.getElementById("set-quiz-sync").checked = !!s.quizSync;
    document.getElementById("set-auto-next").value = String(s.autoNext);
    document.getElementById("set-hide-hint").checked = !!s.hideHint;
    document.getElementById("set-show-details").checked = !!s.showDetails;
    document.getElementById("set-lenient-cloze").checked = !!s.lenientCloze;
    document.getElementById("set-rate").value = s.rate;
    document.getElementById("val-rate").textContent = `${(s.rate / 100).toFixed(2)}x`;
    document.getElementById("set-auto-speak").checked = !!s.autoSpeak;
    document.getElementById("set-ui-sfx").checked = !!s.uiSfx;
    populateVoices();
  }

  // =========================================================================
  // Telemetry & Filtering
  // =========================================================================
  function updateTelemetry() {
    const counts = { all: ITEMS.length, general: 0, roadmap: 0, stylistics: 0, medical: 0 };
    let mastered = 0;
    ITEMS.forEach((x) => {
      counts[x.mod]++;
      if (state.progress[x.id]?.s === "mastered") mastered++;
    });

    document.getElementById("cnt-all").textContent = counts.all;
    document.getElementById("cnt-general").textContent = counts.general;
    document.getElementById("cnt-roadmap").textContent = counts.roadmap;
    document.getElementById("cnt-stylistics").textContent = counts.stylistics;
    document.getElementById("cnt-medical").textContent = counts.medical;
    document.getElementById("global-counter").textContent = `${mastered} / ${counts.all}`;
    document.getElementById("st-total-cnt").textContent = counts.all;

    // SVG circular progress rings (circumference = 2*pi*9 = 56.55)
    const C = 56.55;
    const pctMastery = counts.all ? mastered / counts.all : 0;
    document.getElementById("hdr-mastery-ring").style.strokeDashoffset = (C * (1 - pctMastery)).toFixed(2);

    const todayDone = state.daily[todayKey()] || 0;
    const goal = Math.max(1, Number(state.settings.dailyGoal) || 20);
    const pctDaily = Math.min(1, todayDone / goal);
    document.getElementById("hdr-daily-ring").style.strokeDashoffset = (C * (1 - pctDaily)).toFixed(2);
    document.getElementById("hdr-daily-txt").textContent = `${todayDone}/${goal}`;
    document.getElementById("hdr-streak-txt").textContent = computeStreak();
  }

  function populateFilterOptions() {
    const mod = state.ui.module;
    const base = mod === "all" ? ITEMS : ITEMS.filter((x) => x.mod === mod);
    const lvls = [...new Set(base.map((x) => x.lvl))];
    const tops = [...new Set(base.map((x) => x.top))];

    const fL = document.getElementById("f-level");
    const curL = state.ui.filters.level;
    fL.innerHTML = '<option value="all">Усі рівні</option>' + lvls.map((l) => `<option value="${l}">${l}</option>`).join("");
    fL.value = lvls.includes(curL) ? curL : "all";
    state.ui.filters.level = fL.value;

    const fT = document.getElementById("f-topic");
    const curT = state.ui.filters.topic;
    fT.innerHTML =
      `<option value="all">Усі теми (${tops.length})</option>` +
      tops.map((t) => `<option value="${escHtml(t)}">${escHtml(t)}</option>`).join("");
    fT.value = tops.includes(curT) ? curT : "all";
    state.ui.filters.topic = fT.value;
  }

  function getFiltered() {
    const f = state.ui.filters;
    const q = (f.search || "").trim().toLowerCase();
    return ITEMS.filter((x) => {
      if (state.ui.module !== "all" && x.mod !== state.ui.module) return false;
      if (f.level !== "all" && x.lvl !== f.level) return false;
      if (f.topic !== "all" && x.top !== f.topic) return false;
      if (f.tier !== "all" && String(x.tier) !== f.tier) return false;
      if (f.pos !== "all" && String(x.posCode) !== f.pos) return false;
      const rec = getRec(x.id);
      if (f.status === "due") {
        if (!isDue(rec) && rec.s !== "new") return false;
      } else if (f.status === "starred") {
        if (!rec.star) return false;
      } else if (f.status !== "all" && rec.s !== f.status) {
        return false;
      }
      if (
        q &&
        !(
          x.term.toLowerCase().includes(q) ||
          x.meanings.toLowerCase().includes(q) ||
          x.collocations.toLowerCase().includes(q)
        )
      ) {
        return false;
      }
      return true;
    });
  }

  // =========================================================================
  // Tab 1: Flashcards (3D Glass + Reveal + Smart SRS)
  // =========================================================================
  function sortDeckBySetting(list) {
    const mode = state.settings.deckOrder;
    const arr = [...list];
    if (mode === "random") {
      for (let i = arr.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [arr[i], arr[j]] = [arr[j], arr[i]];
      }
      return arr;
    }
    if (mode === "srs") {
      const now = Date.now();
      const score = (item) => {
        const r = getRec(item.id);
        if (r.s === "learning") return 0 - (r.lapses || 0) * 0.01;
        if (r.s === "mastered" && r.due && r.due <= now) return 1;
        if (r.s === "new") return r.star ? 1.5 : 2;
        return 3 + (r.due ? (r.due - now) / (365 * DAY_MS) : 1);
      };
      return arr.sort((a, b) => score(a) - score(b) || a.idx - b.idx);
    }
    return arr;
  }

  function refreshQuizletDeck(keepOrder = false) {
    let list = getFiltered();
    if (state.ui.unmastered) {
      list = list.filter((x) => getRec(x.id).s !== "mastered");
    }
    if (!keepOrder) {
      qzDeck = sortDeckBySetting(list);
      qzIndex = 0;
    } else {
      const allowed = new Set(list.map((x) => x.id));
      qzDeck = qzDeck.filter((x) => allowed.has(x.id));
      if (qzIndex >= qzDeck.length) qzIndex = 0;
    }
    qzFlipped = false;
    renderQuizletCard();
  }

  function formatMeaningsHtml(raw) {
    return raw
      .split(";")
      .map((s) => {
        const t = s.trim();
        if (!t) return "";
        if (t.includes("Пастка:")) return `<div class="trap-note">⚠️ ${escHtml(t)}</div>`;
        return `<div>${escHtml(t)}</div>`;
      })
      .join("");
  }

  function formatDueLabel(rec) {
    if (rec.s === "new") return "Нова картка";
    if (rec.s === "learning") return "Повторити зараз";
    if (!rec.due) return "Засвоєно";
    const diffDays = Math.ceil((rec.due - Date.now()) / DAY_MS);
    if (diffDays <= 0) return "Час повторити!";
    return `Повторення через ${diffDays} дн.`;
  }

  function triggerStepAnim(dir) {
    const stage = document.getElementById("qz-stage");
    stage.classList.remove("step-next", "step-prev");
    void stage.offsetWidth;
    stage.classList.add(dir === "prev" ? "step-prev" : "step-next");
  }

  function renderQuizletCard(shouldSpeak = false) {
    const rotator = document.getElementById("qz-rotator");
    rotator.classList.toggle("is-flipped", qzFlipped);
    document.getElementById("qz-total").textContent = qzDeck.length;

    const fill = document.getElementById("qz-progress-fill");
    if (!qzDeck.length) {
      document.getElementById("qz-idx").textContent = "0";
      document.getElementById("qz-term").textContent = "Немає карток за фільтром";
      document.getElementById("qz-pos").textContent = "—";
      document.getElementById("qz-topic").textContent = "Змініть фільтри або вимкніть «Лише невивчені»";
      document.getElementById("qz-back-term").textContent = "—";
      document.getElementById("qz-meanings").innerHTML = "";
      document.getElementById("qz-collocations").innerHTML = "";
      document.getElementById("qz-example").innerHTML = "";
      document.getElementById("qz-inline-reveal").innerHTML = "";
      fill.style.width = "0%";
      return;
    }

    const it = qzDeck[qzIndex];
    const rec = getRec(it.id);
    document.getElementById("qz-idx").textContent = qzIndex + 1;
    fill.style.width = `${(((qzIndex + 1) / qzDeck.length) * 100).toFixed(1)}%`;

    document.getElementById("qz-topic").textContent = it.top;
    document.getElementById("qz-level").textContent = it.lvl;
    document.getElementById("qz-tier").textContent = TIERS[it.tier];

    const badge = document.getElementById("qz-status-badge");
    badge.textContent = { new: "Нове", learning: "Повторюю", mastered: "Засвоєно ✓" }[rec.s];
    badge.className = "pill " + (rec.s === "mastered" ? "pill-success" : rec.s === "learning" ? "pill-warn" : "");

    document.getElementById("qz-term").textContent = it.term;
    document.getElementById("qz-pos").textContent = it.pos;
    document.getElementById("qz-box-info").textContent = `SRS ${rec.box || 0}/5`;
    document.getElementById("qz-next-due").textContent = formatDueLabel(rec);

    // Stars
    ["qz-star-front", "qz-star-back"].forEach((sid) => {
      const sb = document.getElementById(sid);
      sb.textContent = rec.star ? "★" : "☆";
      sb.classList.toggle("starred", !!rec.star);
    });

    // Back face content
    document.getElementById("qz-back-term").textContent = it.term;
    document.getElementById("qz-back-pos").textContent = it.pos;

    const meaningsHtml = formatMeaningsHtml(it.meanings);
    const collocHtml = `<strong>Колокації:</strong> ${escHtml(it.collocations)}`;
    const exText = escHtml(it.example).replace("___", `<span class="highlight-term">${escHtml(it.term)}</span>`);
    const exampleHtml = `<strong>Контекст:</strong> ${exText}`;

    document.getElementById("qz-meanings").innerHTML = meaningsHtml;
    const colBox = document.getElementById("qz-collocations");
    const exBox = document.getElementById("qz-example");
    colBox.innerHTML = collocHtml;
    exBox.innerHTML = exampleHtml;
    colBox.classList.toggle("hidden", !state.settings.showDetails);
    exBox.classList.toggle("hidden", !state.settings.showDetails);

    // Inline reveal (used when flipMode === 'reveal')
    document.getElementById("qz-inline-reveal").innerHTML =
      `<div class="fc-meanings" style="text-align:left;">${meaningsHtml}</div>` +
      (state.settings.showDetails
        ? `<div class="fc-detail-box" style="text-align:left;">${collocHtml}</div><div class="fc-detail-box" style="text-align:left;">${exampleHtml}</div>`
        : "");

    if (shouldSpeak && state.settings.autoSpeak) {
      speakTerm(it.term);
    }
  }

  function flipCard() {
    if (!qzDeck.length) return;
    qzFlipped = !qzFlipped;
    playSfx("flip");
    document.getElementById("qz-rotator").classList.toggle("is-flipped", qzFlipped);
  }

  function stepCard(dir) {
    if (!qzDeck.length) return;
    qzIndex = dir === "prev" ? (qzIndex - 1 + qzDeck.length) % qzDeck.length : (qzIndex + 1) % qzDeck.length;
    qzFlipped = false;
    triggerStepAnim(dir);
    renderQuizletCard(true);
  }

  function markCurrentCard(status) {
    if (!qzDeck.length) return;
    const cur = qzDeck[qzIndex];
    rateWord(cur.id, status, true);
    playSfx(status === "mastered" ? "ok" : "flip");
    if (status === "mastered" && state.ui.unmastered) {
      refreshQuizletDeck(true);
      triggerStepAnim("next");
      if (state.settings.autoSpeak && qzDeck[qzIndex]) speakTerm(qzDeck[qzIndex].term);
    } else {
      stepCard("next");
    }
  }

  // =========================================================================
  // Tab 2: Frosted Word Grid
  // =========================================================================
  function renderGrid() {
    let list = getFiltered();
    const sortMode = state.ui.gridSort;
    if (sortMode === "alpha") {
      list = [...list].sort((a, b) => a.term.localeCompare(b.term));
    } else if (sortMode === "due") {
      list = [...list].sort((a, b) => (isDue(getRec(b.id)) ? 1 : 0) - (isDue(getRec(a.id)) ? 1 : 0));
    } else if (sortMode === "starred") {
      list = [...list].sort((a, b) => (getRec(b.id).star ? 1 : 0) - (getRec(a.id).star ? 1 : 0));
    }

    document.getElementById("grid-info").textContent = `Знайдено одиниць: ${list.length}`;
    const sl = list.slice(0, gridLimit);
    const container = document.getElementById("cards-grid");

    if (!sl.length) {
      container.innerHTML = `<div class="glass-plaque" style="grid-column:1/-1;padding:28px;border-radius:18px;text-align:center;color:var(--text-secondary);">Нічого не знайдено. Спробуйте змінити фільтри.</div>`;
      document.getElementById("load-more-btn").classList.add("hidden");
      return;
    }

    container.innerHTML = sl
      .map((it) => {
        const rec = getRec(it.id);
        const stBadge = { new: "Нове", learning: "Вивчаю", mastered: "Засвоєно ✓" }[rec.s];
        const stCls = rec.s === "mastered" ? "pill-success" : rec.s === "learning" ? "pill-warn" : "";
        return `
          <article class="word-card glass-plaque sheen-surface" data-id="${it.id}" data-status="${rec.s}">
            <div>
              <div class="wc-head">
                <div>
                  <div class="wc-term">${escHtml(it.term)}</div>
                  <div class="wc-sub">${escHtml(it.top)} · ${it.lvl} · ${it.pos}</div>
                </div>
                <div style="display:flex;gap:5px;">
                  <button type="button" class="star-btn ${rec.star ? "starred" : ""}" data-act="star" data-id="${it.id}" aria-label="Обране">${rec.star ? "★" : "☆"}</button>
                  <button type="button" class="btn btn-sm" data-act="speak" data-id="${it.id}" aria-label="Озвучити">🔊</button>
                </div>
              </div>
              <div class="wc-meanings" style="margin-top:8px;">${escHtml(it.meanings)}</div>
              <div class="wc-colloc" style="margin-top:8px;">${escHtml(it.collocations)}</div>
            </div>
            <div class="wc-foot">
              <span class="pill ${stCls}">${stBadge}</span>
              <div style="display:flex;gap:6px;">
                <button type="button" class="btn btn-sm btn-warn" data-act="learning" data-id="${it.id}">Вивчаю</button>
                <button type="button" class="btn btn-sm btn-success" data-act="mastered" data-id="${it.id}">Знаю ✓</button>
              </div>
            </div>
          </article>`;
      })
      .join("");

    document.getElementById("load-more-btn").classList.toggle("hidden", sl.length >= list.length);
  }

  // =========================================================================
  // Tab 3: Semantic Contrast Quiz
  // =========================================================================
  function nextContrast() {
    clearTimeout(scAutoTimer);
    scAnswered = false;
    const pool = getFiltered();
    document.getElementById("sc-best").textContent = state.stats.scBestStreak || 0;

    if (pool.length < 4) {
      document.getElementById("sc-sentence").textContent = "Оберіть у фільтрі щонайменше 4 слова для тесту.";
      document.getElementById("sc-hint").textContent = "";
      document.getElementById("sc-options").innerHTML = "";
      document.getElementById("sc-feedback").classList.add("hidden");
      return;
    }

    scCurrent = pool[Math.floor(Math.random() * pool.length)];
    const samePos = pool.filter((x) => x.id !== scCurrent.id && x.posCode === scCurrent.posCode);
    const dPool = samePos.length >= 3 ? samePos : pool.filter((x) => x.id !== scCurrent.id);
    const distractors = [...dPool].sort(() => Math.random() - 0.5).slice(0, 3);
    const opts = [...distractors, scCurrent].sort(() => Math.random() - 0.5);

    document.getElementById("sc-topic").textContent = scCurrent.top;
    document.getElementById("sc-pos").textContent = `${scCurrent.lvl} · ${scCurrent.pos}`;
    document.getElementById("sc-sentence").textContent = scCurrent.example.includes("___")
      ? scCurrent.example
      : `Оберіть термін: «${scCurrent.meanings}»`;

    const hintEl = document.getElementById("sc-hint");
    const revBtn = document.getElementById("sc-reveal-hint");
    const hintText = `Підказка: ${scCurrent.meanings.split(";")[0]}`;
    if (state.settings.hideHint) {
      hintEl.textContent = "";
      hintEl.dataset.fullHint = hintText;
      revBtn.classList.remove("hidden");
    } else {
      hintEl.textContent = hintText;
      revBtn.classList.add("hidden");
    }

    const fb = document.getElementById("sc-feedback");
    fb.className = "feedback-banner hidden";
    fb.innerHTML = "";

    const optDiv = document.getElementById("sc-options");
    optDiv.innerHTML = opts
      .map(
        (o, idx) =>
          `<button type="button" class="opt-btn" data-id="${o.id}" data-idx="${idx}"><span class="kbd">${idx + 1}</span><span>${escHtml(o.term)}</span></button>`
      )
      .join("");
  }

  function answerContrast(btn) {
    if (scAnswered || !scCurrent || !btn) return;
    scAnswered = true;
    const optDiv = document.getElementById("sc-options");
    optDiv.querySelectorAll(".opt-btn").forEach((x) => (x.disabled = true));
    const fb = document.getElementById("sc-feedback");
    const isRight = btn.dataset.id === scCurrent.id;

    state.stats.scTotalAsked = (state.stats.scTotalAsked || 0) + 1;
    if (isRight) {
      btn.classList.add("correct");
      scScore++;
      scStreak++;
      state.stats.scTotalRight = (state.stats.scTotalRight || 0) + 1;
      if (scStreak > (state.stats.scBestStreak || 0)) state.stats.scBestStreak = scStreak;
      fb.className = "feedback-banner is-ok";
      fb.innerHTML = `✅ <strong>Точно!</strong> ${escHtml(scCurrent.term)} — ${escHtml(scCurrent.meanings)}`;
      playSfx("ok");
      if (state.settings.quizSync) rateWord(scCurrent.id, "mastered", true);
      else {
        recordDailyActivity();
        saveState();
      }
      if (state.settings.autoSpeak) speakTerm(scCurrent.term);
      const delay = Number(state.settings.autoNext) || 0;
      if (delay > 0) scAutoTimer = setTimeout(nextContrast, delay);
    } else {
      btn.classList.add("wrong");
      scStreak = 0;
      const rightBtn = optDiv.querySelector(`[data-id="${scCurrent.id}"]`);
      if (rightBtn) rightBtn.classList.add("correct");
      fb.className = "feedback-banner is-err";
      fb.innerHTML = `❌ <strong>Правильно: ${escHtml(scCurrent.term)}</strong> — ${escHtml(scCurrent.meanings)}`;
      playSfx("err");
      if (state.settings.quizSync) rateWord(scCurrent.id, "learning", true);
      else {
        recordDailyActivity();
        saveState();
      }
    }
    document.getElementById("sc-score").textContent = scScore;
    document.getElementById("sc-streak").textContent = scStreak;
    document.getElementById("sc-best").textContent = state.stats.scBestStreak || 0;
  }

  // =========================================================================
  // Tab 4: Cloze Active Recall
  // =========================================================================
  function updateClozeAcc() {
    const asked = state.stats.clTotalAsked || 0;
    const right = state.stats.clTotalRight || 0;
    document.getElementById("cl-acc").textContent = asked ? `Точність: ${Math.round((right / asked) * 100)}%` : "Точність: —";
  }

  function nextCloze() {
    clChecked = false;
    clHintLen = 0;
    updateClozeAcc();
    const pool = getFiltered();
    if (!pool.length) {
      document.getElementById("cl-meaning").textContent = "Немає слів за фільтром.";
      document.getElementById("cl-context").textContent = "";
      return;
    }
    clCurrent = pool[Math.floor(Math.random() * pool.length)];
    const w0 = clCurrent.term.split(" ")[0].replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const masked = clCurrent.collocations.replace(new RegExp(w0, "gi"), "___");
    document.getElementById("cl-topic").textContent = `${clCurrent.top} · ${clCurrent.lvl} · ${clCurrent.pos}`;
    document.getElementById("cl-meaning").textContent = clCurrent.meanings;
    document.getElementById("cl-context").innerHTML = `<strong>Контекст:</strong> ${escHtml(
      clCurrent.example.includes("___") ? clCurrent.example : masked
    )}`;
    const inp = document.getElementById("cl-input");
    inp.value = "";
    inp.focus();
    const fb = document.getElementById("cl-feedback");
    fb.className = "feedback-banner hidden";
    fb.innerHTML = "";
  }

  function checkCloze() {
    if (!clCurrent) return;
    if (clChecked) {
      nextCloze();
      return;
    }
    const rawVal = document.getElementById("cl-input").value.trim();
    if (!rawVal) return;

    clChecked = true;
    const val = rawVal.toLowerCase().replace(/\s+/g, " ");
    const target = clCurrent.term.toLowerCase().trim();
    const variants = [target];
    if (state.settings.lenientCloze) {
      const noParen = target.replace(/\(.*?\)/g, "").replace(/\s+/g, " ").trim();
      variants.push(noParen);
      noParen.split("/").forEach((part) => {
        const clean = part.trim();
        if (clean) variants.push(clean);
      });
    }

    const isRight = variants.includes(val);
    const fb = document.getElementById("cl-feedback");
    state.stats.clTotalAsked = (state.stats.clTotalAsked || 0) + 1;

    if (isRight) {
      clScore++;
      state.stats.clTotalRight = (state.stats.clTotalRight || 0) + 1;
      document.getElementById("cl-score").textContent = clScore;
      fb.className = "feedback-banner is-ok";
      fb.innerHTML = `✅ <strong>Чудово!</strong> ${escHtml(clCurrent.term)} <span style="color:var(--text-muted);">(Enter — далі)</span>`;
      playSfx("ok");
      speakTerm(clCurrent.term);
      if (state.settings.quizSync) rateWord(clCurrent.id, "mastered", true);
      else {
        recordDailyActivity();
        saveState();
      }
    } else {
      fb.className = "feedback-banner is-err";
      fb.innerHTML = `❌ Правильно: <strong>${escHtml(clCurrent.term)}</strong> <span style="color:var(--text-muted);">(Enter — далі)</span>`;
      playSfx("err");
      if (state.settings.quizSync) rateWord(clCurrent.id, "learning", true);
      else {
        recordDailyActivity();
        saveState();
      }
    }
    updateClozeAcc();
  }

  // =========================================================================
  // Tab 5: Telemetry Dashboard, Heatmap & Topics
  // =========================================================================
  function renderStats() {
    let mastered = 0,
      learning = 0,
      due = 0,
      starred = 0;
    const topicMap = {};
    ITEMS.forEach((x) => {
      const r = getRec(x.id);
      if (r.s === "mastered") mastered++;
      else if (r.s === "learning") learning++;
      if (isDue(r)) due++;
      if (r.star) starred++;

      if (!topicMap[x.top]) topicMap[x.top] = { total: 0, mastered: 0, learning: 0, mod: x.mod };
      topicMap[x.top].total++;
      if (r.s === "mastered") topicMap[x.top].mastered++;
      if (r.s === "learning") topicMap[x.top].learning++;
    });

    const pct = ITEMS.length ? ((mastered / ITEMS.length) * 100).toFixed(1) : "0.0";
    const scAsked = state.stats.scTotalAsked || 0;
    const scAcc = scAsked ? Math.round(((state.stats.scTotalRight || 0) / scAsked) * 100) : 0;

    document.getElementById("stats-kpi-grid").innerHTML = `
      <div class="stat-card glass-plaque sheen-surface">
        <span class="stat-label">Засвоєно термінів</span>
        <span class="stat-value">${mastered} <span style="font-size:0.9rem;color:var(--text-muted);">/ ${ITEMS.length}</span></span>
        <div class="progress-bar"><span style="width:${pct}%"></span></div>
        <span class="stat-sub">${pct}% повної бази</span>
      </div>
      <div class="stat-card glass-plaque sheen-surface">
        <span class="stat-label">На повторення (SRS)</span>
        <span class="stat-value" style="color:var(--warn);">${due}</span>
        <span class="stat-sub">У вивченні: ${learning} · Нових: ${ITEMS.length - mastered - learning}</span>
      </div>
      <div class="stat-card glass-plaque sheen-surface">
        <span class="stat-label">Обрані закладки ⭐</span>
        <span class="stat-value" style="color:var(--accent);">${starred}</span>
        <span class="stat-sub">Сьогодні повторень: ${state.daily[todayKey()] || 0} / ${state.settings.dailyGoal}</span>
      </div>
      <div class="stat-card glass-plaque sheen-surface">
        <span class="stat-label">Точність тестів</span>
        <span class="stat-value" style="color:var(--success);">${scAsked ? scAcc + "%" : "—"}</span>
        <span class="stat-sub">Рекорд серії Контраст: 🔥 ${state.stats.scBestStreak || 0}</span>
      </div>`;

    // 14-day heatmap
    const streak = computeStreak();
    document.getElementById("stats-streak-pill").textContent = `Серія: 🔥 ${streak} дн.`;
    const goal = Math.max(1, Number(state.settings.dailyGoal) || 20);
    const heatHtml = [];
    for (let d = -13; d <= 0; d++) {
      const k = todayKey(d);
      const cnt = state.daily[k] || 0;
      const lv = cnt >= goal ? "lv3" : cnt >= Math.ceil(goal * 0.45) ? "lv2" : cnt > 0 ? "lv1" : "";
      const label = k.slice(8);
      heatHtml.push(
        `<div class="heat-cell" title="${k}: ${cnt} повторень"><div class="heat-box ${lv}">${cnt || ""}</div><span class="heat-day">${label}</span></div>`
      );
    }
    document.getElementById("activity-heatmap").innerHTML = heatHtml.join("");

    // Topics list
    const q = (document.getElementById("topic-stats-filter").value || "").trim().toLowerCase();
    const rowsHtml = Object.entries(topicMap)
      .filter(([name, info]) => !q || name.toLowerCase().includes(q) || info.mod.includes(q))
      .map(([name, info]) => {
        const tp = Math.round((info.mastered / info.total) * 100);
        return `
          <div class="topic-row" data-mod="${info.mod}" data-topic="${escHtml(name)}">
            <div>
              <strong style="font-size:0.86rem;">${escHtml(name)}</strong>
              <span class="pill" style="margin-left:6px;">${info.mod}</span>
            </div>
            <div class="topic-bar-wrap">
              <span><strong>${info.mastered}</strong> / ${info.total}</span>
              <div class="progress-bar"><span style="width:${tp}%"></span></div>
            </div>
          </div>`;
      })
      .join("");
    document.getElementById("topics-stats").innerHTML = rowsHtml;
  }

  // =========================================================================
  // Navigation, Filters & Global Orchestration
  // =========================================================================
  function switchTab(tab) {
    withViewTransition(() => {
      state.ui.tab = tab;
      document.querySelectorAll(".tab-btn").forEach((b) => b.classList.toggle("active", b.dataset.tab === tab));
      ["quizlet", "grid", "contrast", "cloze", "data"].forEach((t) => {
        document.getElementById("tab-" + t).classList.toggle("hidden", t !== tab);
      });
      const fp = document.getElementById("filters-panel");
      fp.classList.toggle("hidden", tab === "data");
      if (tab === "data") renderStats();
      else onFilterChange(false);
    });
    saveState();
  }

  function switchModule(mod) {
    withViewTransition(() => {
      state.ui.module = mod;
      document.documentElement.dataset.module = mod;
      document.querySelectorAll(".mod-btn").forEach((b) => b.classList.toggle("active", b.dataset.mod === mod));
      populateFilterOptions();
      onFilterChange(false);
    });
    saveState();
  }

  function onFilterChange(persist = true) {
    gridLimit = 60;
    const tab = state.ui.tab;
    if (tab === "quizlet") refreshQuizletDeck();
    else if (tab === "grid") renderGrid();
    else if (tab === "contrast") nextContrast();
    else if (tab === "cloze") nextCloze();
    else if (tab === "data") renderStats();
    if (persist) saveState();
  }

  function refreshAllViews() {
    applySettingsToDOM();
    updateTelemetry();
    populateFilterOptions();
    onFilterChange(false);
  }

  // =========================================================================
  // Pointer Specular Sheen (rAF-throttled, desktop pointers only)
  // =========================================================================
  let sheenRaf = null;
  document.addEventListener(
    "pointermove",
    (e) => {
      if (e.pointerType !== "mouse" || !state.settings.sheen || state.settings.motion !== "full") return;
      const target = e.target.closest(".sheen-surface");
      if (!target) return;
      if (sheenRaf) return;
      sheenRaf = requestAnimationFrame(() => {
        sheenRaf = null;
        const r = target.getBoundingClientRect();
        target.style.setProperty("--mx", `${((e.clientX - r.left) / r.width) * 100}%`);
        target.style.setProperty("--my", `${((e.clientY - r.top) / r.height) * 100}%`);
      });
    },
    { passive: true }
  );

  // =========================================================================
  // Touch Swipe Support on Flashcard Stage
  // =========================================================================
  function initSwipeGestures() {
    const stage = document.getElementById("qz-stage");
    let startX = 0,
      startY = 0;
    stage.addEventListener(
      "touchstart",
      (e) => {
        if (e.touches.length !== 1) return;
        startX = e.touches[0].clientX;
        startY = e.touches[0].clientY;
      },
      { passive: true }
    );
    stage.addEventListener(
      "touchend",
      (e) => {
        if (e.changedTouches.length !== 1) return;
        const dx = e.changedTouches[0].clientX - startX;
        const dy = e.changedTouches[0].clientY - startY;
        if (Math.abs(dx) > 54 && Math.abs(dx) > Math.abs(dy) * 1.4) {
          stepCard(dx < 0 ? "next" : "prev");
        }
      },
      { passive: true }
    );
  }

  // =========================================================================
  // Bind Events
  // =========================================================================
  function bindEvents() {
    // Module rail
    document.querySelectorAll(".mod-btn").forEach((b) => {
      b.addEventListener("click", () => switchModule(b.dataset.mod));
    });

    // Navigation dock
    document.querySelectorAll(".tab-btn").forEach((b) => {
      b.addEventListener("click", () => switchTab(b.dataset.tab));
    });

    // Header quick actions
    document.getElementById("btn-toggle-ambient").addEventListener("click", () => {
      state.settings.ambient = !state.settings.ambient;
      applySettingsToDOM();
      syncSettingsControls();
      saveState();
      showToast(state.settings.ambient ? "Фонове світіння увімкнено" : "Фонове світіння призупинено");
    });

    document.getElementById("btn-toggle-filters").addEventListener("click", (e) => {
      state.ui.filtersOpen = !state.ui.filtersOpen;
      document.getElementById("filters-panel").classList.toggle("collapsed", !state.ui.filtersOpen);
      e.currentTarget.classList.toggle("active", state.ui.filtersOpen);
      saveState();
    });

    document.getElementById("btn-open-settings").addEventListener("click", () => {
      syncSettingsControls();
      document.getElementById("settings-dialog").showModal();
    });
    document.getElementById("btn-open-shortcuts").addEventListener("click", () => {
      document.getElementById("shortcuts-dialog").showModal();
    });

    // Filters
    const filterMap = [
      ["f-level", "level"],
      ["f-topic", "topic"],
      ["f-tier", "tier"],
      ["f-pos", "pos"],
      ["f-status", "status"],
    ];
    filterMap.forEach(([id, key]) => {
      document.getElementById(id).addEventListener("change", (e) => {
        state.ui.filters[key] = e.target.value;
        onFilterChange();
      });
    });

    const fSearch = document.getElementById("f-search");
    const fClear = document.getElementById("f-search-clear");
    fSearch.addEventListener("input", () => {
      state.ui.filters.search = fSearch.value;
      fClear.classList.toggle("hidden", !fSearch.value);
      onFilterChange();
    });
    fClear.addEventListener("click", () => {
      fSearch.value = "";
      state.ui.filters.search = "";
      fClear.classList.add("hidden");
      onFilterChange();
    });

    // Flashcards controls
    document.getElementById("qz-rotator").addEventListener("click", (e) => {
      if (e.target.closest("button")) return;
      flipCard();
    });
    document.getElementById("qz-flip").addEventListener("click", flipCard);
    document.getElementById("qz-prev").addEventListener("click", () => stepCard("prev"));
    document.getElementById("qz-again").addEventListener("click", () => markCurrentCard("learning"));
    document.getElementById("qz-know").addEventListener("click", () => markCurrentCard("mastered"));
    document.getElementById("qz-shuffle").addEventListener("click", () => {
      qzDeck = [...qzDeck].sort(() => Math.random() - 0.5);
      qzIndex = 0;
      qzFlipped = false;
      triggerStepAnim("next");
      renderQuizletCard();
      showToast("Колоду перемішано");
    });
    document.getElementById("qz-unmastered").addEventListener("change", (e) => {
      state.ui.unmastered = e.target.checked;
      saveState();
      refreshQuizletDeck();
    });
    document.getElementById("qz-speak").addEventListener("click", () => {
      if (qzDeck[qzIndex]) speakTerm(qzDeck[qzIndex].term);
    });
    document.getElementById("qz-speak-back").addEventListener("click", (e) => {
      e.stopPropagation();
      if (qzDeck[qzIndex]) speakTerm(qzDeck[qzIndex].term);
    });
    ["qz-star-front", "qz-star-back"].forEach((sid) => {
      document.getElementById(sid).addEventListener("click", (e) => {
        e.stopPropagation();
        if (!qzDeck[qzIndex]) return;
        const starred = toggleStar(qzDeck[qzIndex].id);
        renderQuizletCard();
        showToast(starred ? "⭐ Додано в обрані" : "Знято з обраних");
      });
    });

    // Grid delegation
    document.getElementById("grid-sort").addEventListener("change", (e) => {
      state.ui.gridSort = e.target.value;
      saveState();
      renderGrid();
    });
    document.getElementById("cards-grid").addEventListener("click", (e) => {
      const btn = e.target.closest("[data-act]");
      if (!btn) return;
      const id = btn.dataset.id;
      const act = btn.dataset.act;
      const it = ITEM_BY_ID.get(id);
      if (!it) return;
      if (act === "speak") speakTerm(it.term);
      else if (act === "star") {
        toggleStar(id);
        renderGrid();
      } else if (act === "learning" || act === "mastered") {
        rateWord(id, act, true);
        playSfx(act === "mastered" ? "ok" : "flip");
        renderGrid();
      }
    });
    document.getElementById("load-more-btn").addEventListener("click", () => {
      gridLimit += 60;
      renderGrid();
    });

    // Contrast controls
    document.getElementById("sc-options").addEventListener("click", (e) => {
      const btn = e.target.closest(".opt-btn");
      if (btn) answerContrast(btn);
    });
    document.getElementById("sc-next").addEventListener("click", nextContrast);
    document.getElementById("sc-reveal-hint").addEventListener("click", (e) => {
      const h = document.getElementById("sc-hint");
      h.textContent = h.dataset.fullHint || "";
      e.currentTarget.classList.add("hidden");
    });

    // Cloze controls
    document.getElementById("cl-form").addEventListener("submit", (e) => {
      e.preventDefault();
      checkCloze();
    });
    document.getElementById("cl-next").addEventListener("click", nextCloze);
    document.getElementById("cl-hint-btn").addEventListener("click", () => {
      if (!clCurrent) return;
      const clean = clCurrent.term.replace(/\(.*?\)/g, "").split("/")[0].trim();
      clHintLen = Math.min(clean.length, clHintLen + 2);
      const inp = document.getElementById("cl-input");
      inp.value = clean.slice(0, clHintLen);
      inp.focus();
    });
    document.getElementById("cl-show-btn").addEventListener("click", () => {
      if (!clCurrent) return;
      clChecked = true;
      const fb = document.getElementById("cl-feedback");
      fb.className = "feedback-banner";
      fb.innerHTML = `👁 Відповідь: <strong>${escHtml(clCurrent.term)}</strong>`;
      speakTerm(clCurrent.term);
    });

    // Data & Stats tab controls
    document.getElementById("topic-stats-filter").addEventListener("input", renderStats);
    document.getElementById("topics-stats").addEventListener("click", (e) => {
      const row = e.target.closest(".topic-row");
      if (!row) return;
      const mod = row.dataset.mod;
      const topic = row.dataset.topic;
      state.ui.module = mod;
      document.documentElement.dataset.module = mod;
      document.querySelectorAll(".mod-btn").forEach((b) => b.classList.toggle("active", b.dataset.mod === mod));
      populateFilterOptions();
      state.ui.filters.topic = topic;
      document.getElementById("f-topic").value = topic;
      switchTab("quizlet");
    });

    // Fixed DB export (2310 structured terms)
    document.getElementById("export-json-btn").addEventListener("click", () => {
      const blob = new Blob([JSON.stringify(ITEMS, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "LexiClimb_2310_DB.json";
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      showToast("Базу 2310 слів експортовано");
    });

    // Backup Progress Export
    document.getElementById("btn-export-backup").addEventListener("click", () => {
      const blob = new Blob([JSON.stringify(state, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `LexiClimb_Backup_${todayKey()}.json`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      showToast("Бекап прогресу та налаштувань збережено");
    });

    // Backup Progress Import
    const importInput = document.getElementById("import-file-input");
    document.getElementById("btn-import-backup").addEventListener("click", () => importInput.click());
    importInput.addEventListener("change", async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      try {
        const text = await file.text();
        const parsed = JSON.parse(text);
        if (parsed.version === 4 && parsed.progress) {
          state = {
            ...createEmptyState(),
            ...parsed,
            settings: { ...DEFAULT_SETTINGS, ...(parsed.settings || {}) },
          };
        } else if (typeof parsed === "object" && !Array.isArray(parsed)) {
          // Support legacy simple status map import
          const now = Date.now();
          for (const [id, st] of Object.entries(parsed)) {
            if (ITEM_BY_ID.has(id) && (st === "mastered" || st === "learning")) {
              state.progress[id] = { s: st, box: st === "mastered" ? 3 : 0, due: now, reps: 1, lapses: 0, star: false, updated: now };
            }
          }
        } else {
          throw new Error("Невідомий формат файлу");
        }
        applySettingsToDOM();
        syncSettingsControls();
        saveState(true);
        refreshAllViews();
        showToast("✅ Прогрес успішно відновлено!");
      } catch (err) {
        showToast(`❌ Помилка імпорту: ${err.message}`);
      }
      importInput.value = "";
    });

    // Sync Code Copy / Paste
    document.getElementById("btn-copy-sync").addEventListener("click", async () => {
      try {
        const code = encodeSyncCode();
        await navigator.clipboard.writeText(code);
        showToast("🔗 Код синхронізації скопійовано в буфер!");
      } catch (_) {
        const code = encodeSyncCode();
        document.getElementById("sync-code-input").value = code;
        document.getElementById("sync-dialog").showModal();
        showToast("Скопіюй код із поля вручну");
      }
    });
    document.getElementById("btn-paste-sync").addEventListener("click", () => {
      document.getElementById("sync-code-input").value = "";
      document.getElementById("sync-dialog").showModal();
    });
    document.getElementById("btn-apply-sync").addEventListener("click", () => {
      try {
        applySyncCode(document.getElementById("sync-code-input").value);
        closeTopLayer(document.getElementById("sync-dialog"));
        showToast("✅ Синхронізацію виконано!");
      } catch (err) {
        showToast(`❌ ${err.message}`);
      }
    });

    // Reset Progress Dialog
    document.getElementById("reset-progress-btn").addEventListener("click", () => {
      document.getElementById("confirm-dialog").showModal();
    });
    document.getElementById("confirm-reset-quiz").addEventListener("click", () => {
      scScore = 0;
      scStreak = 0;
      clScore = 0;
      state.stats = { scBestStreak: 0, scTotalRight: 0, scTotalAsked: 0, clTotalRight: 0, clTotalAsked: 0 };
      saveState(true);
      renderStats();
      closeTopLayer(document.getElementById("confirm-dialog"));
      showToast("Рекорди тестів скинуто");
    });
    document.getElementById("confirm-reset-all").addEventListener("click", () => {
      state.progress = {};
      state.daily = {};
      state.stats = { scBestStreak: 0, scTotalRight: 0, scTotalAsked: 0, clTotalRight: 0, clTotalAsked: 0 };
      scScore = 0;
      scStreak = 0;
      clScore = 0;
      saveState(true);
      refreshAllViews();
      closeTopLayer(document.getElementById("confirm-dialog"));
      showToast("Увесь прогрес очищено");
    });

    // Fine Settings Live Bindings
    const bindSeg = (groupId, key) => {
      document.getElementById(groupId).addEventListener("click", (e) => {
        const b = e.target.closest(".seg-btn");
        if (!b) return;
        state.settings[key] = b.dataset.val;
        applySettingsToDOM();
        syncSettingsControls();
        saveState();
        if (key === "flipMode") renderQuizletCard();
      });
    };
    bindSeg("set-theme-group", "theme");
    bindSeg("set-motion-group", "motion");
    bindSeg("set-flip-group", "flipMode");
    bindSeg("set-accent-group", "accent");

    const bindRange = (inputId, valId, key, fmt) => {
      document.getElementById(inputId).addEventListener("input", (e) => {
        state.settings[key] = Number(e.target.value);
        document.getElementById(valId).textContent = fmt(state.settings[key]);
        applySettingsToDOM();
        saveState();
      });
    };
    bindRange("set-blur", "val-blur", "blur", (v) => `${v}px`);
    bindRange("set-alpha", "val-alpha", "alpha", (v) => `${v}%`);
    bindRange("set-font-scale", "val-font-scale", "fontScale", (v) => `${v}%`);
    bindRange("set-rate", "val-rate", "rate", (v) => `${(v / 100).toFixed(2)}x`);

    const bindToggle = (id, key, onChange) => {
      document.getElementById(id).addEventListener("change", (e) => {
        state.settings[key] = e.target.checked;
        applySettingsToDOM();
        saveState();
        if (onChange) onChange();
      });
    };
    bindToggle("set-ambient", "ambient");
    bindToggle("set-sheen", "sheen");
    bindToggle("set-quiz-sync", "quizSync");
    bindToggle("set-hide-hint", "hideHint", () => {
      if (state.ui.tab === "contrast") nextContrast();
    });
    bindToggle("set-show-details", "showDetails", () => renderQuizletCard());
    bindToggle("set-lenient-cloze", "lenientCloze");
    bindToggle("set-auto-speak", "autoSpeak");
    bindToggle("set-ui-sfx", "uiSfx", () => playSfx("ok"));

    document.getElementById("set-deck-order").addEventListener("change", (e) => {
      state.settings.deckOrder = e.target.value;
      applySettingsToDOM();
      saveState();
      refreshQuizletDeck();
    });
    document.getElementById("set-daily-goal").addEventListener("change", (e) => {
      state.settings.dailyGoal = Number(e.target.value);
      saveState();
      if (state.ui.tab === "data") renderStats();
    });
    document.getElementById("set-auto-next").addEventListener("change", (e) => {
      state.settings.autoNext = Number(e.target.value);
      saveState();
    });
    document.getElementById("set-voice").addEventListener("change", (e) => {
      state.settings.voice = e.target.value;
      saveState();
    });
    document.getElementById("btn-test-voice").addEventListener("click", () => {
      speakTerm("differential diagnosis and clinical reasoning");
    });
    document.getElementById("btn-reset-settings").addEventListener("click", () => {
      state.settings = { ...DEFAULT_SETTINGS };
      applySettingsToDOM();
      syncSettingsControls();
      saveState(true);
      renderQuizletCard();
      showToast("Налаштування скинуто до стандартних");
    });

    // Global Keyboard Shortcuts
    document.addEventListener("keydown", (e) => {
      if (document.querySelector("dialog[open]")) return;
      const tag = document.activeElement?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;

      if (e.key === "?") {
        e.preventDefault();
        document.getElementById("shortcuts-dialog").showModal();
        return;
      }
      if (e.key === ",") {
        e.preventDefault();
        syncSettingsControls();
        document.getElementById("settings-dialog").showModal();
        return;
      }

      if (state.ui.tab === "quizlet" && qzDeck.length) {
        if (e.code === "Space") {
          e.preventDefault();
          flipCard();
        } else if (e.key === "1") {
          markCurrentCard("learning");
        } else if (e.key === "2") {
          markCurrentCard("mastered");
        } else if (e.code === "ArrowRight") {
          stepCard("next");
        } else if (e.code === "ArrowLeft") {
          stepCard("prev");
        } else if (e.key.toLowerCase() === "s") {
          speakTerm(qzDeck[qzIndex].term);
        } else if (e.key.toLowerCase() === "f") {
          const starred = toggleStar(qzDeck[qzIndex].id);
          renderQuizletCard();
          showToast(starred ? "⭐ Додано в обрані" : "Знято з обраних");
        }
      } else if (state.ui.tab === "contrast") {
        if (["1", "2", "3", "4"].includes(e.key)) {
          const btn = document.querySelector(`#sc-options .opt-btn[data-idx="${Number(e.key) - 1}"]`);
          if (btn && !btn.disabled) answerContrast(btn);
        } else if (e.key === "Enter" || e.code === "ArrowRight") {
          if (scAnswered) nextContrast();
        }
      }
    });

    if ("speechSynthesis" in window) {
      window.speechSynthesis.addEventListener("voiceschanged", populateVoices);
    }
  }

  // =========================================================================
  // Bootstrap & Restore Saved UI State
  // =========================================================================
  function init() {
    initDialogs();
    initSwipeGestures();
    applySettingsToDOM();
    syncSettingsControls();
    bindEvents();

    // Restore UI module, tab, filters
    document.querySelectorAll(".mod-btn").forEach((b) => b.classList.toggle("active", b.dataset.mod === state.ui.module));
    document.querySelectorAll(".tab-btn").forEach((b) => b.classList.toggle("active", b.dataset.tab === state.ui.tab));
    document.getElementById("filters-panel").classList.toggle("collapsed", !state.ui.filtersOpen);
    document.getElementById("btn-toggle-filters").classList.toggle("active", !!state.ui.filtersOpen);
    document.getElementById("qz-unmastered").checked = !!state.ui.unmastered;
    document.getElementById("grid-sort").value = state.ui.gridSort || "default";

    populateFilterOptions();
    document.getElementById("f-tier").value = state.ui.filters.tier || "all";
    document.getElementById("f-pos").value = state.ui.filters.pos || "all";
    document.getElementById("f-status").value = state.ui.filters.status || "all";
    document.getElementById("f-search").value = state.ui.filters.search || "";
    document.getElementById("f-search-clear").classList.toggle("hidden", !state.ui.filters.search);

    ["quizlet", "grid", "contrast", "cloze", "data"].forEach((t) => {
      document.getElementById("tab-" + t).classList.toggle("hidden", t !== state.ui.tab);
    });
    document.getElementById("filters-panel").classList.toggle("hidden", state.ui.tab === "data");

    updateTelemetry();
    onFilterChange(false);
    populateVoices();
  }

  init();
})();
