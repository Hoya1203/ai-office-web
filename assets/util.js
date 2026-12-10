/* 공통 유틸: DOM, 시간 표기, sessionStorage, 토스트 */
(function (global) {
  'use strict';

  var AIO = global.AIO || (global.AIO = {});
  var STORAGE_PREFIX = 'aio.';
  var WEEKDAYS = ['일', '월', '화', '수', '목', '금', '토'];
  var toastEl = null;
  var toastTimer = null;

  function qs(selector, root) {
    return (root || document).querySelector(selector);
  }

  function clear(node) {
    while (node && node.firstChild) node.removeChild(node.firstChild);
  }

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function pad2(value) {
    return value < 10 ? '0' + value : String(value);
  }

  function parseDate(value) {
    if (!value) return null;
    var date = value instanceof Date ? value : new Date(value);
    return isNaN(date.getTime()) ? null : date;
  }

  function dayKey(date) {
    return date.getFullYear() + '-' + pad2(date.getMonth() + 1) + '-' + pad2(date.getDate());
  }

  function formatDayLabel(date) {
    return date.getFullYear() + '년 ' + (date.getMonth() + 1) + '월 ' + date.getDate() + '일 ' +
      WEEKDAYS[date.getDay()] + '요일';
  }

  function formatTime(date) {
    var hours = date.getHours();
    var meridiem = hours < 12 ? '오전' : '오후';
    var display = hours % 12;
    if (display === 0) display = 12;
    return meridiem + ' ' + display + ':' + pad2(date.getMinutes());
  }

  function formatClock(date) {
    return pad2(date.getHours()) + ':' + pad2(date.getMinutes()) + ':' + pad2(date.getSeconds());
  }

  /* --------------------------------------------------------- storage */
  function getJSON(key, fallback) {
    try {
      var raw = sessionStorage.getItem(key);
      if (!raw) return fallback;
      var value = JSON.parse(raw);
      return value === null || value === undefined ? fallback : value;
    } catch (error) {
      return fallback;
    }
  }

  function setJSON(key, value) {
    try {
      sessionStorage.setItem(key, JSON.stringify(value));
    } catch (error) {
      /* 저장 공간이 막혀도 화면은 계속 동작합니다. */
    }
  }

  function removeKey(key) {
    try {
      sessionStorage.removeItem(key);
    } catch (error) {
      /* ignore */
    }
  }

  /* 이 앱이 이 탭에 남긴 것만 지웁니다. */
  function clearAppStorage() {
    try {
      var keys = [];
      for (var i = 0; i < sessionStorage.length; i += 1) {
        var key = sessionStorage.key(i);
        if (key && key.indexOf(STORAGE_PREFIX) === 0) keys.push(key);
      }
      keys.forEach(function (key) {
        sessionStorage.removeItem(key);
      });
    } catch (error) {
      /* ignore */
    }
  }

  /* --------------------------------------------------------- helpers */
  function nearBottom(node, threshold) {
    if (!node) return true;
    return node.scrollHeight - node.scrollTop - node.clientHeight < (threshold || 90);
  }

  function scrollToBottom(node) {
    if (!node) return;
    node.scrollTop = node.scrollHeight;
  }

  function toast(message, kind) {
    if (!toastEl) toastEl = qs('#toast');
    if (!toastEl || !message) return;
    toastEl.textContent = message;
    toastEl.className = 'toast is-visible' + (kind === 'error' ? ' is-error' : '');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      toastEl.className = 'toast';
    }, 2800);
  }

  AIO.util = {
    qs: qs,
    el: el,
    clear: clear,
    pad2: pad2,
    parseDate: parseDate,
    dayKey: dayKey,
    formatDayLabel: formatDayLabel,
    formatTime: formatTime,
    formatClock: formatClock,
    getJSON: getJSON,
    setJSON: setJSON,
    removeKey: removeKey,
    clearAppStorage: clearAppStorage,
    nearBottom: nearBottom,
    scrollToBottom: scrollToBottom,
    toast: toast
  };
})(window);
