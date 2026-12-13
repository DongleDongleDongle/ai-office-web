(function () {
  var CFG = window.AI_OFFICE_CONFIG || {};
  var BASE = (CFG.RELAY_BASE_URL || "").replace(/\/+$/, "");
  var CLIENT_ID = CFG.GOOGLE_CLIENT_ID || "";

  var SS_TOKEN = "ai_office_token";
  var SS_EMAIL = "ai_office_email";
  var SS_TURNS_ALL = "ai_office_turns_all";
  var SS_TURNS_CUSTOM = "ai_office_turns_custom";
  var SS_HIDDEN_ALL = "ai_office_hidden_all";
  var SS_HIDDEN_CUSTOM = "ai_office_hidden_custom";
  var LS_ACTIVE = "ai_office_active_agents";
  var LS_ROOMS = "ai_office_custom_rooms";
  var LS_CUR_ROOM = "ai_office_cur_room";

  var ALL_AGENTS = ["agent-room", "pickle", "gemini", "dot", "groq"];
  var AGENT_META = {
    "agent-room": { cls: "muse", name: "메타 뮤즈", short: "뮤즈", ico: "🎧", init: "뮤" },
    "pickle": { cls: "pickle", name: "피클 AI", short: "피클", ico: "🥒", init: "피" },
    "gemini": { cls: "gemini", name: "Gemini", short: "Gemini", ico: "✨", init: "제" },
    "dot": { cls: "dot", name: "ChatGPT Dot", short: "Dot", ico: "⚫", init: "D" },
    "groq": { cls: "groq", name: "Groq", short: "Groq", ico: "⚡", init: "G" }
  };

  function loadJson(key, fallback) {
    try {
      var raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch (_) { return fallback; }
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
    hiddenAll: sessionStorage.getItem(SS_HIDDEN_ALL) || "",
    hiddenCustom: loadJson(SS_HIDDEN_CUSTOM, {}),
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

  function turnsLabel(n) { return Number(n) >= 900 ? "무제한" : String(n); }

  function fmtTime(iso) {
    if (!iso) return "";
    try {
      return new Date(iso).toLocaleString("ko-KR", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
    } catch (_) { return ""; }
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
    $("#activeSummary").textContent = "활성 AI (" + state.activeAgents.length + "): " + makeRoomLabel(state.activeAgents);
    updateTargetHint();
  }

  function renderAgentsStatus(agents, serverTime) {
    var badge = $("#lastCheckBadge");
    var timeEl = $("#lastCheckTime");
    if (serverTime && badge && timeEl) {
      badge.classList.remove("hidden");
      timeEl.textContent = "최근 확인 " + fmtTime(serverTime);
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
        el.innerHTML = '<span class="dot"></span> ' + (info.connected ? "연결됨" : "대기");
      }
    });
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

  function renderFeedInto(box, statusEl, stopBtn, list, activeNote) {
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

    var html = [];
    list.forEach(function (i) {
      var turnBadge = i.meeting_id
        ? '<span class="turn-badge">회의 ' + i.turn_index + '/' + turnsLabel(i.max_turns) + '</span>'
        : (i.is_broadcast ? '<span class="bcast-badge">📢 공통 지시</span>' : "");

      if (i.is_boss_inject) {
        turnBadge = '<span class="bcast-badge">⚡ 추가 지시</span>';
      }
      if ((i.turn_index || 1) === 1 || i.is_boss_inject) {
        html.push(
          '<div class="msg-row me">' +
          '<div class="avatar me">나</div>' +
          '<div class="bubble-wrap">' +
          '<div class="actor-line">' + turnBadge + '<span>나</span></div>' +
          '<div class="bubble me">' + esc(stripPrefix(i.message)) + '</div>' +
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
          '<div class="actor-line"><span>' + meta.name + '</span>' + turnBadge + '</div>' +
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
    box.innerHTML = html.join("") || '<div class="sub">아직 대화가 없어요.</div>';
    box.scrollTop = box.scrollHeight;
  }

  function renderRooms(items) {
    // 모든 AI 협업방 (room_id 없음 또는 room_id === 'all')
    var allItems = items.filter(function (i) {
      var inAll = !i.room_id || i.room_id === "all";
      return inAll && (!state.hiddenAll || (i.created_at || "") > state.hiddenAll);
    });
    renderFeedInto($("#chatFeedAll"), $("#roomAllStatus"), $("#stopAllBtn"), allItems, "5명 전체 협업방 · 준비 완료");
    var hasPendingAll = allItems.some(function (i) { return i.status === "pending"; });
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
    var hid = state.hiddenCustom[room.id] || "";
    var customItems = items.filter(function (i) {
      return i.room_id === room.id && (!hid || (i.created_at || "") > hid);
    });
    renderFeedInto($("#chatFeedCustom"), $("#roomCustomStatus"), $("#stopCustomBtn"), customItems, makeRoomLabel(room.agents) + " · 준비 완료");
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

      return (
        '<div class="arc-card' + (isOpen ? ' open' : '') + '" data-key="' + esc(g.key) + '">' +
        '<div class="arc-head"><div class="arc-title-row"><span class="arc-title">' + esc(g.title) + '</span><span class="turn-badge">' + esc(badge) + '</span></div>' +
        '<div class="arc-meta"><span>' + esc(fmtTime(g.created_at)) + '</span><span>' + (isOpen ? '접기 ▲' : '펼쳐보기 ▼') + '</span></div></div>' +
        '<div class="arc-body">' + turnsHtml +
        '<div class="arc-actions"><button type="button" class="ghost-btn arc-copy" data-key="' + esc(g.key) + '">📋 복사</button><button type="button" class="ghost-btn arc-dl" data-key="' + esc(g.key) + '">⬇️ .md 저장</button></div>' +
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
  }

  async function syncFeed() {
    if (!token()) return;
    try {
      var data = await api("/api/agent-chat/feed");
      state.feed = data.items || [];
      state.agents = data.agents || null;
      renderAgentsStatus(state.agents, data.server_time);
      renderOffice(state.feed);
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
      var last = state.feed[state.feed.length - 1];
      state.hiddenAll = last ? last.created_at : new Date().toISOString();
      sessionStorage.setItem(SS_HIDDEN_ALL, state.hiddenAll);
      renderRooms(state.feed);
    });
    $("#restoreAllBtn").addEventListener("click", function () {
      state.hiddenAll = "";
      sessionStorage.removeItem(SS_HIDDEN_ALL);
      renderRooms(state.feed);
    });

    $("#cleanCustomBtn").addEventListener("click", function () {
      var room = currentCustomRoom();
      var last = state.feed[state.feed.length - 1];
      state.hiddenCustom[room.id] = last ? last.created_at : new Date().toISOString();
      localStorage.setItem(SS_HIDDEN_CUSTOM, JSON.stringify(state.hiddenCustom));
      renderRooms(state.feed);
    });
    $("#restoreCustomBtn").addEventListener("click", function () {
      var room = currentCustomRoom();
      delete state.hiddenCustom[room.id];
      localStorage.setItem(SS_HIDDEN_CUSTOM, JSON.stringify(state.hiddenCustom));
      renderRooms(state.feed);
    });

    $("#archiveSearch").addEventListener("input", function (e) {
      state.archiveQuery = e.target.value;
      renderArchive(state.feed);
    });
  }

  function enterMain(email) {
    $("#userEmail").textContent = email || "";
    $("#loginView").classList.add("hidden");
    $("#mainView").classList.remove("hidden");
    renderActiveToggles();
    updateModeUIAll();
    updateModeUICustom();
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
