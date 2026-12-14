(function () {
  var CFG = window.AI_OFFICE_CONFIG || {};
  var BASE = (CFG.RELAY_BASE_URL || "").replace(/\/+$/, "");
  var CLIENT_ID = CFG.GOOGLE_CLIENT_ID || "";

  var SS_TOKEN = "ai_office_token";
  var SS_EMAIL = "ai_office_email";
  var SS_TURNS_ALL = "ai_office_turns_all";
  var SS_TURNS_CUSTOM = "ai_office_turns_custom";
  var LS_CLEANED_ALL = "ai_office_cleaned_all";        // "정리"는 새로고침·재접속 후에도 유지(localStorage)
  var LS_CLEANED_CUSTOM = "ai_office_cleaned_custom";
  var LEGACY_HIDDEN_ALL = "ai_office_hidden_all";      // 예전 sessionStorage 방식 → 마이그레이션용
  var LEGACY_HIDDEN_CUSTOM = "ai_office_hidden_custom";
  var LS_ACTIVE = "ai_office_active_agents";
  var LS_ROOMS = "ai_office_custom_rooms";
  var LS_CUR_ROOM = "ai_office_cur_room";

  var ALL_AGENTS = ["agent-room", "pickle", "gemini", "dot", "groq"];
  var AGENT_META = {
    "agent-room": { cls: "muse", name: "메타 뮤즈", short: "뮤즈", ico: "🎧", init: "뮤" },
    "pickle": { cls: "pickle", name: "피클 AI", short: "피클", ico: "🥒", init: "피" },
    "gemini": { cls: "gemini", name: "Gemini", short: "Gemini", ico: "✨", init: "제" },
    "dot": { cls: "dot", name: "ChatGPT Dot", short: "Dot", ico: "⚫", init: "D" },
    "groq": { cls: "groq", name: "Groq", short: "Groq", ico: "⚡", init: "G" },
    "boss": { cls: "boss", name: "사장님", short: "사장님", ico: "👑", init: "사" }
  };

  var TASK_STATUSES = [
    { id: "todo", label: "대기", ico: "🕒" },
    { id: "in_progress", label: "진행 중", ico: "⚙️" },
    { id: "pending_approval", label: "결재 대기", ico: "📝" },
    { id: "hold", label: "보류", ico: "🔁" },
    { id: "done", label: "완료", ico: "✅" }
  ];
  var STATUS_HINT = {
    todo: "▶ 진행 지시로 담당 AI에게 작업을 배달합니다",
    in_progress: "끝나면 자동으로 결재 대기로 올라갑니다",
    pending_approval: "결재함에서 승인=완료, 반려=보류",
    hold: "보완 사항을 반영해 다시 진행할 수 있습니다",
    done: "사장님 승인까지 끝난 업무입니다"
  };
  var APPROVAL_LABEL = { approved: "✅ 승인", rejected: "❌ 반려", revision_requested: "✏️ 수정 지시", pending: "⏳ 결재 대기" };
  var PAYROLL = [
    { id: "pickle", ico: "🥒", name: "피클", cost: "무료" },
    { id: "agent-room", ico: "🎧", name: "뮤즈", cost: "무료" },
    { id: "gemini", ico: "✨", name: "Gemini", cost: "무료" },
    { id: "dot", ico: "⚫", name: "ChatGPT Dot", cost: "월 $20 (Plus)" },
    { id: "groq", ico: "⚡", name: "Groq", cost: "무료" }
  ];
  /* 서버(릴레이)가 AI에게 전달하려고 사장님 지시문 뒤에 덧붙이는 '자동 주입' 블록 헤더들.
     원본 데이터는 그대로 두고, 화면에 그릴 때만 이 지점부터 잘라낸다. */
  var INJECT_MARKERS = [
    "[업무 데이터베이스",
    "[회사 공통 지식창고",
    "[🎯 본인 KPI",
    "[사장님 직원 평가 피드백",
    "[최근 회의 결론",
    "[총괄 비서(",
    "[직전 의견 (",
    "[참고: 이전 턴",
    "[⚡ 사장님 실시간 추가 지시",
    "[지연 도착 의견"
  ];
  /* 회사명이 붙는 업무 DB 헤더(예: [Jun's International · 업무 데이터베이스 · 자동 주입]) */
  var INJECT_HEAD_RE = /\[[^\]\n]{0,40}업무 데이터베이스[^\]\n]{0,30}\]/;
  var BRIEF_SECTIONS = [
    ["kdp", "📚 KDP"],
    ["trading", "📈 자동매매"],
    ["approvals", "📝 결재"],
    ["tasks", "🗂️ 업무"],
    ["priority", "🎯 오늘 우선순위"]
  ];
  var LIB_CATEGORIES = { deliverable: "산출물", guide: "가이드", link: "링크", template: "템플릿" };

  function loadJson(key, fallback) {
    try {
      var raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch (_) { return fallback; }
  }

  /* ---------- "정리" 기록: { at: 이 시각 이전 대화 숨김, meetings: 진행 중이라 남길 회의 } ---------- */
  function normalizeClean(raw) {
    if (raw === null || raw === undefined || raw === "") return null;
    var val = raw;
    if (typeof raw === "string") {
      var s = raw.trim();
      if (!s) return null;
      if (s.charAt(0) === "{") {
        try { val = JSON.parse(s); } catch (_) { val = s; }
      } else {
        val = { at: s, meetings: [] };          // 예전 방식(시각 문자열만 저장)
      }
    }
    if (typeof val === "string") return val ? { at: val, meetings: [] } : null;
    if (!val || typeof val !== "object") return null;
    var at = String(val.at || val.cleaned_at || val.hidden_at || "");
    if (!at) return null;
    var ids = Array.isArray(val.meetings) ? val.meetings
      : (Array.isArray(val.keep_meetings) ? val.keep_meetings : []);
    return { at: at, meetings: ids.map(String) };
  }

  function loadCleanedCustom() {
    var map = loadJson(LS_CLEANED_CUSTOM, null);
    if (!map || typeof map !== "object" || Array.isArray(map)) map = {};
    var legacy = loadJson(LEGACY_HIDDEN_CUSTOM, null);
    if (legacy && typeof legacy === "object" && !Array.isArray(legacy)) {
      Object.keys(legacy).forEach(function (k) {
        if (!map[k] && legacy[k]) map[k] = { at: String(legacy[k]), meetings: [] };
      });
    }
    return map;
  }

  function newestStamp(list) {
    var newest = "";
    (list || []).forEach(function (i) {
      var c = String(i.created_at || "");
      if (c > newest) newest = c;
    });
    return newest || new Date().toISOString();
  }

  function activeMeetingIds(list) {
    var ids = [];
    (list || []).forEach(function (i) {
      if (i.meeting_id && i.status === "pending" && ids.indexOf(i.meeting_id) < 0) ids.push(i.meeting_id);
    });
    return ids;
  }

  // 정리 이후 대화만 남긴다. 진행 중(pending) 턴과 그 회의는 숨기지 않는다.
  function filterCleaned(list, raw) {
    var clean = normalizeClean(raw);
    if (!clean) return { items: list, hidden: 0 };
    var keep = clean.meetings || [];
    var kept = list.filter(function (i) {
      if (String(i.created_at || "") > clean.at) return true;
      if (i.status === "pending") return true;
      if (i.meeting_id && keep.indexOf(i.meeting_id) >= 0) return true;
      return false;
    });
    return { items: kept, hidden: list.length - kept.length };
  }

  function makeRoomId(agents) {
    return "custom:" + agents.slice().sort().join("+");
  }

  function makeRoomLabel(agents) {
    return agents.map(function (a) {
      var m = AGENT_META[a] || { ico: "🤖", short: a };
      return m.ico + " " + m.short;
    }).join(" · ");
  }

  var initialActive = loadJson(LS_ACTIVE, ALL_AGENTS.slice()).filter(function (a) { return ALL_AGENTS.indexOf(a) >= 0; });
  if (!initialActive.length) initialActive = ALL_AGENTS.slice();

  var initialRooms = loadJson(LS_ROOMS, []);
  if (!initialRooms.length) {
    initialRooms = [{ id: makeRoomId(initialActive), agents: initialActive.slice() }];
  }

  var state = {
    tab: "office",
    officeTarget: "all",
    activeAgents: initialActive,
    customRooms: initialRooms,
    currentCustomRoomId: localStorage.getItem(LS_CUR_ROOM) || initialRooms[0].id,
    turnsAll: Number(sessionStorage.getItem(SS_TURNS_ALL) || "6") || 6,
    turnsCustom: Number(sessionStorage.getItem(SS_TURNS_CUSTOM) || "4") || 4,
    cleanedAll: normalizeClean(localStorage.getItem(LS_CLEANED_ALL) || sessionStorage.getItem(LEGACY_HIDDEN_ALL) || ""),
    cleanedCustom: loadCleanedCustom(),
    showOlderAll: false,
    showOlderCustom: {},
    pendingScroll: {},
    openMeetings: {},
    archiveQuery: "",
    agents: null,
    feed: [],
    tasks: [],
    taskCounts: {},
    approvals: [],
    pendingApprovals: 0,
    wiki: {},
    wikiDirty: false,
    taskDeleteArm: null,
    latestBriefing: null,
    revenueSummary: null,
    staffStats: {},
    resources: [],
    libCat: "all",
    libQuery: "",
    libDeleteArm: null,
    revDeleteArm: null,
    ratingTarget: null,
    ratingScore: 0,
    ratingPeriod: "weekly",
    ratingSaving: false
  };

  function $(sel) { return document.querySelector(sel); }
  function esc(s) {
    return String(s || "").replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" }[c];
    });
  }

  function token() { return sessionStorage.getItem(SS_TOKEN) || ""; }
  function logout(msg) {
    sessionStorage.removeItem(SS_TOKEN);
    sessionStorage.removeItem(SS_EMAIL);
    $("#mainView").classList.add("hidden");
    $("#loginView").classList.remove("hidden");
    $("#loginStatus").textContent = msg || "";
  }

  async function api(path, opts) {
    opts = opts || {};
    var headers = Object.assign({ "Content-Type": "application/json" }, opts.headers || {});
    if (token()) headers["Authorization"] = "Bearer " + token();
    var res = await fetch(BASE + path, Object.assign({}, opts, { headers: headers }));
    if (res.status === 401) {
      logout("세션이 만료되었거나 권한이 없습니다. 다시 로그인해 주세요.");
      throw new Error("401");
    }
    var data = await res.json();
    if (!res.ok) throw new Error(data.detail || "요청 실패");
    return data;
  }

  /* 말풍선 문구에서 자동 주입 블록을 잘라낸다(가장 먼저 나오는 헤더부터 끝까지). */
  function cutInjected(text) {
    var out = String(text || "");
    var cut = out.length;
    INJECT_MARKERS.forEach(function (m) {
      var i = out.indexOf(m);
      if (i >= 0 && i < cut) cut = i;
    });
    var head = INJECT_HEAD_RE.exec(out);
    if (head && head.index < cut) cut = head.index;
    return cut < out.length ? out.slice(0, cut) : out;
  }

  function stripPrefix(text) {
    var out = String(text || "");
    var meetingPrefixed = false;
    out = out.replace(/^\s*\[자동 회의\s+\d+\s*\/\s*(?:\d+|무제한)\]\s*/, function () {
      meetingPrefixed = true;
      return "";
    });
    out = out.replace(/^\s*\[공통 지시\]\s*/, "");
    if (meetingPrefixed) out = out.replace(/^주제\s*[:：]\s*/, "");
    return cutInjected(out).replace(/\s+$/, "").trim();
  }

  function turnsLabel(n) { return Number(n) >= 900 ? "무제한" : String(n); }

  function fmtTime(iso) {
    if (!iso) return "";
    try {
      return new Date(iso).toLocaleString("ko-KR", { timeZone: "Asia/Seoul", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
    } catch (_) { return ""; }
  }

  /* ---------- 한국시간(KST) 타임스탬프 ---------- */
  var KST_FMT = null;

  function kstParts(iso) {
    if (!iso) return null;
    var d = new Date(iso);
    if (isNaN(d.getTime())) return null;
    if (KST_FMT === null) {
      try {
        KST_FMT = new Intl.DateTimeFormat("en-CA", {
          timeZone: "Asia/Seoul", year: "numeric", month: "2-digit", day: "2-digit",
          hour: "2-digit", minute: "2-digit", hourCycle: "h23"
        });
      } catch (_) { KST_FMT = false; }
    }
    if (!KST_FMT) {   // Intl 시간대 미지원 브라우저: UTC+9 수동 보정
      var k = new Date(d.getTime() + 9 * 3600 * 1000);
      return { y: k.getUTCFullYear(), m: k.getUTCMonth() + 1, d: k.getUTCDate(), hh: k.getUTCHours(), mm: k.getUTCMinutes() };
    }
    var out = {};
    KST_FMT.formatToParts(d).forEach(function (p) {
      if (p.type === "year") out.y = Number(p.value);
      else if (p.type === "month") out.m = Number(p.value);
      else if (p.type === "day") out.d = Number(p.value);
      else if (p.type === "hour") out.hh = Number(p.value);
      else if (p.type === "minute") out.mm = Number(p.value);
    });
    return out;
  }

  function pad2(n) { return (n < 10 ? "0" : "") + n; }

  // 오늘이면 "21:05", 올해면 "12/13 21:05", 그 전이면 "25.12.13 21:05"
  function fmtKst(iso) {
    var p = kstParts(iso);
    if (!p) return "";
    var now = kstParts(new Date().toISOString());
    var hm = pad2(p.hh) + ":" + pad2(p.mm);
    if (now && p.y === now.y && p.m === now.m && p.d === now.d) return hm;
    if (now && p.y === now.y) return p.m + "/" + p.d + " " + hm;
    return String(p.y).slice(2) + "." + p.m + "." + p.d + " " + hm;
  }

  function fmtKstFull(iso) {
    var p = kstParts(iso);
    if (!p) return "";
    return p.y + "." + pad2(p.m) + "." + pad2(p.d) + " " + pad2(p.hh) + ":" + pad2(p.mm) + " KST";
  }

  function timeSpan(iso) {
    var short = fmtKst(iso);
    if (!short) return "";
    return '<span class="msg-time" title="' + esc(fmtKstFull(iso)) + '">' + esc(short) + "</span>";
  }

  function fmtWon(n) {
    return Number(n || 0).toLocaleString("ko-KR") + "원";
  }

  function actorMeta(source) {
    return AGENT_META[source] || AGENT_META["agent-room"];
  }

  function saveRooms() {
    localStorage.setItem(LS_ROOMS, JSON.stringify(state.customRooms));
    localStorage.setItem(LS_CUR_ROOM, state.currentCustomRoomId);
  }

  function ensureRoomForAgents(agents) {
    var rid = makeRoomId(agents);
    var found = state.customRooms.find(function (r) { return r.id === rid; });
    if (!found) {
      found = { id: rid, agents: agents.slice() };
      state.customRooms.push(found);
    }
    state.currentCustomRoomId = rid;
    saveRooms();
    return found;
  }

  function currentCustomRoom() {
    var r = state.customRooms.find(function (x) { return x.id === state.currentCustomRoomId; });
    if (!r) {
      r = state.customRooms[0] || ensureRoomForAgents(state.activeAgents);
      state.currentCustomRoomId = r.id;
    }
    return r;
  }

  function switchTab(tabName) {
    state.tab = tabName;
    document.querySelectorAll(".tab").forEach(function (b) { b.classList.toggle("on", b.dataset.tab === tabName); });
    document.querySelectorAll(".tab-panel").forEach(function (p) { p.classList.toggle("on", p.id === "tab-" + tabName); });
    if (tabName === "room-all" || tabName === "room-custom") {
      fitRoomPanels();
      var key = tabName === "room-all" ? "all" : "room:" + currentCustomRoom().id;
      // 탭이 보이는 순간에 높이를 다시 잡고, 이전 대화가 아니라 최신 위치로 정확히 내린다.
      requestAnimationFrame(function () {
        fitRoomPanels();
        state.pendingScroll[key] = null;
        scrollFeed(key, "bottom");
        updateScrollBtn(feedEl(key));
      });
    }
  }

  // 협업방은 화면 높이에 맞춰 대화 영역만 안에서 스크롤되게 한다(입력창은 항상 아래 고정).
  function fitRoomPanels() {
    var chrome = document.querySelector(".chrome");
    if (!chrome) return;
    var h = Math.round(chrome.getBoundingClientRect().height);
    if (h > 0) document.documentElement.style.setProperty("--chrome-h", h + "px");
  }

  function renderActiveToggles() {
    localStorage.setItem(LS_ACTIVE, JSON.stringify(state.activeAgents));
    ALL_AGENTS.forEach(function (ag) {
      var isOn = state.activeAgents.indexOf(ag) >= 0;
      var card = document.querySelector('#targetCards .agent-card[data-target="' + ag + '"]');
      var btn = document.querySelector('#targetCards .toggle-chip[data-toggle="' + ag + '"]');
      if (card) card.classList.toggle("inactive", !isOn);
      if (btn) {
        btn.classList.toggle("on", isOn);
        btn.textContent = isOn ? "활성" : "비활성";
      }
    });
    $("#allCountPill").textContent = state.activeAgents.length + "명 활성";
    var pill2 = $("#allCountPill2");
    if (pill2) pill2.textContent = state.activeAgents.length + "명 활성";
    $("#activeSummary").textContent = "활성 AI (" + state.activeAgents.length + "): " + makeRoomLabel(state.activeAgents);
    updateTargetHint();
  }

  function renderAgentsStatus(agents, serverTime) {
    var badge = $("#lastCheckBadge");
    var timeEl = $("#lastCheckTime");
    var dotEl = $("#lastCheckDot");
    if (serverTime && badge && timeEl) {
      badge.classList.remove("hidden");
      timeEl.textContent = "최근 확인 " + fmtTime(serverTime);
      if (dotEl) dotEl.className = "dot on";
    }
    if (!agents) return;
    var map = [
      ["muse", "#museStatusPill"],
      ["pickle", "#pickleStatusPill"],
      ["gemini", "#geminiStatusPill"],
      ["dot", "#dotStatusPill"],
      ["groq", "#groqStatusPill"]
    ];
    map.forEach(function (pair) {
      var info = agents[pair[0]] || {};
      var el = $(pair[1]);
      if (el) {
        el.className = "conn-pill" + (info.connected ? " online" : "");
        el.innerHTML = '<span class="dot"></span> ' + (info.connected ? "출근 중" : "미출근");
      }
    });
  }

  function ownerMeta(id) { return AGENT_META[id] || { cls: "dot", name: id, short: id, ico: "🤖", init: "?" }; }

  function statusLabel(id) {
    var key = id === "review" ? "pending_approval" : id;
    var hit = TASK_STATUSES.filter(function (s) { return s.id === key; })[0];
    return hit ? hit.label : (id || "대기");
  }

  /* 짧은 알림 토스트(저장·실행 결과 안내) */
  function toast(msg, kind) {
    var el = document.createElement("div");
    el.className = "toast" + (kind ? " " + kind : "");
    el.textContent = msg;
    document.body.appendChild(el);
    setTimeout(function () { el.classList.add("out"); }, 2300);
    setTimeout(function () {
      if (el.parentNode) el.parentNode.removeChild(el);
    }, 2900);
  }

  function shortTime(iso) {
    if (!iso) return "";
    return String(iso).slice(5, 16).replace("T", " ");
  }

  /* ---------- 첫 화면(사장님 업무): 회사 목표 · 인건비 · 미해결 프로젝트 ---------- */
  function renderHome() {
    var goal = (state.wiki && state.wiki.company_goal) || "";
    $("#goalText").textContent = goal || "회사 목표를 정해 주세요. (수정 버튼)";
    if (document.activeElement !== $("#goalInput")) $("#goalInput").value = goal;

    $("#payrollList").innerHTML = PAYROLL.map(function (p) {
      var st = (state.staffStats || {})[p.id] || {};
      var wk = st.weekly || {};
      var mo = st.monthly || {};
      var gradeTxt = (wk.count || mo.count)
        ? "주간 " + (wk.grade || "-") + " · 월말 " + (mo.grade || "-")
        : "평가 전";
      var paid = p.cost !== "무료";
      return '<li class="payroll-item"><b>' + p.ico + " " + esc(p.name) + '</b>' +
        '<span class="pay-grade">' + esc(gradeTxt) + '</span>' +
        '<span class="pay-cost' + (paid ? " paid" : "") + '">' + esc(p.cost) + "</span></li>";
    }).join("");

    renderRevenue();
    renderBriefing();
    renderStaffRatings();

    var order = { todo: 0, in_progress: 1, pending_approval: 2, hold: 3, done: 4 };
    var open = state.tasks.filter(function (t) { return t.status !== "done"; });
    open.sort(function (a, b) {
      var d = (order[a.status] || 0) - (order[b.status] || 0);
      if (d !== 0) return d;
      return String(b.updated_at || "").localeCompare(String(a.updated_at || ""));
    });

    var box = $("#openProjects");
    if (!open.length) {
      var summary = (state.wiki && state.wiki.active_projects) || "";
      box.innerHTML = '<div class="proj-empty">✅ 미해결 프로젝트 없음' +
        (summary ? "\n\n— 현재 진행 사업 —\n" + esc(summary) : "") + "</div>";
      return;
    }
    box.innerHTML = open.map(function (t) {
      var m = ownerMeta(t.owner);
      return '<button type="button" class="open-proj" data-goto-task="' + esc(t.id) + '">' +
        '<span class="status-chip ' + esc(t.status) + '">' + esc(statusLabel(t.status)) + "</span>" +
        '<span class="open-proj-main">' +
        '<span class="open-proj-title">' + esc(t.title) + "</span>" +
        '<span class="open-proj-meta">' + m.ico + " " + esc(m.short) + " · " + esc(shortTime(t.updated_at)) + "</span>" +
        "</span></button>";
    }).join("");
    box.querySelectorAll("[data-goto-task]").forEach(function (btn) {
      btn.addEventListener("click", function () { switchTab("board"); });
    });
  }

  /* ---------- 💰 수익 트래커 ---------- */
  function renderRevenue() {
    var rs = state.revenueSummary || {};
    var total = Number(rs.month_total_krw || 0);
    var goal = Number(rs.goal_krw || 1000000);
    var pct = Number(rs.pct || 0);
    $("#revTotal").textContent = fmtWon(total) + " / " + fmtWon(goal) + " (" + pct + "%)";
    $("#revBar").style.width = Math.max(0, Math.min(100, pct)) + "%";
    var remain = Math.max(0, goal - total);
    $("#revGoalHint").textContent = remain > 0
      ? "목표까지 " + fmtWon(remain) + " 남음 · 이번 달 " + (rs.count || 0) + "건"
      : "🎉 이번 달 목표 달성! (" + fmtWon(total - goal) + " 초과)";

    var items = (rs.items || []).slice().reverse();
    var list = $("#revList");
    if (!items.length) {
      list.innerHTML = '<li class="rev-empty">아직 기록된 수익이 없습니다. 아래로 첫 수익을 기록해 보세요.</li>';
      return;
    }
    list.innerHTML = items.map(function (r) {
      return '<li class="rev-item" data-rev="' + esc(r.id) + '">' +
        '<div class="rev-item-main">' +
        '<div class="rev-item-top"><span class="rev-item-src">' + esc(r.source || "기타") + '</span>' +
        '<span class="rev-item-amt">+' + fmtWon(r.amount_krw) + "</span></div>" +
        (r.note ? '<div class="rev-item-note">' + esc(r.note) + "</div>" : "") +
        '<div class="rev-item-date">' + esc(r.date || "") + "</div>" +
        "</div>" +
        '<button type="button" class="rev-item-del" data-revdel="' + esc(r.id) + '" title="삭제">×</button>' +
        "</li>";
    }).join("");

    list.querySelectorAll(".rev-item-del").forEach(function (btn) {
      btn.addEventListener("click", async function () {
        var id = btn.dataset.revdel;
        if (state.revDeleteArm !== id) {
          state.revDeleteArm = id;
          btn.classList.add("confirm");
          btn.textContent = "삭제?";
          setTimeout(function () {
            if (state.revDeleteArm === id) {
              state.revDeleteArm = null;
              btn.classList.remove("confirm");
              btn.textContent = "×";
            }
          }, 3000);
          return;
        }
        state.revDeleteArm = null;
        try {
          await api("/api/office/revenues/" + encodeURIComponent(id), { method: "DELETE" });
          await syncFeed();
        } catch (err) {}
      });
    });
  }

  /* ---------- ☀️ 오늘의 모닝 브리핑 ---------- */
  function renderBriefing() {
    var b = state.latestBriefing;
    var body = $("#briefBody");
    var dateEl = $("#briefDate");
    if (!b) {
      dateEl.textContent = "";
      body.innerHTML = '<div class="brief-empty">아직 오늘 브리핑이 도착하지 않았습니다. 매일 아침 08:30에 자동으로 도착합니다.</div>';
      return;
    }
    var today = new Date(Date.now() + 9 * 3600 * 1000).toISOString().slice(0, 10);
    var isToday = String(b.date || "") === today;
    dateEl.textContent = (b.date || "") + (isToday ? " · 오늘" : " · 지난 브리핑");
    dateEl.style.opacity = isToday ? "1" : ".65";
    var html = '<p class="brief-summary">' + esc(b.title || "") + (b.summary ? "\n" + esc(b.summary) : "") + "</p>";
    var secs = b.sections || {};
    BRIEF_SECTIONS.forEach(function (pair) {
      var txt = secs[pair[0]];
      if (!txt) return;
      html += '<div class="brief-sec"><span class="brief-sec-label">' + pair[1] + "</span>" +
        '<span class="brief-sec-text">' + esc(txt) + "</span></div>";
    });
    body.innerHTML = html;
  }

  /* ---------- ★ 직원 평가 ---------- */
  function renderStaffRatings() {
    ALL_AGENTS.forEach(function (ag) {
      var st = (state.staffStats || {})[ag] || {};
      var el = document.querySelector('.rating-score[data-score="' + ag + '"]');
      if (!el) return;
      var wk = st.weekly || {};
      var mo = st.monthly || {};
      el.innerHTML = kpiChip("주간", wk) + kpiChip("월말", mo);
    });
  }

  function kpiChip(label, bucket) {
    var grade = bucket && bucket.count ? (bucket.grade || "-") : "-";
    var avg = bucket && bucket.count ? " (" + bucket.avg + ")" : "";
    return '<span class="kpi-chip kpi-' + esc(String(grade).toLowerCase()) + '">' + esc(label) + " " + esc(grade) + esc(avg) + "</span>";
  }

  function renderRatingPeriod() {
    var box = $("#ratingPeriod");
    if (!box) return;
    var opts;
    box.innerHTML = ["weekly", "monthly", "spot"].map(function (p) {
      var label = { weekly: "주간평가", monthly: "월말평가", spot: "수시" }[p];
      return '<button type="button" class="period-btn' + (state.ratingPeriod === p ? " on" : "") + '" data-period="' + p + '">' + label + "</button>";
    }).join("");
    box.querySelectorAll("[data-period]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        state.ratingPeriod = btn.dataset.period;
        renderRatingPeriod();
      });
    });
  }

  // 저장 버튼은 한 번 저장에 성공하면 disabled 로 잠근다. 시트를 다시 열 때 이 잠금을
  // 풀지 않으면 두 번째 AI 평가부터 버튼이 눌리지 않는다(새로고침 전까지 먹통).
  function resetRatingSaveBtn() {
    var btn = $("#ratingSave");
    if (!btn) return;
    btn.disabled = false;
    btn.textContent = "평가 저장";
  }

  function openRatingSheet(agent, meetingId) {
    var meta = AGENT_META[agent] || { name: agent };
    state.ratingTarget = { agent: agent, meetingId: meetingId || null };
    state.ratingScore = 0;
    state.ratingPeriod = "weekly";
    state.ratingSaving = false;
    $("#ratingTitle").textContent = (meta.ico || "") + " " + (meta.name || agent) + " 평가" + (meetingId ? " · 회의 " + meetingId : "");
    $("#ratingComment").value = "";
    renderRatingStars();
    renderRatingPeriod();
    resetRatingSaveBtn();
    $("#ratingSheet").classList.remove("hidden");
  }

  function closeRatingSheet() {
    $("#ratingSheet").classList.add("hidden");
    state.ratingTarget = null;
    state.ratingScore = 0;
    resetRatingSaveBtn();
  }

  function renderRatingStars() {
    var box = $("#ratingStars");
    box.innerHTML = [1, 2, 3, 4, 5].map(function (n) {
      return '<button type="button" class="star-btn' + (n <= state.ratingScore ? " on" : "") + '" data-star="' + n + '">★</button>';
    }).join("");
    box.querySelectorAll("[data-star]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        state.ratingScore = Number(btn.dataset.star);
        renderRatingStars();
      });
    });
  }

  async function saveRating() {
    if (state.ratingSaving) return;            // 연타로 두 번 저장되는 것 방지
    if (!state.ratingTarget) { closeRatingSheet(); return; }
    if (!state.ratingScore) { $("#ratingTitle").textContent = "별점(★1~5)을 먼저 골라 주세요"; return; }
    var target = state.ratingTarget;
    var payload = {
      agent: target.agent,
      score: state.ratingScore,
      comment: $("#ratingComment").value.trim(),
      period_type: state.ratingPeriod || "weekly"
    };
    if (target.meetingId) payload.meeting_id = target.meetingId;
    var btn = $("#ratingSave");
    state.ratingSaving = true;
    if (btn) { btn.disabled = true; btn.textContent = "저장 중…"; }
    try {
      var out = await api("/api/office/ratings", { method: "POST", body: JSON.stringify(payload) });
      if (out && out.staff_stats) {           // 저장 응답의 KPI를 바로 반영
        state.staffStats = out.staff_stats;
        renderStaffRatings();
      }
      closeRatingSheet();
      await syncFeed();
    } catch (err) {
      var msg = (err && err.message) || "오류";
      if (msg === "401") {
        closeRatingSheet();
      } else {
        // 실패해도 시트는 열어 둔 채 바로 다시 저장할 수 있게 복구한다.
        $("#ratingTitle").textContent = "저장 실패 — 다시 시도해 주세요 (" + msg + ")";
      }
    } finally {
      state.ratingSaving = false;
      if (btn) { btn.disabled = false; btn.textContent = "평가 저장"; }  // ← 다음 AI 평가를 위해 반드시 해제
    }
  }

  /* ---------- 업무 보드 ---------- */
  function taskCardHtml(t) {
    var m = ownerMeta(t.owner);
    var st = t.status === "review" ? "pending_approval" : t.status;
    var runOk = st === "todo" || st === "hold" || st === "in_progress";
    var statusBtns = TASK_STATUSES.map(function (s) {
      return '<button type="button" class="t-btn' + (st === s.id ? " on" : "") + '" data-set="' + s.id +
        '" data-id="' + esc(t.id) + '">' + s.label + "</button>";
    }).join("");
    var ownerOpts = Object.keys(AGENT_META).map(function (k) {
      return '<option value="' + k + '"' + (t.owner === k ? " selected" : "") + ">" + AGENT_META[k].name + "</option>";
    }).join("");

    var head = '<div class="task-card-top">' +
      '<span class="owner-chip">' + m.ico + " " + esc(m.short) + "</span>" +
      '<span class="status-chip ' + esc(st) + '">' + esc(statusLabel(st)) + "</span>" +
      '<button type="button" class="task-del" data-del="' + esc(t.id) + '">×</button></div>';

    var body = '<div class="task-title">' + esc(t.title) + "</div>";
    if (t.description) body += '<div class="task-desc">' + esc(t.description) + "</div>";

    if (st === "hold" && t.revision_note) {
      body += '<div class="rev-note"><b>🔄 사장님 보완 사항</b><span>' + esc(t.revision_note) + "</span></div>";
    }
    if (st === "pending_approval" && t.result_summary) {
      body += '<div class="task-result"><b>📄 제출 결과</b><span>' + esc(t.result_summary) + "</span></div>";
    }
    if (st === "done" && t.result_summary) {
      body += '<div class="task-result done"><b>✅ 완료 결과</b><span>' + esc(t.result_summary) + "</span></div>";
    }
    if (t.deliverables) body += '<div class="task-deliv">📎 ' + esc(t.deliverables) + "</div>";

    var actions = '<div class="task-actions">';
    if (st === "todo") {
      actions += '<button type="button" class="run-btn" data-run="' + esc(t.id) + '">▶ 진행 지시</button>';
    } else if (st === "hold") {
      actions += '<button type="button" class="run-btn rerun" data-run="' + esc(t.id) + '">🔄 보완 재진행</button>';
    } else if (st === "in_progress") {
      actions += '<span class="run-badge on">⚙️ 진행 중' + (t.run_count ? " · " + t.run_count + "회차" : "") + "</span>";
      if (runOk) actions += '<button type="button" class="run-btn subtle" data-run="' + esc(t.id) + '">↻ 재지시</button>';
    } else if (st === "pending_approval") {
      actions += '<button type="button" class="run-btn go" data-inbox="1">📝 결재함 보기 →</button>';
    } else if (st === "done") {
      actions += '<span class="run-badge done">✅ 완료' + (t.run_count ? " · " + t.run_count + "회차" : "") + "</span>";
    }
    actions += "</div>";

    var autoOn = !!t.auto_run;
    var auto = (st === "pending_approval" || st === "done") ? "" :
      '<button type="button" class="auto-toggle' + (autoOn ? " on" : "") + '" data-auto="' + esc(t.id) +
      '" data-on="' + (autoOn ? "1" : "0") + '" title="자동진행: 대기·보류 업무를 5분 릴레이가 자동으로 착수">' +
      "🤖 자동진행 " + (autoOn ? "ON" : "OFF") + "</button>";

    var meta = '<div class="task-time">' +
      (t.last_run_at ? "최근 지시 " + esc(shortTime(t.last_run_at)) + " · " : "") +
      "수정 " + esc(shortTime(t.updated_at)) + "</div>";

    return '<article class="task-card" data-id="' + esc(t.id) + '">' +
      head + body + actions + auto +
      '<div class="task-status-row">' + statusBtns + "</div>" +
      '<select class="task-owner-sel" data-owner="' + esc(t.id) + '">' + ownerOpts + "</select>" +
      meta +
      "</article>";
  }

  function renderBoard() {
    var counts = state.taskCounts || {};
    var autoCount = state.tasks.filter(function (t) { return t.auto_run; }).length;
    $("#boardSummary").textContent = TASK_STATUSES.map(function (s) {
      return s.ico + " " + (counts[s.id] || 0);
    }).join(" · ") + (autoCount ? " · 🤖 " + autoCount : "");
    $("#boardSummary").title = TASK_STATUSES.map(function (s) {
      return s.label + " " + (counts[s.id] || 0);
    }).join(" · ");

    var cols = $("#boardCols");
    cols.innerHTML = TASK_STATUSES.map(function (s) {
      var list = state.tasks.filter(function (t) {
        var st = t.status === "review" ? "pending_approval" : t.status;
        return st === s.id;
      });
      var cards = list.length
        ? list.map(taskCardHtml).join("")
        : '<div class="board-empty">비어 있음</div>';
      return '<div class="board-col" data-status="' + s.id + '">' +
        '<div class="board-col-head"><span>' + s.ico + " " + s.label + '</span><span class="cnt">' + list.length + "</span></div>" +
        '<div class="board-hint">' + esc(STATUS_HINT[s.id] || "") + "</div>" +
        '<div class="board-col-list">' + cards + "</div></div>";
    }).join("");

    cols.querySelectorAll(".run-btn[data-run]").forEach(function (btn) {
      btn.addEventListener("click", function () { runTask(btn.dataset.run, btn); });
    });
    cols.querySelectorAll("[data-inbox]").forEach(function (btn) {
      btn.addEventListener("click", function () { switchTab("inbox"); });
    });
    cols.querySelectorAll(".auto-toggle[data-auto]").forEach(function (btn) {
      btn.addEventListener("click", async function () {
        var on = btn.dataset.on !== "1";
        btn.disabled = true;
        try {
          await api("/api/office/tasks/" + encodeURIComponent(btn.dataset.auto) , {
            method: "PATCH",
            body: JSON.stringify({ auto_run: on })
          });
          toast(on ? "🤖 자동진행 ON — 대기 업무를 자동으로 착수합니다" : "자동진행 OFF로 바꿨습니다", on ? "ok" : "");
          await syncFeed();
        } catch (err) {
          toast("자동진행 변경 실패 — 다시 시도해 주세요", "warn");
          btn.disabled = false;
        }
      });
    });
    cols.querySelectorAll(".t-btn[data-set]").forEach(function (btn) {
      btn.addEventListener("click", function () { patchTask(btn.dataset.id, { status: btn.dataset.set }); });
    });
    cols.querySelectorAll(".task-owner-sel").forEach(function (sel) {
      sel.addEventListener("change", function () { patchTask(sel.dataset.owner, { owner: sel.value }); });
    });
    cols.querySelectorAll(".task-del").forEach(function (btn) {
      btn.addEventListener("click", async function () {
        var id = btn.dataset.del;
        if (state.taskDeleteArm !== id) {
          state.taskDeleteArm = id;
          btn.classList.add("confirm");
          btn.textContent = "삭제?";
          setTimeout(function () {
            if (state.taskDeleteArm === id) {
              state.taskDeleteArm = null;
              btn.classList.remove("confirm");
              btn.textContent = "×";
            }
          }, 3000);
          return;
        }
        state.taskDeleteArm = null;
        await api("/api/office/tasks/" + encodeURIComponent(id), { method: "DELETE" });
        await syncFeed();
      });
    });
  }

  async function runTask(id, btn) {
    if (!id) return;
    if (btn) { btn.disabled = true; btn.textContent = "지시 전달 중…"; }
    try {
      var out = await api("/api/office/tasks/" + encodeURIComponent(id) + "/run", {
        method: "POST",
        body: JSON.stringify({ trigger: "manual" })
      });
      var owner = ownerMeta((out.task || {}).owner || "");
      if (out.auto_started) {
        toast(owner.ico + " " + owner.short + "가 바로 실행 중입니다…", "ok");
      } else if (out.manual) {
        toast("사장님 직접 업무로 진행 중 처리했습니다");
      } else {
        toast(owner.ico + " " + owner.short + "에게 지시를 전달했습니다 · 진행 중", "ok");
      }
      await syncFeed();
    } catch (err) {
      var msg = (err && err.message) || "요청 실패";
      toast(msg === "409" ? "이미 결재 대기 또는 완료된 업무입니다" : msg, "warn");
      if (btn) { btn.disabled = false; btn.textContent = "▶ 진행 지시"; }
      await syncFeed();
    }
  }

  async function patchTask(id, patch) {
    try {
      await api("/api/office/tasks/" + encodeURIComponent(id), { method: "PATCH", body: JSON.stringify(patch) });
      await syncFeed();
    } catch (err) { /* next sync will restore the real state */ }
  }

  /* ---------- 결재함 ---------- */
  function taskTitleById(id) {
    var hit = (state.tasks || []).filter(function (t) { return t.id === id; })[0];
    return hit ? hit.title : id;
  }

  function approvalCardHtml(a, canDecide) {
    var chips = '<span class="status-chip ' + esc(a.status) + '">' + esc(APPROVAL_LABEL[a.status] || a.status) + "</span>";
    var linked = a.task_id ? "<span>업무 · " + esc(taskTitleById(a.task_id)) + "</span>" : "";
    var proposer = ownerMeta(a.proposer || "pickle");
    var meta = '<div class="inbox-meta"><span>기안 ' + proposer.ico + " " + esc(proposer.short) + "</span>" + linked +
      "<span>" + esc(shortTime(a.created_at)) + "</span>" +
      (a.decided_at ? "<span>결재 " + esc(shortTime(a.decided_at)) + "</span>" : "") + "</div>";
    var actions = "";
    if (canDecide) {
      actions = '<textarea class="inbox-comment" rows="2" data-comment="' + esc(a.id) + '" placeholder="보완할 사항 (반려·수정 지시 시 필수)"></textarea>' +
        '<div class="inbox-actions">' +
        '<button type="button" class="decide-btn approve" data-decide="approved" data-id="' + esc(a.id) + '">✅ 승인 → 완료</button>' +
        '<button type="button" class="decide-btn revise" data-decide="revision_requested" data-id="' + esc(a.id) + '">✏️ 수정 지시 → 보류</button>' +
        '<button type="button" class="decide-btn reject" data-decide="rejected" data-id="' + esc(a.id) + '">❌ 반려 → 보류</button>' +
        "</div>"+
        '<div class="inbox-hint">승인하면 업무가 <b>완료</b>, 반려·수정 지시하면 <b>보류</b>로 내려가 보완 후 재진행할 수 있습니다.</div>';
    } else if (a.boss_comment) {
      actions = '<div class="inbox-artifacts">사장님 코멘트: ' + esc(a.boss_comment) + "</div>";
    }
    return '<article class="inbox-card' + (canDecide ? " pending" : "") + '" data-appr="' + esc(a.id) + '">' +
      '<div class="inbox-head"><span class="inbox-title">' + esc(a.title) + "</span>" + chips + "</div>" +
      meta +
      (a.summary ? '<div class="inbox-summary">' + esc(a.summary) + "</div>" : "") +
      (a.artifacts ? '<div class="inbox-artifacts">📎 ' + esc(a.artifacts) + "</div>" : "") +
      actions +
      "</article>";
  }

  function renderInbox() {
    var pending = state.approvals.filter(function (a) { return a.status === "pending"; });
    $("#inboxSummary").textContent = pending.length ? "결재 대기 " + pending.length + "건" : "대기 중인 결재 없음";
    var badge = $("#inboxBadge");
    if (pending.length) {
      badge.textContent = String(pending.length);
      badge.classList.remove("hidden");
    } else {
      badge.classList.add("hidden");
    }

    var box = $("#inboxPending");
    box.innerHTML = pending.length ? pending.map(function (a) { return approvalCardHtml(a, true); }).join("") : '<div class="proj-empty">새로 올라온 결재가 없습니다.</div>';
    var history = state.approvals.filter(function (a) { return a.status !== "pending"; }).slice().reverse();
    var hbox = $("#inboxHistory");
    hbox.innerHTML = history.length ? history.map(function (a) { return approvalCardHtml(a, false); }).join("") : '<div class="proj-empty">처리 이력이 없습니다.</div>';

    [box, hbox].forEach(function (root) {
      root.querySelectorAll(".decide-btn[data-decide]").forEach(function (btn) {
        btn.addEventListener("click", async function () {
          var id = btn.dataset.id;
          var decision = btn.dataset.decide;
          var ta = root.querySelector('[data-comment="' + id + '"]');
          var comment = ta ? ta.value.trim() : "";
          if (decision !== "approved" && !comment) {
            toast("보완할 사항을 먼저 적어 주세요 (반려·수정 지시)", "warn");
            if (ta) ta.focus();
            return;
          }
          btn.disabled = true;
          try {
            var out = await api("/api/office/approvals/" + encodeURIComponent(id) + "/decide", {
              method: "POST",
              body: JSON.stringify({ decision: decision, comment: comment })
            });
            if (decision === "approved") {
              toast(out.task ? "✅ 승인 — 업무를 완료 처리했습니다" : "✅ 승인했습니다", "ok");
            } else {
              toast("🔁 업무를 보류로 내리고 보완 사항을 기록했습니다", "ok");
            }
            await syncFeed();
          } catch (err) {
            btn.disabled = false;
            toast((err && err.message) || "결재 처리에 실패했습니다", "warn");
            await syncFeed();
          }
        });
      });
    });
  }

  /* ---------- 업무 데이터베이스 ---------- */
  var WIKI_FIELDS = [
    ["wikiGoal", "company_goal"],
    ["wikiBylaws", "company_bylaws"],
    ["wikiActive", "active_projects"],
    ["wikiLessons", "lessons_learned"],
    ["wikiRules", "rules_and_limits"],
    ["wikiNotes", "free_notes"]
  ];

  function renderWiki() {
    $("#wikiUpdated").textContent = state.wiki && state.wiki.updated_at
      ? "최근 저장 " + fmtTime(state.wiki.updated_at)
      : "업무 데이터베이스";
    if (state.wikiDirty) return;
    WIKI_FIELDS.forEach(function (pair) {
      var el = $("#" + pair[0]);
      if (el && document.activeElement !== el) el.value = (state.wiki && state.wiki[pair[1]]) || "";
    });
    var krwEl = $("#wikiGoalKrw");
    if (krwEl && document.activeElement !== krwEl) {
      krwEl.value = String((state.wiki && state.wiki.monthly_goal_krw) || 1000000);
    }
  }

  async function saveWiki() {
    var payload = {};
    WIKI_FIELDS.forEach(function (pair) {
      var el = $("#" + pair[0]);
      if (el) payload[pair[1]] = el.value;
    });
    var krwEl = $("#wikiGoalKrw");
    if (krwEl) {
      var krw = Number(String(krwEl.value).replace(/[^0-9]/g, ""));
      if (krw > 0) payload.monthly_goal_krw = krw;
    }
    var btn = $("#wikiSaveBtn");
    try {
      await api("/api/office/wiki", { method: "POST", body: JSON.stringify(payload) });
      state.wikiDirty = false;
      btn.textContent = "저장됨 ✓";
      setTimeout(function () { btn.textContent = "저장"; }, 1500);
      await syncFeed();
    } catch (err) {
      btn.textContent = "저장 실패";
      setTimeout(function () { btn.textContent = "저장"; }, 1800);
    }
  }

  /* ---------- 📂 회사 자료실 ---------- */
  function libCardHtml(r) {
    var path = String(r.url_or_path || "");
    var canOpen = /^https?:\/\//i.test(path);
    var isMini = path.indexOf("mini-app:") === 0;
    return '<article class="lib-card" data-res="' + esc(r.id) + '">' +
      '<div class="lib-card-top"><span class="lib-cat ' + esc(r.category) + '">' + esc(LIB_CATEGORIES[r.category] || r.category) + "</span>" +
      '<button type="button" class="lib-del" data-libdel="' + esc(r.id) + '" title="삭제">×</button></div>' +
      '<div class="lib-title">' + esc(r.title) + "</div>" +
      (r.description ? '<div class="lib-desc">' + esc(r.description) + "</div>" : "") +
      (path ? '<div class="lib-path">' + esc(path) + "</div>" : "") +
      '<div class="lib-meta">' + esc(r.author || "pickle") + " · " + esc(shortTime(r.created_at) || String(r.created_at || "").slice(0, 10)) + "</div>" +
      '<div class="lib-btns">' +
      (path ? '<button type="button" class="ghost-btn lib-copy" data-libcopy="' + esc(r.id) + '">📋 복사</button>' : "") +
      (canOpen ? '<button type="button" class="ghost-btn lib-open" data-libopen="' + esc(r.id) + '">↗ 열기</button>' : "") +
      (isMini ? '<span class="lib-hint">피클 앱에서 열려요</span>' : "") +
      "</div></article>";
  }

  function copyText(text, btn) {
    var done = function () {
      if (!btn) return;
      btn.textContent = "✅ 복사됨";
      setTimeout(function () { btn.textContent = "📋 복사"; }, 1400);
    };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(done).catch(function () { done(); });
      return;
    }
    var ta = document.createElement("textarea");
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand("copy"); } catch (_) {}
    ta.remove();
    done();
  }

  function renderLibrary() {
    var box = $("#libGrid");
    if (!box) return;
    var all = state.resources || [];
    var q = state.libQuery.trim().toLowerCase();
    var list = all.filter(function (r) {
      if (state.libCat !== "all" && r.category !== state.libCat) return false;
      if (!q) return true;
      return [r.title, r.description, r.url_or_path].join(" ").toLowerCase().indexOf(q) >= 0;
    }).sort(function (a, b) { return String(b.created_at || "").localeCompare(String(a.created_at || "")); });

    document.querySelectorAll("#libFilters .lib-filter").forEach(function (b) {
      b.classList.toggle("on", b.dataset.cat === state.libCat);
    });
    $("#libSummary").textContent = "자료 " + all.length + "건" + (list.length !== all.length ? " · 표시 " + list.length + "건" : "");

    if (!list.length) {
      box.innerHTML = '<div class="proj-empty">조건에 맞는 자료가 없습니다.' + (all.length ? "" : " 위 <b>+ 자료 등록</b>으로 첫 자료를 올려 보세요.") + "</div>";
      return;
    }
    box.innerHTML = list.map(libCardHtml).join("");

    box.querySelectorAll("[data-libcopy]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        var r = all.filter(function (x) { return x.id === btn.dataset.libcopy; })[0];
        if (r) copyText(r.url_or_path || r.title, btn);
      });
    });
    box.querySelectorAll("[data-libopen]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        var r = all.filter(function (x) { return x.id === btn.dataset.libopen; })[0];
        if (r && /^https?:\/\//i.test(r.url_or_path || "")) window.open(r.url_or_path, "_blank", "noopener");
      });
    });
    box.querySelectorAll("[data-libdel]").forEach(function (btn) {
      btn.addEventListener("click", async function () {
        var id = btn.dataset.libdel;
        if (state.libDeleteArm !== id) {
          state.libDeleteArm = id;
          btn.classList.add("confirm");
          btn.textContent = "삭제?";
          setTimeout(function () {
            if (state.libDeleteArm === id) {
              state.libDeleteArm = null;
              btn.classList.remove("confirm");
              btn.textContent = "×";
            }
          }, 3000);
          return;
        }
        state.libDeleteArm = null;
        try {
          await api("/api/office/resources/" + encodeURIComponent(id), { method: "DELETE" });
          await syncFeed();
        } catch (err) {}
      });
    });
  }

  /* ---------- 협업방: 최근 회의만 펼치기 · 이전 대화 접기 · 최신 스크롤 ---------- */
  var feedScroll = {};

  function feedGap(el) {
    return el ? el.scrollHeight - el.scrollTop - el.clientHeight : 0;
  }

  function feedEl(roomKey) {
    return roomKey === "all" ? $("#chatFeedAll") : $("#chatFeedCustom");
  }

  // 대화를 회의(meeting_id) 단위 묶음으로 나눈다. 회의가 아닌 단발 지시는 1건씩 묶음.
  function blockOf(list) {
    var blocks = [];
    var map = {};
    (list || []).forEach(function (i) {
      var key = i.meeting_id || ("single:" + i.id);
      if (!map[key]) {
        map[key] = { key: key, meetingId: i.meeting_id || null, items: [] };
        blocks.push(map[key]);
      }
      map[key].items.push(i);
    });
    return blocks;
  }

  function olderOpen(roomKey) {
    return roomKey === "all" ? state.showOlderAll : Boolean(state.showOlderCustom[roomKey]);
  }

  function setOlderOpen(roomKey, val) {
    if (roomKey === "all") state.showOlderAll = Boolean(val);
    else state.showOlderCustom[roomKey] = Boolean(val);
  }

  function updateScrollBtn(el) {
    if (!el) return;
    var btn = document.querySelector('.scroll-latest[data-feed="' + el.id + '"]');
    if (!btn) return;
    btn.classList.toggle("hidden", feedGap(el) < 90);
  }

  function scrollFeed(roomKey, mode) {
    var el = feedEl(roomKey);
    if (!el) return;
    if (mode === "top") el.scrollTop = 0;
    else el.scrollTop = el.scrollHeight;
    updateScrollBtn(el);
  }

  function renderFeedInto(box, statusEl, stopBtn, list, activeNote, roomKey, hiddenCount) {
    roomKey = roomKey || "all";
    hiddenCount = hiddenCount || 0;
    var activeMeeting = list.find(function (i) { return i.meeting_id && i.status === "pending"; });
    var hasPending = list.some(function (i) { return i.status === "pending"; });

    if (activeMeeting) {
      var maxLbl = turnsLabel(activeMeeting.max_turns);
      statusEl.textContent = "회의 진행 중 (" + activeMeeting.turn_index + "/" + maxLbl + "턴)";
      stopBtn.classList.remove("hidden");
    } else {
      var lastItem = list.length ? list[list.length - 1] : null;
      if (lastItem && lastItem.meeting_id && lastItem.status === "done") {
        statusEl.textContent = activeNote.replace(" · 준비 완료", "").replace(" · 대기 중", "") + " · 회의 완료";
      } else {
        statusEl.textContent = hasPending ? "다음 답변을 기다려요" : activeNote;
      }
      stopBtn.classList.add("hidden");
    }

    // 과거 회의는 접고, 가장 최근 회의(또는 진행 중인 회의)만 기본으로 펼친다.
    var blocks = blockOf(list);
    var showOlder = olderOpen(roomKey);
    var latestBlock = blocks.length ? blocks[blocks.length - 1] : null;
    var olderBlocks = blocks.length > 1 ? blocks.slice(0, -1) : [];
    var olderItemCount = olderBlocks.reduce(function (n, b) { return n + b.items.length; }, 0);
    var renderItems = (showOlder || !olderBlocks.length) ? list : latestBlock.items;

    var html = [];
    if (hiddenCount > 0) {
      html.push('<div class="clean-note"><span>🗂️ 정리로 이전 대화 <b>' + hiddenCount + "건</b> 숨김</span>" +
        '<button type="button" class="clean-undo" data-room="' + esc(roomKey) + '">되돌리기</button></div>');
    }
    if (olderItemCount > 0) {
      html.push('<button type="button" class="older-toggle" data-room="' + esc(roomKey) + '" data-older="' +
        (showOlder ? "close" : "open") + '">' +
        (showOlder ? "📜 이전 대화 접기 ▴" : "📜 이전 대화 " + olderItemCount + "건 보기 ▾") +
        "</button>");
    }
    renderItems.forEach(function (i) {
      var turnBadge = i.meeting_id
        ? '<span class="turn-badge">회의 ' + i.turn_index + '/' + turnsLabel(i.max_turns) + '</span>'
        : (i.is_broadcast ? '<span class="bcast-badge">📢 공통 지시</span>' : "");

      if (i.is_boss_inject) {
        turnBadge = '<span class="bcast-badge">⚡ 추가 지시</span>';
      }
      if ((i.turn_index || 1) === 1 || i.is_boss_inject) {
        // 회의 항목은 서버가 따로 보관한 순수 주제(i.topic)를 우선 쓰고,
        // 없으면 자동 주입 블록을 걷어낸 지시문만 보여준다.
        var bossText = (!i.is_boss_inject && i.topic) ? String(i.topic) : stripPrefix(i.message);
        html.push(
          '<div class="msg-row me">' +
          '<div class="avatar me">나</div>' +
          '<div class="bubble-wrap">' +
          '<div class="actor-line">' + turnBadge + '<span>나</span>' + timeSpan(i.created_at) + '</div>' +
          '<div class="bubble me">' + esc(bossText) + '</div>' +
          '</div></div>'
        );
      } else {
        var toWho = actorMeta(i.source).name;
        if (i.status === "pending") {
          html.push('<div class="relay-pill pending">⏳ 회의 ' + i.turn_index + '/' + turnsLabel(i.max_turns) + ' · ' + esc(toWho) + ' 답변 작성 중…</div>');
        } else {
          html.push('<div class="relay-pill">🤝 회의 ' + i.turn_index + '/' + turnsLabel(i.max_turns) + ' · ' + esc(toWho) + ' 답변 완료</div>');
        }
      }

      if (i.status === "done" && i.reply) {
        var meta = actorMeta(i.source);
        html.push(
          '<div class="msg-row">' +
          '<div class="avatar ' + meta.cls + '">' + meta.init + '</div>' +
          '<div class="bubble-wrap">' +
          '<div class="actor-line"><span>' + meta.name + '</span>' + turnBadge + timeSpan(i.replied_at || i.created_at) + '</div>' +
          '<div class="bubble ' + meta.cls + '">' + esc(i.reply) + '</div>' +
          '</div></div>'
        );
      }
    });

    if (list.length > 0 && !hasPending) {
      var last = list[list.length - 1];
      if (last.meeting_id && last.status === "done") {
        var replyTxt = last.reply || "";
        var concluded = replyTxt.indexOf("[회의 종료]") >= 0 || replyTxt.indexOf("[최종 합의]") >= 0;
        var finishText = concluded
          ? "🏁 회의 종료 (합의 완료 · " + last.turn_index + "/" + turnsLabel(last.max_turns) + "턴)"
          : "🏁 회의 종료 (총 " + last.turn_index + "/" + turnsLabel(last.max_turns) + "턴 완료)";
        html.push('<div class="relay-pill finish">' + finishText + '</div>');
      }
    }
    var prevScroll = { top: box.scrollTop, nearBottom: feedGap(box) < 90 };
    box.innerHTML = html.join("") || '<div class="sub">아직 대화가 없어요.</div>';
    box.querySelectorAll(".older-toggle").forEach(function (btn) {
      btn.addEventListener("click", function () {
        var opening = btn.dataset.older === "open";
        setOlderOpen(roomKey, opening);
        state.pendingScroll[roomKey] = opening ? "top" : "bottom";
        renderRooms(state.feed);
      });
    });
    box.querySelectorAll(".clean-undo").forEach(function (btn) {
      btn.addEventListener("click", function () { restoreRoom(btn.dataset.room); });
    });
    var want = state.pendingScroll[roomKey];
    state.pendingScroll[roomKey] = null;
    if (want === "top") box.scrollTop = 0;
    else if (want === "bottom" || prevScroll.nearBottom) box.scrollTop = box.scrollHeight;
    else box.scrollTop = prevScroll.top;
    feedScroll[roomKey] = { top: box.scrollTop, nearBottom: feedGap(box) < 90 };
    updateScrollBtn(box);
  }

  function roomItems(items, roomId) {
    return (items || []).filter(function (i) {
      return roomId === "all" ? (!i.room_id || i.room_id === "all") : i.room_id === roomId;
    });
  }

  function cleanRoom(roomKey) {
    var list = roomKey === "all" ? roomItems(state.feed, "all") : roomItems(state.feed, roomKey.slice(5));
    var rec = {
      at: newestStamp(list),
      meetings: activeMeetingIds(list),
      cleaned_at: new Date().toISOString()
    };
    if (roomKey === "all") {
      state.cleanedAll = rec;
      localStorage.setItem(LS_CLEANED_ALL, JSON.stringify(rec));
      sessionStorage.removeItem(LEGACY_HIDDEN_ALL);
    } else {
      state.cleanedCustom[roomKey.slice(5)] = rec;
      localStorage.setItem(LS_CLEANED_CUSTOM, JSON.stringify(state.cleanedCustom));
    }
    setOlderOpen(roomKey, false);
    state.pendingScroll[roomKey] = "bottom";
    renderRooms(state.feed);
  }

  function restoreRoom(roomKey) {
    if (roomKey === "all") {
      state.cleanedAll = null;
      localStorage.removeItem(LS_CLEANED_ALL);
      sessionStorage.removeItem(LEGACY_HIDDEN_ALL);
    } else if (roomKey.indexOf("room:") === 0) {
      delete state.cleanedCustom[roomKey.slice(5)];
      localStorage.setItem(LS_CLEANED_CUSTOM, JSON.stringify(state.cleanedCustom));
    }
    state.pendingScroll[roomKey] = "bottom";
    renderRooms(state.feed);
  }

  function syncCleanButtons() {
    var allOn = Boolean(normalizeClean(state.cleanedAll));
    var customOn = Boolean(normalizeClean(state.cleanedCustom[currentCustomRoom().id]));
    var ca = $("#cleanAllBtn");
    var ra = $("#restoreAllBtn");
    var cu = $("#cleanCustomBtn");
    var cs = $("#restoreCustomBtn");
    if (ca) { ca.classList.toggle("on", allOn); ca.title = allOn ? "지금 대화까지 다시 정리" : "현재까지 대화를 숨깁니다"; }
    if (ra) { ra.disabled = !allOn; ra.style.opacity = allOn ? "1" : ".45"; }
    if (cu) { cu.classList.toggle("on", customOn); cu.title = customOn ? "지금 대화까지 다시 정리" : "현재까지 대화를 숨깁니다"; }
    if (cs) { cs.disabled = !customOn; cs.style.opacity = customOn ? "1" : ".45"; }
  }

  function renderRooms(items) {
    // 모든 AI 협업방 (room_id 없음 또는 room_id === 'all')
    var allRes = filterCleaned(roomItems(items, "all"), state.cleanedAll);
    renderFeedInto($("#chatFeedAll"), $("#roomAllStatus"), $("#stopAllBtn"), allRes.items, "5명 전체 협업방 · 준비 완료", "all", allRes.hidden);
    var hasPendingAll = allRes.items.some(function (i) { return i.status === "pending"; });
    $("#roomAllSendBtn").textContent = hasPendingAll ? "⚡ 추가 지시" : "전송";
    $("#roomAllInput").placeholder = hasPendingAll ? "진행 중인 회의에 추가 지시·의견 전달…" : "모든 AI 협업방 주제 입력…";

    // 선택 협업방: 서버 기록에서 custom: 방 자동 발견
    items.forEach(function (i) {
      if (i.room_id && i.room_id.indexOf("custom:") === 0) {
        var exists = state.customRooms.some(function (r) { return r.id === i.room_id; });
        if (!exists) {
          var ags = i.active_agents && i.active_agents.length
            ? i.active_agents
            : i.room_id.slice(7).split("+").filter(function (a) { return ALL_AGENTS.indexOf(a) >= 0; });
          if (ags.length) {
            state.customRooms.push({ id: i.room_id, agents: ags });
            saveRooms();
          }
        }
      }
    });

    renderRoomSwitcher();
    var room = currentCustomRoom();
    var customRes = filterCleaned(roomItems(items, room.id), state.cleanedCustom[room.id]);
    renderFeedInto($("#chatFeedCustom"), $("#roomCustomStatus"), $("#stopCustomBtn"), customRes.items, makeRoomLabel(room.agents) + " · 준비 완료", "room:" + room.id, customRes.hidden);
    syncCleanButtons();
  }

  function renderRoomSwitcher() {
    var sw = $("#roomSwitcher");
    var cur = currentCustomRoom();
    var html = state.customRooms.map(function (r) {
      var onCls = r.id === cur.id ? " on" : "";
      var closeBtn = state.customRooms.length > 1
        ? '<span class="room-chip-x" data-del-room="' + esc(r.id) + '" title="방 닫기">×</span>'
        : "";
      return '<button type="button" class="room-chip' + onCls + '" data-room-id="' + esc(r.id) + '">' +
        esc(makeRoomLabel(r.agents)) + closeBtn + '</button>';
    });
    var activeId = makeRoomId(state.activeAgents);
    var hasActiveRoom = state.customRooms.some(function (r) { return r.id === activeId; });
    if (!hasActiveRoom) {
      html.push('<button type="button" class="room-chip add" id="addActiveRoomBtn">+ ' + esc(makeRoomLabel(state.activeAgents)) + ' 방 만들기</button>');
    }
    sw.innerHTML = html.join("");

    sw.querySelectorAll("[data-room-id]").forEach(function (btn) {
      btn.addEventListener("click", function (e) {
        var delId = e.target && e.target.dataset && e.target.dataset.delRoom;
        if (delId) {
          e.stopPropagation();
          state.customRooms = state.customRooms.filter(function (r) { return r.id !== delId; });
          if (state.currentCustomRoomId === delId && state.customRooms.length) {
            state.currentCustomRoomId = state.customRooms[0].id;
          }
          saveRooms();
          renderRooms(state.feed);
          updateModeUICustom();
          return;
        }
        state.currentCustomRoomId = btn.dataset.roomId;
        saveRooms();
        renderRooms(state.feed);
        updateModeUICustom();
      });
    });

    var addBtn = $("#addActiveRoomBtn");
    if (addBtn) {
      addBtn.addEventListener("click", function () {
        ensureRoomForAgents(state.activeAgents);
        renderRooms(state.feed);
        updateModeUICustom();
      });
    }
  }

  function buildMeetingMarkdown(group) {
    var lines = ["# " + group.title, "", "- 시작 시각: " + fmtTime(group.created_at), ""];
    group.turns.forEach(function (t) {
      var who = actorMeta(t.source).name;
      lines.push("## " + (t.max_turns > 1 ? ("턴 " + t.turn_index + "/" + turnsLabel(t.max_turns) + " · ") : "") + who);
      lines.push(t.reply || "(답변 대기 중)");
      lines.push("");
    });
    return lines.join("\n");
  }

  function renderArchive(items) {
    var box = $("#archiveList");
    var q = state.archiveQuery.trim().toLowerCase();
    var groupsMap = {};
    var groups = [];

    items.forEach(function (i) {
      var key = i.meeting_id || ("single_" + i.id);
      if (!groupsMap[key]) {
        groupsMap[key] = {
          key: key,
          isMeeting: Boolean(i.meeting_id),
          title: i.topic || stripPrefix(i.message),
          created_at: i.created_at,
          max_turns: i.max_turns || 1,
          turns: []
        };
        groups.push(groupsMap[key]);
      }
      groupsMap[key].turns.push(i);
    });

    var filtered = groups.slice().reverse().filter(function (g) {
      if (!q) return true;
      if (g.title.toLowerCase().indexOf(q) >= 0) return true;
      return g.turns.some(function (t) { return (t.reply || "").toLowerCase().indexOf(q) >= 0; });
    });

    if (!filtered.length) {
      box.innerHTML = '<div class="sub">검색 조건에 맞는 회의록이 없어요.</div>';
      return;
    }

    box.innerHTML = filtered.map(function (g) {
      var doneCnt = g.turns.filter(function (t) { return t.status === "done"; }).length;
      var badge = g.isMeeting ? ("자동 회의 " + doneCnt + "/" + turnsLabel(g.max_turns)) : (doneCnt ? "1회 지시 · 완료" : "1회 지시 · 대기");
      var isOpen = Boolean(state.openMeetings[g.key]);
      var turnsHtml = g.turns.map(function (t) {
        var meta = actorMeta(t.source);
        var who = (t.max_turns > 1 ? ("턴 " + t.turn_index + "/" + turnsLabel(t.max_turns) + " · ") : "") + meta.name;
        return '<div class="arc-turn ' + meta.cls + '"><div class="arc-turn-who">' + esc(who) + '</div><div class="arc-turn-txt">' + esc(t.reply || "답변 대기 중…") + '</div></div>';
      }).join("");

      var rateHtml = g.isMeeting
        ? '<div class="arc-rate-wrap"><span class="arc-rate-label">⭐ 이번 회의 직원 평가 — 다음 회의에 바로 반영됩니다</span>' +
          '<div class="arc-rate-row">' + ALL_AGENTS.map(function (ag) {
            var m2 = AGENT_META[ag];
            return '<button type="button" class="arc-rate-btn" data-arc-rate="' + ag + '">⭐ ' + esc(m2.short) + '</button>';
          }).join("") + '</div></div>'
        : "";

      return (
        '<div class="arc-card' + (isOpen ? ' open' : '') + '" data-key="' + esc(g.key) + '">' +
        '<div class="arc-head"><div class="arc-title-row"><span class="arc-title">' + esc(g.title) + '</span><span class="turn-badge">' + esc(badge) + '</span></div>' +
        '<div class="arc-meta"><span>' + esc(fmtTime(g.created_at)) + '</span><span>' + (isOpen ? '접기 ▲' : '펼쳐보기 ▼') + '</span></div></div>' +
        '<div class="arc-body">' + turnsHtml + rateHtml +
        '<div class="arc-actions"><button type="button" class="ghost-btn arc-task" data-key="' + esc(g.key) + '">📋 업무 보드로</button>' +
        '<button type="button" class="ghost-btn arc-approval" data-key="' + esc(g.key) + '">✍️ 결재 기안</button>' +
        '<button type="button" class="ghost-btn arc-copy" data-key="' + esc(g.key) + '">📋 복사</button><button type="button" class="ghost-btn arc-dl" data-key="' + esc(g.key) + '">⬇️ .md 저장</button></div>' +
        '</div></div>'
      );
    }).join("");

    box.querySelectorAll(".arc-head").forEach(function (head) {
      head.addEventListener("click", function () {
        var k = head.parentElement.dataset.key;
        state.openMeetings[k] = !state.openMeetings[k];
        renderArchive(state.feed);
      });
    });

    box.querySelectorAll(".arc-task").forEach(function (btn) {
      btn.addEventListener("click", async function (e) {
        e.stopPropagation();
        var g = groupsMap[btn.dataset.key];
        if (!g) return;
        var last = g.turns[g.turns.length - 1] || {};
        btn.disabled = true;
        try {
          await api("/api/office/tasks", {
            method: "POST",
            body: JSON.stringify({
              title: String(g.title || "회의 후속 업무").slice(0, 120),
              description: String(last.reply || "").slice(0, 2000),
              owner: "pickle",
              status: "todo",
              meeting_id: g.isMeeting ? g.key : null
            })
          });
          btn.textContent = "✅ 보드에 등록됨";
          await syncFeed();
        } catch (err) {
          btn.disabled = false;
          btn.textContent = "📋 업무 보드로";
        }
      });
    });

    box.querySelectorAll(".arc-approval").forEach(function (btn) {
      btn.addEventListener("click", async function (e) {
        e.stopPropagation();
        var g = groupsMap[btn.dataset.key];
        if (!g) return;
        var last = g.turns[g.turns.length - 1] || {};
        btn.disabled = true;
        try {
          await api("/api/office/approvals", {
            method: "POST",
            body: JSON.stringify({
              title: String(g.title || "회의 안건").slice(0, 120) + " 실행 승인",
              summary: String(last.reply || "").slice(0, 2000),
              proposer: "pickle",
              meeting_id: g.isMeeting ? g.key : null
            })
          });
          btn.textContent = "✅ 결재함에 올림";
          await syncFeed();
        } catch (err) {
          btn.disabled = false;
          btn.textContent = "✍️ 결재 기안";
        }
      });
    });

    box.querySelectorAll(".arc-copy").forEach(function (btn) {
      btn.addEventListener("click", function (e) {
        e.stopPropagation();
        var g = groupsMap[btn.dataset.key];
        if (!g) return;
        navigator.clipboard.writeText(buildMeetingMarkdown(g)).then(function () {
          btn.textContent = "✅ 복사됨";
          setTimeout(function () { btn.textContent = "📋 복사"; }, 1400);
        });
      });
    });

    box.querySelectorAll(".arc-dl").forEach(function (btn) {
      btn.addEventListener("click", function (e) {
        e.stopPropagation();
        var g = groupsMap[btn.dataset.key];
        if (!g) return;
        var blob = new Blob([buildMeetingMarkdown(g)], { type: "text/markdown;charset=utf-8" });
        var a = document.createElement("a");
        a.href = URL.createObjectURL(blob);
        a.download = "meeting-" + g.key + ".md";
        a.click();
      });
    });

    box.querySelectorAll(".arc-rate-btn").forEach(function (btn) {
      btn.addEventListener("click", function (e) {
        e.stopPropagation();
        var card = btn.closest(".arc-card");
        openRatingSheet(btn.dataset.arcRate, card ? card.dataset.key : null);
      });
    });
  }

  async function syncFeed() {
    if (!token()) return;
    try {
      var data = await api("/api/agent-chat/feed");
      state.feed = data.items || [];
      state.agents = data.agents || null;
      state.tasks = data.tasks || [];
      state.taskCounts = data.task_counts || {};
      state.approvals = data.approvals || [];
      state.pendingApprovals = data.pending_approvals || 0;
      if (data.wiki) state.wiki = data.wiki;
      state.latestBriefing = data.latest_briefing || null;
      state.revenueSummary = data.revenue_summary || null;
      state.staffStats = data.staff_stats || {};
      state.resources = data.resources || [];
      renderAgentsStatus(state.agents, data.server_time);
      renderHome();
      renderBoard();
      renderInbox();
      renderWiki();
      renderLibrary();
      renderRooms(state.feed);
      renderArchive(state.feed);

      var unacked = state.feed.filter(function (i) { return i.status === "done" && !i.acked; });
      unacked.forEach(function (i) {
        api("/api/muse-chat/ack", { method: "POST", body: JSON.stringify({ id: i.id }) }).catch(function () {});
      });
    } catch (_) {}
  }

  function updateTargetHint() {
    var hints = {
      "all": "활성화된 AI(" + state.activeAgents.length + "명)에게 동시에 공통 지시를 보냅니다. ('멈춰' 전송 시 회의 중단)",
      "agent-room": "메타 뮤즈가 60초마다 새 지시를 확인하고 답변해요.",
      "pickle": "피클 AI가 5분마다 새 지시를 확인하고 답변해요.",
      "gemini": "Gemini가 전략·리서치 관점으로 즉시 답변해요.",
      "dot": "ChatGPT Dot이 Gmail 알림 + MCP로 답변해요.",
      "groq": "Groq가 초고속 분석·팩트체크 관점으로 즉시 답변해요."
    };
    $("#officeTargetHint").textContent = hints[state.officeTarget] || "";
  }

  function updateModeUIAll() {
    sessionStorage.setItem(SS_TURNS_ALL, String(state.turnsAll));
    document.querySelectorAll("#turnPillsAll .pill").forEach(function (p) {
      p.classList.toggle("on", Number(p.dataset.turns) === state.turnsAll);
    });
    var tLabel = state.turnsAll >= 900 ? "무제한(결론 나거나 중단할 때까지)" : (state.turnsAll + "턴 동안");
    $("#modeHintAll").textContent = "👑 피클 총괄 비서가 업무를 나눠 각 AI에게 지시하고 " + tLabel + " 협업·취합합니다.";
  }

  function updateModeUICustom() {
    sessionStorage.setItem(SS_TURNS_CUSTOM, String(state.turnsCustom));
    document.querySelectorAll("#turnPillsCustom .pill").forEach(function (p) {
      p.classList.toggle("on", Number(p.dataset.turns) === state.turnsCustom);
    });
    var room = currentCustomRoom();
    var tLabel = state.turnsCustom >= 900 ? "무제한(결론 나거나 중단할 때까지)" : (state.turnsCustom + "턴 동안");
    $("#modeHintCustom").textContent = makeRoomLabel(room.agents) + "만 참여해 " + tLabel + " 자동 회의를 진행합니다.";
  }

  function bindEvents() {
    $("#logoutBtn").addEventListener("click", function () { logout(""); });

    document.querySelectorAll(".tab").forEach(function (btn) {
      btn.addEventListener("click", function () { switchTab(btn.dataset.tab); });
    });

    document.querySelectorAll("#targetCards .toggle-chip").forEach(function (btn) {
      btn.addEventListener("click", function (e) {
        e.stopPropagation();
        var ag = btn.dataset.toggle;
        var idx = state.activeAgents.indexOf(ag);
        if (idx >= 0) {
          if (state.activeAgents.length <= 1) return;
          state.activeAgents.splice(idx, 1);
        } else {
          state.activeAgents.push(ag);
        }
        renderActiveToggles();
      });
    });

    document.querySelectorAll("#targetCards .agent-card[data-target]").forEach(function (card) {
      card.addEventListener("click", function () {
        state.officeTarget = card.dataset.target;
        document.querySelectorAll("#targetCards .agent-card").forEach(function (c) { c.classList.toggle("on", c === card); });
        updateTargetHint();
      });
    });

    $("#openCustomRoomBtn").addEventListener("click", function () {
      ensureRoomForAgents(state.activeAgents);
      renderRooms(state.feed);
      updateModeUICustom();
      switchTab("room-custom");
    });

    document.querySelectorAll("#turnPillsAll .pill").forEach(function (p) {
      p.addEventListener("click", function () { state.turnsAll = Number(p.dataset.turns); updateModeUIAll(); });
    });
    document.querySelectorAll("#turnPillsCustom .pill").forEach(function (p) {
      p.addEventListener("click", function () { state.turnsCustom = Number(p.dataset.turns); updateModeUICustom(); });
    });

    $("#officeSendBtn").addEventListener("click", async function () {
      var msg = $("#officeInput").value.trim();
      if (!msg) return;
      $("#officeInput").value = "";
      var payload = { message: msg, source: state.officeTarget, meeting_turns: 1 };
      if (state.officeTarget === "all") payload.active_agents = state.activeAgents;
      await api("/api/muse-chat/send", { method: "POST", body: JSON.stringify(payload) });
      syncFeed();
    });

    $("#roomAllSendBtn").addEventListener("click", async function () {
      var msg = $("#roomAllInput").value.trim();
      if (!msg) return;
      $("#roomAllInput").value = "";
      var isInject = $("#roomAllSendBtn").textContent.indexOf("추가 지시") >= 0;
      if (isInject) {
        await api("/api/muse-chat/meeting/inject", {
          method: "POST",
          body: JSON.stringify({ message: msg, room_id: "all" })
        });
      } else {
        await api("/api/muse-chat/send", {
          method: "POST",
          body: JSON.stringify({ message: msg, source: "pickle", meeting_turns: state.turnsAll, participants: "all5", room_id: "all" })
        });
      }
      syncFeed();
    });

    $("#roomCustomSendBtn").addEventListener("click", async function () {
      var msg = $("#roomCustomInput").value.trim();
      if (!msg) return;
      $("#roomCustomInput").value = "";
      var room = currentCustomRoom();
      var isInject = $("#roomCustomSendBtn").textContent.indexOf("추가 지시") >= 0;
      if (isInject) {
        await api("/api/muse-chat/meeting/inject", {
          method: "POST",
          body: JSON.stringify({ message: msg, room_id: room.id })
        });
      } else {
        await api("/api/muse-chat/send", {
          method: "POST",
          body: JSON.stringify({
            message: msg,
            source: room.agents[0] || "agent-room",
            meeting_turns: state.turnsCustom,
            active_agents: room.agents,
            room_id: room.id
          })
        });
      }
      syncFeed();
    });

    [$("#stopAllBtn"), $("#stopCustomBtn")].forEach(function (btn) {
      btn.addEventListener("click", async function () {
        await api("/api/muse-chat/meeting/stop", { method: "POST", body: JSON.stringify({}) });
        syncFeed();
      });
    });

    $("#cleanAllBtn").addEventListener("click", function () {
      cleanRoom("all");
    });
    $("#restoreAllBtn").addEventListener("click", function () {
      restoreRoom("all");
    });

    $("#cleanCustomBtn").addEventListener("click", function () {
      cleanRoom("room:" + currentCustomRoom().id);
    });
    $("#restoreCustomBtn").addEventListener("click", function () {
      restoreRoom("room:" + currentCustomRoom().id);
    });

    // ⬇️ 최신으로: 위로 스크롤한 상태에서만 보이는 빠른 이동 버튼
    ["#chatFeedAll", "#chatFeedCustom"].forEach(function (sel) {
      var el = $(sel);
      if (el) el.addEventListener("scroll", function () { updateScrollBtn(el); }, { passive: true });
    });
    document.querySelectorAll(".scroll-latest").forEach(function (btn) {
      btn.addEventListener("click", function () {
        var el = document.getElementById(btn.dataset.feed);
        if (!el) return;
        el.scrollTop = el.scrollHeight;
        updateScrollBtn(el);
      });
    });
    window.addEventListener("resize", fitRoomPanels);

    $("#archiveSearch").addEventListener("input", function (e) {
      state.archiveQuery = e.target.value;
      renderArchive(state.feed);
    });

    // ---- 첫 화면 카드 ----
    $("#goBoardBtn").addEventListener("click", function () { switchTab("board"); });
    $("#goalEditBtn").addEventListener("click", function () {
      $("#goalEditor").classList.remove("hidden");
      $("#goalInput").value = (state.wiki && state.wiki.company_goal) || "";
      $("#goalInput").focus();
    });
    $("#goalCancelBtn").addEventListener("click", function () { $("#goalEditor").classList.add("hidden"); });
    $("#goalSaveBtn").addEventListener("click", async function () {
      var val = $("#goalInput").value.trim();
      try {
        await api("/api/office/wiki", { method: "POST", body: JSON.stringify({ company_goal: val }) });
        $("#goalEditor").classList.add("hidden");
        await syncFeed();
      } catch (err) {}
    });

    // ---- 💰 수익 트래커 ----
    $("#revAddBtn").addEventListener("click", function () {
      $("#revForm").classList.toggle("hidden");
      if (!$("#revForm").classList.contains("hidden")) $("#revAmount").focus();
    });
    $("#revCancel").addEventListener("click", function () {
      $("#revForm").classList.add("hidden");
      $("#revAmount").value = "";
      $("#revNote").value = "";
    });
    $("#revSave").addEventListener("click", async function () {
      var amt = Number(String($("#revAmount").value).replace(/[^0-9]/g, ""));
      if (!amt) { $("#revAmount").focus(); return; }
      var btn = $("#revSave");
      btn.disabled = true;
      try {
        await api("/api/office/revenues", {
          method: "POST",
          body: JSON.stringify({
            amount_krw: amt,
            source: $("#revSource").value,
            note: $("#revNote").value.trim()
          })
        });
        $("#revAmount").value = "";
        $("#revNote").value = "";
        $("#revForm").classList.add("hidden");
        await syncFeed();
      } catch (err) {}
      btn.disabled = false;
    });

    // ---- ★ 직원 평가 ----
    document.querySelectorAll(".rate-btn[data-rate]").forEach(function (btn) {
      btn.addEventListener("click", function (e) {
        e.stopPropagation();
        openRatingSheet(btn.dataset.rate, null);
      });
    });
    $("#ratingClose").addEventListener("click", closeRatingSheet);
    $("#ratingCancel").addEventListener("click", closeRatingSheet);
    $("#ratingSave").addEventListener("click", saveRating);
    $("#ratingSheet").addEventListener("click", function (e) {
      if (e.target === $("#ratingSheet")) closeRatingSheet();
    });
    document.addEventListener("keydown", function (e) {
      if (e.key === "Escape" && !$("#ratingSheet").classList.contains("hidden")) closeRatingSheet();
    });

    // ---- 업무 보드 ----
    $("#newTaskBtn").addEventListener("click", function () { $("#taskForm").classList.toggle("hidden"); });
    $("#ntCancel").addEventListener("click", function () { $("#taskForm").classList.add("hidden"); });
    $("#ntSave").addEventListener("click", async function () {
      var title = $("#ntTitle").value.trim();
      if (!title) return;
      try {
        await api("/api/office/tasks", {
          method: "POST",
          body: JSON.stringify({
            title: title,
            description: $("#ntDesc").value.trim(),
            deliverables: $("#ntDeliverables").value.trim(),
            owner: $("#ntOwner").value,
            status: $("#ntStatus").value
          })
        });
        $("#ntTitle").value = "";
        $("#ntDesc").value = "";
        $("#ntDeliverables").value = "";
        $("#taskForm").classList.add("hidden");
        await syncFeed();
      } catch (err) {}
    });

    // ---- 결재함 ----
    $("#newApprovalBtn").addEventListener("click", function () {
      $("#approvalForm").classList.toggle("hidden");
      var sel = $("#apTask");
      sel.innerHTML = '<option value="">연결 업무 없음</option>' + state.tasks.map(function (t) {
        return '<option value="' + esc(t.id) + '">' + esc(t.title) + "</option>";
      }).join("");
    });
    $("#apCancel").addEventListener("click", function () { $("#approvalForm").classList.add("hidden"); });
    $("#apSave").addEventListener("click", async function () {
      var title = $("#apTitle").value.trim();
      if (!title) return;
      try {
        await api("/api/office/approvals", {
          method: "POST",
          body: JSON.stringify({
            title: title,
            summary: $("#apSummary").value.trim(),
            artifacts: $("#apArtifacts").value.trim(),
            proposer: $("#apProposer").value,
            task_id: $("#apTask").value || null
          })
        });
        $("#apTitle").value = "";
        $("#apSummary").value = "";
        $("#apArtifacts").value = "";
        $("#approvalForm").classList.add("hidden");
        await syncFeed();
      } catch (err) {}
    });

    // ---- 업무 데이터베이스 ----
    WIKI_FIELDS.forEach(function (pair) {
      var el = $("#" + pair[0]);
      if (el) el.addEventListener("input", function () { state.wikiDirty = true; });
    });
    $("#wikiSaveBtn").addEventListener("click", saveWiki);

    // ---- ⚡ 빠른 지시 프리셋 ----

    // ---- 📂 회사 자료실 ----
    $("#libAddBtn").addEventListener("click", function () {
      $("#libForm").classList.toggle("hidden");
      if (!$("#libForm").classList.contains("hidden")) $("#libTitle").focus();
    });
    $("#libCancel").addEventListener("click", function () {
      $("#libForm").classList.add("hidden");
      $("#libTitle").value = "";
      $("#libPath").value = "";
      $("#libDesc").value = "";
      $("#libAuthor").value = "";
    });
    $("#libSave").addEventListener("click", async function () {
      var title = $("#libTitle").value.trim();
      if (!title) { $("#libTitle").focus(); return; }
      var btn = $("#libSave");
      btn.disabled = true;
      try {
        await api("/api/office/resources", {
          method: "POST",
          body: JSON.stringify({
            title: title,
            category: $("#libCategory").value,
            description: $("#libDesc").value.trim(),
            url_or_path: $("#libPath").value.trim(),
            author: $("#libAuthor").value.trim() || "pickle"
          })
        });
        $("#libTitle").value = "";
        $("#libPath").value = "";
        $("#libDesc").value = "";
        $("#libAuthor").value = "";
        $("#libForm").classList.add("hidden");
        await syncFeed();
      } catch (err) {}
      btn.disabled = false;
    });
    $("#libSearch").addEventListener("input", function (e) {
      state.libQuery = e.target.value;
      renderLibrary();
    });
    document.querySelectorAll("#libFilters .lib-filter").forEach(function (btn) {
      btn.addEventListener("click", function () {
        state.libCat = btn.dataset.cat;
        renderLibrary();
      });
    });
  }

  function enterMain(email) {
    // 개인정보 보호: 로그인한 이메일 주소는 화면에 표시하지 않는다(인증은 세션 토큰으로 유지).
    var emailEl = $("#userEmail");
    if (emailEl) emailEl.textContent = "";
    $("#loginView").classList.add("hidden");
    $("#mainView").classList.remove("hidden");
    renderActiveToggles();
    updateModeUIAll();
    updateModeUICustom();
    fitRoomPanels();
    syncFeed();
    setInterval(syncFeed, 25000);
  }

  function initGoogle() {
    if (!window.google || !google.accounts || !google.accounts.id) {
      setTimeout(initGoogle, 250);
      return;
    }
    google.accounts.id.initialize({
      client_id: CLIENT_ID,
      callback: async function (resp) {
        try {
          $("#loginStatus").textContent = "로그인 확인 중…";
          var out = await api("/api/auth/google", { method: "POST", body: JSON.stringify({ id_token: resp.credential }) });
          sessionStorage.setItem(SS_TOKEN, out.token);
          sessionStorage.setItem(SS_EMAIL, out.email);
          enterMain(out.email);
        } catch (err) {
          $("#loginStatus").textContent = err.message || "로그인 실패";
        }
      }
    });
    google.accounts.id.renderButton($("#gSignInBtn"), { theme: "outline", size: "large", width: 260 });
  }

  bindEvents();
  if (token()) {
    enterMain(sessionStorage.getItem(SS_EMAIL) || "");
  } else {
    initGoogle();
  }
})();
