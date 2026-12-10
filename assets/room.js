/* 에이전트 채팅방 탭 — 28초 피드 동기화, 화면만 정리(clearedBefore), 자동 회의(4턴) 토글 */
(function (global) {
  'use strict';

  var AIO = global.AIO;
  var util = AIO.util;
  var CLEARED_KEY = 'aio.room.clearedBefore';
  var MEETING_KEY = 'aio.room.meetingTurns';
  var MEETING_TURNS = 4;

  var state = {
    items: [],
    extras: [],
    clearedBefore: null,
    meetingTurns: 1,
    started: false,
    active: false,
    inFlight: false,
    timer: null,
    lastSync: null,
    unseen: 0,
    onUnread: null,
    onTargetChange: null,
    onModeChange: null
  };

  var els = {};

  function init() {
    els.feed = util.qs('#roomFeed');
    els.scroll = util.qs('#roomScroll');
    els.statusText = util.qs('#roomStatusText');
    els.clearBtn = util.qs('#clearBtn');
    els.clearedNote = util.qs('#roomCleared');
    els.undoBtn = util.qs('#undoClearBtn');
    els.meetingTray = util.qs('#meetingTray');
    els.meetingNote = util.qs('#meetingNote');

    var stored = util.getJSON(CLEARED_KEY, null);
    state.clearedBefore = stored && typeof stored.created_at === 'string' ? stored : null;
    state.meetingTurns = parseTurns(util.getJSON(MEETING_KEY, 1));

    if (els.clearBtn) els.clearBtn.addEventListener('click', clearScreen);
    if (els.undoBtn) els.undoBtn.addEventListener('click', undoClear);
    if (els.meetingTray) {
      Array.prototype.forEach.call(
        els.meetingTray.querySelectorAll('.meeting-option'),
        function (button) {
          button.addEventListener('click', function () {
            setMeetingTurns(button.getAttribute('data-turns'));
          });
        }
      );
    }

    syncClearedNote();
    applyMeetingUi();
    render();
  }

  /* ---------------------------------------------------------- meeting mode */
  function parseTurns(value) {
    var turns = Number(value);
    return turns > 1 ? MEETING_TURNS : 1;
  }

  function setMeetingTurns(value) {
    var next = parseTurns(value);
    if (next === state.meetingTurns) {
      applyMeetingUi();
      return;
    }
    state.meetingTurns = next;
    util.setJSON(MEETING_KEY, next);
    applyMeetingUi();
    if (typeof state.onModeChange === 'function') state.onModeChange(next);
  }

  function applyMeetingUi() {
    if (!els.meetingTray) return;
    Array.prototype.forEach.call(
      els.meetingTray.querySelectorAll('.meeting-option'),
      function (button) {
        var isSelected = parseTurns(button.getAttribute('data-turns')) === state.meetingTurns;
        button.classList.toggle('is-selected', isSelected);
        button.setAttribute('aria-checked', isSelected ? 'true' : 'false');
      }
    );
    if (els.meetingNote) els.meetingNote.hidden = state.meetingTurns <= 1;
  }

  function meetingStatus(items) {
    var newest = null;
    var meeting = null;
    (items || []).forEach(function (item) {
      if (!item) return;
      if (!newest || itemKey(item) > itemKey(newest)) newest = item;
      if (item.meeting_id && item.max_turns) {
        if (!meeting || itemKey(item) > itemKey(meeting)) meeting = item;
      }
    });
    if (!meeting) return null;
    var left = Number(meeting.turns_left) || 0;
    var isNewest = !!(newest && newest.meeting_id === meeting.meeting_id);
    if (!isNewest && left === 0) return null;
    return {
      turn: Number(meeting.turn_index) || 1,
      max: Number(meeting.max_turns) || 0,
      left: left,
      waiting: meeting.status === 'pending'
    };
  }

  function syncStatus() {
    var progress = meetingStatus(state.items);
    if (progress) {
      var label = '🤝 자동 회의 ' + progress.turn + '/' + progress.max;
      if (progress.left > 0) {
        setStatus(label + (progress.waiting ? ' · 다음 답변을 기다려요' : ' · 다음 턴 준비 중'));
      } else {
        setStatus(label + ' 완료 · 마지막 동기화 ' + util.formatClock(state.lastSync || new Date()));
      }
      return;
    }
    setStatus('마지막 동기화 ' + util.formatClock(state.lastSync || new Date()) + ' · 28초마다');
  }

  function syncClearedNote() {
    if (els.clearedNote) els.clearedNote.hidden = !state.clearedBefore;
  }

  function itemKey(item) {
    return AIO.chat.sortKey(item);
  }

  function isAfterClear(item) {
    if (!state.clearedBefore) return true;
    return itemKey(item) > itemKey(state.clearedBefore);
  }

  function visibleItems() {
    return state.items.filter(isAfterClear);
  }

  function allVisibleForRender() {
    var merged = visibleItems().concat(state.extras.filter(isAfterClear));
    merged.sort(function (a, b) {
      var left = itemKey(a);
      var right = itemKey(b);
      return left < right ? -1 : left > right ? 1 : 0;
    });
    return merged;
  }

  function render() {
    if (!els.feed) return;
    var stick = util.nearBottom(els.scroll);
    var cleared = !!state.clearedBefore;
    AIO.chat.render(els.feed, allVisibleForRender(), {
      showTarget: false,
      emptyEmoji: cleared ? '🧹' : '💬',
      emptyTitle: cleared ? '화면을 정리했어요' : '아직 대화가 없어요',
      emptyText: cleared
        ? '서버 기록은 그대로 남아 있어요. 새 메시지가 오면 여기서부터 다시 보여드릴게요.'
        : '아래 입력창에서 메타 뮤즈에게 바로 말을 걸 수 있어요.'
    });
    if (stick) util.scrollToBottom(els.scroll);
  }

  function setStatus(text) {
    if (els.statusText) els.statusText.textContent = text;
  }

  function upsertExtras(feedItems) {
    var ids = Object.create(null);
    feedItems.forEach(function (item) {
      if (item && item.id) ids[item.id] = true;
    });
    var now = Date.now();
    state.extras = state.extras.filter(function (item) {
      if (ids[item.id]) return false;
      return now - (item._addedAt || 0) < 25000;
    });
  }

  function countNew(previousIds, feedItems) {
    var fresh = 0;
    feedItems.forEach(function (item) {
      if (!item || !item.id) return;
      if (!previousIds[item.id] && isAfterClear(item)) fresh += 1;
    });
    return fresh;
  }

  async function pollOnce() {
    if (!state.started || state.inFlight || !AIO.api.isLoggedIn()) return;
    state.inFlight = true;
    var firstLoad = !state.lastSync;

    var previousIds = Object.create(null);
    state.items.forEach(function (item) {
      if (item && item.id) previousIds[item.id] = true;
    });

    var slowTimer = setTimeout(function () {
      if (state.inFlight) setStatus('무료 서버가 깨어나는 중이에요…');
    }, 9000);

    try {
      var data = await AIO.api.getFeed();
      var items = data && Array.isArray(data.items) ? data.items : [];
      state.items = items;
      upsertExtras(items);

      var fresh = countNew(previousIds, items);
      if (fresh && !firstLoad && !state.active) {
        state.unseen += fresh;
        if (state.onUnread) state.onUnread(state.unseen);
      }

      state.lastSync = new Date();
      syncStatus();
      render();
    } catch (error) {
      if (error.status === 401) {
        setStatus('다시 로그인하면 이어서 불러와요');
      } else if (error.status === 429) {
        setStatus('요청이 너무 잦아요 · 잠시 뒤 다시 불러올게요');
      } else {
        setStatus('연결이 불안정해요 · 다음 주기에 다시 시도해요');
      }
    } finally {
      clearTimeout(slowTimer);
      state.inFlight = false;
    }
  }

  function start() {
    if (state.started) return;
    state.started = true;
    setStatus('새 대화를 불러오는 중…');
    pollOnce();
    state.timer = setInterval(pollOnce, (global.AIO_CONFIG || {}).pollRoomMs || 28000);
  }

  function stop() {
    state.started = false;
    state.inFlight = false;
    if (state.timer) clearInterval(state.timer);
    state.timer = null;
    state.lastSync = null;
    setStatus('28초마다 새 대화를 불러와요.');
  }

  async function send(text) {
    var message = String(text || '').trim();
    if (!message) return false;
    if (!AIO.api.isLoggedIn()) {
      util.toast('먼저 로그인해 주세요');
      return false;
    }
    try {
      var data = await AIO.api.sendMessage(message, 'agent-room', state.meetingTurns);
      var id = data && data.id ? data.id : 'local-' + Date.now();
      state.extras.push({
        id: id,
        message: message,
        source: 'agent-room',
        status: 'pending',
        reply: null,
        created_at: (data && data.created_at) || new Date().toISOString(),
        replied_at: null,
        acked: false,
        meeting_id: (data && data.meeting_id) || null,
        turn_index: (data && data.turn_index) || null,
        max_turns: (data && data.max_turns) || null,
        turns_left: (data && data.turns_left) || null,
        _addedAt: Date.now()
      });
      render();
      util.scrollToBottom(els.scroll);
      util.toast(
        state.meetingTurns > 1
          ? '🤝 자동 회의 ' + state.meetingTurns + '턴을 시작했어요'
          : '채팅방에 보냈어요'
      );
      pollOnce();
      return true;
    } catch (error) {
      AIO.api.report(error, '메시지를 보내지 못했어요');
      return false;
    }
  }

  function newestItem() {
    var visible = allVisibleForRender();
    if (!visible.length) return null;
    return visible.reduce(function (latest, item) {
      return itemKey(item) > itemKey(latest) ? item : latest;
    }, visible[0]);
  }

  function clearScreen() {
    var newest = newestItem();
    if (!newest) {
      util.toast('정리할 대화가 없어요');
      return;
    }
    state.clearedBefore = { created_at: newest.created_at, id: newest.id };
    util.setJSON(CLEARED_KEY, state.clearedBefore);
    syncClearedNote();
    render();
    setStatus('화면만 정리했어요 · 서버 기록은 그대로');
    util.toast('화면에서만 지웠어요. 서버 기록은 남아 있어요');
  }

  function undoClear() {
    state.clearedBefore = null;
    util.removeKey(CLEARED_KEY);
    syncClearedNote();
    render();
    setStatus('정리를 되돌렸어요');
  }

  AIO.room = {
    init: init,
    start: start,
    stop: stop,
    send: send,
    pollNow: pollOnce,
    clearScreen: clearScreen,
    undoClear: undoClear,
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
    onModeChange: function (handler) {
      state.onModeChange = typeof handler === 'function' ? handler : null;
    },
    setMeetingTurns: setMeetingTurns,
    meetingTurns: function () {
      return state.meetingTurns;
    },
    placeholder: function () {
      if (state.meetingTurns > 1) {
        return '회의 주제를 입력하세요 · 자동 회의 ' + state.meetingTurns + '턴';
      }
      return '에이전트 채팅방에 보낼 메시지를 입력하세요';
    },
    hasClearedBefore: function () {
      return !!state.clearedBefore;
    }
  };
})(window);
