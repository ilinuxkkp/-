const fs = require('fs'), path = require('path'), crypto = require('crypto');
const express = require('express'), http = require('http');
const { Server } = require('socket.io');
const { CATEGORIES, THEMED_NAMES, QUESTIONS, ARCHIE_QUIPS } = require('./data/questions');
const { buildMassiveBank } = require('./data/massive-bank');
const { sendOrderEmail } = require('./data/mailer');
const { synthesizeSpeech } = require('./data/tts');
const { transcribeAudio } = require('./data/stt');

const app = express();
app.set('trust proxy', 1);
const server = http.createServer(app);
const io = new Server(server, { pingTimeout: 25000, pingInterval: 10000 });
const PORT = process.env.PORT || 3000;

const STORE_FILE = path.join(__dirname, 'data', 'store.json');
const CUSTOM_Q_FILE = path.join(__dirname, 'data', 'custom-questions.json');
const AUDIO_DIR = path.join(__dirname, 'public', 'audio');
const QUESTION_MS = 300000, ANSWER_MS = 300000, NUDGE_EVERY_MS = 9000;

app.use(express.json({ limit: '5mb' }));
app.use(express.static(path.join(__dirname, 'public')));

function loadJson(file, fallback) { try { if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) {} return fallback; }
const store = loadJson(STORE_FILE, { settings: { paymentMode: process.env.YOOKASSA_SHOP_ID ? 'yookassa' : 'demo', allowFreeRooms: true, price: 490, sendReceipt: false, yookassaShopId: '', yookassaSecretKey: '' }, orders: {} });
let customQuestions = loadJson(CUSTOM_Q_FILE, []);
const MASSIVE_BANK = buildMassiveBank();
const MASSIVE_TOTAL = Object.values(MASSIVE_BANK).reduce((s, a) => s + a.length, 0);

const availableAudio = new Set();
try {
  if (fs.existsSync(AUDIO_DIR)) {
    for (const f of fs.readdirSync(AUDIO_DIR)) if (f.endsWith('.mp3')) availableAudio.add(f);
    const nd = path.join(AUDIO_DIR, 'names');
    if (fs.existsSync(nd)) for (const f of fs.readdirSync(nd)) if (f.endsWith('.mp3')) availableAudio.add('names/' + f);
  }
} catch (_) {}
const hasCountdownAudio = availableAudio.has('cd_3.mp3') && availableAudio.has('cd_2.mp3') && availableAudio.has('cd_1.mp3') && availableAudio.has('cd_go.mp3');
const quipKeyByText = new Map();

function saveStore() { try { fs.writeFileSync(STORE_FILE, JSON.stringify(store, null, 2), 'utf8'); } catch (_) {} }
function getAdminPassword() { return process.env.ADMIN_PASSWORD || 'iskra2026'; }
function getYookassaCreds() { return { shopId: (process.env.YOOKASSA_SHOP_ID || store.settings.yookassaShopId || '').trim(), secretKey: (process.env.YOOKASSA_SECRET_KEY || store.settings.yookassaSecretKey || '').trim() }; }
function getSttCfg() {
  const provider = (process.env.STT_PROVIDER || store.settings.sttProvider || 'none').trim();
  let apiKey = (process.env.STT_API_KEY || store.settings.sttApiKey || '').trim();
  if (!apiKey && provider === 'elevenlabs') apiKey = (process.env.TTS_API_KEY || store.settings.ttsApiKey || '').trim();
  return { provider, apiKey };
}
function getTtsCfg() { return { provider: (process.env.TTS_PROVIDER || store.settings.ttsProvider || 'browser').trim(), apiKey: (process.env.TTS_API_KEY || store.settings.ttsApiKey || '').trim(), voice: (process.env.TTS_VOICE || store.settings.ttsVoice || '').trim(), folderId: (process.env.TTS_FOLDER_ID || store.settings.ttsFolderId || '').trim() }; }

const rooms = new Map();
function generateRoomCode() {
  const a = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; let c = '';
  for (let i = 0; i < 4; i++) c += a[Math.floor(Math.random() * a.length)];
  return rooms.has(c) ? generateRoomCode() : c;
}
function normalizeText(s) { return String(s || '').toLowerCase().replace(/ё/g, 'е').replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim(); }
function levenshtein(a, b) {
  const m = a.length, n = b.length, dp = Array.from({ length: m + 1 }, () => Array(n + 1).fill(0));
  for (let i = 0; i <= m; i++) dp[i][0] = i; for (let j = 0; j <= n; j++) dp[0][j] = j;
  for (let i = 1; i <= m; i++) for (let j = 1; j <= n; j++) dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return dp[m][n];
}
function isAnswerCorrect(userAns, q) {
  const u = normalizeText(userAns); if (!u) return false;
  const words = u.split(' ');
  for (const rv of q.accepted) {
    const v = normalizeText(rv); if (!v) continue;
    if (u === v || (v.length >= 4 && u.includes(v))) return true;
    const md = v.length <= 4 ? 0 : v.length <= 7 ? 1 : 2;
    if (levenshtein(u, v) <= md) return true;
    for (const w of words) if (w.length >= 3 && levenshtein(w, v) <= md) return true;
  }
  return false;
}
function pickQuip(tone, type, name = '', avoid = '') {
  const pool = (ARCHIE_QUIPS[tone] || ARCHIE_QUIPS.friendly)[type] || [];
  if (!pool.length) return '';
  let items = pool.map((t, idx) => ({ text: t.replace(/\{name\}/g, name), key: `quip_${tone}_${type}_${idx}`, hasName: t.includes('{name}') }));
  if (items.length > 1 && avoid) { const f = items.filter((c) => c.text !== avoid); if (f.length) items = f; }
  const p = items[Math.floor(Math.random() * items.length)];
  quipKeyByText.set(p.text, { key: p.key, hasName: p.hasName });
  if (quipKeyByText.size > 400) quipKeyByText.delete(quipKeyByText.keys().next().value);
  return p.text;
}
function addFeed(room, text) { room.feed.unshift({ text, time: new Date().toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit', second: '2-digit' }) }); if (room.feed.length > 6) room.feed.length = 6; }
function findPlayerBySocket(room, sid) { for (const p of room.players.values()) if (p.socketId === sid) return p; return null; }

function createRoom(code, opts = {}) {
  const room = {
    code, orderId: opts.orderId || null, tone: opts.tone || 'adult18', category: opts.category || 'holiday',
    roundsCount: Number(opts.roundsCount) || 20, useMegaBank: opts.useMegaBank !== false,
    phase: 'LOBBY', countdownValue: 0, players: new Map(), tvSocketIds: new Set(), deck: [], usedQuestionIds: new Set(),
    currentRound: 0, currentQuestion: null, answeringPlayerId: null, lastAnswerInfo: null,
    quip: 'С Наступающим! Подключайте телефоны по коду и готовьте бокалы!', quipMood: 'hype', quipId: 1,
    quipAudioKey: null, quipHasName: false, quipNameId: null, partyHeat: 15, feed: [],
    timer: null, quipInterval: null, quipTimers: [], autoNextTimer: null, graceTimer: null, countdownTimer: null,
    deadline: null, durationMs: 0, updatedAt: Date.now()
  };
  addFeed(room, `Комната ${code} открыта`); rooms.set(code, room); return room;
}
for (const o of Object.values(store.orders)) if (o.status === 'paid' && o.roomCode && !rooms.has(o.roomCode)) createRoom(o.roomCode, { orderId: o.id });

function triggerOrderEmail(order) {
  if (!order || order.emailSent || !order.email || order.email.endsWith('.local')) return Promise.resolve({ ok: false });
  const siteUrl = process.env.PUBLIC_URL || store.settings.publicUrl || 'https://iskra-show-2026.onrender.com';
  const p = sendOrderEmail(order, siteUrl).then((r) => { if (r.ok) { order.emailSent = true; order.emailError = null; } else order.emailError = r.error; saveStore(); return r; }).catch((e) => ({ ok: false, error: e.message }));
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
  if (room.countdownTimer) { clearTimeout(room.countdownTimer); room.countdownTimer = null; }
  if (room.quipInterval) { clearInterval(room.quipInterval); room.quipInterval = null; }
  for (const t of room.quipTimers) clearTimeout(t);
  room.quipTimers = []; room.deadline = null; room.durationMs = 0; room.countdownValue = 0;
}
function setQuip(room, text, mood = 'hype', explicitKey = null, targetNameId = null) {
  if (!text) return;
  let resolved = explicitKey ? { key: explicitKey, hasName: false } : (quipKeyByText.get(text) || null);
  if (!resolved && typeof text === 'string') for (const [kT, kM] of quipKeyByText.entries()) if (text.startsWith(kT)) { resolved = kM; break; }
  room.quipAudioKey = resolved ? resolved.key : null; room.quipHasName = resolved ? !!resolved.hasName : false; room.quipNameId = targetNameId || null;
  room.quip = text; room.quipMood = mood; room.quipId += 1;
}
function serializeRoom(room) {
  const players = Array.from(room.players.values()).map((p) => ({ id: p.id, name: p.name, avatar: p.avatar, score: p.score, lockedOut: p.lockedOut, ready: p.ready, connected: p.connected !== false })).sort((a, b) => b.score - a.score);
  return {
    code: room.code, tone: room.tone, category: room.category, roundsCount: room.roundsCount, useMegaBank: room.useMegaBank,
    phase: room.phase, countdownValue: room.countdownValue, players, readyCount: players.filter((p) => p.ready).length,
    currentRound: room.currentRound, totalRounds: room.deck.length || room.roundsCount,
    question: room.currentQuestion ? { id: room.currentQuestion.id, category: room.currentQuestion.category, question: room.currentQuestion.question, displayAnswer: (room.phase === 'REVEAL' || room.phase === 'FINALE') ? room.currentQuestion.displayAnswer : null, fact: (room.phase === 'REVEAL' || room.phase === 'FINALE') ? room.currentQuestion.fact : null } : null,
    answeringPlayerId: room.answeringPlayerId, lastAnswerInfo: room.lastAnswerInfo,
    quip: room.quip, quipMood: room.quipMood, quipId: room.quipId,
    quipAudioUrl: (room.quipAudioKey && availableAudio.has(room.quipAudioKey + '.mp3') && (!room.quipHasName || (room.quipNameId && availableAudio.has('names/' + room.quipNameId + '.mp3')))) ? ('/audio/' + room.quipAudioKey + '.mp3') : null,
    quipNameAudioUrl: (room.quipHasName && room.quipNameId && availableAudio.has('names/' + room.quipNameId + '.mp3')) ? ('/audio/names/' + room.quipNameId + '.mp3') : null,
    partyHeat: room.partyHeat, feed: room.feed, deadline: room.deadline, durationMs: room.durationMs
  };
}
function broadcastRoom(room) { room.updatedAt = Date.now(); io.to(`room:${room.code}`).emit('room:state', serializeRoom(room)); }
function sampleRandom(arr, count) {
  const c = [...arr], n = Math.min(count, c.length);
  for (let i = 0; i < n; i++) { const j = i + Math.floor(Math.random() * (c.length - i)); [c[i], c[j]] = [c[j], c[i]]; }
  return c.slice(0, n);
}
function buildDeck(room) {
  let pool = [...QUESTIONS, ...customQuestions];
  if (room.useMegaBank) {
    if (room.category === 'all') for (const arr of Object.values(MASSIVE_BANK)) pool = pool.concat(arr);
    else if (MASSIVE_BANK[room.category]) pool = pool.concat(MASSIVE_BANK[room.category]);
  }
  if (room.category !== 'all') pool = pool.filter((q) => q.category === room.category);
  let fresh = pool.filter((q) => !room.usedQuestionIds.has(q.id));
  if (fresh.length < room.roundsCount) { room.usedQuestionIds.clear(); fresh = pool; }
  const picked = sampleRandom(fresh, room.roundsCount);
  for (const q of picked) room.usedQuestionIds.add(q.id);
  return picked;
}
function startContinuousTalking(room, targetPhase, totalMs, playerName = '', playerNameId = null) {
  const moods = ['impatient', 'angry', 'sarcastic', 'hype']; let tick = 0;
  room.quipInterval = setInterval(() => {
    if (room.phase !== targetPhase || (room.deadline && room.deadline - Date.now() <= 16000)) return;
    tick++; setQuip(room, pickQuip(room.tone, targetPhase === 'QUESTION' ? 'nudge' : 'rush', playerName, room.quip), moods[tick % moods.length], null, playerNameId);
    broadcastRoom(room);
  }, NUDGE_EVERY_MS);
  if (totalMs > 20000) room.quipTimers.push(setTimeout(() => { if (room.phase === targetPhase) { setQuip(room, pickQuip(room.tone, 'urgent', playerName, room.quip), 'angry', null, playerNameId); broadcastRoom(room); } }, totalMs - 15000));
}
function openQuestionBuzzers(room) {
  clearRoomTimers(room); room.phase = 'QUESTION'; room.countdownValue = 0; room.durationMs = QUESTION_MS; room.deadline = Date.now() + QUESTION_MS;
  room.quip = 'ЖМИ НА КНОПКУ!'; room.quipId += 1; room.quipAudioKey = null; room.quipHasName = false; room.quipNameId = null;
  startContinuousTalking(room, 'QUESTION', QUESTION_MS);
  room.timer = setTimeout(() => {
    if (room.phase === 'QUESTION') { clearRoomTimers(room); room.phase = 'REVEAL'; for (const p of room.players.values()) p.ready = false; setQuip(room, pickQuip(room.tone, 'timeout'), 'angry'); room.lastAnswerInfo = { correct: false, timedOut: true, text: 'Никто не успел нажать кнопку' }; addFeed(room, '⏱ Никто не рискнул ответить'); broadcastRoom(room); }
  }, QUESTION_MS);
  broadcastRoom(room);
}
function beginCountdown(room, expectedRound) {
  if (room.phase !== 'READING' || room.currentRound !== expectedRound) return;
  clearRoomTimers(room); room.phase = 'COUNTDOWN'; room.countdownValue = 3;
  room.quip = 'Приготовились! Три... Два... Один...'; room.quipId += 1; room.quipAudioKey = null;
  broadcastRoom(room);
  const step = () => {
    if (room.phase !== 'COUNTDOWN' || room.currentRound !== expectedRound) return;
    if (room.countdownValue > 1) { room.countdownValue -= 1; broadcastRoom(room); room.countdownTimer = setTimeout(step, 950); }
    else openQuestionBuzzers(room);
  };
  room.countdownTimer = setTimeout(step, 950);
}
function startNextQuestion(room) {
  clearRoomTimers(room);
  if (room.currentRound >= room.deck.length) {
    room.phase = 'FINALE'; room.currentQuestion = null; room.answeringPlayerId = null; room.partyHeat = 100;
    setQuip(room, room.tone === 'adult18' ? 'Ну вот и всё, отыгрались! Погнали наливать победителю!' : 'Новогоднее шоу завершено! Встречаем чемпиона!', 'happy');
    addFeed(room, '🏆 Финал шоу!'); broadcastRoom(room); return;
  }
  room.currentQuestion = room.deck[room.currentRound]; room.currentRound += 1; room.phase = 'READING';
  room.countdownValue = 0; room.answeringPlayerId = null; room.lastAnswerInfo = null;
  for (const p of room.players.values()) { p.lockedOut = false; p.ready = false; }
  room.partyHeat = Math.min(100, room.partyHeat + 5);
  const qText = room.currentQuestion.question;
  setQuip(room, qText, 'hype', 'q_' + room.currentQuestion.id);
  const roundSnap = room.currentRound;
  room.timer = setTimeout(() => beginCountdown(room, roundSnap), Math.min(13000, Math.max(4500, qText.length * 95)));
  broadcastRoom(room);
}
function handleAnswerResult(room, player, rawAnswer, forcedResult = null) {
  clearRoomTimers(room);
  const correct = forcedResult !== null ? forcedResult : isAnswerCorrect(rawAnswer, room.currentQuestion);
  if (correct) {
    player.score += 100; room.phase = 'REVEAL'; room.answeringPlayerId = null;
    for (const p of room.players.values()) p.ready = false;
    room.partyHeat = Math.min(100, room.partyHeat + 8);
    setQuip(room, pickQuip(room.tone, 'correct', player.name), 'happy', null, player.nameId);
    room.lastAnswerInfo = { playerId: player.id, playerName: player.name, text: rawAnswer, correct: true };
    addFeed(room, `✅ ${player.name} +100 баллов`); broadcastRoom(room); return;
  }
  player.score = Math.max(0, player.score - 20); player.lockedOut = true; room.answeringPlayerId = null;
  room.lastAnswerInfo = { playerId: player.id, playerName: player.name, text: rawAnswer || 'Нет ответа', correct: false };
  addFeed(room, `❌ ${player.name} мимо (−20)`);
  if (Array.from(room.players.values()).some((p) => !p.lockedOut && p.connected !== false)) {
    room.phase = 'QUESTION';
    setQuip(room, pickQuip(room.tone, 'wrong', player.name) + ' Кнопка снова открыта — перехватывайте!', 'angry', null, player.nameId);
    room.durationMs = QUESTION_MS; room.deadline = Date.now() + QUESTION_MS;
    startContinuousTalking(room, 'QUESTION', QUESTION_MS);
    room.timer = setTimeout(() => { if (room.phase === 'QUESTION') { clearRoomTimers(room); room.phase = 'REVEAL'; for (const p of room.players.values()) p.ready = false; setQuip(room, pickQuip(room.tone, 'timeout'), 'angry'); broadcastRoom(room); } }, QUESTION_MS);
  } else {
    room.phase = 'REVEAL'; for (const p of room.players.values()) p.ready = false;
    setQuip(room, pickQuip(room.tone, 'wrong', player.name) + ' Попытки сгорели — смотрим верный ответ!', 'angry', null, player.nameId);
  }
  broadcastRoom(room);
}

async function fetchYookassaPayment(pid) {
  const { shopId, secretKey } = getYookassaCreds(); if (!shopId || !secretKey) return null;
  const r = await fetch(`https://api.yookassa.ru/v3/payments/${pid}`, { headers: { Authorization: `Basic ${Buffer.from(`${shopId}:${secretKey}`).toString('base64')}` } });
  return r.ok ? r.json() : null;
}
function requireAdmin(req, res, next) { if ((req.headers['x-admin-password'] || req.query.password || '') !== getAdminPassword()) return res.status(401).json({ error: 'Неверный пароль' }); next(); }

app.get('/api/meta', (req, res) => res.json({ categories: CATEGORIES, themedNames: THEMED_NAMES, questions: QUESTIONS, totalQuestionsCount: QUESTIONS.length + customQuestions.length + MASSIVE_TOTAL, paymentMode: store.settings.paymentMode, price: store.settings.price, allowFreeRooms: store.settings.allowFreeRooms, ttsActive: !!(getTtsCfg().provider !== 'browser' && getTtsCfg().apiKey), sttActive: !!(getSttCfg().provider !== 'none' && getSttCfg().apiKey), hasCountdownAudio }));
app.post('/api/orders', (req, res) => {
  store.settings.publicUrl = `${req.protocol}://${req.get('host')}`;
  const cleanEmail = String(req.body?.email || '').trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) return res.status(400).json({ error: 'Укажите корректную почту' });
  const orderId = 'ISK-' + crypto.randomBytes(3).toString('hex').toUpperCase();
  const order = { id: orderId, email: cleanEmail, plan: req.body?.plan || 'Доступ к игре ИСКРА', price: Number(store.settings.price) || 490, status: 'pending', paymentMode: store.settings.paymentMode, yookassaPaymentId: null, roomCode: null, createdAt: Date.now() };
  store.orders[orderId] = order; saveStore(); res.status(201).json(order);
});
app.get('/api/orders/:id', async (req, res) => {
  const order = store.orders[req.params.id]; if (!order) return res.status(404).json({ error: 'Заказ не найден' });
  if (order.status !== 'paid' && order.yookassaPaymentId) try { const p = await fetchYookassaPayment(order.yookassaPaymentId); if (p && p.status === 'succeeded') activateOrder(order); } catch (_) {}
  res.json({ ...order, currentSiteMode: store.settings.paymentMode });
});
app.post('/api/orders/:id/pay', async (req, res) => {
  const order = store.orders[req.params.id]; if (!order) return res.status(404).json({ error: 'Заказ не найден' });
  if (order.status === 'paid') return res.json(order);
  if (store.settings.paymentMode === 'manual') { order.status = 'awaiting_admin'; saveStore(); return res.json(order); }
  if (store.settings.paymentMode === 'yookassa') {
    const { shopId, secretKey } = getYookassaCreds(); if (!shopId || !secretKey) return res.status(400).json({ error: 'Ключи ЮKassa не заданы в /admin' });
    const baseUrl = `${req.protocol}://${req.get('host')}`, val = Number(order.price || 490).toFixed(2);
    const body = { amount: { value: val, currency: 'RUB' }, capture: true, confirmation: { type: 'redirect', return_url: `${baseUrl}/order/${order.id}` }, description: `Доступ ИСКРА (${order.id})`, metadata: { orderId: order.id } };
    if (store.settings.sendReceipt) body.receipt = { customer: { email: order.email }, items: [{ description: 'Доступ к онлайн-викторине ИСКРА', quantity: '1.00', amount: { value: val, currency: 'RUB' }, vat_code: 1, payment_mode: 'full_payment', payment_subject: 'service' }] };
    try {
      const yRes = await fetch('https://api.yookassa.ru/v3/payments', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Basic ${Buffer.from(`${shopId}:${secretKey}`).toString('base64')}`, 'Idempotence-Key': `${order.id}-${Date.now()}` }, body: JSON.stringify(body) });
      const yData = await yRes.json(); if (!yRes.ok || !yData.confirmation?.confirmation_url) return res.status(400).json({ error: yData.description || 'Ошибка ЮKassa' });
      order.yookassaPaymentId = yData.id; saveStore(); return res.json({ ...order, confirmationUrl: yData.confirmation.confirmation_url });
    } catch (_) { return res.status(500).json({ error: 'Не удалось связаться с ЮKassa' }); }
  }
  activateOrder(order); res.json(order);
});
app.post('/api/yookassa/webhook', async (req, res) => {
  try {
    const obj = req.body && req.body.object;
    if (obj && obj.id) { const p = await fetchYookassaPayment(obj.id); if (p && p.status === 'succeeded') { const o = (p.metadata?.orderId && store.orders[p.metadata.orderId]) || Object.values(store.orders).find((x) => x.yookassaPaymentId === p.id); if (o) activateOrder(o); } }
  } catch (_) {}
  res.sendStatus(200);
});
app.post('/api/rooms', (req, res) => { if (!store.settings.allowFreeRooms) return res.status(403).json({ error: 'Бесплатные комнаты выключены.' }); const code = generateRoomCode(); createRoom(code, req.body || {}); res.status(201).json({ code }); });
app.get('/api/rooms/:code', (req, res) => { const r = rooms.get(String(req.params.code || '').toUpperCase().trim()); if (!r) return res.status(404).json({ error: 'Не найдено' }); res.json(serializeRoom(r)); });

app.post('/api/voice-answer', async (req, res) => {
  const { code, playerId, audioBase64, mimeType } = req.body || {};
  const room = rooms.get(String(code || '').toUpperCase().trim());
  if (!room || room.phase !== 'ANSWERING') return res.status(400).json({ error: 'Сейчас нельзя ответить' });
  const player = room.players.get(playerId);
  if (!player || room.answeringPlayerId !== player.id) return res.status(403).json({ error: 'Отвечает другой игрок' });
  const buf = Buffer.from(String(audioBase64 || ''), 'base64'); if (!buf.length) return res.status(400).json({ error: 'Пустая запись' });
  const stt = getSttCfg();
  if (stt.provider !== 'none' && stt.apiKey) {
    try { const text = await transcribeAudio({ ...stt, buffer: buf, mimeType }); if (text) { handleAnswerResult(room, player, text); return res.json({ ok: true, mode: 'stt', text }); } return res.status(400).json({ error: 'Слова не распознаны — скажите громче' }); }
    catch (e) { console.log('[STT]', e.message); }
  }
  const cleanMime = String(mimeType || 'audio/webm').split(';')[0];
  io.to(`room:${room.code}`).emit('tv:voice_clip', { playerId: player.id, playerName: player.name, dataUrl: `data:${cleanMime};base64,${buf.toString('base64')}` });
  setQuip(room, `Слушаем голос ${player.name}! Нажмите на ТВ «Засчитать» или «Мимо».`, 'hype', null, player.nameId);
  addFeed(room, `🎙️ Голос ${player.name} на ТВ`); broadcastRoom(room);
  res.json({ ok: true, mode: 'tv_judge' });
});
app.get('/api/tts', async (req, res) => {
  const cfg = getTtsCfg(); if (cfg.provider === 'browser' || !cfg.apiKey) return res.sendStatus(404);
  try { const buf = await synthesizeSpeech({ ...cfg, text: req.query.text || '' }); if (!buf) return res.sendStatus(404); res.set('Content-Type', 'audio/mpeg'); res.set('Cache-Control', 'public, max-age=86400'); res.send(buf); }
  catch (e) { console.log('[TTS]', e.message); res.status(502).json({ error: e.message }); }
});

app.get('/api/admin/overview', requireAdmin, (req, res) => {
  const activeRooms = Array.from(rooms.values()).map((r) => ({ code: r.code, phase: r.phase, playersCount: r.players.size, currentRound: r.currentRound, totalRounds: r.deck.length || r.roundsCount, orderId: r.orderId }));
  const { shopId, secretKey } = getYookassaCreds(), tts = getTtsCfg(), stt = getSttCfg();
  res.json({ settings: { paymentMode: store.settings.paymentMode, allowFreeRooms: store.settings.allowFreeRooms, price: store.settings.price, sendReceipt: !!store.settings.sendReceipt, yookassaShopId: shopId ? `${shopId.slice(0, 4)}***` : '', hasKeys: !!(shopId && secretKey), ttsProvider: tts.provider, ttsVoice: tts.voice, ttsHasKey: !!tts.apiKey, sttProvider: stt.provider, sttHasKey: !!stt.apiKey }, orders: Object.values(store.orders).sort((a, b) => b.createdAt - a.createdAt), rooms: activeRooms, customQuestionsCount: customQuestions.length });
});
app.post('/api/admin/settings', requireAdmin, (req, res) => {
  const { paymentMode, allowFreeRooms, price, sendReceipt, yookassaShopId, yookassaSecretKey, ttsProvider, ttsVoice, ttsApiKey, ttsFolderId, sttProvider, sttApiKey } = req.body || {};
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
  if (['none', 'groq', 'elevenlabs', 'openai'].includes(sttProvider)) store.settings.sttProvider = sttProvider;
  if (typeof sttApiKey === 'string' && sttApiKey.trim()) store.settings.sttApiKey = sttApiKey.trim();
  saveStore(); res.json({ ok: true });
});
app.post('/api/admin/orders/:id/resend-email', requireAdmin, async (req, res) => { const o = store.orders[req.params.id]; if (!o || o.status !== 'paid') return res.status(400).json({ error: 'Сначала включите заказ' }); o.emailSent = false; const r = await triggerOrderEmail(o); if (!r.ok) return res.status(400).json({ error: r.error || 'Ошибка' }); res.json({ ok: true }); });
app.post('/api/admin/orders/:id/activate', requireAdmin, async (req, res) => { const o = store.orders[req.params.id]; if (!o) return res.status(404).json({ error: 'Не найдено' }); activateOrder(o); if (o._mailTask) await o._mailTask; res.json(o); });
app.post('/api/admin/orders/:id/revoke', requireAdmin, (req, res) => { const o = store.orders[req.params.id]; if (!o) return res.status(404).json({ error: 'Не найдено' }); o.status = 'revoked'; if (o.roomCode && rooms.has(o.roomCode)) { const r = rooms.get(o.roomCode); clearRoomTimers(r); io.to(`room:${r.code}`).emit('room:error', { message: 'Доступ остановлен.' }); rooms.delete(o.roomCode); } saveStore(); res.json(o); });
app.post('/api/admin/quick-room', requireAdmin, async (req, res) => { const email = String(req.body?.email || 'gift@iskra.local').trim(), oid = 'ADM-' + crypto.randomBytes(3).toString('hex').toUpperCase(), o = { id: oid, email, plan: 'Выдано администратором', price: 0, status: 'pending', paymentMode: 'admin', roomCode: null, createdAt: Date.now() }; store.orders[oid] = o; activateOrder(o); if (o._mailTask) await o._mailTask; res.json(o); });
app.delete('/api/admin/rooms/:code', requireAdmin, (req, res) => { const code = String(req.params.code || '').toUpperCase().trim(), r = rooms.get(code); if (r) { clearRoomTimers(r); io.to(`room:${code}`).emit('room:error', { message: 'Комната закрыта.' }); rooms.delete(code); } res.json({ ok: true }); });
app.post('/api/admin/questions', requireAdmin, (req, res) => { const { category, question, displayAnswer, accepted, fact } = req.body || {}; if (!question || !displayAnswer) return res.status(400).json({ error: 'Заполните вопрос и ответ' }); const accList = String(accepted || displayAnswer).split(',').map((s) => s.trim()).filter(Boolean); customQuestions.push({ id: 'cust-' + Date.now(), category: category || 'holiday', question: String(question).trim(), displayAnswer: String(displayAnswer).trim(), accepted: accList.length ? accList : [String(displayAnswer).trim()], fact: String(fact || 'Вопрос от ведущего!').trim() }); fs.writeFileSync(CUSTOM_Q_FILE, JSON.stringify(customQuestions, null, 2), 'utf8'); res.json({ ok: true, totalCustom: customQuestions.length }); });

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
    const cleanCode = String(code || '').toUpperCase().trim(); let room = rooms.get(cleanCode);
    if (!room) { if (!store.settings.allowFreeRooms) { socket.emit('room:error', { message: 'Комната не активирована.' }); return; } room = createRoom(cleanCode); }
    socket.join(`room:${cleanCode}`); socket.data = { role: 'tv', roomCode: cleanCode }; room.tvSocketIds.add(socket.id); socket.emit('room:state', serializeRoom(room));
  });
  socket.on('tv:reading_done', ({ code, round }) => { const r = rooms.get(String(code || '').toUpperCase().trim()); if (r && r.phase === 'READING' && r.currentRound === round) beginCountdown(r, round); });
  socket.on('player:join', ({ code, name, avatar, playerId, nameId }) => {
    const cleanCode = String(code || '').toUpperCase().trim(), room = rooms.get(cleanCode);
    if (!room) { socket.emit('player:error', { message: 'Комната не найдена.' }); return; }
    const cleanName = String(name || '').trim().slice(0, 22) || 'Игрок', cleanAvatar = String(avatar || '🎄').slice(0, 4);
    const pid = String(playerId || '').trim().slice(0, 40) || ('p_' + crypto.randomBytes(6).toString('hex'));
    socket.join(`room:${cleanCode}`); socket.data = { role: 'player', roomCode: cleanCode, playerId: pid };
    const existing = room.players.get(pid);
    if (existing) {
      existing.socketId = socket.id; existing.connected = true; if (cleanName) existing.name = cleanName; if (cleanAvatar) existing.avatar = cleanAvatar; if (nameId !== undefined) existing.nameId = nameId || null;
      if (room.graceTimer && room.answeringPlayerId === pid) { clearTimeout(room.graceTimer); room.graceTimer = null; }
      socket.emit('player:joined', { playerId: pid, code: cleanCode, restored: true });
    } else {
      room.players.set(pid, { id: pid, socketId: socket.id, name: cleanName, avatar: cleanAvatar, nameId: nameId || null, score: 0, lockedOut: false, ready: false, connected: true });
      addFeed(room, `👋 ${cleanAvatar} ${cleanName} за столом`); setQuip(room, `О, ${cleanName} залетел в игру!`, 'happy');
      socket.emit('player:joined', { playerId: pid, code: cleanCode, restored: false });
    }
    broadcastRoom(room);
  });
  socket.on('player:sync', ({ code }) => { const r = rooms.get(String(code || '').toUpperCase().trim()); if (r) socket.emit('room:state', serializeRoom(r)); });
  socket.on('player:leave', ({ code }) => {
    const room = rooms.get(String(code || '').toUpperCase().trim()); if (!room) return;
    const p = findPlayerBySocket(room, socket.id); if (!p) return;
    room.players.delete(p.id); addFeed(room, `🚪 ${p.name} вышел`);
    if (room.answeringPlayerId === p.id && room.phase === 'ANSWERING') { clearRoomTimers(room); room.answeringPlayerId = null; room.phase = 'QUESTION'; room.durationMs = QUESTION_MS; room.deadline = Date.now() + QUESTION_MS; startContinuousTalking(room, 'QUESTION', QUESTION_MS); setQuip(room, 'Игрок вышел! Кнопка свободна!', 'angry'); }
    else if (room.phase === 'REVEAL' && room.players.size > 0 && Array.from(room.players.values()).every((pl) => pl.ready)) if (!room.autoNextTimer) room.autoNextTimer = setTimeout(() => { if (room.phase === 'REVEAL') startNextQuestion(room); }, 700);
    broadcastRoom(room);
  });
  socket.on('host:settings', ({ code, tone, category, roundsCount, useMegaBank }) => {
    const r = rooms.get(String(code || '').toUpperCase().trim()); if (!r || r.phase !== 'LOBBY') return;
    if (['friendly', 'spicy', 'adult18'].includes(tone)) r.tone = tone; if (category) r.category = category;
    if (roundsCount) r.roundsCount = Math.max(3, Math.min(30, Number(roundsCount))); if (typeof useMegaBank === 'boolean') r.useMegaBank = useMegaBank;
    broadcastRoom(r);
  });
  socket.on('host:start', ({ code }) => { const r = rooms.get(String(code || '').toUpperCase().trim()); if (!r) return; for (const p of r.players.values()) { p.score = 0; p.lockedOut = false; p.ready = false; } r.partyHeat = 20; r.deck = buildDeck(r); r.currentRound = 0; addFeed(r, '🚀 Шоу началось!'); startNextQuestion(r); });
  socket.on('host:next', ({ code }) => { const r = rooms.get(String(code || '').toUpperCase().trim()); if (r) startNextQuestion(r); });
  socket.on('host:restart', ({ code }) => { const r = rooms.get(String(code || '').toUpperCase().trim()); if (!r) return; clearRoomTimers(r); r.phase = 'LOBBY'; r.currentRound = 0; r.currentQuestion = null; r.answeringPlayerId = null; r.lastAnswerInfo = null; r.partyHeat = 15; for (const p of r.players.values()) { p.score = 0; p.lockedOut = false; p.ready = false; } setQuip(r, 'Собрались заново! Запускайте!', 'hype'); addFeed(r, '↺ В лобби'); broadcastRoom(r); });
  socket.on('host:judge', ({ code, accept }) => { const r = rooms.get(String(code || '').toUpperCase().trim()); if (!r || r.phase !== 'ANSWERING' || !r.answeringPlayerId) return; const p = r.players.get(r.answeringPlayerId); if (p) handleAnswerResult(r, p, accept ? 'Принято голосом' : 'Неверный голосовой ответ', !!accept); });
  socket.on('host:override', ({ code, accept }) => { const r = rooms.get(String(code || '').toUpperCase().trim()); if (!r || !r.lastAnswerInfo?.playerId) return; const p = r.players.get(r.lastAnswerInfo.playerId); if (p && accept && !r.lastAnswerInfo.correct) { p.score += 120; r.lastAnswerInfo.correct = true; r.phase = 'REVEAL'; setQuip(r, `Ответ засчитан для ${p.name}!`, 'happy', null, p.nameId); addFeed(r, `⚖️ Засчитано для ${p.name}`); clearRoomTimers(r); broadcastRoom(r); } });
  socket.on('player:buzz', ({ code }) => {
    const r = rooms.get(String(code || '').toUpperCase().trim()); if (!r || r.phase !== 'QUESTION') return;
    const p = findPlayerBySocket(r, socket.id); if (!p || p.lockedOut) return;
    clearRoomTimers(r); r.phase = 'ANSWERING'; r.answeringPlayerId = p.id;
    setQuip(r, pickQuip(r.tone, 'buzz', p.name), 'hype', null, p.nameId); addFeed(r, `🔴 ${p.name} нажал!`);
    r.durationMs = ANSWER_MS; r.deadline = Date.now() + ANSWER_MS;
    startContinuousTalking(r, 'ANSWERING', ANSWER_MS, p.name, p.nameId);
    r.timer = setTimeout(() => { if (r.phase === 'ANSWERING' && r.answeringPlayerId === p.id) handleAnswerResult(r, p, '', false); }, ANSWER_MS);
    broadcastRoom(r);
  });
  socket.on('player:answer', ({ code, text }) => { const r = rooms.get(String(code || '').toUpperCase().trim()); if (!r || r.phase !== 'ANSWERING') return; const p = findPlayerBySocket(r, socket.id); if (p && r.answeringPlayerId === p.id) handleAnswerResult(r, p, String(text || '').trim()); });
  socket.on('player:ready', ({ code }) => {
    const r = rooms.get(String(code || '').toUpperCase().trim()); if (!r || r.phase !== 'REVEAL') return;
    const p = findPlayerBySocket(r, socket.id); if (!p || p.ready) return;
    p.ready = true; addFeed(r, `👍 ${p.name} готов`);
    const cp = Array.from(r.players.values()).filter((x) => x.connected !== false);
    if (cp.length > 0 && cp.every((x) => x.ready)) { setQuip(r, 'Все готовы! Погнали дальше!', 'hype'); broadcastRoom(r); if (!r.autoNextTimer) r.autoNextTimer = setTimeout(() => { if (r.phase === 'REVEAL') startNextQuestion(r); }, 700); } else broadcastRoom(r);
  });
  socket.on('disconnect', () => {
    const { role, roomCode } = socket.data || {}; if (!roomCode) return; const r = rooms.get(roomCode); if (!r) return;
    if (role === 'tv') r.tvSocketIds.delete(socket.id);
    else if (role === 'player') {
      const p = findPlayerBySocket(r, socket.id); if (!p) return; p.connected = false;
      if (r.answeringPlayerId === p.id && r.phase === 'ANSWERING') {
        if (r.graceTimer) clearTimeout(r.graceTimer);
        r.graceTimer = setTimeout(() => { if (!p.connected && r.phase === 'ANSWERING' && r.answeringPlayerId === p.id) { clearRoomTimers(r); r.answeringPlayerId = null; r.phase = 'QUESTION'; r.durationMs = QUESTION_MS; r.deadline = Date.now() + QUESTION_MS; startContinuousTalking(r, 'QUESTION', QUESTION_MS); setQuip(r, `${p.name} потерял связь! Кнопка свободна!`, 'angry'); broadcastRoom(r); } }, 15000);
      }
      broadcastRoom(r);
    }
  });
});

setInterval(() => { const now = Date.now(); for (const r of rooms.values()) if (r.phase === 'LOBBY' && r.tvSocketIds.size > 0 && now - r.updatedAt > 12000) { setQuip(r, pickQuip(r.tone, 'lobby', '', r.quip), 'impatient'); broadcastRoom(r); } }, 13000);
setInterval(() => { const cutoff = Date.now() - 1000 * 60 * 60 * 12; for (const [c, r] of rooms.entries()) if (r.updatedAt < cutoff && !r.orderId) { clearRoomTimers(r); rooms.delete(c); } }, 1000 * 60 * 30);
server.listen(PORT, () => console.log(`Сервер «ИСКРА» запущен (${MASSIVE_TOTAL + QUESTIONS.length} вопросов): http://localhost:${PORT}`));
