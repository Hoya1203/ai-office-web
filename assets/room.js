/* 에이전트 채팅방 탭 — 28초 피드 동기화, 화면만 정리(clearedBefore), 자동 회의 토글 + 턴 수(4·6·8) 선택 */
(function (global) {
  'use strict';

  var AIO = global.AIO;
  var util = AIO.util;
  var CLEARED_KEY = 'aio.room.clearedBefore';
  var MEETING_KEY = 'aio.room.meetingTurns';
  var MODE_KEY = 'aio.room.mode';
  var TURN_CHOICES = [4, 6, 8];
  var DEFAULT_TURNS = 4;
  /* 뮤즈 60초 + 피클 5분 교대로 도는 실제 체감 시간 */
  var TURN_MINUTES = { 4: 10, 6: 15, 8: 20 };

  var state = {
    items: [],
    extras: [],
    clearedBefore: null,
    mode: 'single',
    turns: DEFAULT_TURNS,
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
    els.turnPills = util.qs('#turnPills');
    els.meetingNote = util.qs('#meetingNote');

    var stored = util.getJSON(CLEARED_KEY, null);
    state.clearedBefore = stored && typeof stored.created_at === 'string' ? stored : null;
    restoreMeetingMode();

    if (els.clearBtn) els.clearBtn.addEventListener('click', clearScreen);
    if (els.undoBtn) els.undoBtn.addEventListener('click', undoClear);
    if (els.meetingTray) {
      Array.prototype.forEach.call(
        els.meetingTray.querySelectorAll('.meeting-option'),
        function (button) {
          button.addEventListener('click', function () {
            setMode(button.getAttribute('data-mode'));
          });
        }
      );
    }
    if (els.turnPills) {
      Array.prototype.forEach.call(
        els.turnPills.querySelectorAll('.turn-pill'),
        function (button) {
          button.addEventListener('click', function () {
            setTurns(button.getAttribute('data-turns'));
          });
        }
      );
    }

    syncClearedNote();
    applyMeetingUi();
    render();
  }

  /* ---------------------------------------------------------- meeting mode */
  function allowedTurns(value) {
    var turns = Number(value);
    return TURN_CHOICES.indexOf(turns) >= 0 ? turns : DEFAULT_TURNS;
  }

  /* 예전에는 aio.room.meetingTurns 하나에 1(1회)·4(회의)를 저장했습니다. */
  function restoreMeetingMode() {
    var legacy = util.getJSON(MEETING_KEY, null);
    var storedMode = util.getJSON(MODE_KEY, null);
    state.turns = allowedTurns(legacy === null ? DEFAULT_TURNS : legacy);
    if (storedMode === 'meeting' || storedMode === 'single') {
      state.mode = storedMode;
    } else {
      state.mode = Number(legacy) > 1 ? 'meeting' : 'single';
    }
  }

  function setMode(value) {
    var next = value === 'meeting' ? 'meeting' : 'single';
    if (next === state.mode) {
      applyMeetingUi();
      return;
    }
    state.mode = next;
    util.setJSON(MODE_KEY, next);
    util.setJSON(MEETING_KEY, meetingTurns());
    applyMeetingUi();
    if (typeof state.onModeChange === 'function') state.onModeChange(meetingTurns());
  }

  function setTurns(value) {
    var next = allowedTurns(value);
    if (next === state.turns) {
      applyMeetingUi();
      return;
    }
    state.turns = next;
    util.setJSON(MEETING_KEY, meetingTurns());
    applyMeetingUi();
    if (typeof state.onModeChange === 'function') state.onModeChange(meetingTurns());
  }

  function meetingTurns() {
    return state.mode === 'meeting' ? state.turns : 1;
  }

  function applyMeetingUi() {
    var meeting = state.mode === 'meeting';
    if (els.meetingTray) {
      Array.prototype.forEach.call(
        els.meetingTray.querySelectorAll('.meeting-option'),
        function (button) {
          var isSelected = (button.getAttribute('data-mode') === 'meeting') === meeting;
          button.classList.toggle('is-selected', isSelected);
          button.setAttribute('aria-checked', isSelected ? 'true' : 'false');
        }
      );
    }
    if (els.turnPills) {
      els.turnPills.hidden = !meeting;
      Array.prototype.forEach.call(
        els.turnPills.querySelectorAll('.turn-pill'),
        function (button) {
          var isSelected = allowedTurns(button.getAttribute('data-turns')) === state.turns;
          button.classList.toggle('is-selected', isSelected);
          button.setAttribute('aria-checked', isSelected ? 'true' : 'false');
        }
      );
    }
    if (els.meetingNote) {
      els.meetingNote.hidden = !meeting;
      els.meetingNote.textContent =
        '뮤즈와 피클이 ' + state.turns + '턴 번갈아 회의 후 자동 종료 (약 ' +
        (TURN_MINUTES[state.turns] || 10) + '분 소요)';
    }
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
      } else if (progress.waiting) {
        setStatus(label + ' · 마지막 답변을 기다려요');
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
      var data = await AIO.api.sendMessage(message, 'agent-room', meetingTurns());
      var id = data && data.id ? data.id : 'local-' + Date.now();
      state.extras.push({
        id: id,
        message: message,
        source: 'agent-room',
        sender: 'me',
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
      var turns = meetingTurns();
      util.toast(turns > 1 ? '🤝 자동 회의 ' + turns + '턴을 시작했어요' : '채팅방에 보냈어요');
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
    setMode: setMode,
    setTurns: setTurns,
    meetingTurns: meetingTurns,
    mode: function () {
      return state.mode;
    },
    turns: function () {
      return state.turns;
    },
    placeholder: function () {
      var turns = meetingTurns();
      if (turns > 1) {
        return '회의 주제를 입력하세요 · 자동 회의 ' + turns + '턴';
      }
      return '에이전트 채팅방에 보낼 메시지를 입력하세요';
    },
    hasClearedBefore: function () {
      return !!state.clearedBefore;
    }
  };
})(window);
