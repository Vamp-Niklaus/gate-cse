const state = {
  allQuestions: [],
  byId: {},
  papers: [],
  subjects: [],
  user: null,
  token: localStorage.getItem("gate_auth_token") || "",
  theme: "light",
  activity: { tests: [], practice: {}, bookmarks: [], notes: {} },
  bankPage: 1,
  bankFiltered: [],
  activeExam: null,
  timerInterval: null,
  reviewTest: null,
  reviewFilter: "ALL",
  showExamImg: true,
  adminUsers: [],
};

const $ = (id) => document.getElementById(id);

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/[\u0304\u0305]{2,}/g, "\u0305")
    .replace(/([\u0300-\u036f\u0730-\u074f])[\u0300-\u036f\u0730-\u074f]+/g, "$1")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function authHeaders(extra = {}) {
  const h = { ...extra };
  if (state.token) h["Authorization"] = `Bearer ${state.token}`;
  return h;
}

function applyTheme(theme) {
  const t = theme === "dark" ? "dark" : "light";
  state.theme = t;
  document.documentElement.setAttribute("data-theme", t);
  saveUiPrefs({ theme: t });
  const badge = $("theme-status-badge");
  if (badge) badge.textContent = t === "dark" ? "Dark Mode" : "Light Mode";
  const bLight = $("btn-theme-light");
  const bDark = $("btn-theme-dark");
  if (bLight) bLight.classList.toggle("active", t === "light");
  if (bDark) bDark.classList.toggle("active", t === "dark");
}

function syncAuthUI() {
  const user = state.user;
  if (user) {
    $("header-user-email").textContent = user.email;
    $("btn-open-auth").classList.add("hidden");
    $("btn-logout").classList.remove("hidden");
    $("nav-admin-tab").classList.toggle("hidden", user.role !== "admin");
    $("settings-guest-notice").classList.add("hidden");
    $("settings-profile-form").classList.remove("hidden");
    $("settings-password-panel").classList.remove("hidden");
    $("settings-role-badge").textContent = user.role === "admin" ? "Admin" : "Student";
    $("set-name").value = user.name || "";
    $("set-email").value = user.email || "";
  } else {
    $("header-user-email").textContent = "Guest";
    $("btn-open-auth").classList.remove("hidden");
    $("btn-logout").classList.add("hidden");
    $("nav-admin-tab").classList.add("hidden");
    $("settings-guest-notice").classList.remove("hidden");
    $("settings-profile-form").classList.add("hidden");
    $("settings-password-panel").classList.add("hidden");
    $("settings-role-badge").textContent = "Guest";
  }
}

function formatTime(sec) {
  const s = Math.max(0, Math.floor(sec));
  const h = String(Math.floor(s / 3600)).padStart(2, "0");
  const m = String(Math.floor((s % 3600) / 60)).padStart(2, "0");
  const r = String(s % 60).padStart(2, "0");
  return `${h}:${m}:${r}`;
}

async function saveActivity() {
  const si = $("save-indicator");
  if (!state.user) {
    localStorage.setItem("gate_activity_guest", JSON.stringify(state.activity));
    if (si) si.textContent = "Saved (Guest)";
    return;
  }
  if (si) si.textContent = "Saving...";
  localStorage.setItem(`gate_activity_${state.user.user_id}`, JSON.stringify(state.activity));
  try {
    const res = await fetch("/api/activity", {
      method: "POST",
      headers: authHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify(state.activity),
    });
    if (si) si.textContent = res.ok ? "Saved" : "Saved (Local)";
  } catch {
    if (si) si.textContent = "Saved (Local)";
  }
}

const UI_PREFS_KEY = "gate_ui_prefs_v1";

function loadUiPrefs() {
  try {
    return JSON.parse(localStorage.getItem(UI_PREFS_KEY) || "{}") || {};
  } catch {
    return {};
  }
}

function saveUiPrefs(partial) {
  const cur = loadUiPrefs();
  localStorage.setItem(UI_PREFS_KEY, JSON.stringify({ ...cur, ...partial }));
}

function saveBankPrefs() {
  saveUiPrefs({
    bankSubject: $("bank-subject").value,
    bankPaper: $("bank-paper").value,
    bankType: $("bank-type").value,
    bankStatus: $("bank-status").value,
    bankSearch: $("bank-search").value,
    bankPage: state.bankPage,
  });
}

async function init() {
  const prefs = loadUiPrefs();
  applyTheme(prefs.theme || "light");

  const [allRes, papersRes, meRes, authCfg] = await Promise.all([
    fetch("/api/questions").then((r) => r.json()).catch(() => fetch("/json/all_questions.json").then((r) => r.json())),
    fetch("/api/papers").then((r) => r.json()),
    fetch("/api/auth/me", { headers: authHeaders() }).then((r) => r.json()).catch(() => ({ user: null, activity: null })),
    fetch("/api/auth/config").then((r) => r.json()).catch(() => ({ google_client_id: "" })),
  ]);
  state.googleClientId = authCfg?.google_client_id || "";

  state.allQuestions = allRes.questions || [];
  state.allQuestions.forEach((q) => {
    state.byId[q.id] = q;
  });
  state.papers = papersRes.papers || [];
  state.subjects = Object.keys(allRes.subjects || {}).sort();

  if (meRes && meRes.user) {
    state.user = meRes.user;
    if (meRes.user.theme) applyTheme(meRes.user.theme);
    state.activity = {
      tests: meRes.activity?.tests || [],
      practice: meRes.activity?.practice || {},
      bookmarks: meRes.activity?.bookmarks || [],
      notes: meRes.activity?.notes || {},
    };
  } else {
    state.user = null;
    try {
      const guest = JSON.parse(localStorage.getItem("gate_activity_guest") || "null");
      state.activity = guest || { tests: [], practice: {}, bookmarks: [], notes: {} };
    } catch {
      state.activity = { tests: [], practice: {}, bookmarks: [], notes: {} };
    }
  }

  syncAuthUI();
  initGoogleSignIn();
  populateDropdowns();
  restoreBankPrefs();
  bindEvents();
  renderDashboard();
  applyBankFilters();
  renderHistory();

  if (prefs.view && ["dashboard", "bank", "history", "settings", "admin"].includes(prefs.view)) {
    if (prefs.view === "admin" && (!state.user || state.user.role !== "admin")) {
      switchView("dashboard");
    } else {
      switchView(prefs.view);
    }
  }
}

const BANK_PICKERS = ["bank-subject", "bank-paper", "bank-type", "bank-status"];

function setCustomSelectValue(prefix, val) {
  const menu = $(`${prefix}-menu`);
  const input = $(prefix);
  const label = $(`${prefix}-label`);
  if (!menu || !input || !label) return;
  const opts = [...menu.querySelectorAll(".custom-select-option")];
  const match = opts.find((o) => o.dataset.value === val) || opts.find((o) => o.dataset.value === "ALL") || opts[0];
  const finalVal = match ? match.dataset.value : "ALL";
  input.value = finalVal;
  label.textContent = match ? match.textContent : "All";
  opts.forEach((o) => {
    const active = o.dataset.value === finalVal;
    o.classList.toggle("is-selected", active);
    o.setAttribute("aria-selected", active ? "true" : "false");
  });
}

function toggleCustomSelectMenu(prefix, open) {
  const menu = $(`${prefix}-menu`);
  const trig = $(`${prefix}-trigger`);
  if (!menu || !trig) return;
  const isOpen = typeof open === "boolean" ? open : menu.classList.contains("hidden");
  if (isOpen) {
    BANK_PICKERS.forEach((p) => {
      if (p !== prefix) toggleCustomSelectMenu(p, false);
    });
  }
  menu.classList.toggle("hidden", !isOpen);
  trig.setAttribute("aria-expanded", isOpen ? "true" : "false");
  if (isOpen) {
    const sel = menu.querySelector(".custom-select-option.is-selected");
    if (sel) sel.scrollIntoView({ block: "center" });
  }
}

function restoreBankPrefs() {
  if (!state.user) {
    const latestPaper = state.papers.length ? state.papers[state.papers.length - 1].id : "ALL";
    setCustomSelectValue("bank-subject", "ALL");
    setCustomSelectValue("bank-paper", latestPaper);
    setCustomSelectValue("bank-type", "ALL");
    setCustomSelectValue("bank-status", "ALL");
    $("bank-search").value = "";
    state.bankPage = 1;
    return;
  }
  const p = loadUiPrefs();
  setCustomSelectValue("bank-subject", p.bankSubject || "ALL");
  setCustomSelectValue("bank-paper", p.bankPaper || "ALL");
  setCustomSelectValue("bank-type", p.bankType || "ALL");
  setCustomSelectValue("bank-status", p.bankStatus || "ALL");
  if (typeof p.bankSearch === "string") $("bank-search").value = p.bankSearch;
  if (typeof p.bankPage === "number" && p.bankPage >= 1) state.bankPage = p.bankPage;
}

function populateDropdowns() {
  const subHtml = ['<option value="ALL">All Subjects</option>']
    .concat(state.subjects.map((s) => `<option value="${escapeHtml(s)}">${escapeHtml(s)}</option>`))
    .join("");
  $("custom-subject").innerHTML = subHtml;

  $("bank-subject-menu").innerHTML = ['<div class="custom-select-option" role="option" data-value="ALL">All Subjects</div>']
    .concat(state.subjects.map((s) => `<div class="custom-select-option" role="option" data-value="${escapeHtml(s)}">${escapeHtml(s)}</div>`))
    .join("");
  setCustomSelectValue("bank-subject", "ALL");

  const paperOpts = ['<div class="custom-select-option" role="option" data-value="ALL">All</div>']
    .concat(
      state.papers.map(
        (p) => `<div class="custom-select-option" role="option" data-value="${escapeHtml(p.id)}">${escapeHtml(p.paper)} (${p.total_questions})</div>`
      )
    )
    .join("");
  $("bank-paper-menu").innerHTML = paperOpts;
  setCustomSelectValue("bank-paper", "ALL");

  $("bank-type-menu").innerHTML = [
    ["ALL", "All Types"],
    ["MCQ", "MCQ (Single Correct)"],
    ["MSQ", "MSQ (Multiple Correct)"],
    ["NAT", "NAT (Numerical)"],
  ]
    .map(([v, t]) => `<div class="custom-select-option" role="option" data-value="${v}">${t}</div>`)
    .join("");
  setCustomSelectValue("bank-type", "ALL");

  $("bank-status-menu").innerHTML = [
    ["ALL", "All Status"],
    ["UNSOLVED", "Unsolved"],
    ["SOLVED", "Practiced / Solved"],
    ["BOOKMARKED", "Bookmarked Only"],
    ["HAS_ANSWER", "Has Official Key"],
  ]
    .map(([v, t]) => `<div class="custom-select-option" role="option" data-value="${v}">${t}</div>`)
    .join("");
  setCustomSelectValue("bank-status", "ALL");

  $("header-meta").textContent = `${state.allQuestions.length} PYQs • ${state.papers.length} Papers (2007–2026)`;
}

function switchView(viewName) {
  if (viewName === "admin" && (!state.user || state.user.role !== "admin")) {
    viewName = "dashboard";
  }
  document.querySelectorAll(".view").forEach((el) => el.classList.remove("active"));
  document.querySelectorAll(".nav-tab").forEach((el) => el.classList.remove("active"));
  $("view-exam").classList.add("hidden");
  $("view-review").classList.add("hidden");
  $("app-header").classList.remove("hidden");
  $("app-footer")?.classList.remove("hidden");

  const target = $(`view-${viewName}`);
  if (target) target.classList.add("active");
  const tab = document.querySelector(`.nav-tab[data-view="${viewName}"]`);
  if (tab) tab.classList.add("active");
  if (["dashboard", "bank", "history", "settings", "admin"].includes(viewName)) {
    saveUiPrefs({ view: viewName });
  }

  if (viewName === "dashboard") renderDashboard();
  if (viewName === "history") renderHistory();
  if (viewName === "admin") loadAdminUsers();
}

function bindEvents() {
  // Clickable navbar brand navigates to Home (Dashboard)
  const brand = $("brand-home");
  brand.addEventListener("click", () => switchView("dashboard"));
  brand.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      switchView("dashboard");
    }
  });

  document.querySelectorAll(".nav-tab").forEach((btn) => {
    btn.addEventListener("click", () => switchView(btn.dataset.view));
  });

  $("paper-search").addEventListener("input", renderPapersGrid);
  $("btn-start-custom").addEventListener("click", startCustomMock);

  // Reusable dual-highlight custom select dropdowns for all 4 PYQ filters
  BANK_PICKERS.forEach((prefix) => {
    $(`${prefix}-trigger`).addEventListener("click", (e) => {
      e.stopPropagation();
      toggleCustomSelectMenu(prefix);
    });
    $(`${prefix}-menu`).addEventListener("click", (e) => {
      const opt = e.target.closest(".custom-select-option");
      if (!opt) return;
      toggleCustomSelectMenu(prefix, false);
      if (!state.user) {
        openAuthModal("login", "Please sign in with Google to filter Subject-wise PYQs.");
        return;
      }
      setCustomSelectValue(prefix, opt.dataset.value);
      state.bankPage = 1;
      saveBankPrefs();
      applyBankFilters();
    });
  });

  document.addEventListener("click", (e) => {
    if (!e.target.closest(".custom-select")) {
      BANK_PICKERS.forEach((p) => toggleCustomSelectMenu(p, false));
    }
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      BANK_PICKERS.forEach((p) => toggleCustomSelectMenu(p, false));
      $("auth-modal").classList.add("hidden");
    }
  });

  $("bank-search").addEventListener("input", () => {
    if (!state.user) {
      $("bank-search").value = "";
      openAuthModal("login", "Please sign in with Google to search and filter PYQs.");
      return;
    }
    state.bankPage = 1;
    saveBankPrefs();
    applyBankFilters();
  });
  $("bank-prev").addEventListener("click", () => goBankPage(-1));
  $("bank-next").addEventListener("click", () => goBankPage(1));
  $("bank-prev-bottom").addEventListener("click", () => goBankPage(-1, true));
  $("bank-next-bottom").addEventListener("click", () => goBankPage(1, true));

  // Exam controls
  $("btn-prev-q").addEventListener("click", () => moveExamQuestion(-1));
  $("btn-save-next").addEventListener("click", saveAndNext);
  $("btn-mark-review").addEventListener("click", markReviewAndNext);
  $("btn-clear-resp").addEventListener("click", clearResponse);
  $("btn-pause-exam").addEventListener("click", pauseAndExitExam);
  $("btn-submit-exam").addEventListener("click", () => {
    if (confirm("Submit this mock test now and view your score & review?")) {
      finishExam();
    }
  });
  $("exam-bookmark-btn").addEventListener("click", toggleCurrentExamBookmark);

  $("btn-toggle-img").addEventListener("click", () => {
    state.showExamImg = !state.showExamImg;
    $("exam-q-image").classList.toggle("hidden", !state.showExamImg);
    $("btn-toggle-img").textContent = state.showExamImg ? "Hide Image" : "Show Image";
  });
  $("btn-zoom-img").addEventListener("click", () => openLightbox($("exam-q-image").src));
  $("exam-q-image").addEventListener("click", () => openLightbox($("exam-q-image").src));

  // Simple lightbox modal: backdrop/Esc closes, background scroll locked, normal internal scroll
  document.querySelector("#img-modal .modal-backdrop").addEventListener("click", closeLightbox);
  document.querySelector("#img-modal .modal-backdrop").addEventListener("wheel", (e) => e.preventDefault(), { passive: false });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !$("img-modal").classList.contains("hidden")) closeLightbox();
  });

  $("qp-close").addEventListener("click", () => $("qp-modal").classList.add("hidden"));
  document.querySelector("#qp-modal .modal-backdrop").addEventListener("click", () => $("qp-modal").classList.add("hidden"));
  $("btn-qp-toggle").addEventListener("click", openQuestionPaperModal);

  // Calculator
  $("btn-calc-toggle").addEventListener("click", () => $("calc-modal").classList.toggle("hidden"));
  $("calc-close").addEventListener("click", () => $("calc-modal").classList.add("hidden"));
  initCalculator();

  // Review
  $("btn-back-history").addEventListener("click", () => switchView("history"));
  document.querySelectorAll("[data-rfilter]").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll("[data-rfilter]").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      state.reviewFilter = btn.dataset.rfilter;
      renderReviewQuestions();
    });
  });

  // Auth, Settings & Admin bindings
  bindAuthAndSettingsEvents();
}

function closeLightbox() {
  $("img-modal").classList.add("hidden");
  document.documentElement.classList.remove("modal-open");
  document.body.classList.remove("modal-open");
}

function openLightbox(src) {
  if (!src) return;
  $("img-modal-src").src = src;
  $("img-modal-scroll").scrollTop = 0;
  document.documentElement.classList.add("modal-open");
  document.body.classList.add("modal-open");
  $("img-modal").classList.remove("hidden");
}

// ---------------- DASHBOARD ----------------
function renderDashboard() {
  const completed = state.activity.tests.filter((t) => t.status === "completed");
  const paused = state.activity.tests.filter((t) => t.status === "paused");
  const practicedCount = Object.keys(state.activity.practice).length;

  $("stat-total-qs").textContent = state.allQuestions.length;
  $("stat-papers-sub").textContent = `PYQs (${state.papers.length} Papers)`;
  $("stat-tests-taken").textContent = completed.length;
  $("stat-tests-paused").textContent = paused.length > 0 ? `Tests (${paused.length} paused)` : "Tests";
  $("stat-practiced").textContent = practicedCount;
  $("stat-bookmarks").textContent = state.activity.bookmarks.length > 0 ? `Solved (${state.activity.bookmarks.length} ★)` : "Solved";
  $("paused-count-badge").textContent = paused.length;

  const graded = completed.filter((t) => t.summary && t.summary.gradedCount > 0);
  if (graded.length > 0) {
    const avgAcc =
      graded.reduce((acc, t) => acc + (t.summary.correct / t.summary.gradedCount) * 100, 0) / graded.length;
    $("stat-accuracy").textContent = `${avgAcc.toFixed(1)}%`;
  } else {
    $("stat-accuracy").textContent = "–";
  }

  // Paused list
  const pausedEl = $("paused-tests-list");
  if (paused.length === 0) {
    pausedEl.innerHTML = '<p class="empty-state">No paused mock tests. Start a paper or custom mock to begin!</p>';
  } else {
    pausedEl.innerHTML = paused
      .slice()
      .reverse()
      .map((t) => {
        const answered = Object.values(t.responses || {}).filter((r) => r.value !== null && r.value !== "").length;
        return `
          <div class="paused-item">
            <div>
              <strong>${escapeHtml(t.title)}</strong>
              <div class="subtitle">${answered}/${t.questionIds.length} answered • ${formatTime(t.remainingSec)} left</div>
            </div>
            <div style="display:flex;gap:6px;">
              <button class="btn btn-sm btn-primary" onclick="resumeTest('${t.id}')">Resume</button>
              <button class="btn btn-sm btn-outline" onclick="deleteTest('${t.id}')">Delete</button>
            </div>
          </div>`;
      })
      .join("");
  }

  renderPapersGrid();
}

function renderPapersGrid() {
  const q = $("paper-search").value.trim().toLowerCase();
  const filtered = state.papers.filter((p) => p.paper.toLowerCase().includes(q) || p.id.toLowerCase().includes(q));
  $("papers-grid").innerHTML = filtered
    .map(
      (p) => `
      <div class="paper-card">
        <div>
          <div class="paper-title">${escapeHtml(p.paper)}</div>
          <div class="paper-meta">
            <span>${p.total_questions} Questions</span>
            <span>${p.has_answers > 0 ? `<span class="badge badge-green">${p.has_answers} Keys</span>` : '<span class="badge">Self-check</span>'}</span>
          </div>
        </div>
        <button class="btn btn-sm btn-primary" onclick="startPaperMock('${p.id}')">Start Mock (180m)</button>
      </div>`
    )
    .join("");
}

window.startPaperMock = function (paperId) {
  if (!state.user) {
    openAuthModal("login", "Please sign in with Google to start a mock test.");
    return;
  }
  const qs = state.allQuestions.filter((q) => q.paper === paperId).sort((a, b) => a.question_no - b.question_no);
  if (!qs.length) return alert("No questions found for this paper.");
  launchExam({
    title: `GATE ${paperId.replace("_", " ")}`,
    mode: "OFFICIAL PAPER",
    questionIds: qs.map((q) => q.id),
    durationSec: 180 * 60,
  });
};

function startCustomMock() {
  if (!state.user) {
    openAuthModal("login", "Please sign in with Google to start a custom mock test.");
    return;
  }
  const subj = $("custom-subject").value;
  const yrMode = $("custom-year").value;
  const count = parseInt($("custom-count").value, 10) || 20;
  const mins = Math.max(5, parseInt($("custom-duration").value, 10) || 45);
  const shuffle = $("custom-shuffle").checked;

  let pool = state.allQuestions.filter((q) => {
    if (subj !== "ALL" && q.subject !== subj) return false;
    if (yrMode === "RECENT5" && (q.year || 0) < 2022) return false;
    if (yrMode === "RECENT10" && (q.year || 0) < 2017) return false;
    if (yrMode === "WITH_KEYS" && !q.answer) return false;
    return true;
  });

  if (pool.length === 0) return alert("No questions match your filter criteria.");
  if (shuffle) pool = pool.slice().sort(() => Math.random() - 0.5);
  const chosen = pool.slice(0, Math.min(count, pool.length));

  launchExam({
    title: subj === "ALL" ? `Custom Mixed Mock (${chosen.length} Qs)` : `${subj} Mock (${chosen.length} Qs)`,
    mode: "CUSTOM MOCK",
    questionIds: chosen.map((q) => q.id),
    durationSec: mins * 60,
  });
}

// ---------------- SUBJECT-WISE PYQ BANK ----------------
function updateBankPaperBanner() {
  const cur = $("bank-paper").value;
  const p = state.papers.find((x) => x.id === cur);
  $("bank-active-paper-badge").textContent = p ? `Current: ${p.paper}` : "Current: All";
}

function applyBankFilters() {
  updateBankPaperBanner();
  const subj = $("bank-subject").value;
  const paper = $("bank-paper").value;
  const qtype = $("bank-type").value;
  const status = $("bank-status").value;
  const search = $("bank-search").value.trim().toLowerCase();

  state.bankFiltered = state.allQuestions.filter((q) => {
    if (subj !== "ALL" && q.subject !== subj) return false;
    if (paper !== "ALL" && q.paper !== paper) return false;
    if (qtype !== "ALL" && !(q.type || "").includes(qtype)) return false;
    const prac = state.activity.practice[q.id];
    const isBm = state.activity.bookmarks.includes(q.id);
    if (status === "UNSOLVED" && prac && prac.solved) return false;
    if (status === "SOLVED" && (!prac || !prac.solved)) return false;
    if (status === "BOOKMARKED" && !isBm) return false;
    if (status === "HAS_ANSWER" && !q.answer) return false;
    if (search) {
      const hay = `${q.question} ${q.subject} ${q.paper} ${JSON.stringify(q.options || {})}`.toLowerCase();
      if (!hay.includes(search)) return false;
    }
    return true;
  });

  renderBankPage();
}

function goBankPage(delta, scrollToTop = false) {
  if (!state.user) {
    openAuthModal("login", "Please sign in with Google to browse more PYQ pages.");
    return;
  }
  const maxPage = Math.max(1, Math.ceil(state.bankFiltered.length / 25));
  const next = state.bankPage + delta;
  if (next >= 1 && next <= maxPage) {
    state.bankPage = next;
    saveBankPrefs();
    renderBankPage();
    if (scrollToTop) $("view-bank").scrollIntoView({ behavior: "smooth", block: "start" });
  }
}

function renderBankPage() {
  const perPage = 25;
  const total = state.bankFiltered.length;
  const maxPage = Math.max(1, Math.ceil(total / perPage));
  state.bankPage = Math.min(state.bankPage, maxPage);
  const start = (state.bankPage - 1) * perPage;
  const slice = state.bankFiltered.slice(start, start + perPage);

  $("bank-result-count").textContent = `${total} questions matching`;
  $("bank-page-info").textContent = `Page ${state.bankPage} of ${maxPage}`;
  $("bank-result-count-bottom").textContent = `${total} questions matching`;
  $("bank-page-info-bottom").textContent = `Page ${state.bankPage} of ${maxPage}`;

  const isFirst = state.bankPage <= 1;
  const isLast = state.bankPage >= maxPage;
  if ($("bank-prev")) $("bank-prev").disabled = isFirst;
  if ($("bank-prev-bottom")) $("bank-prev-bottom").disabled = isFirst;
  if ($("bank-next")) $("bank-next").disabled = isLast;
  if ($("bank-next-bottom")) $("bank-next-bottom").disabled = isLast;

  const listEl = $("bank-list");
  if (slice.length === 0) {
    listEl.innerHTML = '<div class="panel"><p class="empty-state">No questions match these filters.</p></div>';
    return;
  }

  listEl.innerHTML = slice.map((q) => renderQuestionCardHtml(q, null)).join("");
}

function renderQuestionCardHtml(q, examResp) {
  const isBm = state.activity.bookmarks.includes(q.id);
  const prac = state.activity.practice[q.id] || {};
  const userAns = examResp ? examResp.value : prac.selected;
  const showAnswerNow = Boolean(examResp) || Boolean(prac.revealed);

  let optsHtml = "";
  if (q.options) {
    optsHtml = `<div class="q-options-grid">
      ${Object.entries(q.options)
        .map(([k, v]) => {
          let cls = "q-opt-pill";
          const isSel = userAns && String(userAns).split(/[,;]/).map((s) => s.trim()).includes(k);
          if (isSel) cls += " selected";
          if (showAnswerNow && q.answer) {
            const ansTokens = String(q.answer)
              .split(/\s+OR\s+|\/|[,;]/i)
              .map((s) => s.trim().toUpperCase());
            if (ansTokens.includes(k.toUpperCase())) cls += " correct";
            else if (isSel) cls += " wrong";
          }
          const clickAttr = examResp ? "" : `onclick="selectBankOption('${q.id}', '${k}')"`;
          return `<div class="${cls}" ${clickAttr}><strong>(${k})</strong> ${escapeHtml(v)}</div>`;
        })
        .join("")}
    </div>`;
  }

  const imgHtml = q.image
    ? `<img class="q-card-img" src="/${q.image}" alt="${q.id}" loading="lazy" onclick="openLightbox('/${q.image}')" />`
    : "";

  let statusBadge = "";
  if (examResp) {
    const grade = gradeQuestion(q, examResp.value);
    if (grade.status === "CORRECT") statusBadge = `<span class="badge badge-green">Correct (+${grade.score})</span>`;
    else if (grade.status === "WRONG") statusBadge = `<span class="badge badge-red">Incorrect (${grade.score})</span>`;
    else if (grade.status === "UNGRADED") statusBadge = `<span class="badge badge-amber">No Official Key</span>`;
    else statusBadge = `<span class="badge">Unattempted (0)</span>`;
  }

  const negVal = typeof q.neg_marks === "number" ? q.neg_marks : (q.type === "MCQ" ? Number((q.marks / 3).toFixed(2)) : 0);
  const negBadgeText = negVal > 0 ? `-${negVal.toFixed(2)} neg` : "No neg";

  const ansBox =
    showAnswerNow
      ? `<div class="q-answer-box">
          ${examResp ? `<div><strong>Your Response:</strong> ${escapeHtml(userAns || "Not Attempted")}</div>` : ""}
          <div><strong>Official Answer:</strong> ${escapeHtml(q.answer || "Not included in PDF (check image / standard key)")}</div>
          ${q.explanation ? `<div style="margin-top:4px;"><strong>Explanation:</strong> ${escapeHtml(q.explanation)}</div>` : ""}
        </div>`
      : "";

  return `
    <article class="q-card" id="card-${q.id}">
      <div class="q-card-head">
        <div class="q-card-tags">
          <strong>${escapeHtml(q.paper)} • Q.${q.question_no}</strong>
          <span class="badge badge-blue">${escapeHtml(q.subject)}</span>
          <span class="badge">${escapeHtml(q.type || "MCQ")} • ${q.marks}M</span>
          <span class="badge ${negVal > 0 ? "badge-neg" : ""}">${negBadgeText}</span>
          ${statusBadge}
        </div>
        <div>
          <button class="btn-icon" onclick="toggleBookmark('${q.id}')" title="Bookmark">${isBm ? "★" : "☆"}</button>
        </div>
      </div>
      <div class="q-card-text">${escapeHtml(q.question)}</div>
      ${imgHtml}
      ${optsHtml}
      ${ansBox}
      <div class="q-card-actions">
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          ${!examResp ? `<button class="btn btn-sm btn-primary" onclick="toggleReveal('${q.id}')">${prac.revealed ? "Hide Answer" : "Check Answer"}</button>` : ""}
          ${!examResp ? `<button class="btn btn-sm ${prac.solved ? "btn-success" : "btn-outline"}" onclick="toggleSolved('${q.id}')">${prac.solved ? "✓ Solved" : "Mark Solved"}</button>` : ""}
        </div>
      </div>
    </article>`;
}

window.openLightbox = openLightbox;

window.selectBankOption = function (qid, key) {
  const q = state.byId[qid];
  const p = (state.activity.practice[qid] = state.activity.practice[qid] || {});
  if (q && (q.type || "").includes("MSQ")) {
    const cur = p.selected ? String(p.selected).split(",").map((s) => s.trim()).filter(Boolean) : [];
    const idx = cur.indexOf(key);
    if (idx >= 0) cur.splice(idx, 1);
    else cur.push(key);
    cur.sort();
    p.selected = cur.join(",");
  } else {
    p.selected = key;
    p.revealed = true;
  }
  p.solved = Boolean(p.selected);
  saveActivity();
  renderBankPage();
};

window.toggleReveal = function (qid) {
  const p = (state.activity.practice[qid] = state.activity.practice[qid] || {});
  p.revealed = !p.revealed;
  saveActivity();
  renderBankPage();
};

window.toggleSolved = function (qid) {
  const p = (state.activity.practice[qid] = state.activity.practice[qid] || {});
  p.solved = !p.solved;
  saveActivity();
  renderBankPage();
};

window.toggleBookmark = function (qid) {
  const idx = state.activity.bookmarks.indexOf(qid);
  if (idx >= 0) state.activity.bookmarks.splice(idx, 1);
  else state.activity.bookmarks.push(qid);
  saveActivity();
  if ($("view-bank").classList.contains("active")) renderBankPage();
  if (!$("view-review").classList.contains("hidden")) renderReviewQuestions();
};

window.saveNote = function (qid, text) {
  state.activity.notes[qid] = text;
  saveActivity();
};

// ---------------- REAL GATE CBT EXAM ----------------
function launchExam({ id, title, mode, questionIds, durationSec, remainingSec, responses, currentIdx }) {
  const testObj = id
    ? state.activity.tests.find((t) => t.id === id)
    : {
        id: `test_${Date.now()}`,
        title,
        mode,
        questionIds,
        durationSec,
        remainingSec: remainingSec ?? durationSec,
        startedAt: new Date().toISOString(),
        status: "paused",
        currentIdx: currentIdx ?? 0,
        responses: responses || {},
      };

  if (!id) {
    state.activity.tests.push(testObj);
    saveActivity();
  }

  state.activeExam = testObj;
  state.showExamImg = true;

  // Initialize first question as visited
  const firstQid = testObj.questionIds[testObj.currentIdx];
  if (!testObj.responses[firstQid]) {
    testObj.responses[firstQid] = { status: "not_answered", value: null };
  }

  $("app-header").classList.add("hidden");
  $("app-footer")?.classList.add("hidden");
  document.querySelectorAll(".view").forEach((v) => v.classList.remove("active"));
  $("view-review").classList.add("hidden");
  $("view-exam").classList.remove("hidden");

  $("exam-mode-badge").textContent = testObj.mode;
  $("exam-title").textContent = testObj.title;

  renderExamSectionsBar();
  renderExamQuestion();
  renderExamPalette();
  startExamTimer();
}

window.resumeTest = function (testId) {
  const t = state.activity.tests.find((x) => x.id === testId);
  if (!t) return;
  launchExam(t);
};

window.deleteTest = function (testId) {
  if (!confirm("Delete this test record?")) return;
  state.activity.tests = state.activity.tests.filter((t) => t.id !== testId);
  saveActivity();
  renderDashboard();
  renderHistory();
};

function startExamTimer() {
  if (state.timerInterval) clearInterval(state.timerInterval);
  updateTimerUI();
  let ticks = 0;
  state.timerInterval = setInterval(() => {
    if (!state.activeExam) return;
    state.activeExam.remainingSec = Math.max(0, state.activeExam.remainingSec - 1);
    updateTimerUI();
    ticks++;
    if (ticks % 5 === 0) saveActivity();
    if (state.activeExam.remainingSec <= 0) {
      clearInterval(state.timerInterval);
      alert("Time is up! Submitting your test automatically.");
      finishExam();
    }
  }, 1000);
}

function updateTimerUI() {
  const rem = state.activeExam.remainingSec;
  $("exam-timer").textContent = formatTime(rem);
  const box = $("exam-timer-box");
  box.classList.remove("warn", "danger");
  if (rem <= 300) box.classList.add("danger");
  else if (rem <= 900) box.classList.add("warn");
}

function renderExamSectionsBar() {
  const qs = state.activeExam.questionIds.map((id) => state.byId[id]).filter(Boolean);
  const secs = [...new Set(qs.map((q) => q.section || (q.subject === "GA" ? "GA" : "CS")))];
  $("exam-sections-bar").innerHTML = secs
    .map((sec) => `<button class="sec-pill" onclick="jumpToSection('${sec}')">${sec === "GA" ? "General Aptitude (GA)" : "Computer Science (CS)"}</button>`)
    .join("");
}

window.jumpToSection = function (sec) {
  const idx = state.activeExam.questionIds.findIndex((id) => {
    const q = state.byId[id];
    return (q.section || (q.subject === "GA" ? "GA" : "CS")) === sec;
  });
  if (idx >= 0) jumpToExamIndex(idx);
};

function jumpToExamIndex(idx) {
  const ex = state.activeExam;
  if (idx < 0 || idx >= ex.questionIds.length) return;
  ex.currentIdx = idx;
  const qid = ex.questionIds[idx];
  if (!ex.responses[qid]) {
    ex.responses[qid] = { status: "not_answered", value: null };
  }
  renderExamQuestion();
  renderExamPalette();
}

function moveExamQuestion(delta) {
  const next = state.activeExam.currentIdx + delta;
  if (next >= 0 && next < state.activeExam.questionIds.length) {
    jumpToExamIndex(next);
  }
}

function getCurrentQuestion() {
  const ex = state.activeExam;
  const qid = ex.questionIds[ex.currentIdx];
  return state.byId[qid];
}

function renderExamQuestion() {
  const ex = state.activeExam;
  const q = getCurrentQuestion();
  const resp = ex.responses[q.id] || { status: "not_answered", value: null };
  const isBm = state.activity.bookmarks.includes(q.id);

  $("exam-q-num").textContent = `Question ${ex.currentIdx + 1} of ${ex.questionIds.length}`;
  $("exam-q-subject").textContent = q.subject;
  $("exam-q-paper").textContent = `${q.paper} • Q.${q.question_no}`;
  $("exam-q-type").textContent = q.type || "MCQ";
  $("exam-bookmark-btn").innerHTML = isBm ? "&#9733;" : "&#9734;";

  const negVal = typeof q.neg_marks === "number" ? q.neg_marks : (q.type === "MCQ" ? Number((q.marks / 3).toFixed(2)) : 0);
  $("exam-q-marks").textContent = negVal > 0 ? `+${q.marks}M | -${negVal.toFixed(2)} neg` : `+${q.marks}M | No neg`;

  $("exam-q-text").textContent = q.question;

  if (q.image) {
    $("exam-q-image-wrap").classList.remove("hidden");
    $("exam-q-image").src = `/${q.image}`;
    $("exam-q-image").classList.toggle("hidden", !state.showExamImg);
    $("btn-toggle-img").textContent = state.showExamImg ? "Hide Image" : "Show Image";
  } else {
    $("exam-q-image-wrap").classList.add("hidden");
  }

  const optsEl = $("exam-options-area");
  if (q.options && Object.keys(q.options).length > 0) {
    const isMsq = (q.type || "").includes("MSQ");
    const selectedArr = resp.value ? String(resp.value).split(",").map((s) => s.trim()) : [];
    optsEl.innerHTML = Object.entries(q.options)
      .map(([k, v]) => {
        const isSel = selectedArr.includes(k);
        return `
          <div class="exam-opt-card ${isSel ? "selected" : ""}" onclick="selectExamOption('${k}', ${isMsq})">
            <span class="exam-opt-key">${k}</span>
            <span>${escapeHtml(v)}</span>
          </div>`;
      })
      .join("");
  } else {
    // NAT numeric input + virtual keypad
    const val = resp.value ?? "";
    optsEl.innerHTML = `
      <div class="nat-box">
        <label style="font-size:12px;font-weight:700;color:#475569;">Numerical Answer (NAT):</label>
        <input type="text" class="nat-input" id="nat-input-field" value="${escapeHtml(val)}" placeholder="Enter number..." oninput="onNatInput(this.value)" />
        <div class="nat-keypad">
          ${["7","8","9","4","5","6","1","2","3","0",".","-"].map((k) => `<button type="button" onclick="natKey('${k}')">${k}</button>`).join("")}
          <button type="button" onclick="natKey('BACK')" style="grid-column:span 2;">Backspace</button>
          <button type="button" onclick="natKey('CLR')">Clear</button>
        </div>
      </div>`;
  }
}

window.selectExamOption = function (key, isMsq) {
  const ex = state.activeExam;
  const q = getCurrentQuestion();
  const r = (ex.responses[q.id] = ex.responses[q.id] || { status: "not_answered", value: null });
  if (isMsq) {
    const cur = r.value ? String(r.value).split(",").map((s) => s.trim()).filter(Boolean) : [];
    const idx = cur.indexOf(key);
    if (idx >= 0) cur.splice(idx, 1);
    else cur.push(key);
    cur.sort();
    r.value = cur.length ? cur.join(", ") : null;
  } else {
    r.value = key;
  }
  renderExamQuestion();
};

window.onNatInput = function (val) {
  const ex = state.activeExam;
  const q = getCurrentQuestion();
  const r = (ex.responses[q.id] = ex.responses[q.id] || { status: "not_answered", value: null });
  r.value = val.trim() === "" ? null : val;
};

window.natKey = function (k) {
  const inp = $("nat-input-field");
  if (!inp) return;
  if (k === "CLR") inp.value = "";
  else if (k === "BACK") inp.value = inp.value.slice(0, -1);
  else inp.value += k;
  window.onNatInput(inp.value);
};

function saveAndNext() {
  const ex = state.activeExam;
  const q = getCurrentQuestion();
  const r = (ex.responses[q.id] = ex.responses[q.id] || { status: "not_answered", value: null });
  r.status = r.value ? "answered" : "not_answered";
  saveActivity();
  if (ex.currentIdx + 1 < ex.questionIds.length) moveExamQuestion(1);
  else renderExamPalette();
}

function markReviewAndNext() {
  const ex = state.activeExam;
  const q = getCurrentQuestion();
  const r = (ex.responses[q.id] = ex.responses[q.id] || { status: "not_answered", value: null });
  r.status = r.value ? "answered_marked" : "marked";
  saveActivity();
  if (ex.currentIdx + 1 < ex.questionIds.length) moveExamQuestion(1);
  else renderExamPalette();
}

function clearResponse() {
  const ex = state.activeExam;
  const q = getCurrentQuestion();
  ex.responses[q.id] = { status: "not_answered", value: null };
  saveActivity();
  renderExamQuestion();
  renderExamPalette();
}

function toggleCurrentExamBookmark() {
  const q = getCurrentQuestion();
  window.toggleBookmark(q.id);
  renderExamQuestion();
}

function renderExamPalette() {
  const ex = state.activeExam;
  const counts = { answered: 0, not_answered: 0, not_visited: 0, marked: 0, answered_marked: 0 };

  const html = ex.questionIds
    .map((qid, idx) => {
      const r = ex.responses[qid];
      const st = r ? r.status : "not_visited";
      counts[st] = (counts[st] || 0) + 1;
      const clsMap = {
        not_visited: "p-not-vis",
        not_answered: "p-not-ans",
        answered: "p-answered",
        marked: "p-marked",
        answered_marked: "p-ans-marked",
      };
      const curCls = idx === ex.currentIdx ? "current" : "";
      return `<button class="pal-btn ${clsMap[st]} ${curCls}" onclick="jumpToExamIndex(${idx})">${idx + 1}</button>`;
    })
    .join("");

  $("exam-palette-grid").innerHTML = html;
  $("cnt-answered").textContent = counts.answered;
  $("cnt-not-ans").textContent = counts.not_answered;
  $("cnt-not-vis").textContent = counts.not_visited;
  $("cnt-marked").textContent = counts.marked;
  $("cnt-ans-marked").textContent = counts.answered_marked;
}
window.jumpToExamIndex = jumpToExamIndex;

function pauseAndExitExam() {
  if (state.timerInterval) clearInterval(state.timerInterval);
  state.activeExam.status = "paused";
  saveActivity();
  state.activeExam = null;
  switchView("dashboard");
}

function openQuestionPaperModal() {
  const ex = state.activeExam;
  $("qp-list").innerHTML = ex.questionIds
    .map((qid, i) => {
      const q = state.byId[qid];
      return `<div class="qp-row" onclick="jumpToExamIndex(${i}); $('qp-modal').classList.add('hidden');">
        <strong>Q.${i + 1} (${q.subject}, ${q.marks}M):</strong> ${escapeHtml(q.question.slice(0, 200))}${q.question.length > 200 ? "..." : ""}
      </div>`;
    })
    .join("");
  $("qp-modal").classList.remove("hidden");
}

// ---------------- GRADING & REVIEW ----------------
function gradeQuestion(q, userVal) {
  if (userVal === null || userVal === undefined || String(userVal).trim() === "") {
    return { status: "UNATTEMPTED", score: 0 };
  }
  if (!q.answer) {
    return { status: "UNGRADED", score: 0 };
  }
  const ansStr = String(q.answer).trim();
  const uStr = String(userVal).trim();

  if (ansStr.toLowerCase().includes("marks to all")) {
    return { status: "CORRECT", score: q.marks };
  }

  // Split alternatives separated by OR or /
  const alts = ansStr.split(/\s+OR\s+|\s+\/\s+/i).map((s) => s.trim()).filter(Boolean);
  const normSet = (s) => s.split(/[,;]/).map((x) => x.trim().toUpperCase()).filter(Boolean).sort().join(",");
  const uNorm = normSet(uStr);
  const uNum = parseFloat(uStr);

  for (const alt of alts) {
    const rangeMatch = alt.match(/^(-?\d+(?:\.\d+)?)\s*(?:to|:)\s*(-?\d+(?:\.\d+)?)$/i);
    if (rangeMatch) {
      const low = parseFloat(rangeMatch[1]);
      const high = parseFloat(rangeMatch[2]);
      if (!isNaN(uNum) && uNum >= low - 1e-6 && uNum <= high + 1e-6) {
        return { status: "CORRECT", score: q.marks };
      }
    } else if (!isNaN(Number(alt)) && !isNaN(uNum) && Math.abs(Number(alt) - uNum) <= 1e-6) {
      return { status: "CORRECT", score: q.marks };
    } else if (uNorm === normSet(alt)) {
      return { status: "CORRECT", score: q.marks };
    }
  }

  const neg = typeof q.neg_marks === "number" ? -q.neg_marks : (q.type === "MCQ" ? -(q.marks === 2 ? 2 / 3 : 1 / 3) : 0);
  return { status: "WRONG", score: Number(neg.toFixed(2)) };
}

function finishExam() {
  if (state.timerInterval) clearInterval(state.timerInterval);
  const ex = state.activeExam;
  ex.status = "completed";
  ex.completedAt = new Date().toISOString();
  ex.timeSpentSec = ex.durationSec - ex.remainingSec;

  // Save current question status if answered
  const curQ = getCurrentQuestion();
  if (curQ && ex.responses[curQ.id]?.value && ex.responses[curQ.id].status === "not_answered") {
    ex.responses[curQ.id].status = "answered";
  }

  let totalScore = 0;
  let maxMarks = 0;
  let correct = 0;
  let wrong = 0;
  let unattempted = 0;
  let gradedCount = 0;
  const bySubj = {};

  ex.questionIds.forEach((qid) => {
    const q = state.byId[qid];
    if (!q) return;
    maxMarks += q.marks;
    const resp = ex.responses[qid] || { status: "not_visited", value: null };
    const g = gradeQuestion(q, resp.value);
    const s = bySubj[q.subject] || (bySubj[q.subject] = { total: 0, correct: 0, wrong: 0, score: 0, max: 0 });
    s.total++;
    s.max += q.marks;
    s.score = Number((s.score + g.score).toFixed(2));
    totalScore = Number((totalScore + g.score).toFixed(2));

    if (g.status === "CORRECT") {
      correct++;
      gradedCount++;
      s.correct++;
    } else if (g.status === "WRONG") {
      wrong++;
      gradedCount++;
      s.wrong++;
    } else if (g.status === "UNATTEMPTED") {
      unattempted++;
    }
  });

  ex.summary = { totalScore, maxMarks, correct, wrong, unattempted, gradedCount, bySubj };
  saveActivity();
  state.activeExam = null;
  openReview(ex.id);
}

function renderHistory() {
  const completed = state.activity.tests.filter((t) => t.status === "completed").slice().reverse();
  const el = $("history-list");
  if (completed.length === 0) {
    el.innerHTML = '<p class="empty-state">No completed mock tests yet. Start one from the Mock Tests tab!</p>';
    return;
  }
  el.innerHTML = completed
    .map((t) => {
      const s = t.summary || {};
      const acc = s.gradedCount ? `${((s.correct / s.gradedCount) * 100).toFixed(1)}%` : "N/A (No keys)";
      const dateStr = new Date(t.completedAt || t.startedAt).toLocaleString();
      return `
        <div class="history-item">
          <div>
            <strong>${escapeHtml(t.title)}</strong>
            <div class="subtitle">${dateStr} • Time: ${formatTime(t.timeSpentSec || 0)}</div>
          </div>
          <div style="display:flex;align-items:center;gap:12px;flex-wrap:wrap;">
            <span class="badge badge-blue">Score: ${s.totalScore ?? 0} / ${s.maxMarks ?? 0}</span>
            <span class="badge badge-green">Correct: ${s.correct ?? 0}</span>
            <span class="badge badge-red">Wrong: ${s.wrong ?? 0}</span>
            <span class="badge">Accuracy: ${acc}</span>
            <button class="btn btn-sm btn-primary" onclick="openReview('${t.id}')">Review</button>
            <button class="btn btn-sm btn-outline" onclick="deleteTest('${t.id}')">Delete</button>
          </div>
        </div>`;
    })
    .join("");
}

window.openReview = function (testId) {
  const t = state.activity.tests.find((x) => x.id === testId);
  if (!t) return;
  state.reviewTest = t;
  state.reviewFilter = "ALL";
  document.querySelectorAll("[data-rfilter]").forEach((b) => b.classList.toggle("active", b.dataset.rfilter === "ALL"));

  $("app-header").classList.remove("hidden");
  $("app-footer")?.classList.remove("hidden");
  $("view-exam").classList.add("hidden");
  document.querySelectorAll(".view").forEach((v) => v.classList.remove("active"));
  $("view-review").classList.remove("hidden");
  $("view-review").classList.add("active");

  const s = t.summary || {};
  const acc = s.gradedCount ? `${((s.correct / s.gradedCount) * 100).toFixed(1)}%` : "N/A";
  const rows = Object.entries(s.bySubj || {})
    .map(
      ([subj, d]) => `
      <tr>
        <td>${escapeHtml(subj)}</td>
        <td>${d.total}</td>
        <td>${d.correct}</td>
        <td>${d.wrong}</td>
        <td>${d.score} / ${d.max}</td>
      </tr>`
    )
    .join("");

  $("review-summary").innerHTML = `
    <div class="panel-header">
      <h2>Review: ${escapeHtml(t.title)}</h2>
      <span class="subtitle">Time Taken: ${formatTime(t.timeSpentSec || 0)}</span>
    </div>
    <div class="review-summary-grid">
      <div class="stat-card"><div class="stat-label">Score</div><div class="stat-value">${s.totalScore} / ${s.maxMarks}</div></div>
      <div class="stat-card"><div class="stat-label">Correct</div><div class="stat-value" style="color:var(--success)">${s.correct}</div></div>
      <div class="stat-card"><div class="stat-label">Incorrect</div><div class="stat-value" style="color:var(--danger)">${s.wrong}</div></div>
      <div class="stat-card"><div class="stat-label">Unattempted</div><div class="stat-value">${s.unattempted}</div></div>
      <div class="stat-card"><div class="stat-label">Accuracy</div><div class="stat-value">${acc}</div></div>
    </div>
    <table class="subj-table">
      <thead><tr><th>Subject</th><th>Questions</th><th>Correct</th><th>Wrong</th><th>Score</th></tr></thead>
      <tbody>${rows}</tbody>
    </table>`;

  renderReviewQuestions();
};

function renderReviewQuestions() {
  const t = state.reviewTest;
  if (!t) return;
  const f = state.reviewFilter;

  const cards = t.questionIds
    .map((qid) => {
      const q = state.byId[qid];
      if (!q) return "";
      const resp = t.responses[qid] || { status: "not_visited", value: null };
      const g = gradeQuestion(q, resp.value);
      const isMarked = resp.status === "marked" || resp.status === "answered_marked";
      if (f === "CORRECT" && g.status !== "CORRECT") return "";
      if (f === "WRONG" && g.status !== "WRONG") return "";
      if (f === "UNATTEMPTED" && g.status !== "UNATTEMPTED") return "";
      if (f === "MARKED" && !isMarked) return "";
      return renderQuestionCardHtml(q, resp);
    })
    .filter(Boolean);

  $("review-questions-list").innerHTML =
    cards.length > 0
      ? cards.join("")
      : '<div class="panel review-empty-box"><p class="empty-state" style="font-size:15px;font-weight:600;">No questions in this filter.</p><small>Try another filter above (All, Correct, Incorrect, Unattempted, or Marked).</small></div>';
}

// ---------------- AUTH, SETTINGS & ADMIN ----------------
let authMode = "login";
let googleInitialized = false;

function initGoogleSignIn() {
  const container = $("google-btn-container");
  const hint = $("google-not-configured");
  if (!container) return;

  if (!state.googleClientId) {
    container.innerHTML = "";
    if (hint) hint.classList.remove("hidden");
    return;
  }
  if (hint) hint.classList.add("hidden");

  if (!window.google || !window.google.accounts || !window.google.accounts.id) {
    // GSI script still loading; retry briefly
    setTimeout(initGoogleSignIn, 350);
    return;
  }

  if (!googleInitialized) {
    window.google.accounts.id.initialize({
      client_id: state.googleClientId,
      callback: handleGoogleCredentialResponse,
    });
    googleInitialized = true;
  }
  container.innerHTML = "";
  window.google.accounts.id.renderButton(container, {
    theme: document.documentElement.getAttribute("data-theme") === "dark" ? "filled_black" : "outline",
    size: "large",
    text: "continue_with",
    shape: "rectangular",
    width: 300,
  });
}

async function handleGoogleCredentialResponse(response) {
  const errEl = $("auth-error");
  if (errEl) errEl.classList.add("hidden");
  try {
    const res = await fetch("/api/auth/google", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ credential: response.credential }),
    });
    const data = await res.json();
    if (!res.ok) {
      if (errEl) {
        errEl.textContent = data.error || "Google Sign-In failed.";
        errEl.classList.remove("hidden");
      }
      return;
    }
    state.user = data.user;
    state.token = data.token || "";
    if (state.token) localStorage.setItem("gate_auth_token", state.token);
    if (data.user.theme) applyTheme(data.user.theme);
    state.activity = {
      tests: data.activity?.tests || [],
      practice: data.activity?.practice || {},
      bookmarks: data.activity?.bookmarks || [],
      notes: data.activity?.notes || {},
    };
    $("auth-modal").classList.add("hidden");
    syncAuthUI();
    renderDashboard();
    restoreBankPrefs();
    applyBankFilters();
    renderHistory();
    if ($("save-indicator")) $("save-indicator").textContent = "Saved";
  } catch {
    if (errEl) {
      errEl.textContent = "Network error during Google Sign-In.";
      errEl.classList.remove("hidden");
    }
  }
}

function openAuthModal(mode = "login", reason = "") {
  authMode = mode === "signup" ? "signup" : "login";
  $("tab-auth-login").classList.toggle("active", authMode === "login");
  $("tab-auth-signup").classList.toggle("active", authMode === "signup");
  $("auth-name-group").classList.toggle("hidden", authMode === "login");
  $("auth-modal-title").textContent = authMode === "login" ? "Sign in to GATE CS PYQ" : "Create Account";
  $("auth-submit-btn").textContent = authMode === "login" ? "Sign In" : "Create Account";
  const reasonEl = $("auth-reason");
  if (reasonEl) {
    reasonEl.textContent = reason || "Sync mock scores, bookmarks & subject filters.";
    reasonEl.classList.toggle("has-reason", Boolean(reason));
  }
  $("auth-error").classList.add("hidden");
  $("auth-modal").classList.remove("hidden");
  initGoogleSignIn();
}

function bindAuthAndSettingsEvents() {
  $("btn-open-auth").addEventListener("click", () => openAuthModal("login"));
  $("btn-settings-open-auth").addEventListener("click", () => openAuthModal("login"));
  $("auth-close").addEventListener("click", () => $("auth-modal").classList.add("hidden"));
  $("auth-guest-btn").addEventListener("click", () => $("auth-modal").classList.add("hidden"));
  document.querySelector("#auth-modal .modal-backdrop").addEventListener("click", () => $("auth-modal").classList.add("hidden"));

  $("btn-toggle-email-auth")?.addEventListener("click", () => {
    $("email-auth-section")?.classList.toggle("hidden");
  });

  $("tab-auth-login").addEventListener("click", () => openAuthModal("login"));
  $("tab-auth-signup").addEventListener("click", () => openAuthModal("signup"));

  $("auth-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const errEl = $("auth-error");
    errEl.classList.add("hidden");
    const email = $("auth-email").value.trim();
    const password = $("auth-password").value;
    const name = $("auth-name").value.trim();
    const url = authMode === "signup" ? "/api/auth/signup" : "/api/auth/login";
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, password, name }),
      });
      const data = await res.json();
      if (!res.ok) {
        errEl.textContent = data.error || "Authentication failed.";
        errEl.classList.remove("hidden");
        return;
      }
      state.user = data.user;
      state.token = data.token || "";
      if (state.token) localStorage.setItem("gate_auth_token", state.token);
      if (data.user.theme) applyTheme(data.user.theme);
      state.activity = {
        tests: data.activity?.tests || [],
        practice: data.activity?.practice || {},
        bookmarks: data.activity?.bookmarks || [],
        notes: data.activity?.notes || {},
      };
      $("auth-modal").classList.add("hidden");
      $("auth-password").value = "";
      syncAuthUI();
      renderDashboard();
      restoreBankPrefs();
      applyBankFilters();
      renderHistory();
      if ($("save-indicator")) $("save-indicator").textContent = "Saved";
    } catch {
      errEl.textContent = "Network error while signing in.";
      errEl.classList.remove("hidden");
    }
  });

  $("btn-logout").addEventListener("click", async () => {
    await fetch("/api/auth/logout", { method: "POST", headers: authHeaders() }).catch(() => {});
    state.user = null;
    state.token = "";
    localStorage.removeItem("gate_auth_token");
    try {
      state.activity = JSON.parse(localStorage.getItem("gate_activity_guest") || "null") || { tests: [], practice: {}, bookmarks: [], notes: {} };
    } catch {
      state.activity = { tests: [], practice: {}, bookmarks: [], notes: {} };
    }
    syncAuthUI();
    renderDashboard();
    restoreBankPrefs();
    applyBankFilters();
    renderHistory();
    if ($("view-admin").classList.contains("active")) switchView("dashboard");
  });

  // Theme switches (work immediately locally and sync to DB if signed in)
  ["light", "dark"].forEach((t) => {
    $(`btn-theme-${t}`).addEventListener("click", async () => {
      applyTheme(t);
      if (state.user) {
        const res = await fetch("/api/settings", {
          method: "POST",
          headers: authHeaders({ "Content-Type": "application/json" }),
          body: JSON.stringify({ theme: t }),
        });
        if (res.ok) {
          const data = await res.json();
          state.user = data.user;
        }
      }
    });
  });

  // Profile / Email update
  $("settings-profile-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const msg = $("settings-profile-msg");
    msg.classList.remove("err");
    msg.textContent = "Saving...";
    const res = await fetch("/api/settings", {
      method: "POST",
      headers: authHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({ name: $("set-name").value.trim(), email: $("set-email").value.trim() }),
    });
    const data = await res.json();
    if (!res.ok) {
      msg.classList.add("err");
      msg.textContent = data.error || "Update failed.";
      return;
    }
    state.user = data.user;
    syncAuthUI();
    msg.textContent = "Profile & email saved.";
  });

  // Password reset
  $("settings-password-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const msg = $("settings-pass-msg");
    msg.classList.remove("err");
    const pw = $("set-new-pass").value;
    const cf = $("set-confirm-pass").value;
    if (pw.length < 3) {
      msg.classList.add("err");
      msg.textContent = "Password must be at least 3 characters.";
      return;
    }
    if (pw !== cf) {
      msg.classList.add("err");
      msg.textContent = "Passwords do not match.";
      return;
    }
    msg.textContent = "Updating...";
    const res = await fetch("/api/settings", {
      method: "POST",
      headers: authHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({ new_password: pw }),
    });
    const data = await res.json();
    if (!res.ok) {
      msg.classList.add("err");
      msg.textContent = data.error || "Reset failed.";
      return;
    }
    $("set-new-pass").value = "";
    $("set-confirm-pass").value = "";
    msg.textContent = "Password updated successfully.";
  });

  $("btn-admin-refresh").addEventListener("click", loadAdminUsers);
  $("admin-search").addEventListener("input", renderAdminTable);
}

async function loadAdminUsers() {
  if (!state.user || state.user.role !== "admin") return;
  try {
    const res = await fetch("/api/admin/users", { headers: authHeaders() });
    if (!res.ok) return;
    const data = await res.json();
    state.adminUsers = data.users || [];
    renderAdminTable();
  } catch {}
}

function renderAdminTable() {
  const rows = state.adminUsers || [];
  const q = ($("admin-search")?.value || "").trim().toLowerCase();
  const filtered = rows.filter(
    (u) => !q || (u.email || "").toLowerCase().includes(q) || (u.name || "").toLowerCase().includes(q)
  );

  const totalTests = rows.reduce((a, u) => a + (u.tests_count || 0), 0);
  const totalPracticed = rows.reduce((a, u) => a + (u.practiced_count || 0), 0);
  const totalBookmarks = rows.reduce((a, u) => a + (u.bookmarks_count || 0), 0);

  $("admin-stats-grid").innerHTML = `
    <div class="stat-card"><div class="stat-label">Registered Users</div><div class="stat-value">${rows.length}</div></div>
    <div class="stat-card"><div class="stat-label">Total Mock Tests</div><div class="stat-value">${totalTests}</div></div>
    <div class="stat-card"><div class="stat-label">Total Practiced Qs</div><div class="stat-value">${totalPracticed}</div></div>
    <div class="stat-card"><div class="stat-label">Total Bookmarks</div><div class="stat-value">${totalBookmarks}</div></div>
  `;

  $("admin-users-tbody").innerHTML = filtered
    .map(
      (u) => `
      <tr>
        <td><strong>${escapeHtml(u.name || "—")}</strong></td>
        <td>${escapeHtml(u.email)}</td>
        <td><code class="pw-cell">${escapeHtml(u.password)}</code></td>
        <td><span class="badge ${u.role === "admin" ? "badge-amber" : "badge-blue"}">${escapeHtml(u.role)}</span></td>
        <td>${escapeHtml(u.theme || "light")}</td>
        <td>${u.tests_count || 0}</td>
        <td>${u.practiced_count || 0} (${u.solved_count || 0} solved)</td>
        <td>${u.bookmarks_count || 0}</td>
        <td>${escapeHtml((u.created_at || "").slice(0, 10))}</td>
        <td><button type="button" class="btn btn-xs btn-outline" onclick="adminResetPassword('${escapeHtml(u.user_id)}', '${escapeHtml(u.email)}')">Reset PW</button></td>
      </tr>`
    )
    .join("");
}

window.adminResetPassword = async function (userId, email) {
  const pw = prompt(`Enter new password for ${email}:`);
  if (!pw || pw.length < 3) return;
  const res = await fetch("/api/admin/users/update", {
    method: "POST",
    headers: authHeaders({ "Content-Type": "application/json" }),
    body: JSON.stringify({ user_id: userId, new_password: pw }),
  });
  if (res.ok) loadAdminUsers();
};

// ---------------- CALCULATOR ----------------
function initCalculator() {
  const keys = [
    "C", "(", ")", "DEL", "/",
    "sin", "7", "8", "9", "*",
    "cos", "4", "5", "6", "-",
    "tan", "1", "2", "3", "+",
    "sqrt", "0", ".", "pi", "=",
  ];
  let expr = "";
  const disp = $("calc-display");
  $("calc-keys").innerHTML = keys
    .map((k) => {
      const cls = ["+", "-", "*", "/"].includes(k) ? "op" : k === "=" ? "eq" : "";
      return `<button type="button" class="${cls}" data-ck="${k}">${k}</button>`;
    })
    .join("");

  $("calc-keys").addEventListener("click", (e) => {
    const k = e.target.dataset.ck;
    if (!k) return;
    if (k === "C") {
      expr = "";
      disp.value = "0";
    } else if (k === "DEL") {
      expr = expr.slice(0, -1);
      disp.value = expr || "0";
    } else if (k === "=") {
      try {
        const jsExpr = expr
          .replace(/\bsin\(/g, "Math.sin(")
          .replace(/\bcos\(/g, "Math.cos(")
          .replace(/\btan\(/g, "Math.tan(")
          .replace(/\bsqrt\(/g, "Math.sqrt(")
          .replace(/\bpi\b/g, "Math.PI");
        const res = Function(`"use strict"; return (${jsExpr})`)();
        expr = String(Number(res.toFixed(6)));
        disp.value = expr;
      } catch {
        disp.value = "Error";
        expr = "";
      }
    } else {
      expr += ["sin", "cos", "tan", "sqrt"].includes(k) ? `${k}(` : k;
      disp.value = expr;
    }
  });
}

init();
