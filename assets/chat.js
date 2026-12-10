/* 말풍선 렌더러 — 두 탭이 함께 씁니다. (텍스트는 textContent로만 넣습니다) */
(function (global) {
  'use strict';

  var AIO = global.AIO || (global.AIO = {});
  var util = AIO.util;

  var AGENTS = {
    muse: { key: 'muse', name: '메타 뮤즈', emoji: '🎧' },
    pickle: { key: 'pickle', name: '피클AI', emoji: '🥒' }
  };

  function agentFor(source) {
    return source === 'pickle' ? AGENTS.pickle : AGENTS.muse;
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
    var max = Number(entry && entry.max_turns);
    var turn = Number(entry && entry.turn_index);
    if (!entry || !entry.meeting_id || !(max >= 2) || !(turn >= 1)) return null;
    return util.el('span', 'msg-chip', '회의 ' + turn + '/' + max);
  }

  /* 이름과 회의 배지를 한 줄에 둡니다. */
  function tagsRow(entry, nameText) {
    var row = util.el('div', 'msg-tags');
    if (nameText) row.appendChild(util.el('span', 'msg-name', nameText));
    var chip = meetingChip(entry);
    if (chip) row.appendChild(chip);
    return row.childNodes.length ? row : null;
  }

  function mineMessage(entry, created, opts) {
    var row = util.el('div', 'msg msg--me');
    row.setAttribute('data-id', entry.id || '');
    var content = util.el('div', 'msg-content');
    var tags = tagsRow(entry, opts.showTarget ? agentFor(entry.source).name + '에게' : '');
    if (tags) content.appendChild(tags);
    content.appendChild(util.el('div', 'bubble bubble--me', entry.message || ''));
    row.appendChild(content);
    row.appendChild(metaBlock(created, entry));
    return row;
  }

  function agentMessage(entry, opts) {
    var agent = agentFor(entry.source);
    var replied = util.parseDate(entry.replied_at);
    var row = util.el('div', 'msg msg--them');
    row.setAttribute('data-id', entry.id ? entry.id + '-reply' : '-reply');
    row.appendChild(util.el('div', 'msg-avatar msg-avatar--' + agent.key, agent.emoji));
    var content = util.el('div', 'msg-content');
    content.appendChild(tagsRow(entry, agent.name));
    content.appendChild(util.el('div', 'bubble bubble--them', entry.reply || ''));
    row.appendChild(content);
    row.appendChild(metaBlock(replied, null));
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
      container.appendChild(mineMessage(entry, created, opts));
      if (entry.reply) container.appendChild(agentMessage(entry, opts));
    });
    return list.length;
  }

  AIO.chat = {
    agents: AGENTS,
    agentFor: agentFor,
    statusText: statusText,
    render: render,
    sortKey: sortKey,
    emptyState: emptyState,
    meetingChip: meetingChip
  };
})(window);
