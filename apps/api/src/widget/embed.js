/*!
 * VoxPilot website voice widget — dependency-free embed.
 *   <script src="https://YOUR-APP/widget.js" data-key="pk_..." async></script>
 * Optional: data-target="#css-selector" renders the widget inside that element (inline preview),
 *           data-open="true" opens the panel on load.
 * The API base is derived from this script's own src, so the same snippet works on any site.
 */
(function () {
  'use strict';
  var script = document.currentScript;
  if (!script || !script.src) return;
  var KEY = script.getAttribute('data-key') || '';
  if (!/^pk_[A-Za-z0-9_-]{16,64}$/.test(KEY)) {
    if (window.console) console.warn('[VoxPilot] widget.js: missing or invalid data-key');
    return;
  }
  var ORIGIN = new URL(script.src, location.href).origin;
  var API = ORIGIN + '/api/v1/widget';
  var registry = (window.VoxPilotWidget = window.VoxPilotWidget || { instances: {} });
  if (!registry.instances) registry.instances = {};
  if (!registry.destroy) {
    registry.destroy = function (key) {
      var inst = registry.instances[key];
      if (inst) inst.destroy();
    };
    registry.open = function (key) {
      var inst = registry.instances[key];
      if (inst) inst.open();
    };
  }
  if (registry.instances[KEY]) registry.instances[KEY].destroy();

  var targetSel = script.getAttribute('data-target');
  var inline = null;
  try {
    inline = targetSel ? document.querySelector(targetSel) : null;
  } catch (e) {
    inline = null;
  }
  var SR = window.SpeechRecognition || window.webkitSpeechRecognition || null;
  var HEX = /^#[0-9a-fA-F]{6}$/;

  // ---------------------------------------------------------------- state
  var cfg = null;
  var session = null; // { id, token, maxSessionSec, startedAt, offline }
  var busy = false;
  var listening = false;
  var handsFree = false;
  var recognition = null;
  var currentAudio = null;
  var timer = null;
  var destroyed = false;

  // ---------------------------------------------------------------- DOM
  var host = document.createElement('div');
  host.setAttribute('data-voxpilot-widget', KEY);
  if (inline) {
    host.style.cssText = 'position:relative;width:100%;height:100%;min-height:520px;';
    inline.appendChild(host);
  } else {
    host.style.cssText = 'position:fixed;z-index:2147483000;bottom:0;right:0;width:0;height:0;';
    document.body.appendChild(host);
  }
  var root = host.attachShadow ? host.attachShadow({ mode: 'open' }) : host;

  function el(tag, attrs, children) {
    var n = document.createElement(tag);
    if (attrs) {
      for (var k in attrs) {
        if (!Object.prototype.hasOwnProperty.call(attrs, k)) continue;
        var v = attrs[k];
        if (v === null || v === undefined || v === false) continue;
        if (k === 'text') n.textContent = v;
        else if (k === 'onclick') n.addEventListener('click', v);
        else n.setAttribute(k, v === true ? '' : String(v));
      }
    }
    (children || []).forEach(function (c) {
      if (c) n.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
    });
    return n;
  }

  var ICON = {
    mic: '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="2" width="6" height="12" rx="3"/><path d="M19 10v1a7 7 0 0 1-14 0v-1"/><path d="M12 18v4"/></svg>',
    send: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m22 2-7 20-4-9-9-4Z"/><path d="M22 2 11 13"/></svg>',
    close: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg>',
    phone: '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12h2l2-6 4 12 4-14 3 8h5"/></svg>',
  };

  function css(primary, pos, theme) {
    var side = pos === 'bottom-left' ? 'left' : 'right';
    var dark = theme === 'dark' || (theme === 'auto' && window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);
    var bg = dark ? '#14121f' : '#ffffff';
    var fg = dark ? '#f2f0fa' : '#1b1830';
    var muted = dark ? '#a29dbb' : '#6b6785';
    var soft = dark ? '#221f33' : '#f4f2fa';
    var line = dark ? '#2e2a44' : '#e7e4f0';
    var fixed = !inline;
    return (
      ':host{all:initial}' +
      '*{box-sizing:border-box;font-family:ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,Helvetica,Arial,sans-serif}' +
      '.wrap{' + (fixed ? 'position:fixed;bottom:20px;' + side + ':20px;' : 'position:absolute;inset:0;display:flex;align-items:flex-end;justify-content:flex-' + (side === 'left' ? 'start' : 'end') + ';padding:16px;') + '}' +
      '.launcher{display:flex;align-items:center;gap:10px;border:0;cursor:pointer;color:#fff;background:' + primary + ';border-radius:999px;padding:12px 18px 12px 14px;font-size:15px;font-weight:600;box-shadow:0 10px 30px -8px rgba(20,10,60,.45);transition:transform .15s}' +
      '.launcher:hover{transform:translateY(-1px)}.launcher:focus-visible,button:focus-visible,input:focus-visible{outline:3px solid ' + primary + '66;outline-offset:2px}' +
      '.panel{position:' + (fixed ? 'fixed;bottom:20px;' + side + ':20px' : 'absolute;bottom:16px;' + side + ':16px') + ';width:min(380px,calc(100vw - 24px));height:min(580px,calc(100vh - 40px));' + (fixed ? '' : 'max-height:calc(100% - 32px);max-width:calc(100% - 32px);') + 'display:flex;flex-direction:column;background:' + bg + ';color:' + fg + ';border:1px solid ' + line + ';border-radius:20px;overflow:hidden;box-shadow:0 24px 60px -12px rgba(20,10,60,.35)}' +
      '.panel[hidden],.launcher[hidden],[hidden]{display:none!important}' +
      '.head{display:flex;gap:12px;align-items:flex-start;padding:16px;background:' + primary + ';color:#fff}' +
      '.head h2{margin:0;font-size:16px;line-height:1.3}.head p{margin:2px 0 0;font-size:12.5px;opacity:.9;line-height:1.4}' +
      '.icon-btn{margin-left:auto;flex:none;width:32px;height:32px;border-radius:10px;border:0;background:rgba(255,255,255,.16);color:#fff;cursor:pointer;display:flex;align-items:center;justify-content:center}' +
      '.body{flex:1;overflow-y:auto;padding:14px 14px 6px;display:flex;flex-direction:column;gap:10px;background:' + soft + '}' +
      '.msg{max-width:85%;padding:9px 13px;border-radius:16px;font-size:14px;line-height:1.45;white-space:pre-wrap;word-wrap:break-word}' +
      '.agent{align-self:flex-start;background:' + bg + ';border:1px solid ' + line + ';border-top-left-radius:6px}' +
      '.user{align-self:flex-end;background:' + primary + ';color:#fff;border-top-right-radius:6px}' +
      '.interim{opacity:.6;font-style:italic}' +
      '.sys{align-self:center;font-size:12px;color:' + muted + ';text-align:center;padding:2px 8px}' +
      '.err{align-self:stretch;font-size:13px;color:#b42318;background:#fef3f2;border:1px solid #fecdca;border-radius:12px;padding:8px 10px}' +
      '.start{padding:4px 2px;display:flex;flex-direction:column;gap:10px}' +
      '.start label.chk{display:flex;gap:8px;align-items:flex-start;font-size:13px;line-height:1.45;color:' + fg + '}' +
      '.start input[type=checkbox]{margin-top:2px;width:16px;height:16px;accent-color:' + primary + '}' +
      '.field{display:flex;flex-direction:column;gap:4px;font-size:12px;color:' + muted + '}' +
      '.field input,.composer input{font-size:14px;padding:10px 12px;border-radius:12px;border:1px solid ' + line + ';background:' + bg + ';color:' + fg + ';width:100%}' +
      '.primary{border:0;border-radius:12px;padding:11px 14px;font-size:14px;font-weight:600;cursor:pointer;color:#fff;background:' + primary + '}' +
      '.primary[disabled]{opacity:.55;cursor:not-allowed}' +
      '.foot{border-top:1px solid ' + line + ';padding:10px 12px 12px;background:' + bg + ';display:flex;flex-direction:column;gap:8px}' +
      '.status{display:flex;align-items:center;justify-content:space-between;font-size:12px;color:' + muted + ';min-height:16px;gap:8px}' +
      '.controls{display:flex;gap:8px;align-items:center}' +
      '.mic{flex:none;width:48px;height:48px;border-radius:999px;border:0;cursor:pointer;color:#fff;background:' + primary + ';display:flex;align-items:center;justify-content:center;transition:box-shadow .2s}' +
      '.mic.on{box-shadow:0 0 0 6px ' + primary + '33;animation:vp-pulse 1.4s infinite}' +
      '@keyframes vp-pulse{50%{box-shadow:0 0 0 10px ' + primary + '1a}}' +
      '@media (prefers-reduced-motion:reduce){.mic.on{animation:none}.launcher{transition:none}}' +
      '.composer{flex:1;display:flex;gap:6px;min-width:0}' +
      '.send{flex:none;width:40px;border-radius:12px;border:1px solid ' + line + ';background:' + bg + ';color:' + primary + ';cursor:pointer;display:flex;align-items:center;justify-content:center}' +
      '.end{border:1px solid ' + line + ';background:transparent;color:' + fg + ';border-radius:10px;padding:5px 10px;font-size:12px;cursor:pointer}' +
      '.tog{display:flex;align-items:center;gap:6px;cursor:pointer}' +
      '.badge{display:inline-block;font-size:10.5px;padding:2px 6px;border-radius:6px;background:' + soft + ';color:' + muted + ';border:1px solid ' + line + '}' +
      '.brand{font-size:10.5px;color:' + muted + ';text-align:center}' +
      (fixed ? '@media (max-width:480px){.panel{left:8px;right:8px;bottom:8px;width:auto;height:min(620px,calc(100vh - 16px));border-radius:18px}.wrap{' + side + ':12px;bottom:12px}}' : '')
    );
  }

  var style = el('style');
  var wrap = el('div', { class: 'wrap' });
  var launcher = el('button', { class: 'launcher', type: 'button', 'aria-expanded': 'false', 'aria-haspopup': 'dialog' });
  var panel = el('div', { class: 'panel', role: 'dialog', 'aria-modal': 'false', hidden: true });
  var titleId = 'vp-title-' + KEY.slice(-6);
  var title = el('h2', { id: titleId });
  var subtitle = el('p');
  var closeBtn = el('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Close' });
  closeBtn.innerHTML = ICON.close;
  var body = el('div', { class: 'body', 'aria-live': 'polite', 'aria-relevant': 'additions' });
  var foot = el('div', { class: 'foot', hidden: true });
  var statusText = el('span', { text: '' });
  var timerText = el('span', { class: 'badge', text: '' });
  var endBtn = el('button', { class: 'end', type: 'button', text: 'End' });
  var mic = el('button', { class: 'mic', type: 'button', 'aria-label': 'Start speaking', 'aria-pressed': 'false' });
  mic.innerHTML = ICON.mic;
  var input = el('input', { type: 'text', maxlength: '1000', 'aria-label': 'Type a message', placeholder: 'Type a message…', autocomplete: 'off' });
  var sendBtn = el('button', { class: 'send', type: 'button', 'aria-label': 'Send message' });
  sendBtn.innerHTML = ICON.send;
  var composer = el('form', { class: 'composer' }, [input, sendBtn]);
  var handsFreeBox = el('input', { type: 'checkbox' });
  var handsFreeLbl = el('label', { class: 'tog' }, [handsFreeBox, 'Hands-free']);
  var interimBubble = null;

  panel.setAttribute('aria-labelledby', titleId);
  panel.appendChild(el('div', { class: 'head' }, [el('div', null, [title, subtitle]), closeBtn]));
  panel.appendChild(body);
  panel.appendChild(foot);
  foot.appendChild(el('div', { class: 'status' }, [statusText, el('span', { class: 'controls' }, [handsFreeLbl, timerText, endBtn])]));
  foot.appendChild(el('div', { class: 'controls' }, [mic, composer]));
  foot.appendChild(el('div', { class: 'brand', text: 'AI assistant · powered by VoxPilot' }));
  wrap.appendChild(launcher);
  wrap.appendChild(panel);
  root.appendChild(style);
  root.appendChild(wrap);

  // ---------------------------------------------------------------- helpers
  function scroll() {
    body.scrollTop = body.scrollHeight;
  }
  function bubble(kind, text) {
    var n = el('div', { class: 'msg ' + kind, text: text });
    if (kind === 'agent') n.setAttribute('aria-label', (cfg ? cfg.agentName : 'Assistant') + ': ' + text);
    body.appendChild(n);
    scroll();
    return n;
  }
  function sys(text) {
    var n = el('div', { class: 'sys', text: text });
    body.appendChild(n);
    scroll();
    return n;
  }
  function error(text) {
    var n = el('div', { class: 'err', role: 'alert', text: text });
    body.appendChild(n);
    scroll();
  }
  function setStatus(t) {
    statusText.textContent = t;
  }
  function api(path, opts) {
    opts = opts || {};
    var headers = { 'content-type': 'application/json' };
    if (session && session.token) headers.authorization = 'Bearer ' + session.token;
    return fetch(API + path, { method: opts.method || 'GET', headers: opts.method === 'POST' ? headers : session ? { authorization: headers.authorization } : {}, body: opts.body ? JSON.stringify(opts.body) : undefined, credentials: 'omit', mode: 'cors' }).then(function (res) {
      return res
        .json()
        .catch(function () {
          return {};
        })
        .then(function (data) {
          if (!res.ok) {
            var e = new Error((data && data.error && data.error.message) || 'Something went wrong (' + res.status + ')');
            e.code = data && data.error && data.error.code;
            e.status = res.status;
            throw e;
          }
          return data;
        });
    });
  }

  // ---------------------------------------------------------------- speech output
  function stopSpeaking() {
    if (currentAudio) {
      try {
        currentAudio.pause();
      } catch (e) {}
      currentAudio = null;
    }
    if (window.speechSynthesis) window.speechSynthesis.cancel();
  }
  function browserSpeak(text, done) {
    if (!window.speechSynthesis || !window.SpeechSynthesisUtterance) return done();
    var u = new SpeechSynthesisUtterance(text);
    u.lang = (cfg && cfg.language) || 'en-US';
    u.rate = 1.03;
    u.onend = done;
    u.onerror = done;
    window.speechSynthesis.speak(u);
  }
  function speak(reply, done) {
    done = done || function () {};
    stopSpeaking();
    if (!cfg || !cfg.settings.voiceReplies) return done();
    setStatus('Speaking…');
    var finish = function () {
      if (statusText.textContent === 'Speaking…') setStatus('');
      done();
    };
    if (reply.audioUrl) {
      var a = new Audio(new URL(reply.audioUrl, ORIGIN).toString());
      currentAudio = a;
      a.onended = finish;
      a.onerror = function () {
        browserSpeak(reply.text, finish);
      };
      a.play().catch(function () {
        browserSpeak(reply.text, finish);
      });
    } else browserSpeak(reply.text, finish);
  }

  // ---------------------------------------------------------------- speech input
  function stopListening() {
    listening = false;
    mic.classList.remove('on');
    mic.setAttribute('aria-pressed', 'false');
    mic.setAttribute('aria-label', 'Start speaking');
    if (recognition) {
      try {
        recognition.abort();
      } catch (e) {}
      recognition = null;
    }
    if (interimBubble) {
      interimBubble.remove();
      interimBubble = null;
    }
  }
  function startListening() {
    if (!SR || !session || busy || listening) return;
    stopSpeaking();
    var r = new SR();
    recognition = r;
    r.lang = (cfg && cfg.language) || 'en-US';
    r.interimResults = true;
    r.continuous = false; // the engine ends the utterance after a pause (end-of-speech detection)
    r.maxAlternatives = 1;
    var finalText = '';
    r.onresult = function (ev) {
      var interim = '';
      for (var i = ev.resultIndex; i < ev.results.length; i++) {
        var t = ev.results[i][0].transcript;
        if (ev.results[i].isFinal) finalText += t;
        else interim += t;
      }
      if (interim) {
        if (!interimBubble) interimBubble = bubble('user interim', interim);
        else interimBubble.textContent = interim;
        scroll();
      }
    };
    r.onerror = function (ev) {
      if (ev.error === 'not-allowed' || ev.error === 'service-not-allowed') {
        error('Microphone access was blocked. You can type your message instead.');
        handsFree = false;
        handsFreeBox.checked = false;
      } else if (ev.error !== 'no-speech' && ev.error !== 'aborted') error('Voice input error (' + ev.error + '). You can type instead.');
    };
    r.onend = function () {
      var wasListening = listening;
      stopListening();
      var text = finalText.trim();
      if (text) send(text);
      else if (wasListening && handsFree && session) setStatus('Didn’t catch that — tap the mic to try again.');
    };
    try {
      r.start();
      listening = true;
      mic.classList.add('on');
      mic.setAttribute('aria-pressed', 'true');
      mic.setAttribute('aria-label', 'Stop listening');
      setStatus('Listening…');
    } catch (e) {
      recognition = null;
    }
  }

  // ---------------------------------------------------------------- conversation
  function afterReply() {
    if (handsFree && session && !busy) startListening();
  }
  function send(text) {
    text = String(text || '').trim();
    if (!text || !session || busy) return;
    busy = true;
    sendBtn.disabled = true;
    bubble('user', text);
    setStatus('Thinking…');
    api('/sessions/' + session.id + '/turns', { method: 'POST', body: { text: text.slice(0, 1000) } })
      .then(function (r) {
        busy = false;
        sendBtn.disabled = false;
        setStatus('');
        bubble('agent', r.reply.text);
        if (r.transferMessage) sys(r.transferMessage);
        if (r.ended) {
          speak(r.reply);
          finish(r.reason === 'max_duration' ? 'Time limit reached — conversation ended.' : 'Conversation ended.');
        } else speak(r.reply, afterReply);
      })
      .catch(function (e) {
        busy = false;
        sendBtn.disabled = false;
        setStatus('');
        if (e.code === 'session_ended' || e.code === 'invalid_session') finish('This conversation has ended.');
        else error(e.message);
      });
  }
  function tick() {
    if (!session) return;
    var left = Math.max(0, session.maxSessionSec - Math.floor((Date.now() - session.startedAt) / 1000));
    timerText.textContent = Math.floor(left / 60) + ':' + ('0' + (left % 60)).slice(-2);
    timerText.setAttribute('aria-label', 'Time remaining');
    if (left <= 0) end('Time limit reached — conversation ended.');
  }
  function finish(message) {
    stopListening();
    if (timer) clearInterval(timer);
    timer = null;
    session = null;
    foot.hidden = true;
    sys(message);
    var again = el('button', { class: 'primary', type: 'button', text: 'Start a new conversation' });
    again.addEventListener('click', function () {
      again.remove();
      renderStart();
    });
    body.appendChild(again);
    scroll();
  }
  function end(message) {
    if (!session) return;
    var s = session;
    stopSpeaking();
    api('/sessions/' + s.id + '/end', { method: 'POST', body: {} }).catch(function () {});
    finish(message || 'Conversation ended. Thanks for chatting!');
  }
  function beaconEnd() {
    if (!session || !navigator.sendBeacon) return;
    try {
      navigator.sendBeacon(API + '/sessions/' + session.id + '/end', new Blob([JSON.stringify({ token: session.token })], { type: 'text/plain' }));
    } catch (e) {}
  }

  function renderStart() {
    body.textContent = '';
    if (!cfg.available) {
      sys(cfg.reason || 'This assistant is not available right now.');
      return;
    }
    var s = cfg.settings;
    var intro = bubble('agent', 'Hi! I’m ' + cfg.agentName + (cfg.companyName ? ', the AI assistant for ' + cfg.companyName : ', an AI assistant') + '. Start a conversation and talk or type — I answer instantly.');
    intro.setAttribute('role', 'note');
    var box = el('form', { class: 'start' });
    var fields = {};
    if (s.collectContact) {
      [
        ['name', 'Your name', 'text', 'name'],
        ['email', 'Email', 'email', 'email'],
        ['phone', 'Phone (optional)', 'tel', 'tel'],
      ].forEach(function (f) {
        var i = el('input', { type: f[2], autocomplete: f[3], maxlength: f[0] === 'name' ? '80' : '160' });
        fields[f[0]] = i;
        box.appendChild(el('label', { class: 'field' }, [f[1], i]));
      });
    }
    var consent = el('input', { type: 'checkbox' });
    if (s.requireConsent) box.appendChild(el('label', { class: 'chk' }, [consent, el('span', { text: s.consentText })]));
    else box.appendChild(el('div', { class: 'sys', text: s.consentText }));
    var go = el('button', { class: 'primary', type: 'submit', text: SR ? 'Start voice conversation' : 'Start conversation' });
    var sync = function () {
      go.disabled = s.requireConsent && !consent.checked;
    };
    consent.addEventListener('change', sync);
    sync();
    box.appendChild(go);
    if (!SR) box.appendChild(el('div', { class: 'sys', text: 'Voice input isn’t supported in this browser — you can type instead.' }));
    box.addEventListener('submit', function (ev) {
      ev.preventDefault();
      if (go.disabled) return;
      go.disabled = true;
      go.textContent = 'Connecting…';
      var payload = { consent: !!consent.checked || !s.requireConsent, pageUrl: location.href.slice(0, 500) };
      if (fields.name) payload.name = fields.name.value.trim();
      if (fields.email && fields.email.value.trim()) payload.email = fields.email.value.trim();
      if (fields.phone && fields.phone.value.trim()) payload.phone = fields.phone.value.trim();
      api('/' + KEY + '/sessions', { method: 'POST', body: payload })
        .then(function (r) {
          session = { id: r.sessionId, token: r.token, maxSessionSec: r.maxSessionSec, startedAt: Date.now(), offline: r.offline };
          box.remove();
          intro.remove();
          if (r.preview) sys('Preview session from the VoxPilot app (counted as a test conversation).');
          if (r.offline) sys('Demo mode: replies come from the offline assistant (no AI provider key configured).');
          bubble('agent', r.reply.text);
          foot.hidden = false;
          mic.hidden = !SR;
          handsFreeLbl.hidden = !SR;
          composer.hidden = !(cfg.settings.allowTextInput || !SR);
          timer = setInterval(tick, 1000);
          tick();
          speak(r.reply, function () {
            if (SR && handsFree) startListening();
          });
          (SR ? mic : input).focus();
        })
        .catch(function (e) {
          go.disabled = false;
          go.textContent = 'Try again';
          error(e.message);
        });
    });
    body.appendChild(box);
    (fields.name || consent || go).focus();
  }

  // ---------------------------------------------------------------- wiring
  function open() {
    panel.hidden = false;
    launcher.hidden = true;
    launcher.setAttribute('aria-expanded', 'true');
    if (!body.childNodes.length && cfg) renderStart();
    setTimeout(function () {
      var f = panel.querySelector('input,button.primary') || closeBtn;
      if (f) f.focus();
    }, 30);
  }
  function close() {
    panel.hidden = true;
    launcher.hidden = false;
    launcher.setAttribute('aria-expanded', 'false');
    stopListening();
    stopSpeaking();
    launcher.focus();
  }
  launcher.addEventListener('click', open);
  closeBtn.addEventListener('click', close);
  panel.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') close();
  });
  endBtn.addEventListener('click', function () {
    end();
  });
  mic.addEventListener('click', function () {
    if (listening) stopListening();
    else startListening();
  });
  handsFreeBox.addEventListener('change', function () {
    handsFree = handsFreeBox.checked;
    if (handsFree && session && !busy && !listening) startListening();
    if (!handsFree) stopListening();
  });
  composer.addEventListener('submit', function (e) {
    e.preventDefault();
    var t = input.value;
    input.value = '';
    stopListening();
    send(t);
  });
  sendBtn.addEventListener('click', function (e) {
    e.preventDefault();
    composer.dispatchEvent(new Event('submit', { cancelable: true }));
  });
  window.addEventListener('pagehide', beaconEnd);

  function destroy() {
    destroyed = true;
    beaconEnd();
    stopListening();
    stopSpeaking();
    if (timer) clearInterval(timer);
    window.removeEventListener('pagehide', beaconEnd);
    host.remove();
    delete registry.instances[KEY];
  }
  registry.instances[KEY] = { destroy: destroy, open: open, close: close };

  // ---------------------------------------------------------------- boot
  api('/' + KEY + '/config')
    .then(function (c) {
      if (destroyed) return;
      cfg = c;
      var ap = c.appearance || {};
      var primary = HEX.test(ap.primaryColor) ? ap.primaryColor : '#6D28D9';
      style.textContent = css(primary, ap.position, ap.theme || 'auto');
      title.textContent = ap.title || 'Talk to us';
      subtitle.textContent = ap.subtitle || '';
      launcher.innerHTML = ICON.phone;
      launcher.appendChild(document.createTextNode(ap.buttonLabel || 'Call AI assistant'));
      launcher.setAttribute('aria-label', (ap.buttonLabel || 'Call AI assistant') + ' — opens a voice chat with an AI assistant');
      if (script.getAttribute('data-open') === 'true') open();
    })
    .catch(function (e) {
      if (window.console) console.warn('[VoxPilot] widget unavailable:', e.message);
      if (inline) {
        style.textContent = css('#6D28D9', 'bottom-right', 'auto');
        wrap.appendChild(el('div', { class: 'err', role: 'alert', text: 'Widget unavailable: ' + e.message }));
      } else host.remove();
    });
})();
