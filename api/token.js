// Vercel serverless function: checks the password and hands out a short-lived,
// channel-restricted Ably token. The Ably API key never leaves the server.
const crypto = require('crypto');

const CHANNEL = 'chat:room';
const TOKEN_TTL_MS = 60 * 60 * 1000; // 1 hour; the app renews automatically

function sameText(a, b) {
  const ha = crypto.createHash('sha256').update(String(a)).digest();
  const hb = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');

  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed.' });
  }

  const apiKey = process.env.ABLY_API_KEY;
  const chatPassword = process.env.CHAT_PASSWORD;
  if (!apiKey || !chatPassword || !apiKey.includes(':')) {
    return res.status(500).json({
      error: 'Server is not configured. Set ABLY_API_KEY and CHAT_PASSWORD in Vercel, then redeploy.'
    });
  }

  let body = req.body;
  if (typeof body === 'string') {
    try { body = JSON.parse(body); } catch { body = {}; }
  }
  body = body || {};
  const { password, deviceId } = body;

  if (typeof deviceId !== 'string' || !/^[a-z0-9]{16,40}$/.test(deviceId)) {
    return res.status(400).json({ error: 'Invalid request.' });
  }

  if (typeof password !== 'string' || !sameText(password, chatPassword)) {
    await new Promise((r) => setTimeout(r, 700)); // slow down guessing
    return res.status(401).json({ error: 'Wrong password.' });
  }

  const sep = apiKey.indexOf(':');
  const keyName = apiKey.slice(0, sep);
  const keySecret = apiKey.slice(sep + 1);

  // Only two people at a time: refuse a third person who is not already in the room.
  try {
    let r = null;
    let lastErr = null;
    for (const host of ['rest.ably.io', 'rest.ably.net']) {
      try {
        r = await fetch(
          `https://${host}/channels/${encodeURIComponent(CHANNEL)}/presence?limit=100`,
          {
            headers: {
              Authorization: 'Basic ' + Buffer.from(apiKey).toString('base64'),
              'X-Ably-ClientId': Buffer.from('chat-server').toString('base64'),
              'Ably-Agent': 'ably-pubsub-js/3.0.0 ably-pubsub-server'
            }
          }
        );
        break;
      } catch (err) {
        lastErr = err;
      }
    }
    if (!r) {
      const why = lastErr && lastErr.cause ? (lastErr.cause.code || lastErr.cause.message) : (lastErr && lastErr.message);
      throw new Error('network error: ' + why);
    }
    if (!r.ok) {
      const t = await r.text();
      throw new Error('Ably replied ' + r.status + ': ' + t.slice(0, 300));
    }
    const members = await r.json();
    const others = new Set(
      members.map((m) => m.clientId).filter((id) => id && id !== deviceId)
    );
    if (others.size >= 2) {
      return res.status(403).json({ error: 'This chat already has two people in it.' });
    }
  } catch (e) {
    return res.status(503).json({ error: 'Could not reach the messaging service. Check ABLY_API_KEY. Details: ' + e.message });
  }

  // Signed Ably token request (no SDK needed on the server).
  const capability = JSON.stringify({
    [CHANNEL]: ['publish', 'subscribe', 'presence', 'history'],
    'call:room': ['publish', 'subscribe'] // call setup messages only; nothing is stored
  });
  const timestamp = Date.now();
  const nonce = crypto.randomBytes(16).toString('hex');
  const signText = [keyName, TOKEN_TTL_MS, capability, deviceId, timestamp, nonce].join('\n') + '\n';
  const mac = crypto.createHmac('sha256', keySecret).update(signText).digest('base64');

  return res.status(200).json({
    keyName,
    ttl: TOKEN_TTL_MS,
    capability,
    clientId: deviceId,
    timestamp,
    nonce,
    mac
  });
};
