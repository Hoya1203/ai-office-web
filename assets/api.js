/* 릴레이 서버 통신 + 세션(sessionStorage 전용) 관리 */
(function (global) {
  'use strict';

  var AIO = global.AIO || (global.AIO = {});
  var config = global.AIO_CONFIG || {};
  var SESSION_KEY = 'aio.session';
  var session = null;
  var unauthorizedHandler = null;
  var lastUnauthorizedAt = 0;

  function readStoredSession() {
    try {
      var raw = sessionStorage.getItem(SESSION_KEY);
      if (!raw) return null;
      var parsed = JSON.parse(raw);
      if (!parsed || typeof parsed.token !== 'string' || !parsed.token) return null;
      return parsed;
    } catch (error) {
      return null;
    }
  }

  session = readStoredSession();

  function getSession() {
    if (!session) session = readStoredSession();
    return session;
  }

  function isLoggedIn() {
    var current = getSession();
    return !!(current && current.token);
  }

  function setSession(next) {
    session = {
      token: next.token,
      expires_at: next.expires_at || null,
      user: next.user || null
    };
    try {
      sessionStorage.setItem(SESSION_KEY, JSON.stringify(session));
    } catch (error) {
      /* 저장 실패 시에도 이 탭의 메모리 세션으로 계속 동작합니다. */
    }
    return session;
  }

  function clearSession() {
    session = null;
    try {
      sessionStorage.removeItem(SESSION_KEY);
    } catch (error) {
      /* ignore */
    }
  }

  function onUnauthorized(handler) {
    unauthorizedHandler = typeof handler === 'function' ? handler : null;
  }

  function notifyUnauthorized() {
    var now = Date.now();
    if (now - lastUnauthorizedAt < 4000) return;
    lastUnauthorizedAt = now;
    clearSession();
    if (unauthorizedHandler) unauthorizedHandler();
  }

  function detailOf(data) {
    if (!data) return '';
    if (typeof data.detail === 'string') return data.detail;
    if (Array.isArray(data.detail) && data.detail.length) {
      var first = data.detail[0];
      if (first && typeof first.msg === 'string') return first.msg;
    }
    if (typeof data.message === 'string') return data.message;
    return '';
  }

  function request(path, options) {
    var opts = options || {};
    var headers = { Accept: 'application/json' };
    var current = getSession();
    var token = current && current.token;

    if (opts.body !== undefined && opts.body !== null) {
      headers['Content-Type'] = 'application/json';
    }
    if (opts.auth !== false && token) {
      headers.Authorization = 'Bearer ' + token;
    }

    var controller = typeof AbortController === 'function' ? new AbortController() : null;
    var timeoutId = setTimeout(function () {
      if (controller) controller.abort();
    }, opts.timeoutMs || config.requestTimeoutMs || 35000);

    return fetch((config.relayBase || '') + path, {
      method: opts.method || 'GET',
      headers: headers,
      body: opts.body === undefined || opts.body === null ? undefined : JSON.stringify(opts.body),
      signal: controller ? controller.signal : undefined,
      mode: 'cors',
      cache: 'no-store',
      credentials: 'omit'
    })
      .then(function (response) {
        clearTimeout(timeoutId);
        return response.text().then(function (text) {
          var data = null;
          if (text) {
            try {
              data = JSON.parse(text);
            } catch (error) {
              data = null;
            }
          }
          if (!response.ok) {
            var failure = new Error(detailOf(data) || 'HTTP ' + response.status);
            failure.status = response.status;
            failure.data = data;
            if (response.status === 401 && opts.auth !== false) notifyUnauthorized();
            throw failure;
          }
          return data;
        });
      })
      .catch(function (error) {
        clearTimeout(timeoutId);
        if (error && typeof error.status === 'number') throw error;
        var wrapped = new Error(
          error && error.name === 'AbortError' ? '요청 시간이 초과됐어요' : '서버에 연결하지 못했어요'
        );
        wrapped.status = 0;
        wrapped.cause = error;
        throw wrapped;
      });
  }

  function loginWithCredential(credential) {
    return request('/api/auth/google', {
      method: 'POST',
      auth: false,
      timeoutMs: 60000,
      body: { credential: credential }
    });
  }

  function me() {
    return request('/api/auth/me', { timeoutMs: 30000 });
  }

  function sendMessage(message, source, meetingTurns) {
    var turns = Number(meetingTurns) || 1;
    if (turns < 1) turns = 1;
    if (turns > 10) turns = 10;
    return request('/api/muse-chat/send', {
      method: 'POST',
      body: { message: message, source: source || 'web', meeting_turns: turns }
    });
  }

  function getReplies() {
    return request('/api/muse-chat/replies');
  }

  function ack(id) {
    return request('/api/muse-chat/ack', {
      method: 'POST',
      body: { id: id }
    });
  }

  function getFeed() {
    return request('/api/agent-chat/feed');
  }

  function errorMessage(error, fallback) {
    if (!error) return fallback || '알 수 없는 문제가 생겼어요';
    if (error.status === 401) return '세션이 만료됐어요. 다시 로그인해 주세요.';
    if (error.status === 403) return '이 계정으로는 쓸 수 없어요.';
    if (error.status === 404) return '서버에서 해당 항목을 찾지 못했어요.';
    if (error.status === 422 || error.status === 400) return '메시지를 보낼 수 없어요. 내용을 확인해 주세요.';
    if (error.status === 429) return '요청이 너무 잦아요. 잠시 뒤 다시 시도할게요.';
    if (error.status >= 500) return '릴레이 서버가 잠시 응답하지 않아요.';
    if (error.status === 0) return '서버에 연결하지 못했어요. 무료 서버는 첫 요청에 30초쯤 걸릴 수 있어요.';
    return fallback || error.message || '요청을 마치지 못했어요';
  }

  function report(error, fallback) {
    AIO.util.toast(errorMessage(error, fallback), error && error.status && error.status !== 0 ? 'error' : undefined);
  }

  AIO.api = {
    getSession: getSession,
    isLoggedIn: isLoggedIn,
    setSession: setSession,
    clearSession: clearSession,
    onUnauthorized: onUnauthorized,
    request: request,
    loginWithCredential: loginWithCredential,
    me: me,
    sendMessage: sendMessage,
    getReplies: getReplies,
    ack: ack,
    getFeed: getFeed,
    errorMessage: errorMessage,
    report: report
  };
})(window);
