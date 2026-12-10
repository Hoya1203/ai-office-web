/* 말풍선 렌더러 — 두 탭이 함께 씁니다. (텍스트는 textContent로만 넣습니다)
   세 사람을 확실히 구분합니다.
   · 나          → 오른쪽 노란 말풍선 + '나' 아바타
   · 피클AI      → 왼쪽 🥒 아바타 + 연한 민트 말풍선
   · 메타 뮤즈   → 왼쪽 🎧 아바타 + 연한 연보라 말풍선
   누가 썼는지는 서버가 내려주는 `sender`("me"|"pickle"|"muse")로 정합니다.
   값이 없거나 모르는 값이면 예전처럼 '나'로 그립니다.
   자동 회의 2턴 이후의 중계문([자동 회의 n/m] 주제: …)은 사용자 말풍선이 아니라
   가운데 한 줄 시스템 배지('회의 2/4 · 피클AI에게 전달 중')로만 보여 줍니다. */
(function (global) {
  'use strict';

  var AIO = global.AIO || (global.AIO = {});
  var util = AIO.util;

  var AGENTS = {
    me: { key: 'me', name: '나', emoji: '나' },
    muse: { key: 'muse', name: '메타 뮤즈', emoji: '🎧' },
    pickle: { key: 'pickle', name: '피클AI', emoji: '🥒' }
  };

  /* 서버가 다음 AI에게 넘길 때 붙이는 머리말 (1턴 원문에 붙어 있어도 떼어 냅니다) */
  var RELAY_PREFIX = /^\[\s*자동 회의\s*\d+\s*\/\s*\d+\s*\]\s*(?:주제\s*[:：]\s*)?/;

  function agentFor(source) {
    return source === 'pickle' ? AGENTS.pickle : AGENTS.muse;
  }

  /* 이 메시지를 쓴 사람. 서버의 sender를 그대로 믿지 않고 세 값만 인정합니다. */
  function senderOf(entry) {
    var raw = entry && typeof entry.sender === 'string' ? entry.sender.trim().toLowerCase() : '';
    if (raw === 'pickle') return 'pickle';
    if (raw === 'muse') return 'muse';
    return 'me';
  }

  function isMine(entry) {
    return senderOf(entry) === 'me';
  }

  /* 자동 회의 턴 번호 (일반 메시지는 0) */
  function meetingTurn(entry) {
    if (!entry || !entry.meeting_id) return 0;
    var max = Number(entry.max_turns);
    var turn = Number(entry.turn_index);
    if (!(max >= 2) || !(turn >= 1)) return 0;
    return turn;
  }

  /* 2턴부터는 사용자가 쓴 글이 아니라 다음 AI에게 넘기는 시스템 중계문입니다. */
  function isRelayTurn(entry) {
    return meetingTurn(entry) >= 2;
  }

  function stripRelayPrefix(text) {
    return String(text === undefined || text === null ? '' : text).replace(RELAY_PREFIX, '');
  }

  function topicOf(entry) {
    if (!entry) return '';
    var topic = typeof entry.topic === 'string' ? entry.topic.trim() : '';
    return topic || stripRelayPrefix(entry.message).trim();
  }

  function sortKey(entry) {
    var created = entry && entry.created_at ? String(entry.created_at) : '';
    return created + '|' + (entry && entry.id ? String(entry.id) : '');
  }

  function statusText(entry) {
    if (!entry) return '';
    if (entry.status === 'sending') return '전송 중…';
    if (entry.status === 'failed') return '전송 실패';
    if (entry.status === 'pending') return '전송됨 · 대기 중';
    if (entry.acked) return '확인됨';
    return '답변 완료';
  }

  function statusClass(entry) {
    if (!entry) return 'msg-status--pending';
    if (entry.status === 'failed') return 'msg-status--failed';
    if (entry.status === 'pending' || entry.status === 'sending') return 'msg-status--pending';
    if (entry.acked) return 'msg-status--acked';
    return 'msg-status--done';
  }

  function relayStatusText(entry) {
    if (!entry) return '전달';
    if (entry.status === 'failed') return '전달 실패';
    if (entry.status === 'pending' || entry.status === 'sending') return '전달 중';
    return '전달 완료';
  }

  function daySeparator(date) {
    var wrap = util.el('div', 'day-sep');
    wrap.appendChild(util.el('span', null, util.formatDayLabel(date)));
    return wrap;
  }

  function metaBlock(timeDate, entry) {
    var meta = util.el('div', 'msg-meta');
    if (timeDate) meta.appendChild(util.el('span', 'msg-time', util.formatTime(timeDate)));
    if (entry) {
      meta.appendChild(util.el('span', 'msg-status ' + statusClass(entry), statusText(entry)));
    }
    return meta;
  }

  function meetingChip(entry) {
    var turn = meetingTurn(entry);
    if (!turn) return null;
    return util.el('span', 'msg-chip', '회의 ' + turn + '/' + Number(entry.max_turns));
  }

  /* 이름과 회의 배지를 한 줄에 둡니다. */
  function tagsRow(entry, nameText, nameKey) {
    var row = util.el('div', 'msg-tags');
    if (nameText) {
      row.appendChild(util.el('span', 'msg-name' + (nameKey ? ' msg-name--' + nameKey : ''), nameText));
    }
    var chip = meetingChip(entry);
    if (chip) row.appendChild(chip);
    return row.childNodes.length ? row : null;
  }

  /* 나 — 오른쪽 노란 말풍선. 자동 회의 1턴(주제)도 여기에 들어옵니다. */
  function mineMessage(entry, created, opts) {
    var row = util.el('div', 'msg msg--me');
    row.setAttribute('data-id', entry.id || '');
    row.setAttribute('data-sender', 'me');
    var content = util.el('div', 'msg-content');
    var label = opts.showTarget ? agentFor(entry.source).name + '에게' : AGENTS.me.name;
    var tags = tagsRow(entry, label, opts.showTarget ? agentFor(entry.source).key : 'me');
    if (tags) content.appendChild(tags);
    content.appendChild(util.el('div', 'bubble bubble--me', stripRelayPrefix(entry.message)));
    row.appendChild(content);
    var avatar = util.el('div', 'msg-avatar msg-avatar--me', AGENTS.me.emoji);
    avatar.setAttribute('aria-hidden', 'true');
    row.appendChild(avatar);
    row.appendChild(metaBlock(created, entry));
    return row;
  }

  /* 피클AI·메타 뮤즈가 스스로 꺼낸 말 — 왼쪽 자기 색 말풍선.
     답변(reply)이 아니라 그 사람이 보낸 루트 메시지입니다. */
  function agentRootMessage(entry, created) {
    var agent = AGENTS[senderOf(entry)] || AGENTS.muse;
    var row = util.el('div', 'msg msg--them');
    row.setAttribute('data-id', entry.id || '');
    row.setAttribute('data-sender', agent.key);
    var avatar = util.el('div', 'msg-avatar msg-avatar--' + agent.key, agent.emoji);
    avatar.setAttribute('aria-hidden', 'true');
    row.appendChild(avatar);
    var content = util.el('div', 'msg-content');
    var tags = tagsRow(entry, agent.name, agent.key);
    if (tags) content.appendChild(tags);
    content.appendChild(
      util.el('div', 'bubble bubble--them bubble--' + agent.key, stripRelayPrefix(entry.message))
    );
    row.appendChild(content);
    row.appendChild(metaBlock(created, entry));
    return row;
  }

  function agentMessage(entry, opts) {
    var agent = agentFor(entry.source);
    var replied = util.parseDate(entry.replied_at);
    var row = util.el('div', 'msg msg--them');
    row.setAttribute('data-id', entry.id ? entry.id + '-reply' : '-reply');
    var avatar = util.el('div', 'msg-avatar msg-avatar--' + agent.key, agent.emoji);
    avatar.setAttribute('aria-hidden', 'true');
    row.appendChild(avatar);
    var content = util.el('div', 'msg-content');
    content.appendChild(tagsRow(entry, agent.name, agent.key));
    content.appendChild(util.el('div', 'bubble bubble--them bubble--' + agent.key, entry.reply || ''));
    row.appendChild(content);
    row.appendChild(metaBlock(replied, null));
    return row;
  }

  /* 자동 회의 중계문 — 가운데 정렬 한 줄 배지. 펼치기 없이 간결하게. */
  function relayBadge(entry, created) {
    var agent = agentFor(entry.source);
    var turn = meetingTurn(entry);
    var max = Number(entry.max_turns) || 0;
    var row = util.el('div', 'relay');
    row.setAttribute('data-role', 'relay');
    if (entry.id) row.setAttribute('data-id', entry.id);
    var pill = util.el('div', 'relay-pill relay-pill--' + agent.key);
    pill.appendChild(util.el('span', 'relay-icon', '🤝'));
    pill.appendChild(
      util.el(
        'span',
        'relay-text',
        '회의 ' + turn + '/' + max + ' · ' + agent.name + '에게 ' + relayStatusText(entry)
      )
    );
    row.appendChild(pill);
    var time = created || util.parseDate(entry.created_at);
    if (time) row.appendChild(util.el('span', 'relay-time', util.formatTime(time)));
    var topic = topicOf(entry);
    if (topic) row.setAttribute('title', '주제: ' + topic);
    return row;
  }

  function emptyState(title, text, emoji) {
    var wrap = util.el('div', 'empty');
    wrap.appendChild(util.el('div', 'empty-emoji', emoji || '🗂️'));
    wrap.appendChild(util.el('p', 'empty-title', title || '아직 비어 있어요'));
    if (text) wrap.appendChild(util.el('p', 'empty-text', text));
    return wrap;
  }

  function render(container, entries, options) {
    var opts = options || {};
    util.clear(container);
    var list = (entries || []).slice().sort(function (a, b) {
      var left = sortKey(a);
      var right = sortKey(b);
      if (left < right) return -1;
      if (left > right) return 1;
      return 0;
    });

    if (!list.length) {
      container.classList.add('is-empty');
      container.appendChild(
        emptyState(opts.emptyTitle, opts.emptyText, opts.emptyEmoji)
      );
      return 0;
    }
    container.classList.remove('is-empty');

    var lastDay = null;
    list.forEach(function (entry) {
      var created = util.parseDate(entry.created_at) || new Date();
      var key = util.dayKey(created);
      if (key !== lastDay) {
        container.appendChild(daySeparator(created));
        lastDay = key;
      }
      if (isRelayTurn(entry)) {
        container.appendChild(relayBadge(entry, created));
      } else if (isMine(entry)) {
        container.appendChild(mineMessage(entry, created, opts));
      } else {
        container.appendChild(agentRootMessage(entry, created));
      }
      if (entry.reply) container.appendChild(agentMessage(entry, opts));
    });
    return list.length;
  }

  AIO.chat = {
    agents: AGENTS,
    agentFor: agentFor,
    senderOf: senderOf,
    isMine: isMine,
    statusText: statusText,
    relayStatusText: relayStatusText,
    meetingTurn: meetingTurn,
    isRelayTurn: isRelayTurn,
    topicOf: topicOf,
    render: render,
    sortKey: sortKey,
    emptyState: emptyState,
    meetingChip: meetingChip
  };
})(window);
