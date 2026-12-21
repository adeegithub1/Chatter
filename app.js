(() => {
  'use strict';

  const CHANNEL = 'chat:room';
  const DAY = 24 * 60 * 60 * 1000;
  const MAX_LEN = 2000;
  const $ = (id) => document.getElementById(id);

  const els = {
    login: $('login'), loginForm: $('loginForm'), pw: $('pw'), loginBtn: $('loginBtn'), loginError: $('loginError'),
    chat: $('chat'), messages: $('messages'), status: $('status'), statusText: $('statusText'),
    clearBtn: $('clearBtn'), composer: $('composer'), input: $('input'),
    emojiBtn: $('emojiBtn'), emojiPanel: $('emojiPanel'),
    modal: $('modal'), mTitle: $('mTitle'), mText: $('mText'), mOk: $('mOk'), mCancel: $('mCancel')
  };

  // Messages are never written to browser storage. Only a random device ID is,
  // so your own messages keep showing on the right after a refresh.
  const deviceId = getDeviceId();

  let password = '';          // kept in memory only, cleared on leave
  let firstToken = null;
  let realtime = null, channel = null;
  let inChat = false, ready = false;
  let buffer = [];
  const seen = new Set();
  let connState = 'connecting', partnerOnline = false;
  let sweepTimer = null;

  function getDeviceId() {
    const make = () => {
      const a = new Uint8Array(12);
      crypto.getRandomValues(a);
      return Array.from(a, (b) => b.toString(16).padStart(2, '0')).join('');
    };
    try {
      let id = localStorage.getItem('chat-device-id');
      if (!id || !/^[a-z0-9]{16,40}$/.test(id)) {
        id = make();
        localStorage.setItem('chat-device-id', id);
      }
      return id;
    } catch { return make(); }
  }

  /* ---------- service worker (generic notifications only) ---------- */
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  }

  /* ---------- login ---------- */
  async function fetchToken() {
    const res = await fetch('/api/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password, deviceId })
    });
    let data = {};
    try { data = await res.json(); } catch {}
    if (!res.ok) throw new Error(data.error || 'Something went wrong. Try again.');
    return data;
  }

  els.loginForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!els.pw.value) return;
    els.loginBtn.disabled = true;
    els.loginError.textContent = '';
    password = els.pw.value;
    askNotificationPermission();
    try {
      firstToken = await fetchToken();
    } catch (err) {
      password = '';
      els.loginError.textContent = err.message;
      els.loginBtn.disabled = false;
      return;
    }
    els.pw.value = '';
    els.loginBtn.disabled = false;
    startChat();
  });

  /* ---------- chat session ---------- */
  function startChat() {
    inChat = true;
    ready = false;
    buffer = [];
    els.login.classList.add('hidden');
    els.chat.classList.remove('hidden');
    history.pushState({ chat: true }, '');

    realtime = AblyPubSub.createClient({
      authCallback: (params, cb) => {
        if (firstToken) { const t = firstToken; firstToken = null; return cb(null, t); }
        fetchToken().then((t) => cb(null, t)).catch((err) => cb(err.message, null));
      }
    });

    realtime.connection.on((change) => {
      connState = change.current;
      if (change.current === 'failed') {
        leaveChat('Your session ended. Enter the password to join again.');
        return;
      }
      updateStatus();
    });

    channel = realtime.channels.get(CHANNEL);
    channel.subscribe((m) => (ready ? apply(m, true) : buffer.push(m)));
    channel.presence.subscribe(refreshPresence);

    (async () => {
      try {
        await channel.attach();
        const page = await channel.history({ untilAttach: true, limit: 1000 });
        page.items.slice().reverse().forEach((m) => apply(m, false)); // oldest first
      } catch {
        addSystem('Could not load earlier messages.');
      }
      ready = true;
      buffer.forEach((m) => apply(m, true));
      buffer = [];
      try { await channel.presence.enter(); } catch {}
      refreshPresence();
      scrollBottom();
    })();

    sweepTimer = setInterval(removeExpired, 30000);
    updateStatus();
  }

  async function refreshPresence() {
    if (!channel) return;
    try {
      const members = await channel.presence.get();
      partnerOnline = members.some((m) => m.clientId !== deviceId);
      updateStatus();
    } catch {}
  }

  function updateStatus() {
    let text, online = false;
    if (connState === 'connected') {
      online = partnerOnline;
      text = partnerOnline ? 'Other person is here' : 'Waiting for the other person';
    } else if (connState === 'connecting' || connState === 'initialized') {
      text = 'Connecting…';
    } else {
      text = 'Reconnecting…';
    }
    els.statusText.textContent = text;
    els.status.classList.toggle('online', online);
  }

  function leaveChat(message) {
    inChat = false;
    ready = false;
    clearInterval(sweepTimer);
    try { if (realtime) realtime.close(); } catch {}
    realtime = channel = null;
    password = '';
    firstToken = null;
    buffer = [];
    seen.clear();
    partnerOnline = false;
    connState = 'connecting';
    clearUI();
    closeEmoji();
    closeModal(false);
    els.chat.classList.add('hidden');
    els.login.classList.remove('hidden');
    els.loginError.textContent = message || '';
  }

  /* ---------- messages ---------- */
  function apply(m, live) {
    if (m.id) {
      if (seen.has(m.id)) return;
      seen.add(m.id);
    }
    if (m.name === 'clear') {
      clearUI();
      if (live) addSystem('The chat was cleared.');
      return;
    }
    if (m.name !== 'msg') return;
    const text = m.data && typeof m.data.text === 'string' ? m.data.text.slice(0, MAX_LEN) : '';
    if (!text) return;
    const ts = m.timestamp || Date.now();
    if (Date.now() - ts > DAY) return; // expired
    const mine = m.clientId === deviceId;
    addBubble(text, ts, mine);
    if (live && !mine) notify();
  }

  function addBubble(text, ts, mine) {
    const stick = nearBottom();
    const d = document.createElement('div');
    d.className = 'bubble ' + (mine ? 'out' : 'in');
    d.dataset.ts = String(ts);
    const t = document.createElement('span');
    t.className = 'text';
    t.textContent = text;
    const time = document.createElement('span');
    time.className = 'time';
    time.textContent = new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    d.append(t, time);
    els.messages.appendChild(d);
    if (stick || mine) scrollBottom();
  }

  function addSystem(text) {
    const d = document.createElement('div');
    d.className = 'system';
    d.textContent = text;
    els.messages.appendChild(d);
    scrollBottom();
  }

  function clearUI() { els.messages.replaceChildren(); }

  function removeExpired() {
    const cutoff = Date.now() - DAY;
    els.messages.querySelectorAll('.bubble').forEach((b) => {
      if (Number(b.dataset.ts) < cutoff) b.remove();
    });
  }

  function nearBottom() {
    const m = els.messages;
    return m.scrollHeight - m.scrollTop - m.clientHeight < 80;
  }
  function scrollBottom() { els.messages.scrollTop = els.messages.scrollHeight; }

  /* ---------- sending ---------- */
  els.composer.addEventListener('submit', async (e) => {
    e.preventDefault();
    const text = els.input.value.trim();
    if (!text || !channel) return;
    els.input.value = '';
    resizeInput();
    closeEmoji();
    try {
      await channel.publish('msg', { text: text.slice(0, MAX_LEN) });
    } catch {
      els.input.value = text;
      resizeInput();
      addSystem('Message not sent. Check your connection and try again.');
    }
  });

  const isTouch = window.matchMedia('(pointer: coarse)').matches;
  els.input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !isTouch) {
      e.preventDefault();
      els.composer.requestSubmit();
    }
  });
  els.input.addEventListener('input', resizeInput);
  function resizeInput() {
    els.input.style.height = 'auto';
    els.input.style.height = Math.min(els.input.scrollHeight, 120) + 'px';
  }

  /* ---------- emoji ---------- */
  const EMOJIS = ('😀 😃 😄 😁 😆 😅 😂 🤣 🥲 😊 😇 🙂 🙃 😉 😌 😍 🥰 😘 😗 😙 😚 😋 😛 😜 🤪 😝 🤗 🤭 🤫 🤔 😐 😑 😶 😏 😒 🙄 😬 😮‍💨 😔 😪 😴 😷 🤒 🤕 🤢 🥵 🥶 🥴 😵 🤯 🥳 😎 🤓 😕 😟 🙁 😮 😲 😳 🥺 😦 😧 😨 😰 😢 😭 😱 😖 😣 😞 😓 😩 😫 🥱 😤 😡 😠 🤬 😈 💀 💩 🤡 👻 🙈 🙉 🙊 ' +
    '❤️ 🧡 💛 💚 💙 💜 🖤 🤍 💔 ❣️ 💕 💞 💓 💗 💖 💘 💝 💯 💢 💥 💫 💦 🔥 ✨ 🎉 🎊 ' +
    '👍 👎 👌 ✌️ 🤞 🤟 🤘 🤙 👈 👉 👆 👇 👋 🤚 ✋ 🖖 👏 🙌 🤝 🙏 💪 👀 🧠 ' +
    '🌹 🌸 ☀️ 🌙 ⭐ 🌈 ☕ 🍕 🍔 🍟 🍰 🍫 🍿 🎂 🎁 🎵 ⚽ 🏆 🚗 ✈️ 🏠 📱 💻 🎮 💡 📷').split(' ');

  EMOJIS.forEach((emoji) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = emoji;
    b.addEventListener('click', () => {
      const i = els.input;
      const s = i.selectionStart ?? i.value.length, en = i.selectionEnd ?? i.value.length;
      i.setRangeText(emoji, s, en, 'end');
      resizeInput();
    });
    els.emojiPanel.appendChild(b);
  });
  els.emojiBtn.addEventListener('click', () => {
    els.emojiPanel.classList.toggle('hidden');
    if (!els.emojiPanel.classList.contains('hidden')) scrollBottom();
  });
  function closeEmoji() { els.emojiPanel.classList.add('hidden'); }

  /* ---------- confirm dialog ---------- */
  let modalResolve = null;
  function confirmDialog(title, text, okLabel, cancelLabel) {
    if (modalResolve) closeModal(false);
    els.mTitle.textContent = title;
    els.mText.textContent = text;
    els.mOk.textContent = okLabel;
    els.mCancel.textContent = cancelLabel;
    els.modal.classList.remove('hidden');
    els.mCancel.focus();
    return new Promise((resolve) => { modalResolve = resolve; });
  }
  function closeModal(result) {
    els.modal.classList.add('hidden');
    if (modalResolve) { const r = modalResolve; modalResolve = null; r(result); }
  }
  els.mOk.addEventListener('click', () => closeModal(true));
  els.mCancel.addEventListener('click', () => closeModal(false));

  /* ---------- clear chat ---------- */
  els.clearBtn.addEventListener('click', async () => {
    const ok = await confirmDialog(
      'Clear the chat?',
      'This clears the conversation on both screens. Copies may stay with the messaging service until they expire after 24 hours.',
      'Clear chat', 'Cancel'
    );
    if (ok && channel) {
      try { await channel.publish('clear', {}); }
      catch { addSystem('Could not clear the chat. Check your connection.'); }
    }
  });

  /* ---------- back button ---------- */
  window.addEventListener('popstate', async () => {
    if (!inChat) return;
    const ok = await confirmDialog(
      'Leave this chat?',
      'The conversation will be cleared from this screen and you will be disconnected. You will need the password to come back.',
      'Leave and clear', 'Stay'
    );
    if (ok) leaveChat();
    else if (inChat) history.pushState({ chat: true }, '');
  });

  /* ---------- notifications (generic, no previews, click does nothing) ---------- */
  function askNotificationPermission() {
    if ('Notification' in window && Notification.permission === 'default') {
      try { Notification.requestPermission(); } catch {}
    }
  }
  async function notify() {
    if (!('Notification' in window) || Notification.permission !== 'granted') return;
    if (!document.hidden) return;
    const opts = { body: 'You have a new message.', tag: 'chat-new-message', renotify: true };
    try {
      const reg = await navigator.serviceWorker.getRegistration();
      if (reg) { await reg.showNotification('New message', opts); return; }
    } catch {}
    try {
      const n = new Notification('New message', opts);
      n.onclick = (ev) => { ev.preventDefault(); n.close(); };
    } catch {}
  }
})();
