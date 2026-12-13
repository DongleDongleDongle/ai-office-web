(function () {
  var CFG = window.AI_OFFICE_CONFIG || {};
  var BASE = (CFG.RELAY_BASE_URL || "").replace(/\/+$/, "");
  var CLIENT_ID = CFG.GOOGLE_CLIENT_ID || "";

  var SS_TOKEN = "ai_office_token";
  var SS_EMAIL = "ai_office_email";
  var SS_MODE = "ai_office_mode";
  var SS_TURNS = "ai_office_turns";
  var SS_HIDDEN = "ai_office_hidden_before";

  var state = {
    tab: "office",
    officeTarget: "all",
    mode: sessionStorage.getItem(SS_MODE) || "single",
    turns: Number(sessionStorage.getItem(SS_TURNS) || "4") || 4,
    hiddenBefore: sessionStorage.getItem(SS_HIDDEN) || "",
    openMeetings: {},
    archiveQuery: "",
    agents: null,
    feed: []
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

  function stripPrefix(text) {
    return String(text || "")
      .replace(/^\[자동 회의\s+\d+\/(?:\d+|무제한)\]\s*/, "")
      .replace(/^\[공통 지시\]\s*/, "");
  }

  function turnsLabel(n) {
    return Number(n) >= 900 ? "무제한" : String(n);
  }

  function fmtTime(iso) {
    if (!iso) return "";
    try {
      var d = new Date(iso);
      return d.toLocaleString("ko-KR", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
    } catch (_) { return ""; }
  }

  function fmtHMS(iso) {
    if (!iso) return "";
    try {
      var d = new Date(iso);
      return d.toLocaleTimeString("ko-KR", { hour12: false });
    } catch (_) { return ""; }
  }

  function renderAgentStatus(agents, serverTime) {
    if (serverTime) {
      $("#lastCheckBadge").classList.remove("hidden");
      $("#lastCheckTime").textContent = "마지막 확인 " + fmtHMS(serverTime);
    }
    if (!agents) return;
    var muse = agents.muse || {};
    var pickle = agents.pickle || {};
    var gemini = agents.gemini || {};
    var dot = agents.dot || {};

    var mp = $("#museStatusPill");
    if (mp) {
      mp.className = "conn-pill" + (muse.connected ? " online" : "");
      mp.innerHTML = '<span class="dot"></span> ' + (muse.connected ? "연결됨" : "대기");
    }
    var pp = $("#pickleStatusPill");
    if (pp) {
      pp.className = "conn-pill" + (pickle.connected ? " online" : "");
      pp.innerHTML = '<span class="dot"></span> ' + (pickle.connected ? "연결됨" : "대기");
    }
    var gp = $("#geminiStatusPill");
    if (gp) {
      gp.className = "conn-pill" + (gemini.connected ? " online" : "");
      gp.innerHTML = '<span class="dot"></span> ' + (gemini.connected ? "연결됨" : "대기");
    }
    var dp = $("#dotStatusPill");
    if (dp) {
      dp.className = "conn-pill" + (dot.connected ? " online" : "");
      dp.innerHTML = '<span class="dot"></span> ' + (dot.connected ? "연결됨" : "대기");
    }
  }

  function actorMeta(source) {
    if (source === "pickle") return { cls: "pickle", name: "피클 AI", init: "피" };
    if (source === "gemini") return { cls: "gemini", name: "Gemini", init: "제" };
    if (source === "dot") return { cls: "dot", name: "ChatGPT Dot", init: "D" };
    return { cls: "muse", name: "메타 뮤즈", init: "뮤" };
  }

  function renderOffice(items) {
    var box = $("#officeList");
    var singles = items.filter(function (i) { return !i.meeting_id; }).slice().reverse();
    if (!singles.length) {
      box.innerHTML = '<div class="sub">아직 보낸 지시가 없어요.</div>';
      return;
    }
    box.innerHTML = singles.map(function (i) {
      var who = actorMeta(i.source).name;
      var prefix = i.is_broadcast ? "📢 공통 지시 · " : "";
      var st = i.status === "done" ? "답변 완료" : "대기 중";
      return (
        '<div class="office-card">' +
        '<div class="office-meta"><span>' + esc(prefix + who) + '</span><span>' + esc(st) + '</span></div>' +
        '<div class="office-q">' + esc(stripPrefix(i.message)) + '</div>' +
        (i.reply ? '<div class="office-a">' + esc(i.reply) + '</div>' : '') +
        '</div>'
      );
    }).join("");
  }

  function renderRoom(items) {
    var box = $("#chatFeed");
    var list = items.filter(function (i) {
      return !state.hiddenBefore || (i.created_at || "") > state.hiddenBefore;
    });

    var activeMeeting = items.find(function (i) { return i.meeting_id && i.status === "pending"; });
    var hasPending = list.some(function (i) { return i.status === "pending"; });

    if (activeMeeting) {
      var maxLbl = turnsLabel(activeMeeting.max_turns);
      $("#roomStatus").textContent = "회의 진행 중 (" + activeMeeting.turn_index + "/" + maxLbl + "턴)";
      $("#stopMeetingBtn").classList.remove("hidden");
    } else {
      $("#roomStatus").textContent = hasPending ? "다음 답변을 기다려요" : "대화 대기 중";
      $("#stopMeetingBtn").classList.add("hidden");
    }

    var html = [];
    list.forEach(function (i) {
      var turnBadge = i.meeting_id
        ? '<span class="turn-badge">회의 ' + i.turn_index + '/' + turnsLabel(i.max_turns) + '</span>'
        : (i.is_broadcast ? '<span class="bcast-badge">📢 공통 지시</span>' : "");

      if ((i.turn_index || 1) === 1) {
        var promptText = stripPrefix(i.message);
        html.push(
          '<div class="msg-row me">' +
          '<div class="avatar me">나</div>' +
          '<div class="bubble-wrap">' +
          '<div class="actor-line">' + turnBadge + '<span>나</span></div>' +
          '<div class="bubble me">' + esc(promptText) + '</div>' +
          '</div></div>'
        );
      } else {
        var toWho = actorMeta(i.source).name;
        html.push('<div class="relay-pill">🤝 회의 ' + i.turn_index + '/' + turnsLabel(i.max_turns) + ' · ' + esc(toWho) + '에게 전달 중</div>');
      }

      if (i.status === "done" && i.reply) {
        var meta = actorMeta(i.source);
        html.push(
          '<div class="msg-row">' +
          '<div class="avatar ' + meta.cls + '">' + meta.init + '</div>' +
          '<div class="bubble-wrap">' +
          '<div class="actor-line"><span>' + meta.name + '</span>' + turnBadge + '</div>' +
          '<div class="bubble ' + meta.cls + '">' + esc(i.reply) + '</div>' +
          '</div></div>'
        );
      }
    });
    box.innerHTML = html.join("") || '<div class="sub">아직 대화가 없어요.</div>';
    box.scrollTop = box.scrollHeight;
  }

  function buildMeetingMarkdown(group) {
    var lines = ["# " + group.title, "- 일시: " + fmtTime(group.created_at), ""];
    group.turns.forEach(function (t) {
      var actor = t.source === "pickle" ? "피클 AI" : "메타 뮤즈";
      lines.push("## 턴 " + (t.turn_index || 1) + "/" + turnsLabel(t.max_turns || 1) + " · " + actor);
      lines.push(t.reply || "(답변 대기 중)");
      lines.push("");
    });
    return lines.join("\n");
  }

  function renderArchive(items) {
    var box = $("#archiveList");
    var q = (state.archiveQuery || "").trim().toLowerCase();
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

    groups.reverse();
    if (q) {
      groups = groups.filter(function (g) {
        if ((g.title || "").toLowerCase().indexOf(q) >= 0) return true;
        return g.turns.some(function (t) {
          return ((t.reply || "") + " " + (t.message || "")).toLowerCase().indexOf(q) >= 0;
        });
      });
    }

    if (!groups.length) {
      box.innerHTML = '<div class="sub">저장된 회의록이 없어요.</div>';
      return;
    }

    box.innerHTML = groups.map(function (g) {
      var doneCnt = g.turns.filter(function (t) { return t.status === "done"; }).length;
      var badge = g.isMeeting
        ? ("자동 회의 " + doneCnt + "/" + turnsLabel(g.max_turns))
        : (doneCnt ? "1회 질문 · 완료" : "1회 질문 · 대기");
      var isOpen = Boolean(state.openMeetings[g.key]);
      var turnsHtml = g.turns.map(function (t) {
        var meta = actorMeta(t.source);
        var cls = meta.cls;
        var who = (t.max_turns > 1 ? ("턴 " + t.turn_index + "/" + turnsLabel(t.max_turns) + " · ") : "") + meta.name;
        return (
          '<div class="arc-turn ' + cls + '">' +
          '<div class="arc-turn-who">' + esc(who) + '</div>' +
          '<div class="arc-turn-txt">' + esc(t.reply || "답변 대기 중…") + '</div>' +
          '</div>'
        );
      }).join("");

      return (
        '<div class="arc-card' + (isOpen ? ' open' : '') + '" data-key="' + esc(g.key) + '">' +
        '<div class="arc-head">' +
        '<div class="arc-title-row"><span class="arc-title">' + esc(g.title) + '</span><span class="turn-badge">' + esc(badge) + '</span></div>' +
        '<div class="arc-meta"><span>' + esc(fmtTime(g.created_at)) + '</span><span>' + (isOpen ? '접기 ▲' : '펼쳐보기 ▼') + '</span></div>' +
        '</div>' +
        '<div class="arc-body">' +
        turnsHtml +
        '<div class="arc-actions">' +
        '<button type="button" class="ghost-btn arc-copy" data-key="' + esc(g.key) + '">📋 복사</button>' +
        '<button type="button" class="ghost-btn arc-dl" data-key="' + esc(g.key) + '">⬇️ .md 저장</button>' +
        '</div>' +
        '</div></div>'
      );
    }).join("");

    box.querySelectorAll(".arc-head").forEach(function (hd) {
      hd.addEventListener("click", function () {
        var key = hd.parentElement.dataset.key;
        state.openMeetings[key] = !state.openMeetings[key];
        renderArchive(state.feed);
      });
    });
    box.querySelectorAll(".arc-copy").forEach(function (btn) {
      btn.addEventListener("click", function () {
        var g = groupsMap[btn.dataset.key];
        if (!g) return;
        navigator.clipboard && navigator.clipboard.writeText(buildMeetingMarkdown(g));
        btn.textContent = "복사됨!";
        setTimeout(function () { btn.textContent = "📋 복사"; }, 1200);
      });
    });
    box.querySelectorAll(".arc-dl").forEach(function (btn) {
      btn.addEventListener("click", function () {
        var g = groupsMap[btn.dataset.key];
        if (!g) return;
        var blob = new Blob([buildMeetingMarkdown(g)], { type: "text/markdown;charset=utf-8" });
        var a = document.createElement("a");
        a.href = URL.createObjectURL(blob);
        a.download = "ai-office-" + g.key + ".md";
        a.click();
      });
    });
  }

  async function syncFeed() {
    if (!token()) return;
    try {
      var data = await api("/api/agent-chat/feed");
      state.feed = data.items || [];
      state.agents = data.agents || null;
      renderAgentStatus(state.agents, data.server_time);
      renderOffice(state.feed);
      renderRoom(state.feed);
      renderArchive(state.feed);

      var unacked = state.feed.filter(function (i) {
        return !i.meeting_id && i.status === "done" && !i.acked;
      });
      unacked.forEach(function (i) {
        api("/api/muse-chat/ack", { method: "POST", body: JSON.stringify({ id: i.id }) }).catch(function () {});
      });
    } catch (_) {}
  }

  function updateTargetHint() {
    var hints = {
      "all": "피클 AI, 메타 뮤즈, Gemini, ChatGPT Dot에게 동시에 공통 지시를 보냅니다. ('멈춰' 전송 시 진행 중인 회의 중단)",
      "both": "피클 AI와 메타 뮤즈에게 동시에 공통 지시를 보냅니다.",
      "agent-room": "메타 뮤즈가 60초마다 새 지시를 확인하고 답변해요.",
      "pickle": "피클 AI가 5분마다 새 지시를 확인하고 답변해요.",
      "gemini": "Gemini가 전략·리서치 관점으로 바로 답변해요.",
      "dot": "ChatGPT Dot이 MCP 플러그인으로 연결되어 답변해요."
    };
    $("#officeTargetHint").textContent = hints[state.officeTarget] || "";
  }

  function updateModeUI() {
    sessionStorage.setItem(SS_MODE, state.mode);
    sessionStorage.setItem(SS_TURNS, String(state.turns));
    document.querySelectorAll("#modeSeg .seg-btn").forEach(function (b) {
      b.classList.toggle("on", b.dataset.mode === state.mode);
    });
    $("#turnPills").classList.toggle("hidden", state.mode !== "meeting");
    document.querySelectorAll("#turnPills .pill").forEach(function (p) {
      p.classList.toggle("on", Number(p.dataset.turns) === state.turns);
    });
    var tLabel = state.turns >= 900 ? "무제한(결론 나거나 중단할 때까지)" : (state.turns + "턴 동안");
    $("#modeHint").textContent =
      state.mode === "meeting"
        ? "메타 뮤즈 ↔ 피클 AI ↔ Gemini ↔ ChatGPT Dot이 " + tLabel + " 4자 자동 회의를 진행합니다."
        : "메타 뮤즈에게 1회 질문을 보냅니다.";
  }

  function bindEvents() {
    $("#logoutBtn").addEventListener("click", function () { logout(""); });

    document.querySelectorAll(".tab").forEach(function (btn) {
      btn.addEventListener("click", function () {
        state.tab = btn.dataset.tab;
        document.querySelectorAll(".tab").forEach(function (b) { b.classList.toggle("on", b === btn); });
        document.querySelectorAll(".tab-panel").forEach(function (p) { p.classList.toggle("on", p.id === "tab-" + state.tab); });
      });
    });

    document.querySelectorAll("#targetCards .agent-card").forEach(function (card) {
      card.addEventListener("click", function () {
        state.officeTarget = card.dataset.target;
        document.querySelectorAll("#targetCards .agent-card").forEach(function (c) { c.classList.toggle("on", c === card); });
        updateTargetHint();
      });
    });

    document.querySelectorAll("#modeSeg .seg-btn").forEach(function (b) {
      b.addEventListener("click", function () { state.mode = b.dataset.mode; updateModeUI(); });
    });
    document.querySelectorAll("#turnPills .pill").forEach(function (p) {
      p.addEventListener("click", function () { state.turns = Number(p.dataset.turns); updateModeUI(); });
    });

    $("#officeSendBtn").addEventListener("click", async function () {
      var msg = $("#officeInput").value.trim();
      if (!msg) return;
      $("#officeInput").value = "";
      await api("/api/muse-chat/send", {
        method: "POST",
        body: JSON.stringify({ message: msg, source: state.officeTarget, meeting_turns: 1 })
      });
      syncFeed();
    });

    $("#roomSendBtn").addEventListener("click", async function () {
      var msg = $("#roomInput").value.trim();
      if (!msg) return;
      $("#roomInput").value = "";
      var turns = state.mode === "meeting" ? state.turns : 1;
      await api("/api/muse-chat/send", {
        method: "POST",
        body: JSON.stringify({ message: msg, source: "agent-room", meeting_turns: turns })
      });
      syncFeed();
    });

    $("#stopMeetingBtn").addEventListener("click", async function () {
      await api("/api/muse-chat/meeting/stop", {
        method: "POST",
        body: JSON.stringify({})
      });
      syncFeed();
    });

    $("#cleanBtn").addEventListener("click", function () {
      var last = state.feed[state.feed.length - 1];
      state.hiddenBefore = last ? last.created_at : new Date().toISOString();
      sessionStorage.setItem(SS_HIDDEN, state.hiddenBefore);
      renderRoom(state.feed);
    });
    $("#restoreBtn").addEventListener("click", function () {
      state.hiddenBefore = "";
      sessionStorage.removeItem(SS_HIDDEN);
      renderRoom(state.feed);
    });
    $("#archiveSearch").addEventListener("input", function (e) {
      state.archiveQuery = e.target.value || "";
      renderArchive(state.feed);
    });
  }

  function enterMain() {
    $("#loginView").classList.add("hidden");
    $("#mainView").classList.remove("hidden");
    $("#userEmail").textContent = sessionStorage.getItem(SS_EMAIL) || "";
    updateTargetHint();
    updateModeUI();
    syncFeed();
  }

  function initGoogle() {
    if (!CLIENT_ID || CLIENT_ID.indexOf("YOUR_GOOGLE_CLIENT_ID") === 0) {
      $("#loginStatus").textContent = "config.js 에 GOOGLE_CLIENT_ID 와 RELAY_BASE_URL 을 넣어 주세요.";
      return;
    }
    if (!window.google || !google.accounts || !google.accounts.id) {
      setTimeout(initGoogle, 300);
      return;
    }
    google.accounts.id.initialize({
      client_id: CLIENT_ID,
      callback: async function (resp) {
        try {
          $("#loginStatus").textContent = "확인 중…";
          var out = await api("/api/auth/google", {
            method: "POST",
            body: JSON.stringify({ id_token: resp.credential })
          });
          sessionStorage.setItem(SS_TOKEN, out.token);
          sessionStorage.setItem(SS_EMAIL, out.email);
          enterMain();
        } catch (e) {
          $("#loginStatus").textContent = e.message || "로그인 실패";
        }
      }
    });
    google.accounts.id.renderButton($("#gSignInBtn"), { theme: "outline", size: "large", width: 260 });
  }

  bindEvents();
  if (token()) enterMain();
  initGoogle();
  setInterval(function () { if (token() && state.tab === "office") syncFeed(); }, 25000);
  setInterval(function () { if (token() && state.tab === "room") syncFeed(); }, 28000);
})();
