/* 화면 부트스트랩: Google 로그인, 탭, 입력창, 세션 생애주기 */
(function (global) {
  'use strict';

  var AIO = global.AIO;
  var util = AIO.util;
  var api = AIO.api;
  var config = global.AIO_CONFIG || {};

  var els = {};
  var state = {
    tab: 'office',
    authed: false,
    sending: false,
    signingOut: false,
    loginInFlight: false,
    gsiBusy: false
  };

  var coarsePointer = (function () {
    try {
      return global.matchMedia('(hover: none) and (pointer: coarse)').matches;
    } catch (error) {
      return false;
    }
  })();

  document.addEventListener('DOMContentLoaded', boot);

  function boot() {
    cacheElements();
    bindTabs();
    bindComposer();
    bindLogout();
    bindRetry();
    bindVisibility();

    AIO.office.init();
    AIO.room.init();
    bindBadges();

    api.onUnauthorized(function () {
      forceSignOut('세션이 만료됐어요. 다시 로그인해 주세요.');
    });

    var stored = api.getSession();
    if (!stored) {
      showGate('');
      initGsi();
      return;
    }

    applyUser(stored.user);
    showGate('세션을 확인하는 중…');

    api.me()
      .then(function (data) {
        var merged = {
          token: stored.token,
          expires_at: (data && data.expires_at) || stored.expires_at || null,
          user: (data && data.user) || stored.user || null
        };
        api.setSession(merged);
        applyUser(merged.user);
        enterApp('');
      })
      .catch(function (error) {
        if (error && error.status === 401) {
          api.clearSession();
          applyUser(null);
          showGate('세션이 만료됐어요. 다시 로그인해 주세요.');
          initGsi();
          return;
        }
        enterApp('');
        util.toast('서버 연결이 느려요. 화면은 열어 두고 다시 시도할게요');
      });
  }

  function cacheElements() {
    els.app = util.qs('#app');
    els.gate = util.qs('#loginGate');
    els.gateMessage = util.qs('#gateMessage');
    els.gateNotice = util.qs('#gateNotice');
    els.gateRetry = util.qs('#gateRetry');
    els.googleButton = util.qs('#googleButton');
    els.tabOffice = util.qs('#tab-office');
    els.tabRoom = util.qs('#tab-room');
    els.panelOffice = util.qs('#panel-office');
    els.panelRoom = util.qs('#panel-room');
    els.officeBadge = util.qs('#officeBadge');
    els.roomBadge = util.qs('#roomBadge');
    els.chip = util.qs('#sessionChip');
    els.avatar = util.qs('#sessionAvatar');
    els.userName = util.qs('#sessionName');
    els.logoutBtn = util.qs('#logoutBtn');
    els.form = util.qs('#composerForm');
    els.input = util.qs('#messageInput');
    els.sendBtn = util.qs('#sendBtn');
    els.sendLabel = util.qs('.send-btn-label');
    els.charCount = util.qs('#charCount');
    els.hint = util.qs('#sendHint');
  }

  /* ------------------------------------------------------------- tabs */
  function bindTabs() {
    if (els.tabOffice) {
      els.tabOffice.addEventListener('click', function () {
        setTab('office');
      });
    }
    if (els.tabRoom) {
      els.tabRoom.addEventListener('click', function () {
        setTab('room');
      });
    }
  }

  function setTab(name) {
    var next = name === 'room' ? 'room' : 'office';
    if (state.tab === next) {
      focusInput();
      return;
    }
    state.tab = next;
    if (els.app) els.app.setAttribute('data-tab', next);
    if (els.tabOffice) {
      els.tabOffice.classList.toggle('is-active', next === 'office');
      els.tabOffice.setAttribute('aria-selected', next === 'office' ? 'true' : 'false');
    }
    if (els.tabRoom) {
      els.tabRoom.classList.toggle('is-active', next === 'room');
      els.tabRoom.setAttribute('aria-selected', next === 'room' ? 'true' : 'false');
    }
    if (els.panelOffice) els.panelOffice.hidden = next !== 'office';
    if (els.panelRoom) els.panelRoom.hidden = next !== 'room';

    AIO.office.setActive(next === 'office');
    AIO.room.setActive(next === 'room');
    setBadge(next === 'office' ? els.officeBadge : els.roomBadge, 0);
    updateComposer();
    focusInput();
  }

  function focusInput() {
    if (!els.input || !state.authed) return;
    try {
      els.input.focus({ preventScroll: true });
    } catch (error) {
      els.input.focus();
    }
  }

  /* ---------------------------------------------------------- composer */
  function bindComposer() {
    if (!els.form || !els.input) return;
    els.form.addEventListener('submit', function (event) {
      event.preventDefault();
      submitMessage();
    });
    els.input.addEventListener('input', function () {
      resizeInput();
      updateComposer();
    });
    els.input.addEventListener('keydown', function (event) {
      if (event.key !== 'Enter') return;
      if (event.isComposing) return;
      if (event.ctrlKey || event.metaKey) {
        event.preventDefault();
        submitMessage();
        return;
      }
      if (!event.shiftKey && !coarsePointer) {
        event.preventDefault();
        submitMessage();
      }
    });
    resizeInput();
    updateComposer();
  }

  function updateComposer() {
    if (!els.input) return;
    var placeholder = state.tab === 'office' ? AIO.office.placeholder() : AIO.room.placeholder();
    els.input.placeholder = placeholder;
    var length = els.input.value.length;
    if (els.charCount) els.charCount.textContent = length + ' / ' + (config.maxMessageLength || 4000);
    if (els.sendBtn) {
      els.sendBtn.disabled = !state.authed || state.sending || els.input.value.trim().length === 0;
    }
  }

  function resizeInput() {
    if (!els.input) return;
    els.input.style.height = 'auto';
    els.input.style.height = Math.min(els.input.scrollHeight, 132) + 'px';
  }

  async function submitMessage() {
    if (!els.input || state.sending) return;
    var text = els.input.value;
    if (!text.trim()) return;
    if (!state.authed) {
      util.toast('먼저 로그인해 주세요');
      return;
    }
    if (text.length > (config.maxMessageLength || 4000)) {
      util.toast('메시지는 4000자까지 보낼 수 있어요');
      return;
    }

    state.sending = true;
    if (els.sendBtn) {
      els.sendBtn.disabled = true;
      els.sendBtn.classList.add('is-busy');
    }
    if (els.sendLabel) els.sendLabel.textContent = '전송 중';

    var ok = state.tab === 'office' ? await AIO.office.send(text) : await AIO.room.send(text);

    state.sending = false;
    if (els.sendBtn) els.sendBtn.classList.remove('is-busy');
    if (els.sendLabel) els.sendLabel.textContent = '전송';
    if (ok) {
      els.input.value = '';
      resizeInput();
    }
    updateComposer();
    focusInput();
  }

  /* -------------------------------------------------------------- login */
  function showGate(message, isError) {
    if (els.app) els.app.hidden = true;
    if (els.gate) els.gate.hidden = false;
    setNotice(message);
    setGateMessage('', isError);
  }

  function setNotice(message) {
    if (!els.gateNotice) return;
    els.gateNotice.textContent = message || '';
    els.gateNotice.hidden = !message;
  }

  function setGateMessage(message, isError) {
    if (!els.gateMessage) return;
    els.gateMessage.textContent = message || '';
    els.gateMessage.classList.toggle('is-error', !!isError);
  }

  function loadGsi() {
    return new Promise(function (resolve, reject) {
      if (global.google && global.google.accounts && global.google.accounts.id) {
        resolve();
        return;
      }
      var script = document.querySelector('script[data-gsi]');
      if (script) {
        script.addEventListener('load', function () {
          resolve();
        });
        script.addEventListener('error', function () {
          reject(new Error('gsi-load-failed'));
        });
        return;
      }
      var node = document.createElement('script');
      node.src = 'https://accounts.google.com/gsi/client';
      node.async = true;
      node.defer = true;
      node.setAttribute('data-gsi', '1');
      node.onload = function () {
        resolve();
      };
      node.onerror = function () {
        reject(new Error('gsi-load-failed'));
      };
      document.head.appendChild(node);
    });
  }

  async function initGsi() {
    if (state.gsiBusy) return;
    state.gsiBusy = true;
    if (els.gateRetry) els.gateRetry.hidden = true;
    setGateMessage('Google 로그인을 준비하는 중…');

    try {
      await loadGsi();
    } catch (error) {
      state.gsiBusy = false;
      gsiFailed();
      return;
    }

    if (!(global.google && global.google.accounts && global.google.accounts.id)) {
      state.gsiBusy = false;
      gsiFailed();
      return;
    }

    try {
      global.google.accounts.id.initialize({
        client_id: config.googleClientId,
        callback: onCredential,
        auto_select: false,
        cancel_on_tap_outside: true,
        ux_mode: 'popup',
        use_fedcm_for_prompt: false
      });
      util.clear(els.googleButton);
      global.google.accounts.id.renderButton(els.googleButton, {
        type: 'standard',
        theme: 'outline',
        size: 'large',
        text: 'signin_with',
        shape: 'pill',
        logo_alignment: 'left',
        locale: 'ko',
        width: 300
      });
      setGateMessage('');
    } catch (error) {
      gsiFailed();
    }
    state.gsiBusy = false;
  }

  function gsiFailed() {
    setGateMessage(
      'Google 로그인 버튼을 불러오지 못했어요. 네트워크나 광고 차단을 확인한 뒤 다시 시도해 주세요.',
      true
    );
    if (els.gateRetry) els.gateRetry.hidden = false;
  }

  function bindRetry() {
    if (!els.gateRetry) return;
    els.gateRetry.addEventListener('click', function () {
      var stale = document.querySelector('script[data-gsi]');
      if (stale) stale.remove();
      initGsi();
    });
  }

  async function onCredential(response) {
    if (state.loginInFlight) return;
    var credential = response && response.credential;
    if (!credential) {
      setGateMessage('로그인 정보를 받지 못했어요. 다시 시도해 주세요.', true);
      return;
    }
    state.loginInFlight = true;
    setGateMessage('로그인 확인 중…');
    try {
      var data = await api.loginWithCredential(credential);
      if (!data || !data.token) throw new Error('no token');
      api.setSession({
        token: data.token,
        expires_at: data.expires_at || null,
        user: data.user || null
      });
      applyUser(data.user);
      setGateMessage('');
      enterApp('로그인했어요');
    } catch (error) {
      if (error && error.status === 401) {
        setGateMessage('허용되지 않은 계정이에요. 등록된 Google 계정으로 다시 시도해 주세요.', true);
      } else {
        setGateMessage(api.errorMessage(error, '로그인하지 못했어요'), true);
      }
    } finally {
      state.loginInFlight = false;
    }
  }

  function enterApp(greeting) {
    state.authed = true;
    if (els.gate) els.gate.hidden = true;
    setNotice('');
    setGateMessage('');
    if (els.app) els.app.hidden = false;
    AIO.office.setActive(state.tab === 'office');
    AIO.room.setActive(state.tab === 'room');
    AIO.office.start();
    AIO.room.start();
    updateComposer();
    focusInput();
    if (greeting) util.toast(greeting);
  }

  function applyUser(user) {
    if (!els.chip) return;
    if (!user || (!user.name && !user.picture)) {
      els.chip.hidden = true;
      return;
    }
    els.chip.hidden = false;
    if (els.userName) els.userName.textContent = user.name || '로그인됨';
    if (els.avatar) {
      util.clear(els.avatar);
      if (user.picture) {
        var image = document.createElement('img');
        image.src = user.picture;
        image.alt = '';
        image.referrerPolicy = 'no-referrer';
        image.width = 26;
        image.height = 26;
        els.avatar.appendChild(image);
      } else {
        els.avatar.textContent = (user.name || '·').slice(0, 1);
      }
    }
  }

  /* ------------------------------------------------------------- logout */
  function bindLogout() {
    if (!els.logoutBtn) return;
    els.logoutBtn.addEventListener('click', function () {
      if (state.signingOut) return;
      state.signingOut = true;
      if (global.google && global.google.accounts && global.google.accounts.id) {
        try {
          global.google.accounts.id.disableAutoSelect();
        } catch (error) {
          /* ignore */
        }
      }
      AIO.office.stop();
      AIO.room.stop();
      state.authed = false;
      api.clearSession();
      util.clearAppStorage();
      applyUser(null);
      showGate('로그아웃했어요.');
      initGsi();
      state.signingOut = false;
    });
  }

  function forceSignOut(message) {
    AIO.office.stop();
    AIO.room.stop();
    state.authed = false;
    api.clearSession();
    applyUser(null);
    showGate(message || '다시 로그인해 주세요.');
    initGsi();
  }

  /* -------------------------------------------------------------- badges */
  function setBadge(node, count) {
    if (!node) return;
    if (!count) {
      node.hidden = true;
      node.textContent = '0';
      return;
    }
    node.hidden = false;
    node.textContent = count > 99 ? '99+' : String(count);
  }

  function bindBadges() {
    AIO.office.onUnread(function (count) {
      setBadge(els.officeBadge, count);
    });
    AIO.room.onUnread(function (count) {
      setBadge(els.roomBadge, count);
    });
    AIO.office.onTargetChange(function () {
      updateComposer();
    });
    AIO.room.onModeChange(function () {
      updateComposer();
    });
  }

  /* ---------------------------------------------------------- visibility */
  function bindVisibility() {
    document.addEventListener('visibilitychange', function () {
      if (document.hidden || !state.authed) return;
      AIO.office.pollNow();
      if (state.tab === 'room') AIO.room.pollNow();
    });
    global.addEventListener('online', function () {
      if (!state.authed) return;
      AIO.office.pollNow();
      AIO.room.pollNow();
    });
  }
})(window);
