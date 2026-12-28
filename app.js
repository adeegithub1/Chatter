<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
  <meta name="theme-color" content="#10171c">
  <meta name="robots" content="noindex, nofollow">
  <title>Private chat</title>
  <link rel="stylesheet" href="style.css">
</head>
<body>

  <main id="login" class="screen">
    <form id="loginForm" class="login-card" autocomplete="off">
      <h1>Private chat</h1>
      <p class="sub">For two people. Enter the shared password to join.</p>
      <label for="pw" class="sr">Password</label>
      <input id="pw" type="password" placeholder="Password" autocomplete="off" required>
      <button id="loginBtn" type="submit">Join chat</button>
      <p id="loginError" class="error" role="alert"></p>
    </form>
  </main>

  <section id="chat" class="screen hidden">
    <header class="bar">
      <div class="who">
        <strong>Private chat</strong>
        <span id="status" class="status"><i class="dot"></i><span id="statusText">Connecting…</span></span>
      </div>
      <div class="actions">
        <button id="callBtn" class="ghost" type="button" aria-label="Voice call" disabled>📞</button>
        <button id="clearBtn" class="ghost" type="button">Clear chat</button>
      </div>
    </header>

    <div id="messages" aria-live="polite"></div>

    <div id="emojiPanel" class="emoji-panel hidden" aria-label="Emoji"></div>

    <form id="composer" class="composer">
      <button id="emojiBtn" class="icon" type="button" aria-label="Emoji">😊</button>
      <button id="attachBtn" class="icon" type="button" aria-label="Send a photo">📷</button>
      <input id="fileInput" type="file" accept="image/*" class="hidden">
      <textarea id="input" rows="1" maxlength="2000" placeholder="Type a message" aria-label="Message"></textarea>
      <button id="sendBtn" class="send" type="submit" aria-label="Send">
        <svg viewBox="0 0 24 24" width="22" height="22" fill="currentColor"><path d="M3 20.5v-6.8l9-1.7-9-1.7V3.5L22 12z"/></svg>
      </button>
    </form>
  </section>

  <div id="callPanel" class="call-panel hidden" role="alertdialog" aria-live="assertive">
    <div class="call-info">
      <div class="avatar" aria-hidden="true">👤</div>
      <div id="callTitle"></div>
      <div id="callSub"></div>
    </div>
    <div id="callActions" class="call-actions"></div>
  </div>
  <div id="callDim" class="call-dim hidden"></div>
  <audio id="remoteAudio" autoplay playsinline></audio>

  <div id="viewer" class="viewer hidden" role="dialog" aria-label="Photo">
    <img id="viewerImg" alt="Photo">
    <div class="viewer-bar">
      <button id="saveBtn" type="button">Save photo</button>
      <button id="closeViewerBtn" class="ghost" type="button">Close</button>
    </div>
  </div>

  <div id="modal" class="modal hidden" role="dialog" aria-modal="true" aria-labelledby="mTitle">
    <div class="modal-box">
      <h2 id="mTitle"></h2>
      <p id="mText"></p>
      <div id="mActions" class="modal-actions"></div>
    </div>
  </div>

  <script src="https://cdn.ably.com/lib/ably.min-3.js"></script>
  <script src="app.js"></script>
</body>
</html>
