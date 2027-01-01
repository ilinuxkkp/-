const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const { CATEGORIES, QUESTIONS, ARCHIE_QUIPS } = require('./data/questions');
const { sendOrderEmail } = require('./data/mailer');
const { synthesizeSpeech } = require('./data/tts');

const app = express();
app.set('trust proxy', 1);
const server = http.createServer(app);
const io = new Server(server, { pingTimeout: 25000, pingInterval: 10000 });
const PORT = process.env.PORT || 3000;

const STORE_FILE = path.join(__dirname, 'data', 'store.json');
const CUSTOM_Q_FILE = path.join(__dirname, 'data', 'custom-questions.json');
const AUDIO_DIR = path.join(__dirname, 'public', 'audio');

const QUESTION_MS = 300000;
const ANSWER_MS = 300000;
const NUDGE_EVERY_MS = 9000;

app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

function loadJson(file, fallback) {
  try { if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) {}
  return fallback;
}

const store = loadJson(STORE_FILE, {
  settings: {
    paymentMode: process.env.YOOKASSA_SHOP_ID ? 'yookassa' : 'demo',
    allowFreeRooms: true, price: 490, sendReceipt: false,
    yookassaShopId: '', yookassaSecretKey: ''
  },
  orders: {}
});

let customQuestions = loadJson(CUSTOM_Q_FILE, []);
const availableAudio = new Set();
try { if (fs.existsSync(AUDIO_DIR)) for (const f of fs.readdirSync(AUDIO_DIR)) if (f.endsWith('.mp3')) availableAudio.add(f); } catch (_) {}
const quipKeyByText = new Map();

function saveStore() { try { fs.writeFileSync(STORE_FILE, JSON.stringify(store, null, 2), 'utf8'); } catch (_) {} }
function getAllQuestions() { return [...QUESTIONS, ...customQuestions]; }
function getAdminPassword() { return process.env.ADMIN_PASSWORD || 'iskra2026'; }
function getYookassaCreds() {
  return {
    shopId: (process.env.YOOKASSA_SHOP_ID || store.settings.yookassaShopId || '').trim(),
    secretKey: (process.env.YOOKASSA_SECRET_KEY || store.settings.yookassaSecretKey || '').trim()
  };
}
function getTtsCfg() {
  return {
    provider: (process.env.TTS_PROVIDER || store.settings.ttsProvider || 'browser').trim(),
    apiKey: (process.env.TTS_API_KEY || store.settings.ttsApiKey || '').trim(),
    voice: (process.env.TTS_VOICE || store.settings.ttsVoice || '').trim(),
    folderId: (process.env.TTS_FOLDER_ID || store.settings.ttsFolderId || '').trim()
  };
}

const rooms = new Map();

function generateRoomCode() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  for (let i = 0; i < 4; i++) code += alphabet[Math.floor(Math.random() * alphabet.length)];
  return rooms.has(code) ? generateRoomCode() : code;
}

function normalizeText(str) {
  return String(str || '').toLowerCase().replace(/ё/g, 'е').replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim();
}

function levenshtein(a, b) {
  const m = a.length, n = b.length;
  const dp = Array.from({ length: m + 1 }, () => Array(n + 1).fill(0));
  for (let i = 0; i <= m; i++) dp[i][0] = i;
  for (let j = 0; j <= n; j++) dp[0][j] = j;
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
    }
  }
  return dp[m][n];
}

function isAnswerCorrect(userAnswer, question) {
  const cleanUser = normalizeText(userAnswer);
  if (!cleanUser) return false;
  const userWords = cleanUser.split(' ');
  for (const rawVariant of question.accepted) {
    const cleanVariant = normalizeText(rawVariant);
    if (!cleanVariant) continue;
    if (cleanUser === cleanVariant) return true;
    if (cleanVariant.length >= 4 && cleanUser.includes(cleanVariant)) return true;
    const maxDist = cleanVariant.length <= 4 ? 0 : cleanVariant.length <= 7 ? 1 : 2;
    if (levenshtein(cleanUser, cleanVariant) <= maxDist) return true;
    for (const w of userWords) if (w.length >= 3 && levenshtein(w, cleanVariant) <= maxDist) return true;
  }
  return false;
}

function pickQuip(tone, type, name = '', avoidText = '') {
  const pool = (ARCHIE_QUIPS[tone] || ARCHIE_QUIPS.friendly)[type] || [];
  if (!pool.length) return '';
  let items = pool.map((t, idx) => ({ text: t.replace(/\{name\}/g, name), key: t.includes('{name}') ? null : `quip_${tone}_${type}_${idx}` }));
  if (items.length > 1 && avoidText) {
    const filtered = items.filter((c) => c.text !== avoidText);
    if (filtered.length) items = filtered;
  }
  const picked = items[Math.floor(Math.random() * items.length)];
  if (picked.key) quipKeyByText.set(picked.text, picked.key);
  if (quipKeyByText.size > 400) quipKeyByText.delete(quipKeyByText.keys().next().value);
  return picked.text;
}

function addFeed(room, text) {
  room.feed.unshift({ text, time: new Date().toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit', second: '2-digit' }) });
  if (room.feed.length > 6) room.feed.length = 6;
}

function findPlayerBySocket(room, socketId) {
  for (const p of room.players.values()) if (p.socketId === socketId) return p;
  return null;
}

function createRoom(code, options = {}) {
  const room = {
    code, orderId: options.orderId || null, tone: options.tone || 'adult18',
    category: options.category || 'holiday', roundsCount: Number(options.roundsCount) || 6,
    phase: 'LOBBY', players: new Map(), tvSocketIds: new Set(), deck: [],
    currentRound: 0, currentQuestion: null, answeringPlayerId: null, lastAnswerInfo: null,
    quip: 'С Наступающим! Подключайте телефоны по коду и готовьте бокалы!',
    quipMood: 'hype', quipId: 1, quipAudioKey: null, partyHeat: 15, feed: [],
    timer: null, quipInterval: null, quipTimers: [], autoNextTimer: null, graceTimer: null,
    deadline: null, durationMs: 0, updatedAt: Date.now()
  };
  addFeed(room, `Комната ${code} открыта`);
  rooms.set(code, room);
  return room;
}

for (const ord of Object.values(store.orders)) {
  if (ord.status === 'paid' && ord.roomCode && !rooms.has(ord.roomCode)) createRoom(ord.roomCode, { orderId: ord.id });
}

function triggerOrderEmail(order) {
  if (!order || order.emailSent || !order.email || order.email.endsWith('.local')) return Promise.resolve({ ok: false });
  const siteUrl = process.env.PUBLIC_URL || store.settings.publicUrl || 'https://iskra-show-2026.onrender.com';
  const p = sendOrderEmail(order, siteUrl).then((res) => {
    if (res.ok) { order.emailSent = true; order.emailError = null; } else { order.emailError = res.error; }
    saveStore(); return res;
  }).catch((e) => ({ ok: false, error: e.message }));
  Object.defineProperty(order, '_mailTask', { value: p, enumerable: false, configurable: true });
  return p;
}

function activateOrder(order) {
  const wasPaid = order.status === 'paid';
  if (!order.roomCode) { const code = generateRoomCode(); createRoom(code, { orderId: order.id }); order.roomCode = code; }
  else if (!rooms.has(order.roomCode)) createRoom(order.roomCode, { orderId: order.id });
  order.status = 'paid'; order.paidAt = order.paidAt || Date.now();
  if (!wasPaid) triggerOrderEmail(order);
  saveStore(); return order;
}

function clearRoomTimers(room) {
  if (room.timer) { clearTimeout(room.timer); room.timer = null; }
  if (room.autoNextTimer) { clearTimeout(room.autoNextTimer); room.autoNextTimer = null; }
  if (room.graceTimer) { clearTimeout(room.graceTimer); room.graceTimer = null; }
  if (room.quipInterval) { clearInterval(room.quipInterval); room.quipInterval = null; }
  for (const t of room.quipTimers) clearTimeout(t);
  room.quipTimers = []; room.deadline = null; room.durationMs = 0;
}

function setQuip(room, text, mood = 'hype', explicitKey = null) {
  if (!text) return;
  let foundKey = explicitKey || quipKeyByText.get(text) || null;
  if (!foundKey && typeof text === 'string') {
    for (const [kText, kKey] of quipKeyByText.entries()) if (text.startsWith(kText)) { foundKey = kKey; break; }
  }
  room.quipAudioKey = foundKey;
  room.quip = text; room.quipMood = mood; room.quipId += 1;
}

function serializeRoom(room) {
  const players = Array.from(room.players.values())
    .map((p) => ({ id: p.id, name: p.name, avatar: p.avatar, score: p.score, lockedOut: p.lockedOut, ready: p.ready, connected: p.connected !== false }))
    .sort((a, b) => b.score - a.score);
  return {
    code: room.code, tone: room.tone, category: room.category, roundsCount: room.roundsCount,
    phase: room.phase, players, readyCount: players.filter((p) => p.ready).length,
    currentRound: room.currentRound, totalRounds: room.deck.length || room.roundsCount,
    question: room.currentQuestion ? {
      id: room.currentQuestion.id, category: room.currentQuestion.category, question: room.currentQuestion.question,
      displayAnswer: room.phase === 'REVEAL' || room.phase === 'FINALE' ? room.currentQuestion.displayAnswer : null,
      fact: room.phase === 'REVEAL' || room.phase === 'FINALE' ? room.currentQuestion.fact : null
    } : null,
    answeringPlayerId: room.answeringPlayerId, lastAnswerInfo: room.lastAnswerInfo,
    quip: room.quip, quipMood: room.quipMood, quipId: room.quipId,
    quipAudioUrl: (room.quipAudioKey && availableAudio.has(room.quipAudioKey + '.mp3')) ? ('/audio/' + room.quipAudioKey + '.mp3') : null,
    partyHeat: room.partyHeat, feed: room.feed, deadline: room.deadline, durationMs: room.durationMs
  };
}

function broadcastRoom(room) { room.updatedAt = Date.now(); io.to(`room:${room.code}`).emit('room:state', serializeRoom(room)); }
function buildDeck(category, count) {
  const allQ = getAllQuestions();
  const pool = category === 'all' ? [...allQ] : allQ.filter((q) => q.category === category);
  return pool.sort(() => Math.random() - 0.5).slice(0, Math.min(count, pool.length));
}
function startContinuousTalking(room, targetPhase, totalMs, playerName = '') {
  const moods = ['impatient', 'angry', 'sarcastic', 'hype'];
  let tick = 0;
  room.quipInterval = setInterval(() => {
    if (room.phase !== targetPhase) return;
    if (room.deadline && room.deadline - Date.now() <= 16000) return;
    tick += 1;
    const type = targetPhase === 'QUESTION' ? 'nudge' : 'rush';
    setQuip(room, pickQuip(room.tone, type, playerName, room.quip), moods[tick % moods.length]);
    broadcastRoom(room);
  }, NUDGE_EVERY_MS);
  if (totalMs > 20000) {
    room.quipTimers.push(setTimeout(() => {
      if (room.phase === targetPhase) { setQuip(room, pickQuip(room.tone, 'urgent', playerName, room.quip), 'angry'); broadcastRoom(room); }
    }, totalMs - 15000));
  }
}

function startNextQuestion(room) {
  clearRoomTimers(room);
  if (room.currentRound >= room.deck.length) {
    room.phase = 'FINALE'; room.currentQuestion = null; room.answeringPlayerId = null; room.partyHeat = 100;
    const msg = room.tone === 'adult18' ? 'Ну вот и всё, отыгрались! Погнали наливать победителю, пока шампанское не выдохлось!' : 'Новогоднее шоу завершено! Встречаем чемпиона этого вечера!';
    setQuip(room, msg, 'happy'); addFeed(room, '🏆 Финал шоу!'); broadcastRoom(room); return;
  }
  room.currentQuestion = room.deck[room.currentRound];
  room.currentRound += 1; room.phase = 'QUESTION'; room.answeringPlayerId = null; room.lastAnswerInfo = null;
  for (const p of room.players.values()) { p.lockedOut = false; p.ready = false; }
  room.partyHeat = Math.min(100, room.partyHeat + 8);
  setQuip(room, room.currentQuestion.question, 'hype', 'q_' + room.currentQuestion.id);
  room.durationMs = QUESTION_MS; room.deadline = Date.now() + QUESTION_MS;
  startContinuousTalking(room, 'QUESTION', QUESTION_MS);
  room.timer = setTimeout(() => {
    if (room.phase === 'QUESTION') {
      clearRoomTimers(room); room.phase = 'REVEAL';
      for (const p of room.players.values()) p.ready = false;
      setQuip(room, pickQuip(room.tone, 'timeout'), 'angry');
      room.lastAnswerInfo = { correct: false, timedOut: true, text: 'Никто не успел нажать кнопку' };
      addFeed(room, '⏱ Никто не рискнул ответить'); broadcastRoom(room);
    }
  }, QUESTION_MS);
  broadcastRoom(room);
}

function handleAnswerResult(room, player, rawAnswer, forcedResult = null) {
  clearRoomTimers(room);
  const correct = forcedResult !== null ? forcedResult : isAnswerCorrect(rawAnswer, room.currentQuestion);
  if (correct) {
    player.score += 100; room.phase = 'REVEAL'; room.answeringPlayerId = null;
    for (const p of room.players.values()) p.ready = false;
    room.partyHeat = Math.min(100, room.partyHeat + 10);
    setQuip(room, pickQuip(room.tone, 'correct', player.name), 'happy');
    room.lastAnswerInfo = { playerId: player.id, playerName: player.name, text: rawAnswer, correct: true };
    addFeed(room, `✅ ${player.name} +100 баллов`); broadcastRoom(room); return;
  }
  player.score = Math.max(0, player.score - 20); player.lockedOut = true; room.answeringPlayerId = null;
  room.lastAnswerInfo = { playerId: player.id, playerName: player.name, text: rawAnswer || 'Нет ответа', correct: false };
  addFeed(room, `❌ ${player.name} мимо (−20)`);
  const canStillBuzz = Array.from(room.players.values()).some((p) => !p.lockedOut && p.connected !== false);
  if (canStillBuzz) {
    room.phase = 'QUESTION';
    setQuip(room, pickQuip(room.tone, 'wrong', player.name) + ' Кнопка снова открыта — перехватывайте!', 'angry');
    room.durationMs = QUESTION_MS; room.deadline = Date.now() + QUESTION_MS;
    startContinuousTalking(room, 'QUESTION', QUESTION_MS);
    room.timer = setTimeout(() => {
      if (room.phase === 'QUESTION') { clearRoomTimers(room); room.phase = 'REVEAL'; for (const p of room.players.values()) p.ready = false; setQuip(room, pickQuip(room.tone, 'timeout'), 'angry'); broadcastRoom(room); }
    }, QUESTION_MS);
  } else {
    room.phase = 'REVEAL'; for (const p of room.players.values()) p.ready = false;
    setQuip(room, pickQuip(room.tone, 'wrong', player.name) + ' Попытки сгорели — смотрим верный ответ!', 'angry');
  }
  broadcastRoom(room);
}

async function fetchYookassaPayment(paymentId) {
  const { shopId, secretKey } = getYookassaCreds();
  if (!shopId || !secretKey) return null;
  const auth = Buffer.from(`${shopId}:${secretKey}`).toString('base64');
  const res = await fetch(`https://api.yookassa.ru/v3/payments/${paymentId}`, { headers: { Authorization: `Basic ${auth}` } });
  return res.ok ? res.json() : null;
}

function requireAdmin(req, res, next) {
  const pass = req.headers['x-admin-password'] || req.query.password || '';
  if (pass !== getAdminPassword()) return res.status(401).json({ error: 'Неверный пароль администратора' });
  next();
}

app.get('/api/meta', (req, res) => res.json({
  categories: CATEGORIES, questions: getAllQuestions(), paymentMode: store.settings.paymentMode,
  price: store.settings.price, allowFreeRooms: store.settings.allowFreeRooms,
  ttsActive: !!(getTtsCfg().provider !== 'browser' && getTtsCfg().apiKey)
}));

app.post('/api/orders', (req, res) => {
  store.settings.publicUrl = `${req.protocol}://${req.get('host')}`;
  const cleanEmail = String(req.body?.email || '').trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) return res.status(400).json({ error: 'Укажите корректную почту' });
  const orderId = 'ISK-' + crypto.randomBytes(3).toString('hex').toUpperCase();
  const order = { id: orderId, email: cleanEmail, plan: req.body?.plan || 'Доступ к игре ИСКРА', price: Number(store.settings.price) || 490, status: 'pending', paymentMode: store.settings.paymentMode, yookassaPaymentId: null, roomCode: null, createdAt: Date.now() };
  store.orders[orderId] = order; saveStore(); res.status(201).json(order);
});

app.get('/api/orders/:id', async (req, res) => {
  const order = store.orders[req.params.id];
  if (!order) return res.status(404).json({ error: 'Заказ не найден' });
  if (order.status !== 'paid' && order.yookassaPaymentId) {
    try { const p = await fetchYookassaPayment(order.yookassaPaymentId); if (p && p.status === 'succeeded') activateOrder(order); } catch (_) {}
  }
  res.json({ ...order, currentSiteMode: store.settings.paymentMode });
});

app.post('/api/orders/:id/pay', async (req, res) => {
  const order = store.orders[req.params.id];
  if (!order) return res.status(404).json({ error: 'Заказ не найден' });
  if (order.status === 'paid') return res.json(order);
  if (store.settings.paymentMode === 'manual') { order.status = 'awaiting_admin'; saveStore(); return res.json(order); }
  if (store.settings.paymentMode === 'yookassa') {
    const { shopId, secretKey } = getYookassaCreds();
    if (!shopId || !secretKey) return res.status(400).json({ error: 'Ключи ЮKassa ещё не заданы в /admin' });
    const baseUrl = `${req.protocol}://${req.get('host')}`, val = Number(order.price || 490).toFixed(2);
    const body = { amount: { value: val, currency: 'RUB' }, capture: true, confirmation: { type: 'redirect', return_url: `${baseUrl}/order/${order.id}` }, description: `Доступ к ИСКРА (${order.id})`, metadata: { orderId: order.id } };
    if (store.settings.sendReceipt) body.receipt = { customer: { email: order.email }, items: [{ description: 'Доступ к онлайн-викторине ИСКРА', quantity: '1.00', amount: { value: val, currency: 'RUB' }, vat_code: 1, payment_mode: 'full_payment', payment_subject: 'service' }] };
    try {
      const auth = Buffer.from(`${shopId}:${secretKey}`).toString('base64');
      const yRes = await fetch('https://api.yookassa.ru/v3/payments', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Basic ${auth}`, 'Idempotence-Key': `${order.id}-${Date.now()}` }, body: JSON.stringify(body) });
      const yData = await yRes.json();
      if (!yRes.ok || !yData.confirmation?.confirmation_url) return res.status(400).json({ error: yData.description || 'Ошибка ЮKassa' });
      order.yookassaPaymentId = yData.id; saveStore();
      return res.json({ ...order, confirmationUrl: yData.confirmation.confirmation_url });
    } catch (_) { return res.status(500).json({ error: 'Не удалось связаться с ЮKassa' }); }
  }
  activateOrder(order); res.json(order);
});

app.post('/api/yookassa/webhook', async (req, res) => {
  try {
    const obj = req.body && req.body.object;
    if (obj && obj.id) {
      const payment = await fetchYookassaPayment(obj.id);
      if (payment && payment.status === 'succeeded') {
        const oid = payment.metadata && payment.metadata.orderId;
        const order = (oid && store.orders[oid]) || Object.values(store.orders).find((o) => o.yookassaPaymentId === payment.id);
        if (order) activateOrder(order);
      }
    }
  } catch (_) {}
  res.sendStatus(200);
});

app.post('/api/rooms', (req, res) => {
  if (!store.settings.allowFreeRooms) return res.status(403).json({ error: 'Создание бесплатных комнат выключено администратором.' });
  const code = generateRoomCode(); createRoom(code, req.body || {}); res.status(201).json({ code });
});
app.get('/api/rooms/:code', (req, res) => {
  const room = rooms.get(String(req.params.code || '').toUpperCase().trim());
  if (!room) return res.status(404).json({ error: 'Комната не найдена' });
  res.json(serializeRoom(room));
});

app.get('/api/admin/overview', requireAdmin, (req, res) => {
  const activeRooms = Array.from(rooms.values()).map((r) => ({ code: r.code, phase: r.phase, playersCount: r.players.size, currentRound: r.currentRound, totalRounds: r.deck.length || r.roundsCount, orderId: r.orderId }));
  const { shopId, secretKey } = getYookassaCreds(), tts = getTtsCfg();
  res.json({
    settings: { paymentMode: store.settings.paymentMode, allowFreeRooms: store.settings.allowFreeRooms, price: store.settings.price, sendReceipt: !!store.settings.sendReceipt, yookassaShopId: shopId ? `${shopId.slice(0, 4)}***` : '', hasKeys: !!(shopId && secretKey), ttsProvider: tts.provider, ttsVoice: tts.voice, ttsHasKey: !!tts.apiKey },
    orders: Object.values(store.orders).sort((a, b) => b.createdAt - a.createdAt), rooms: activeRooms, customQuestionsCount: customQuestions.length
  });
});

app.post('/api/admin/settings', requireAdmin, (req, res) => {
  const { paymentMode, allowFreeRooms, price, sendReceipt, yookassaShopId, yookassaSecretKey, ttsProvider, ttsVoice, ttsApiKey, ttsFolderId } = req.body || {};
  if (['demo', 'manual', 'yookassa'].includes(paymentMode)) store.settings.paymentMode = paymentMode;
  if (typeof allowFreeRooms === 'boolean') store.settings.allowFreeRooms = allowFreeRooms;
  if (typeof sendReceipt === 'boolean') store.settings.sendReceipt = sendReceipt;
  if (price && Number(price) >= 1) store.settings.price = Number(price);
  if (typeof yookassaShopId === 'string' && yookassaShopId.trim() && !yookassaShopId.includes('***')) store.settings.yookassaShopId = yookassaShopId.trim();
  if (typeof yookassaSecretKey === 'string' && yookassaSecretKey.trim()) store.settings.yookassaSecretKey = yookassaSecretKey.trim();
  if (['browser', 'elevenlabs', 'yandex', 'openai'].includes(ttsProvider)) store.settings.ttsProvider = ttsProvider;
  if (typeof ttsVoice === 'string') store.settings.ttsVoice = ttsVoice.trim();
  if (typeof ttsApiKey === 'string' && ttsApiKey.trim()) store.settings.ttsApiKey = ttsApiKey.trim();
  if (typeof ttsFolderId === 'string') store.settings.ttsFolderId = ttsFolderId.trim();
  saveStore(); res.json({ ok: true });
});

app.post('/api/admin/orders/:id/resend-email', requireAdmin, async (req, res) => {
  const order = store.orders[req.params.id];
  if (!order || order.status !== 'paid') return res.status(400).json({ error: 'Сначала включите заказ' });
  order.emailSent = false; const r = await triggerOrderEmail(order);
  if (!r.ok) return res.status(400).json({ error: r.error || 'Не удалось отправить письмо' });
  res.json({ ok: true });
});
app.post('/api/admin/orders/:id/activate', requireAdmin, async (req, res) => {
  const order = store.orders[req.params.id]; if (!order) return res.status(404).json({ error: 'Заказ не найден' });
  activateOrder(order); if (order._mailTask) await order._mailTask; res.json(order);
});
app.post('/api/admin/orders/:id/revoke', requireAdmin, (req, res) => {
  const order = store.orders[req.params.id]; if (!order) return res.status(404).json({ error: 'Заказ не найден' });
  order.status = 'revoked';
  if (order.roomCode && rooms.has(order.roomCode)) { const r = rooms.get(order.roomCode); clearRoomTimers(r); io.to(`room:${r.code}`).emit('room:error', { message: 'Доступ остановлен администратором.' }); rooms.delete(order.roomCode); }
  saveStore(); res.json(order);
});
app.post('/api/admin/quick-room', requireAdmin, async (req, res) => {
  const email = String(req.body?.email || 'gift@iskra.local').trim(), orderId = 'ADM-' + crypto.randomBytes(3).toString('hex').toUpperCase();
  const order = { id: orderId, email, plan: 'Выдано администратором', price: 0, status: 'pending', paymentMode: 'admin', roomCode: null, createdAt: Date.now() };
  store.orders[orderId] = order; activateOrder(order); if (order._mailTask) await order._mailTask; res.json(order);
});
app.delete('/api/admin/rooms/:code', requireAdmin, (req, res) => {
  const code = String(req.params.code || '').toUpperCase().trim(), r = rooms.get(code);
  if (r) { clearRoomTimers(r); io.to(`room:${code}`).emit('room:error', { message: 'Комната закрыта администратором.' }); rooms.delete(code); }
  res.json({ ok: true });
});
app.post('/api/admin/questions', requireAdmin, (req, res) => {
  const { category, question, displayAnswer, accepted, fact } = req.body || {};
  if (!question || !displayAnswer) return res.status(400).json({ error: 'Заполните вопрос и ответ' });
  const accList = String(accepted || displayAnswer).split(',').map((s) => s.trim()).filter(Boolean);
  customQuestions.push({ id: 'cust-' + Date.now(), category: category || 'holiday', question: String(question).trim(), displayAnswer: String(displayAnswer).trim(), accepted: accList.length ? accList : [String(displayAnswer).trim()], fact: String(fact || 'Вопрос от ведущего!').trim() });
  fs.writeFileSync(CUSTOM_Q_FILE, JSON.stringify(customQuestions, null, 2), 'utf8');
  res.json({ ok: true, totalCustom: customQuestions.length });
});

app.get('/api/tts', async (req, res) => {
  const cfg = getTtsCfg();
  if (cfg.provider === 'browser' || !cfg.apiKey) return res.sendStatus(404);
  try {
    const buf = await synthesizeSpeech({ ...cfg, text: req.query.text || '' });
    if (!buf) return res.sendStatus(404);
    res.set('Content-Type', 'audio/mpeg'); res.set('Cache-Control', 'public, max-age=86400'); res.send(buf);
  } catch (e) { console.log('[TTS]', e.message); res.status(502).json({ error: e.message }); }
});

app.get('/admin', (req, res) => res.sendFile(path.join(__dirname, 'public', 'admin.html')));
app.get('/checkout/:id', (req, res) => res.sendFile(path.join(__dirname, 'public', 'checkout.html')));
app.get('/order/:id', (req, res) => res.sendFile(path.join(__dirname, 'public', 'checkout.html')));
app.get('/tv', (req, res) => res.sendFile(path.join(__dirname, 'public', 'tv.html')));
app.get('/game/:code', (req, res) => res.sendFile(path.join(__dirname, 'public', 'tv.html')));
app.get('/play', (req, res) => res.sendFile(path.join(__dirname, 'public', 'play.html')));
app.get('/play/:code', (req, res) => res.sendFile(path.join(__dirname, 'public', 'play.html')));
app.get('/how-to-play', (req, res) => res.sendFile(path.join(__dirname, 'public', 'how-to-play.html')));
app.get('/host-guide', (req, res) => res.sendFile(path.join(__dirname, 'public', 'host-guide.html')));
app.get('/terms', (req, res) => res.sendFile(path.join(__dirname, 'public', 'terms.html')));
app.get('/privacy', (req, res) => res.sendFile(path.join(__dirname, 'public', 'privacy.html')));

io.on('connection', (socket) => {
  socket.on('tv:join', ({ code }) => {
    const cleanCode = String(code || '').toUpperCase().trim();
    let room = rooms.get(cleanCode);
    if (!room) {
      if (!store.settings.allowFreeRooms) { socket.emit('room:error', { message: 'Комната не активирована. Оформите доступ или введите код заказа.' }); return; }
      room = createRoom(cleanCode);
    }
    socket.join(`room:${cleanCode}`); socket.data = { role: 'tv', roomCode: cleanCode };
    room.tvSocketIds.add(socket.id); socket.emit('room:state', serializeRoom(room));
  });

  socket.on('player:join', ({ code, name, avatar, playerId }) => {
    const cleanCode = String(code || '').toUpperCase().trim();
    const room = rooms.get(cleanCode);
    if (!room) { socket.emit('player:error', { message: 'Комната с таким кодом не найдена. Проверьте экран ТВ.' }); return; }
    const cleanName = String(name || '').trim().slice(0, 18) || 'Игрок';
    const cleanAvatar = String(avatar || '🎄').slice(0, 4);
    const pid = String(playerId || '').trim().slice(0, 40) || ('p_' + crypto.randomBytes(6).toString('hex'));

    socket.join(`room:${cleanCode}`);
    socket.data = { role: 'player', roomCode: cleanCode, playerId: pid };

    const existing = room.players.get(pid);
    if (existing) {
      existing.socketId = socket.id;
      existing.connected = true;
      if (cleanName) existing.name = cleanName;
      if (cleanAvatar) existing.avatar = cleanAvatar;
      if (room.graceTimer && room.answeringPlayerId === pid) { clearTimeout(room.graceTimer); room.graceTimer = null; }
      socket.emit('player:joined', { playerId: pid, code: cleanCode, restored: true });
    } else {
      room.players.set(pid, { id: pid, socketId: socket.id, name: cleanName, avatar: cleanAvatar, score: 0, lockedOut: false, ready: false, connected: true });
      addFeed(room, `👋 ${cleanAvatar} ${cleanName} за столом`);
      setQuip(room, `О, ${cleanName} залетел в игру! Кто ещё подключается?`, 'happy');
      socket.emit('player:joined', { playerId: pid, code: cleanCode, restored: false });
    }
    broadcastRoom(room);
  });

  socket.on('player:sync', ({ code }) => {
    const room = rooms.get(String(code || '').toUpperCase().trim());
    if (room) socket.emit('room:state', serializeRoom(room));
  });

  socket.on('player:leave', ({ code }) => {
    const room = rooms.get(String(code || '').toUpperCase().trim());
    if (!room) return;
    const p = findPlayerBySocket(room, socket.id);
    if (!p) return;
    room.players.delete(p.id);
    addFeed(room, `🚪 ${p.name} вышел`);
    if (room.answeringPlayerId === p.id && room.phase === 'ANSWERING') {
      clearRoomTimers(room); room.answeringPlayerId = null; room.phase = 'QUESTION';
      room.durationMs = QUESTION_MS; room.deadline = Date.now() + QUESTION_MS;
      startContinuousTalking(room, 'QUESTION', QUESTION_MS);
      setQuip(room, 'Отвечавший игрок вышел! Кнопка снова свободна!', 'angry');
    } else if (room.phase === 'REVEAL' && room.players.size > 0 && Array.from(room.players.values()).every((pl) => pl.ready)) {
      if (!room.autoNextTimer) room.autoNextTimer = setTimeout(() => { if (room.phase === 'REVEAL') startNextQuestion(room); }, 700);
    }
    broadcastRoom(room);
  });

  socket.on('host:settings', ({ code, tone, category, roundsCount }) => {
    const room = rooms.get(String(code || '').toUpperCase().trim());
    if (!room || room.phase !== 'LOBBY') return;
    if (tone === 'friendly' || tone === 'spicy' || tone === 'adult18') room.tone = tone;
    if (category) room.category = category;
    if (roundsCount) room.roundsCount = Math.max(3, Math.min(12, Number(roundsCount)));
    broadcastRoom(room);
  });

  socket.on('host:start', ({ code }) => {
    const room = rooms.get(String(code || '').toUpperCase().trim());
    if (!room) return;
    for (const p of room.players.values()) { p.score = 0; p.lockedOut = false; p.ready = false; }
    room.partyHeat = 25; room.deck = buildDeck(room.category, room.roundsCount); room.currentRound = 0;
    addFeed(room, '🚀 Шоу началось!'); startNextQuestion(room);
  });

  socket.on('host:next', ({ code }) => { const room = rooms.get(String(code || '').toUpperCase().trim()); if (room) startNextQuestion(room); });

  socket.on('host:restart', ({ code }) => {
    const room = rooms.get(String(code || '').toUpperCase().trim());
    if (!room) return;
    clearRoomTimers(room); room.phase = 'LOBBY'; room.currentRound = 0; room.currentQuestion = null;
    room.answeringPlayerId = null; room.lastAnswerInfo = null; room.partyHeat = 15;
    for (const p of room.players.values()) { p.score = 0; p.lockedOut = false; p.ready = false; }
    setQuip(room, 'Собрались заново! Наливайте и запускайте следующий заход!', 'hype');
    addFeed(room, '↺ Возврат в лобби'); broadcastRoom(room);
  });

  socket.on('host:override', ({ code, accept }) => {
    const room = rooms.get(String(code || '').toUpperCase().trim());
    if (!room || !room.lastAnswerInfo || !room.lastAnswerInfo.playerId) return;
    const player = room.players.get(room.lastAnswerInfo.playerId);
    if (player && accept && !room.lastAnswerInfo.correct) {
      player.score += 120; room.lastAnswerInfo.correct = true; room.phase = 'REVEAL';
      setQuip(room, `Хозяин вечера сжалился и засчитал ответ для ${player.name}!`, 'happy');
      addFeed(room, `⚖️ Засчитано для ${player.name}`);
      clearRoomTimers(room); broadcastRoom(room);
    }
  });

  socket.on('player:buzz', ({ code }) => {
    const room = rooms.get(String(code || '').toUpperCase().trim());
    if (!room || room.phase !== 'QUESTION') return;
    const player = findPlayerBySocket(room, socket.id);
    if (!player || player.lockedOut) return;
    clearRoomTimers(room); room.phase = 'ANSWERING'; room.answeringPlayerId = player.id;
    setQuip(room, pickQuip(room.tone, 'buzz', player.name), 'hype');
    addFeed(room, `🔴 ${player.name} нажал кнопку!`);
    room.durationMs = ANSWER_MS; room.deadline = Date.now() + ANSWER_MS;
    startContinuousTalking(room, 'ANSWERING', ANSWER_MS, player.name);
    room.timer = setTimeout(() => { if (room.phase === 'ANSWERING' && room.answeringPlayerId === player.id) handleAnswerResult(room, player, '', false); }, ANSWER_MS);
    broadcastRoom(room);
  });

  socket.on('player:answer', ({ code, text }) => {
    const room = rooms.get(String(code || '').toUpperCase().trim());
    if (!room || room.phase !== 'ANSWERING') return;
    const player = findPlayerBySocket(room, socket.id);
    if (player && room.answeringPlayerId === player.id) handleAnswerResult(room, player, String(text || '').trim());
  });

  socket.on('player:ready', ({ code }) => {
    const room = rooms.get(String(code || '').toUpperCase().trim());
    if (!room || room.phase !== 'REVEAL') return;
    const player = findPlayerBySocket(room, socket.id);
    if (!player || player.ready) return;
    player.ready = true; addFeed(room, `👍 ${player.name} готов`);
    const connectedPlayers = Array.from(room.players.values()).filter((p) => p.connected !== false);
    if (connectedPlayers.length > 0 && connectedPlayers.every((p) => p.ready)) {
      setQuip(room, 'Все готовы! Погнали дальше!', 'hype'); broadcastRoom(room);
      if (!room.autoNextTimer) room.autoNextTimer = setTimeout(() => { if (room.phase === 'REVEAL') startNextQuestion(room); }, 700);
    } else broadcastRoom(room);
  });

  socket.on('disconnect', () => {
    const { role, roomCode } = socket.data || {};
    if (!roomCode) return;
    const room = rooms.get(roomCode);
    if (!room) return;
    if (role === 'tv') room.tvSocketIds.delete(socket.id);
    else if (role === 'player') {
      const p = findPlayerBySocket(room, socket.id);
      if (!p) return;
      p.connected = false;
      if (room.answeringPlayerId === p.id && room.phase === 'ANSWERING') {
        if (room.graceTimer) clearTimeout(room.graceTimer);
        room.graceTimer = setTimeout(() => {
          if (!p.connected && room.phase === 'ANSWERING' && room.answeringPlayerId === p.id) {
            clearRoomTimers(room); room.answeringPlayerId = null; room.phase = 'QUESTION';
            room.durationMs = QUESTION_MS; room.deadline = Date.now() + QUESTION_MS;
            startContinuousTalking(room, 'QUESTION', QUESTION_MS);
            setQuip(room, `${p.name} потерял связь! Кнопка снова свободна!`, 'angry');
            broadcastRoom(room);
          }
        }, 15000);
      }
      broadcastRoom(room);
    }
  });
});

setInterval(() => {
  const now = Date.now();
  for (const room of rooms.values()) {
    if (room.phase === 'LOBBY' && room.tvSocketIds.size > 0 && now - room.updatedAt > 12000) {
      setQuip(room, pickQuip(room.tone, 'lobby', '', room.quip), 'impatient'); broadcastRoom(room);
    }
  }
}, 13000);

setInterval(() => {
  const cutoff = Date.now() - 1000 * 60 * 60 * 12;
  for (const [code, room] of rooms.entries()) if (room.updatedAt < cutoff && !room.orderId) { clearRoomTimers(room); rooms.delete(code); }
}, 1000 * 60 * 30);

server.listen(PORT, () => console.log(`Сервер «ИСКРА» запущен: http://localhost:${PORT}`));