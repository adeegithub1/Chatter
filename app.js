(() => {
  'use strict';

  const CHANNEL = 'chat:room';
  const DAY = 24 * 60 * 60 * 1000;
  const MAX_LEN = 2000;
  const MAX_IMG_CHARS = 60000; // Ably allows 64 KiB per message; photos are shrunk to fit

  // Privacy switches (true/false):
  const EXPIRE_AFTER_DAYS = 5;   // messages older than this are removed from the screen (0 = never)
  const LOGOUT_ON_HIDE = true;   // log out when you switch tab/app, lock the phone, or minimize
  const CONFIRM_ON_BACK = false; // false = back button logs out at once; true = asks first
  const EXIT_ON_BACK = true;     // back button also leaves the page (returns to Instagram, etc.)
  const EXPIRE_MS = EXPIRE_AFTER_DAYS * DAY;
  const RANK = { sent: 0, delivered: 1, read: 2 };
  const $ = (id) => document.getElementById(id);

  const els = {
    login: $('login'), loginForm: $('loginForm'), pw: $('pw'), loginBtn: $('loginBtn'), loginError: $('loginError'),
    chat: $('chat'), messages: $('messages'), status: $('status'), statusText: $('statusText'),
    clearBtn: $('clearBtn'), composer: $('composer'), input: $('input'),
    attachBtn: $('attachBtn'), fileInput: $('fileInput'), viewer: $('viewer'), viewerImg: $('viewerImg'), saveBtn: $('saveBtn'), closeViewerBtn: $('closeViewerBtn'),
    emojiBtn: $('emojiBtn'), emojiPanel: $('emojiPanel'),
    modal: $('modal'), mTitle: $('mTitle'), mText: $('mText'), mActions: $('mActions')
  };

  // Messages are never written to browser storage. Only two small values are:
  // a random device ID, and the time you last used "Clear for me".
  const deviceId = getDeviceId();
  let clearedBefore = getClearedBefore();

  let password = '';          // kept in memory only, cleared on leave
  let firstToken = null;
  let realtime = null, channel = null;
  let inChat = false, ready = false;
  let buffer = [];
  const seen = new Set();
  const own = new Map();      // id -> { el, state } for my messages (tick marks)
  const needRead = new Set(); // ids of incoming messages I haven't confirmed as read
  let latestTs = 0;
  let connState = 'connecting', partnerOnline = false;
  let sweepTimer = null;

  function randomId() {
    const a = new Uint8Array(12);
    crypto.getRandomValues(a);
    return Array.from(a, (b) => b.toString(16).padStart(2, '0')).join('');
  }
  function getDeviceId() {
    try {
      let id = localStorage.getItem('chat-device-id');
      if (!id || !/^[a-z0-9]{16,40}$/.test(id)) {
        id = randomId();
        localStorage.setItem('chat-device-id', id);
      }
      return id;
    } catch { return randomId(); }
  }
  function getClearedBefore() {
    try { return Number(localStorage.getItem('chat-cleared-before')) || 0; } catch { return 0; }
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
      if (needRead.size) {
        if (isActive()) markRead();
        else sendReceipt([...needRead], 'delivered');
      }
      scrollBottom();
    })();

    if (EXPIRE_MS) sweepTimer = setInterval(removeExpired, 30000);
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
    needRead.clear();
    latestTs = 0;
    partnerOnline = false;
    connState = 'connecting';
    clearUI();
    closeEmoji();
    closeViewer();
    closeModal(null);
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
    if (m.timestamp && m.timestamp > latestTs) latestTs = m.timestamp;

    if (m.name === 'clear') {
      clearUI();
      if (live) addSystem('The chat was cleared.');
      return;
    }

    if (m.name === 'receipt') {
      const d = m.data || {};
      if (!Array.isArray(d.ids) || !(d.state in RANK)) return;
      if (m.clientId === deviceId) {
        if (d.state === 'read') d.ids.forEach((id) => needRead.delete(id));
      } else {
        d.ids.forEach((id) => setTick(id, d.state, m.timestamp || Date.now()));
      }
      return;
    }

    if (m.name !== 'msg') return;
    const data = m.data || {};
    const text = typeof data.text === 'string' ? data.text.slice(0, MAX_LEN) : '';
    // Only plain JPEG data URLs are ever displayed (never SVG or other types).
    const img = typeof data.img === 'string' && data.img.length <= MAX_IMG_CHARS + 2000 &&
      /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(data.img) ? data.img : '';
    if (!text && !img) return;
    const ts = m.timestamp || Date.now();
    if (EXPIRE_MS && Date.now() - ts > EXPIRE_MS) return; // expired
    if (ts <= clearedBefore) return;     // cleared on this device
    const mine = m.clientId === deviceId;
    addBubble(text, ts, mine, m.id, img);

    if (!mine && m.id) {
      needRead.add(m.id);
      if (live) {
        if (isActive()) markRead(); else sendReceipt([m.id], 'delivered');
        notify();
      }
    }
  }

  const TICK_SINGLE = '<svg viewBox="0 0 13 12" width="13" height="12" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><polyline points="1.5,6.5 5,10 11.5,2"/></svg>';
  const TICK_DOUBLE = '<svg viewBox="0 0 18 12" width="18" height="12" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><polyline points="1.5,6.5 5,10 11.5,2"/><polyline points="7,10 13.5,2"/></svg>';

  function renderTick(el, state) {
    el.className = 'tick ' + state;
    el.innerHTML = state === 'sent' ? TICK_SINGLE : TICK_DOUBLE; // constant markup only
    el.title = state === 'read' ? 'Read' : state === 'delivered' ? 'Delivered' : 'Sent';
  }
  function fmtSeen(ts) {
    const d = new Date(ts);
    const sameDay = d.toDateString() === new Date().toDateString();
    return sameDay
      ? d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
      : d.toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  }
  function setTick(id, state, ts) {
    const entry = own.get(id);
    if (!entry || RANK[state] <= RANK[entry.state]) return;
    entry.state = state;
    renderTick(entry.el, state);
    if (state === 'read') {
      entry.seen.textContent = 'Seen ' + fmtSeen(ts);
      entry.seen.classList.remove('hidden');
    }
  }

  function addBubble(text, ts, mine, id, img) {
    const stick = nearBottom();
    const d = document.createElement('div');
    d.className = 'bubble ' + (mine ? 'out' : 'in');
    d.dataset.ts = String(ts);
    const t = document.createElement('span');
    t.className = 'text';
    if (img) {
      d.classList.add('has-photo');
      const p = document.createElement('img');
      p.className = 'photo';
      p.alt = 'Photo';
      p.src = img;
      p.addEventListener('click', () => openViewer(img));
      p.addEventListener('load', () => { if (stick || mine) scrollBottom(); });
      t.append(p);
    } else {
      t.textContent = text;
    }
    const time = document.createElement('span');
    time.className = 'time';
    time.append(new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }));
    if (mine) {
      const tick = document.createElement('span');
      renderTick(tick, 'sent');
      time.append(tick);
      d.append(t, time);
      const seen = document.createElement('span');
      seen.className = 'seen hidden';
      d.append(seen);
      if (id) own.set(id, { el: tick, state: 'sent', seen });
    } else {
      d.append(t, time);
    }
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

  function clearUI() {
    els.messages.replaceChildren();
    own.clear();
    needRead.clear();
  }

  function removeExpired() {
    const cutoff = Date.now() - EXPIRE_MS;
    els.messages.querySelectorAll('.bubble').forEach((b) => {
      if (Number(b.dataset.ts) < cutoff) b.remove();
    });
  }

  function nearBottom() {
    const m = els.messages;
    return m.scrollHeight - m.scrollTop - m.clientHeight < 80;
  }
  function scrollBottom() { els.messages.scrollTop = els.messages.scrollHeight; }

  /* ---------- read receipts ---------- */
  function isActive() { return !document.hidden && document.hasFocus(); }

  function sendReceipt(ids, state) {
    if (!channel) return;
    for (let i = 0; i < ids.length; i += 100) {
      Promise.resolve(channel.publish('receipt', { ids: ids.slice(i, i + 100), state })).catch(() => {});
    }
  }
  function markRead() {
    if (!ready || !channel || !needRead.size || !isActive()) return;
    const ids = [...needRead];
    needRead.clear();
    sendReceipt(ids, 'read');
  }
  document.addEventListener('visibilitychange', markRead);
  window.addEventListener('focus', markRead);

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

  /* ---------- photos ---------- */
  let picking = false, pickTimer = null; // stops auto logout while the phone's photo picker is open

  function openViewer(src) { els.viewerImg.src = src; els.viewer.classList.remove('hidden'); }
  function closeViewer() { els.viewer.classList.add('hidden'); els.viewerImg.removeAttribute('src'); }
  els.viewer.addEventListener('click', (e) => { if (!e.target.closest('.viewer-bar')) closeViewer(); });
  els.closeViewerBtn.addEventListener('click', closeViewer);

  // Photos are only saved to the device when you tap "Save photo".
  els.saveBtn.addEventListener('click', async () => {
    const src = els.viewerImg.getAttribute('src');
    if (!src) return;
    const name = 'photo-' + Date.now() + '.jpg';
    try {
      const blob = await (await fetch(src)).blob();
      const file = new File([blob], name, { type: 'image/jpeg' });
      if (isTouch && navigator.canShare && navigator.canShare({ files: [file] })) {
        // Phone share sheet: choose "Save Image" to put it in your gallery.
        picking = true; // the share sheet hides the page; do not auto logout
        clearTimeout(pickTimer);
        pickTimer = setTimeout(() => { picking = false; }, 180000);
        try { await navigator.share({ files: [file] }); } catch {}
        picking = false;
        return;
      }
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = name;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
    } catch {
      addSystem('Could not save the photo on this device.');
    }
  });

  function loadImage(file) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const im = new Image();
      im.onload = () => { URL.revokeObjectURL(url); resolve(im); };
      im.onerror = () => { URL.revokeObjectURL(url); reject(new Error('bad image')); };
      im.src = url;
    });
  }

  // Re-draws the photo smaller as JPEG. This also removes hidden data such as GPS location.
  async function compressImage(file) {
    let src;
    try { src = await createImageBitmap(file, { imageOrientation: 'from-image' }); }
    catch { src = await loadImage(file); }
    const w0 = src.width || src.naturalWidth, h0 = src.height || src.naturalHeight;
    for (const maxSide of [1024, 800, 640, 480, 360]) {
      const scale = Math.min(1, maxSide / Math.max(w0, h0));
      const w = Math.max(1, Math.round(w0 * scale)), h = Math.max(1, Math.round(h0 * scale));
      const canvas = document.createElement('canvas');
      canvas.width = w; canvas.height = h;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, w, h);
      ctx.drawImage(src, 0, 0, w, h);
      for (const q of [0.7, 0.55, 0.42]) {
        const url = canvas.toDataURL('image/jpeg', q);
        if (url.length <= MAX_IMG_CHARS) { if (src.close) src.close(); return url; }
      }
    }
    throw new Error('too big');
  }

  async function sendPhoto(file) {
    if (!channel || !file) return;
    if (!file.type.startsWith('image/')) { addSystem('Only photos can be sent.'); return; }
    els.attachBtn.disabled = true;
    try {
      const img = await compressImage(file);
      await channel.publish('msg', { img });
    } catch {
      addSystem('Could not send the photo. Try a different picture.');
    } finally {
      els.attachBtn.disabled = false;
    }
  }

  els.attachBtn.addEventListener('click', () => {
    picking = true;
    clearTimeout(pickTimer);
    pickTimer = setTimeout(() => { picking = false; }, 180000);
    els.fileInput.click();
  });
  els.fileInput.addEventListener('change', () => {
    picking = false;
    const file = els.fileInput.files[0];
    els.fileInput.value = '';
    sendPhoto(file);
  });
  els.fileInput.addEventListener('cancel', () => { picking = false; });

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

  /* ---------- dialog ---------- */
  let modalResolve = null;
  // buttons: [{ label, value, ghost?, danger? }]; resolves with the clicked value, or null if dismissed
  function choose(title, text, buttons) {
    if (modalResolve) closeModal(null);
    els.mTitle.textContent = title;
    els.mText.textContent = text;
    els.mActions.replaceChildren();
    buttons.forEach((b) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = b.label;
      if (b.ghost) btn.classList.add('ghost');
      if (b.danger) btn.classList.add('danger');
      btn.addEventListener('click', () => closeModal(b.value));
      els.mActions.appendChild(btn);
    });
    els.modal.classList.remove('hidden');
    const safe = els.mActions.querySelector('.ghost');
    if (safe) safe.focus();
    return new Promise((resolve) => { modalResolve = resolve; });
  }
  function closeModal(value) {
    els.modal.classList.add('hidden');
    if (modalResolve) { const r = modalResolve; modalResolve = null; r(value); }
  }
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { if (modalResolve) closeModal(null); else closeViewer(); }
  });

  /* ---------- clear chat ---------- */
  els.clearBtn.addEventListener('click', async () => {
    const choice = await choose(
      'Clear the chat?',
      '"Clear for me" removes the messages on this device only; the other person keeps theirs. ' +
      '"Clear for everyone" clears both screens. Copies may stay with the messaging service until they expire after 24 hours.',
      [
        { label: 'Cancel', value: null, ghost: true },
        { label: 'Clear for me', value: 'me', ghost: true },
        { label: 'Clear for everyone', value: 'all', danger: true }
      ]
    );
    if (choice === 'me') {
      markRead();
      clearedBefore = latestTs || Date.now();
      try { localStorage.setItem('chat-cleared-before', String(clearedBefore)); } catch {}
      clearUI();
      addSystem('Cleared on this device only.');
    } else if (choice === 'all' && channel) {
      try { await channel.publish('clear', {}); }
      catch { addSystem('Could not clear the chat. Check your connection.'); }
    }
  });

  /* ---------- back button and auto logout ---------- */
  window.addEventListener('popstate', async () => {
    if (!inChat) return;
    if (!CONFIRM_ON_BACK) {
      leaveChat('You were logged out. Enter the password to join again.');
      exitPage();
      return;
    }
    const leave = await choose(
      'Leave this chat?',
      'The conversation will be cleared from this screen and you will be disconnected. You will need the password to come back.',
      [
        { label: 'Stay', value: false, ghost: true },
        { label: 'Leave and clear', value: true }
      ]
    );
    if (leave === true) { leaveChat(); exitPage(); }
    else if (inChat) history.pushState({ chat: true }, '');
  });

  // Go back to the page that opened this one. If there is nothing to go back to
  // (for example some in-app browsers), show a blank page so the chat is gone.
  function exitPage() {
    if (!EXIT_ON_BACK) return;
    history.back();
    setTimeout(() => {
      try { window.close(); } catch {}
      location.replace('about:blank');
    }, 400);
  }

  function autoLogout() {
    if (inChat && LOGOUT_ON_HIDE && !picking) {
      leaveChat('You were logged out because you left the screen. Enter the password to join again.');
    }
  }
  document.addEventListener('visibilitychange', () => { if (document.hidden) autoLogout(); });
  window.addEventListener('pagehide', autoLogout);
  document.addEventListener('freeze', autoLogout);

  /* ---------- notifications (generic, no previews, click does nothing) ---------- */
  function askNotificationPermission() {
    if (LOGOUT_ON_HIDE) return; // notifications cannot work while logged out in the background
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
