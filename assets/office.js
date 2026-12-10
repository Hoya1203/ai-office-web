/* 비서실 지시 탭 — 지시 대상 선택, 전송, 25초 답변 폴링 + 즉시 ack */
(function (global) {
  'use strict';

  var AIO = global.AIO;
  var util = AIO.util;
  var HISTORY_KEY = 'aio.office.history';
  var TARGET_KEY = 'aio.office.target';
  var MAX_ENTRIES = 200;

  var state = {
    entries: [],
    target: 'muse',
    started: false,
    active: true,
    inFlight: false,
    timer: null,
    lastCheck: null,
    unseen: 0,
    ackedIds: Object.create(null),
    onUnread: null
  };

  var els = {};

  function init() {
    els.feed = util.qs('#officeFeed');
    els.scroll = util.qs('#officeScroll');
    els.status = util.qs('#officeStatus');
    els.statusText = util.qs('#officeStatusText');
    els.tray = util.qs('#targetTray');
    els.note = util.qs('#targetNote');

    var stored = util.getJSON(HISTORY_KEY, []);
    state.entries = Array.isArray(stored) ? stored.filter(isEntry) : [];
    var storedTarget = util.getJSON(TARGET_KEY, 'muse');
    state.target = storedTarget === 'pickle' ? 'pickle' : 'muse';

    if (els.tray) {
      Array.prototype.forEach.call(els.tray.querySelectorAll('.target'), function (button) {
        button.addEventListener('click', function () {
          setTarget(button.getAttribute('data-target'));
        });
      });
    }
    applyTargetUi();
    render();
  }

  function isEntry(item) {
    return !!item && typeof item.id === 'string' && item.id.length > 0;
  }

  function findEntry(id) {
    for (var i = 0; i < state.entries.length; i += 1) {
      if (state.entries[i].id === id) return state.entries[i];
    }
    return null;
  }

  function upsert(entry) {
    var existing = findEntry(entry.id);
    if (existing) {
      Object.keys(entry).forEach(function (key) {
        if (entry[key] !== undefined) existing[key] = entry[key];
      });
      return existing;
    }
    state.entries.push(entry);
    if (state.entries.length > MAX_ENTRIES) {
      state.entries.sort(function (a, b) {
        return String(a.created_at) < String(b.created_at) ? -1 : 1;
      });
      state.entries = state.entries.slice(state.entries.length - MAX_ENTRIES);
    }
    return entry;
  }

  function save() {
    util.setJSON(HISTORY_KEY, state.entries);
  }

  function render() {
    if (!els.feed) return;
    var stick = util.nearBottom(els.scroll);
    AIO.chat.render(els.feed, state.entries, {
      showTarget: true,
      emptyEmoji: '🗂️',
      emptyTitle: '아직 보낸 지시가 없어요',
      emptyText: '아래에서 지시 대상을 고르고 첫 지시를 보내 보세요. 답변은 25초 안에 도착해요.'
    });
    if (stick) util.scrollToBottom(els.scroll);
  }

  function setStatus(mode, text) {
    if (!els.status) return;
    els.status.setAttribute('data-state', mode);
    if (els.statusText) els.statusText.textContent = text;
  }

  function applyTargetUi() {
    if (!els.tray) return;
    Array.prototype.forEach.call(els.tray.querySelectorAll('.target'), function (button) {
      var isSelected = button.getAttribute('data-target') === state.target;
      button.classList.toggle('is-selected', isSelected);
      button.setAttribute('aria-checked', isSelected ? 'true' : 'false');
    });
    if (els.note) {
      els.note.textContent = state.target === 'pickle'
        ? '피클AI가 5분마다 릴레이 큐(source=pickle)를 확인해 답변해요. (새 지시가 없을 땐 조용히 대기해요)'
        : '메타 뮤즈가 25초마다 새 지시를 확인하고 답변해요.';
    }
  }

  function setTarget(name) {
    state.target = name === 'pickle' ? 'pickle' : 'muse';
    util.setJSON(TARGET_KEY, state.target);
    applyTargetUi();
    if (typeof state.onTargetChange === 'function') state.onTargetChange(state.target);
  }

  function entryFromServer(item) {
    return {
      id: item.id,
      message: typeof item.message === 'string' ? item.message : '',
      source: item.source || 'web',
      /* 누가 쓴 메시지인지(me|pickle|muse). 모르는 값은 chat.js가 '나'로 그립니다. */
      sender: typeof item.sender === 'string' ? item.sender : 'me',
      status: item.status === 'done' ? 'done' : 'pending',
      reply: typeof item.reply === 'string' && item.reply.length ? item.reply : null,
      created_at: item.created_at || new Date().toISOString(),
      replied_at: item.replied_at || null,
      acked: !!item.acked,
      acked_at: item.acked_at || null,
      /* 자동 회의 중계 턴도 말풍선이 아니라 시스템 배지로 그리려면 이 값들이 필요합니다. */
      meeting_id: item.meeting_id || null,
      topic: typeof item.topic === 'string' ? item.topic : null,
      turn_index: typeof item.turn_index === 'number' ? item.turn_index : null,
      max_turns: typeof item.max_turns === 'number' ? item.max_turns : null,
      turns_left: typeof item.turns_left === 'number' ? item.turns_left : null
    };
  }

  /* 화면에 먼저 띄우고, 그 직후에 확인(ack)을 보냅니다. */
  async function applyReplies(items) {
    var freshIds = [];
    items.forEach(function (item) {
      if (!item || typeof item.id !== 'string' || !item.id) return;
      if (state.ackedIds[item.id]) return;
      var entry = entryFromServer(item);
      entry.acked = false;
      upsert(entry);
      state.ackedIds[item.id] = true;
      freshIds.push(item.id);
      if (!state.active) state.unseen += 1;
    });

    if (!freshIds.length) return;

    save();
    render();
    if (state.onUnread) state.onUnread(state.unseen);
    if (!state.active) util.toast('메타 뮤즈의 답변이 도착했어요');

    for (var i = 0; i < freshIds.length; i += 1) {
      try {
        await AIO.api.ack(freshIds[i]);
        var entry = findEntry(freshIds[i]);
        if (entry) {
          entry.acked = true;
          entry.acked_at = new Date().toISOString();
        }
      } catch (error) {
        delete state.ackedIds[freshIds[i]];
      }
    }

    save();
    render();
  }

  async function pollOnce() {
    if (!state.started || state.inFlight || !AIO.api.isLoggedIn()) return;
    state.inFlight = true;
    setStatus('checking', '새 답변 확인 중…');

    var slowTimer = setTimeout(function () {
      if (state.inFlight) setStatus('checking', '무료 서버가 깨어나는 중이에요…');
    }, 9000);

    try {
      var data = await AIO.api.getReplies();
      var items = data && Array.isArray(data.items) ? data.items : [];
      await applyReplies(items);
      state.lastCheck = new Date();
      setStatus('ok', '마지막 확인 ' + util.formatClock(state.lastCheck));
    } catch (error) {
      if (error.status === 401) {
        setStatus('idle', '다시 로그인하면 이어서 확인해요');
      } else if (error.status === 429) {
        setStatus('error', '요청이 너무 잦아요 · 잠시 뒤 다시 확인할게요');
      } else {
        setStatus('error', '연결이 불안정해요 · 다음 주기에 다시 시도해요');
      }
    } finally {
      clearTimeout(slowTimer);
      state.inFlight = false;
    }
  }

  function start() {
    if (state.started) return;
    state.started = true;
    state.active = true;
    state.unseen = 0;
    if (state.onUnread) state.onUnread(0);
    setStatus('checking', '새 답변 확인 중…');
    pollOnce();
    state.timer = setInterval(pollOnce, (global.AIO_CONFIG || {}).pollOfficeMs || 25000);
  }

  function stop() {
    state.started = false;
    state.inFlight = false;
    if (state.timer) clearInterval(state.timer);
    state.timer = null;
    state.lastCheck = null;
    setStatus('idle', '로그인하면 자동으로 확인해요');
  }

  async function send(text) {
    var message = String(text || '').trim();
    if (!message) return false;
    if (!AIO.api.isLoggedIn()) {
      util.toast('먼저 로그인해 주세요');
      return false;
    }
    var source = state.target === 'pickle' ? 'pickle' : 'web';

    try {
      var data = await AIO.api.sendMessage(message, source);
      var entry = {
        id: data && data.id ? data.id : 'local-' + Date.now(),
        message: message,
        source: source,
        sender: 'me',
        status: 'pending',
        reply: null,
        created_at: (data && data.created_at) || new Date().toISOString(),
        replied_at: null,
        acked: false
      };
      upsert(entry);
      save();
      render();
      util.scrollToBottom(els.scroll);
      setStatus('ok', '보냈어요 · 답변을 기다리는 중');
      util.toast(state.target === 'pickle' ? '피클AI 앞으로 큐에 넣었어요' : '메타 뮤즈에게 보냈어요');
      return true;
    } catch (error) {
      AIO.api.report(error, '지시를 보내지 못했어요');
      return false;
    }
  }

  AIO.office = {
    init: init,
    start: start,
    stop: stop,
    send: send,
    pollNow: pollOnce,
    setActive: function (value) {
      state.active = !!value;
      if (state.active) {
        render();
        if (typeof requestAnimationFrame === 'function') {
          requestAnimationFrame(function () {
            util.scrollToBottom(els.scroll);
          });
        }
      }
      if (state.active && state.unseen) {
        state.unseen = 0;
        if (state.onUnread) state.onUnread(0);
      }
    },
    onUnread: function (handler) {
      state.onUnread = typeof handler === 'function' ? handler : null;
    },
    onTargetChange: function (handler) {
      state.onTargetChange = typeof handler === 'function' ? handler : null;
    },
    currentTarget: function () {
      return state.target;
    },
    placeholder: function () {
      return state.target === 'pickle'
        ? '피클AI에게 남길 지시를 입력하세요'
        : '메타 뮤즈에게 지시할 내용을 입력하세요';
    }
  };
})(window);
