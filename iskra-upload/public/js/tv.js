(function () {
  const canvas = document.getElementById('fxCanvas'), ctx = canvas ? canvas.getContext('2d') : null;
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches, snowflakes = [], confetti = [];
  function resizeCanvas() { if (canvas) { canvas.width = window.innerWidth; canvas.height = window.innerHeight; } }
  function spawnConfetti(n = 75) { if (!canvas || reducedMotion) return; const cols = ['#ef4444','#fbbf24','#38bdf8','#22c55e','#f472b6']; for (let i = 0; i < n; i++) confetti.push({ x: canvas.width * 0.5 + (Math.random() - 0.5) * 320, y: canvas.height * 0.36, vx: (Math.random() - 0.5) * 14, vy: -Math.random() * 11 - 3, size: Math.random() * 8 + 4, color: cols[Math.floor(Math.random() * cols.length)], rot: Math.random() * 6.28, vrot: (Math.random() - 0.5) * 0.25, life: 115 }); }
  function spawnFloatingEmoji(emoji, n = 4) { if (reducedMotion) return; for (let i = 0; i < n; i++) { const el = document.createElement('div'); el.className = 'floating-emoji'; el.textContent = emoji; el.style.left = `${30 + Math.random() * 40}vw`; el.style.top = `${45 + Math.random() * 20}vh`; el.style.animationDelay = `${i * 0.12}s`; document.body.appendChild(el); setTimeout(() => el.remove(), 2300); } }
  if (canvas && ctx && !reducedMotion) {
    resizeCanvas(); window.addEventListener('resize', resizeCanvas);
    for (let i = 0; i < 65; i++) snowflakes.push({ x: Math.random() * window.innerWidth, y: Math.random() * window.innerHeight, r: Math.random() * 2.5 + 1, vy: Math.random() * 0.85 + 0.35, vx: (Math.random() - 0.5) * 0.4, a: Math.random() * 0.55 + 0.2 });
    (function drawFx() {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      for (const s of snowflakes) { s.y += s.vy; s.x += s.vx; if (s.y > canvas.height) { s.y = -5; s.x = Math.random() * canvas.width; } if (s.x > canvas.width) s.x = 0; if (s.x < 0) s.x = canvas.width; ctx.fillStyle = `rgba(255,255,255,${s.a})`; ctx.beginPath(); ctx.arc(s.x, s.y, s.r, 0, 6.283); ctx.fill(); }
      for (let i = confetti.length - 1; i >= 0; i--) { const c = confetti[i]; c.x += c.vx; c.y += c.vy; c.vy += 0.28; c.rot += c.vrot; c.life--; ctx.save(); ctx.translate(c.x, c.y); ctx.rotate(c.rot); ctx.fillStyle = c.color; ctx.globalAlpha = Math.max(0, c.life / 115); ctx.fillRect(-c.size / 2, -c.size / 2, c.size, c.size * 0.6); ctx.restore(); if (c.life <= 0) confetti.splice(i, 1); }
      requestAnimationFrame(drawFx);
    })();
  }

  const parts = window.location.pathname.split('/').filter(Boolean), isGameRoute = parts[0] === 'game' && parts[1];
  const gateEl = document.getElementById('tvGate'), gameEl = document.getElementById('tvGame');
  if (!isGameRoute) {
    gateEl.style.display = 'block';
    document.getElementById('tvCodeForm').onsubmit = (e) => { e.preventDefault(); const c = document.getElementById('tvCodeInput').value.trim().toUpperCase(); if (c.length >= 3) window.location.href = `/game/${c}`; };
    document.getElementById('createQuickRoomBtn').onclick = async () => { const r = await fetch('/api/rooms', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }); const d = await r.json(); if (!r.ok) { alert(d.error || 'Доступ ограничен'); return; } window.location.href = `/game/${d.code}`; };
    return;
  }

  gameEl.style.display = 'flex';
  const roomCode = parts[1].toUpperCase();
  document.getElementById('roomCodeDisplay').textContent = roomCode;
  document.getElementById('joinHintUrl').textContent = `${window.location.origin}/play/${roomCode}`;

  const socket = io(), archieSvg = document.getElementById('archieSvg'), archieBubbleBox = document.getElementById('archieBubbleBox');
  const tvStageBox = document.getElementById('tvStageBox'), voiceSelect = document.getElementById('voiceSelect'), rateToggleBtn = document.getElementById('rateToggleBtn');
  const timerProgress = document.getElementById('timerProgress'), heatPercent = document.getElementById('heatPercent'), heatFill = document.getElementById('heatFill');
  const heatCaption = document.getElementById('heatCaption'), feedList = document.getElementById('feedList'), readyCounterBadge = document.getElementById('readyCounterBadge');
  const inGameWidget = document.getElementById('inGameWidget'), audioUnlockBanner = document.getElementById('audioUnlockBanner');

  let soundEnabled = true, lastQuipId = 0, lastPhase = '', currentDeadline = null, currentDurationMs = 0;
  let preferredVoice = null, speakTimer = null, ttsActive = null, hasCountdownAudio = false, audioUnlocked = false, pendingBlockedSpeech = null, lastCountdownShown = 0, speakReqId = 0;
  const rateSteps = [1.2, 1.4, 1.55, 1.7, 1.0]; let rateIdx = 1;

  const archieAudio = new Audio(), playerVoiceAudio = new Audio();
  archieAudio.onplay = () => setSpeakingUi(true); archieAudio.onended = () => setSpeakingUi(false); archieAudio.onerror = () => setSpeakingUi(false);

  const metaReady = fetch('/api/meta').then((r) => r.json()).then((m) => { ttsActive = !!m.ttsActive; hasCountdownAudio = !!m.hasCountdownAudio; if (ttsActive && voiceSelect) voiceSelect.style.display = 'none'; }).catch(() => { ttsActive = false; });

  const AudioCtx = window.AudioContext || window.webkitAudioContext; let audioCtx = null;
  function unlockAudioNow() {
    audioUnlocked = true; if (audioUnlockBanner) audioUnlockBanner.style.display = 'none';
    try { if (AudioCtx) { if (!audioCtx) audioCtx = new AudioCtx(); if (audioCtx.state === 'suspended') audioCtx.resume(); } } catch (_) {}
    try { archieAudio.src = 'data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA'; archieAudio.play().catch(() => {}); } catch (_) {}
    if (pendingBlockedSpeech) { const p = pendingBlockedSpeech; pendingBlockedSpeech = null; speakArchie(p.text, p.staticUrl, p.nameUrl, p.onDone); }
  }
  if (audioUnlockBanner) audioUnlockBanner.onclick = unlockAudioNow;
  document.addEventListener('pointerdown', () => { if (!audioUnlocked) unlockAudioNow(); }, { once: true });

  function playBeep(freq, duration = 0.14, type = 'sine') {
    if (!soundEnabled || !AudioCtx) return;
    try { if (!audioCtx) audioCtx = new AudioCtx(); if (audioCtx.state === 'suspended') audioCtx.resume(); const osc = audioCtx.createOscillator(), g = audioCtx.createGain(); osc.type = type; osc.frequency.value = freq; g.gain.setValueAtTime(0.11, audioCtx.currentTime); g.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + duration); osc.connect(g); g.connect(audioCtx.destination); osc.start(); osc.stop(audioCtx.currentTime + duration); } catch (_) {}
  }
  function scoreVoice(v) { const n = (v.name || '').toLowerCase(); let s = 0; if (n.includes('natural') || n.includes('online')) s += 120; if (n.includes('google')) s += 90; if (n.includes('dmitry') || n.includes('дмитрий')) s += 60; return s; }
  function loadVoices() {
    if (!('speechSynthesis' in window)) return;
    const ru = (window.speechSynthesis.getVoices() || []).filter((v) => v.lang.toLowerCase().startsWith('ru')).sort((a, b) => scoreVoice(b) - scoreVoice(a));
    if (!ru.length) return;
    const prev = preferredVoice ? preferredVoice.name : null; voiceSelect.innerHTML = '';
    ru.forEach((v) => { const o = document.createElement('option'); o.value = v.name; o.textContent = v.name.replace('Microsoft ', '').replace(' - Russian (Russia)', ''); voiceSelect.appendChild(o); });
    preferredVoice = (prev && ru.find((v) => v.name === prev)) || ru[0]; voiceSelect.value = preferredVoice.name;
  }
  if ('speechSynthesis' in window) { loadVoices(); window.speechSynthesis.onvoiceschanged = loadVoices; }
  voiceSelect.onchange = () => { preferredVoice = (window.speechSynthesis.getVoices() || []).find((v) => v.name === voiceSelect.value) || preferredVoice; speakArchie('Отлично, погнали!'); };
  rateToggleBtn.onclick = () => { rateIdx = (rateIdx + 1) % rateSteps.length; rateToggleBtn.textContent = `⚡ Темп: ${rateSteps[rateIdx]}x`; };

  function setSpeakingUi(on) { if (archieSvg) archieSvg.classList.toggle('is-speaking', on); if (archieBubbleBox) archieBubbleBox.classList.toggle('is-speaking-ui', on); }
  function setArchiePose(c) { if (archieSvg) archieSvg.className = 'archie-svg ' + c + (archieSvg.classList.contains('is-speaking') ? ' is-speaking' : ''); }
  function stopSpeech() { if (speakTimer) { clearTimeout(speakTimer); speakTimer = null; } setSpeakingUi(false); try { archieAudio.pause(); } catch (_) {} if ('speechSynthesis' in window && window.speechSynthesis.speaking) try { window.speechSynthesis.cancel(); } catch (_) {} }

  function speakBrowser(text, onDone = null) {
    if (!('speechSynthesis' in window) || !text) { if (onDone) onDone(); return; }
    if (speakTimer) { clearTimeout(speakTimer); speakTimer = null; }
    let fin = false; const finish = () => { if (!fin) { fin = true; setSpeakingUi(false); if (onDone) onDone(); } };
    const run = () => { try { const u = new SpeechSynthesisUtterance(text); u.lang = 'ru-RU'; u.rate = rateSteps[rateIdx]; u.pitch = 1.0; if (preferredVoice) u.voice = preferredVoice; u.onstart = () => setSpeakingUi(true); u.onend = finish; u.onerror = finish; window.__iskraUtter = u; window.speechSynthesis.speak(u); } catch (_) { finish(); } };
    try { if (window.speechSynthesis.speaking) { window.speechSynthesis.cancel(); speakTimer = setTimeout(run, 20); } else run(); } catch (_) { finish(); }
  }

  async function playClipSequence(urls, reqId) {
    for (const url of urls) {
      if (reqId !== speakReqId || !soundEnabled) return;
      await new Promise((resolve, reject) => {
        archieAudio.onended = () => { setSpeakingUi(false); resolve(); }; archieAudio.onerror = () => { setSpeakingUi(false); reject(new Error('audio err')); };
        archieAudio.pause(); archieAudio.src = url; archieAudio.playbackRate = rateSteps[rateIdx] >= 1.4 ? 1.14 : 1.0;
        archieAudio.play().then(() => { audioUnlocked = true; if (audioUnlockBanner) audioUnlockBanner.style.display = 'none'; }).catch(reject);
      });
    }
  }
  function isAutoplayBlocked(err) { const m = String(err && (err.name || err.message) || '').toLowerCase(); return m.includes('notallowed') || m.includes('interact') || m.includes('allowed'); }

  async function speakArchie(text, staticUrl = null, nameUrl = null, onDone = null) {
    if (!soundEnabled || !text) { if (onDone) setTimeout(onDone, 2200); return; }
    const reqId = ++speakReqId, seq = [];
    if (nameUrl) seq.push(nameUrl); if (staticUrl) seq.push(staticUrl);
    if (seq.length) {
      try { await playClipSequence(seq, reqId); if (reqId === speakReqId && onDone) onDone(); return; }
      catch (err) { if (reqId !== speakReqId) return; if (isAutoplayBlocked(err)) { pendingBlockedSpeech = { text, staticUrl, nameUrl, onDone }; if (audioUnlockBanner) audioUnlockBanner.style.display = 'inline-flex'; return; } }
    }
    if (ttsActive === null) await metaReady; if (reqId !== speakReqId) return;
    if (ttsActive) {
      try { await playClipSequence([`/api/tts?text=${encodeURIComponent(text)}`], reqId); if (reqId === speakReqId && onDone) onDone(); return; }
      catch (err) { if (reqId !== speakReqId) return; if (isAutoplayBlocked(err)) { pendingBlockedSpeech = { text, staticUrl, nameUrl, onDone }; if (audioUnlockBanner) audioUnlockBanner.style.display = 'inline-flex'; return; } }
    }
    speakBrowser(text, onDone);
  }

  document.getElementById('soundToggleBtn').onclick = (e) => { soundEnabled = !soundEnabled; e.target.textContent = soundEnabled ? '🔊 Звук: ВКЛ' : '🔇 Звук: ВЫКЛ'; if (soundEnabled) unlockAudioNow(); else stopSpeech(); };
  function escapeHtml(s) { return String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }

  const stageEl = document.getElementById('stageContent'), phaseBadge = document.getElementById('phaseBadge'), archieQuip = document.getElementById('archieQuip');
  const playersList = document.getElementById('playersList'), playersCount = document.getElementById('playersCount'), lobbySettings = document.getElementById('lobbySettings');
  const timerDisplay = document.getElementById('timerDisplay'), settingCat = document.getElementById('settingCategory'), settingTone = document.getElementById('settingTone'), settingRounds = document.getElementById('settingRounds'), settingMegaBank = document.getElementById('settingMegaBank');

  function sendSettings() { socket.emit('host:settings', { code: roomCode, category: settingCat.value, tone: settingTone.value, roundsCount: settingRounds.value, useMegaBank: settingMegaBank ? settingMegaBank.checked : true }); }
  settingCat.onchange = sendSettings; settingTone.onchange = sendSettings; settingRounds.onchange = sendSettings; if (settingMegaBank) settingMegaBank.onchange = sendSettings;
  document.getElementById('startGameBtn').onclick = () => { unlockAudioNow(); socket.emit('host:start', { code: roomCode }); };
  document.getElementById('restartBtn').onclick = () => { unlockAudioNow(); socket.emit('host:restart', { code: roomCode }); };

  setInterval(() => {
    if (!currentDeadline || !currentDurationMs) { timerDisplay.textContent = ''; if (timerProgress) timerProgress.style.width = '0%'; return; }
    const leftMs = Math.max(0, currentDeadline - Date.now()), left = Math.ceil(leftMs / 1000);
    timerDisplay.textContent = left <= 0 ? '⏱ 0:00' : (left >= 60 ? `⏱ ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}` : `⏱ ${left} с`);
    if (timerProgress) timerProgress.style.width = `${Math.min(100, (leftMs / currentDurationMs) * 100)}%`;
  }, 150);

  socket.on('connect', () => { socket.emit('tv:join', { code: roomCode }); });
  socket.on('tv:voice_clip', ({ dataUrl }) => { if (soundEnabled && dataUrl) try { stopSpeech(); playerVoiceAudio.src = dataUrl; playerVoiceAudio.play().catch(() => {}); } catch (_) {} });
  socket.on('room:error', ({ message }) => { stageEl.innerHTML = `<div class='card' style='border-color:var(--red);'><h3>Доступ закрыт</h3><p>${escapeHtml(message)}</p><a href='/#buy' class='btn btn-primary btn-sm'>Оформить доступ</a></div>`; });

  socket.on('room:state', (state) => {
    currentDeadline = state.deadline; currentDurationMs = state.durationMs || 0; archieQuip.textContent = state.quip; playersCount.textContent = state.players.length;
    heatPercent.textContent = `${state.partyHeat || 15}%`; heatFill.style.width = `${state.partyHeat || 15}%`;
    heatCaption.textContent = state.partyHeat >= 80 ? '🔥 Разрыв вечеринки!' : (state.partyHeat >= 45 ? '🥂 Пошла жара и тосты!' : '🎄 Разогреваемся');

    feedList.innerHTML = '';
    (state.feed || []).forEach((f) => { const d = document.createElement('div'); d.className = 'feed-item'; d.innerHTML = `<span>${escapeHtml(f.text)}</span><span style="opacity:0.55;font-size:0.76rem;">${escapeHtml(f.time)}</span>`; feedList.appendChild(d); });

    if (state.phase !== lastPhase) {
      tvStageBox.classList.remove('flash-correct', 'flash-wrong');
      if (state.phase === 'ANSWERING') { playBeep(620, 0.12, 'triangle'); spawnFloatingEmoji('⚡', 3); }
      if (state.phase === 'REVEAL' && state.lastAnswerInfo?.correct) { playBeep(820, 0.24, 'sine'); tvStageBox.classList.add('flash-correct'); spawnConfetti(85); spawnFloatingEmoji('🥂', 5); }
      if (state.phase === 'REVEAL' && state.lastAnswerInfo && !state.lastAnswerInfo.correct) { playBeep(195, 0.28, 'sawtooth'); tvStageBox.classList.add('flash-wrong'); spawnFloatingEmoji('💀', 4); }
      if (state.phase === 'FINALE') { playBeep(880, 0.35, 'sine'); spawnConfetti(150); spawnFloatingEmoji('🏆', 6); }
      lastPhase = state.phase;
    }

    if (state.phase === 'LOBBY') setArchiePose('state-idle');
    else if (state.phase === 'READING' || state.phase === 'COUNTDOWN') setArchiePose('state-question');
    else if (state.phase === 'QUESTION') setArchiePose(state.lastAnswerInfo && !state.lastAnswerInfo.correct ? 'state-wrong' : 'state-question');
    else if (state.phase === 'ANSWERING') setArchiePose('state-answering');
    else if (state.phase === 'REVEAL') setArchiePose(state.lastAnswerInfo?.correct ? 'state-correct' : 'state-wrong');
    else if (state.phase === 'FINALE') setArchiePose('state-finale');

    if (state.phase === 'COUNTDOWN' && state.countdownValue && state.countdownValue !== lastCountdownShown) {
      lastCountdownShown = state.countdownValue;
      playBeep(state.countdownValue === 3 ? 440 : state.countdownValue === 2 ? 540 : 660, 0.14, 'triangle');
      if (hasCountdownAudio) playClipSequence([`/audio/cd_${state.countdownValue}.mp3`], ++speakReqId).catch(() => {});
      else if (state.countdownValue === 3) speakArchie('Три! Два! Один! Жмите!');
    }
    if (state.phase !== 'COUNTDOWN') lastCountdownShown = 0;

    if (state.quipId && state.quipId !== lastQuipId) {
      lastQuipId = state.quipId;
      if (state.phase === 'READING') { const sr = state.currentRound; speakArchie(state.quip, state.quipAudioUrl, null, () => socket.emit('tv:reading_done', { code: roomCode, round: sr })); }
      else if (state.phase === 'QUESTION' && state.quip === 'ЖМИ НА КНОПКУ!') { playBeep(920, 0.22, 'sine'); if (hasCountdownAudio) playClipSequence(['/audio/cd_go.mp3'], ++speakReqId).catch(() => {}); }
      else if (state.phase !== 'COUNTDOWN') speakArchie(state.quip, state.quipAudioUrl, state.quipNameAudioUrl);
    }

    settingCat.value = state.category; settingTone.value = state.tone; settingRounds.value = String(state.roundsCount);
    if (settingMegaBank) settingMegaBank.checked = state.useMegaBank !== false;
    lobbySettings.style.display = state.phase === 'LOBBY' ? 'block' : 'none'; inGameWidget.style.display = state.phase === 'LOBBY' ? 'none' : 'block';
    readyCounterBadge.style.display = state.phase === 'REVEAL' ? 'inline' : 'none'; readyCounterBadge.textContent = `Готовы: ${state.readyCount}/${state.players.length}`;

    const maxS = Math.max(100, ...state.players.map((p) => p.score)); playersList.innerHTML = '';
    if (!state.players.length) playersList.innerHTML = '<div style="color:var(--muted);font-size:0.9rem;">Пока никого нет. Заходите на /play</div>';
    else state.players.forEach((p, idx) => {
      const r = document.createElement('div'); r.className = 'player-row' + (p.id === state.answeringPlayerId ? ' answering' : '');
      const conn = p.connected === false ? ' 🔌' : '', mark = state.phase === 'REVEAL' ? (p.ready ? ' ✅' : ' ⏳') : (p.id === state.answeringPlayerId ? ' 🎙️' : (p.lockedOut ? ' ❌' : ''));
      r.innerHTML = `<div style="flex:1;padding-right:10px;"><div><strong>${idx + 1}. ${escapeHtml(p.avatar)} ${escapeHtml(p.name)}</strong>${mark}${conn}</div><div class="player-score-bar"><div class="player-score-fill" style="width:${Math.min(100, Math.round((p.score / maxS) * 100))}%;"></div></div></div><div style="font-weight:900;color:var(--cyan);font-size:1.05rem;">${p.score}</div>`;
      playersList.appendChild(r);
    });

    if (state.phase === 'LOBBY') {
      phaseBadge.textContent = '🎄 СБОР КОМПАНИИ';
      stageEl.innerHTML = `<h2 style="font-size:1.75rem;margin:6px 0 10px;">Подключайтесь с телефонов!</h2><div style="display:flex;align-items:center;justify-content:center;gap:18px;flex-wrap:wrap;"><img src="https://api.qrserver.com/v1/create-qr-code/?size=130x130&data=${encodeURIComponent(window.location.origin + '/play/' + roomCode)}" alt="QR" style="border-radius:12px;background:#fff;padding:6px;" /><p style="color:var(--muted);font-size:1rem;text-align:left;">1. Наведите камеру на QR<br/>или откройте <strong style="color:var(--cyan);">${window.location.origin}/play</strong><br/>2. Введите код: <strong style="color:var(--accent);font-size:1.35rem;">${roomCode}</strong></p></div>`;
    } else if (state.phase === 'READING') {
      phaseBadge.textContent = `РАУНД ${state.currentRound} ИЗ ${state.totalRounds}`;
      stageEl.innerHTML = `<h2 style="font-size:clamp(1.35rem,2.3vw,2.05rem);line-height:1.25;margin:6px 0 14px;">${escapeHtml(state.question.question)}</h2><div style="color:var(--gold);font-weight:700;font-size:1.05rem;">🎧 Слушайте Арчи — кнопки откроются после отсчёта!</div>`;
    } else if (state.phase === 'COUNTDOWN') {
      phaseBadge.textContent = `РАУНД ${state.currentRound} ИЗ ${state.totalRounds}`;
      stageEl.innerHTML = `<h2 style="font-size:clamp(1.25rem,2.1vw,1.85rem);line-height:1.25;margin:4px 0 14px;">${escapeHtml(state.question.question)}</h2><div key="cd-${state.countdownValue}" class="countdown-num">${state.countdownValue}</div>`;
    } else if (state.phase === 'QUESTION' || state.phase === 'ANSWERING') {
      phaseBadge.textContent = `РАУНД ${state.currentRound} ИЗ ${state.totalRounds}`;
      const ansP = state.players.find((p) => p.id === state.answeringPlayerId);
      stageEl.innerHTML = `<h2 style="font-size:clamp(1.35rem,2.3vw,2.05rem);line-height:1.25;margin:6px 0 14px;">${escapeHtml(state.question.question)}</h2>` +
        (ansP ? `<div class="card" style="background:rgba(251,191,36,0.14);border-color:var(--gold);padding:12px;"><strong>${escapeHtml(ansP.avatar)} ${escapeHtml(ansP.name)}</strong> отвечает голосом...<div style="display:flex;gap:10px;justify-content:center;margin-top:10px;"><button id="judgeOkBtn" class="btn btn-primary btn-sm" style="background:#16a34a;">✅ Засчитать (+100)</button><button id="judgeNoBtn" class="btn btn-secondary btn-sm">❌ Мимо (−20)</button></div></div>` : `<div style="color:var(--cyan);font-weight:700;font-size:1.05rem;">🔴 Кнопка открыта! Жмите быстрее!</div>`);
      const jOk = document.getElementById('judgeOkBtn'), jNo = document.getElementById('judgeNoBtn');
      if (jOk) jOk.onclick = () => { unlockAudioNow(); socket.emit('host:judge', { code: roomCode, accept: true }); };
      if (jNo) jNo.onclick = () => { unlockAudioNow(); socket.emit('host:judge', { code: roomCode, accept: false }); };
    } else if (state.phase === 'REVEAL') {
      phaseBadge.textContent = `ИТОГ РАУНДА ${state.currentRound}`;
      const info = state.lastAnswerInfo, canO = info && !info.correct && info.playerId;
      stageEl.innerHTML = `<div class="card" style="background:rgba(56,189,248,0.1);border-color:var(--cyan);margin-bottom:10px;padding:14px;"><div style="font-size:0.78rem;color:var(--cyan);font-weight:700;text-transform:uppercase;">Верный ответ</div><div style="font-size:1.55rem;font-weight:900;margin:2px 0;">${escapeHtml(state.question.displayAnswer)}</div><div style="color:var(--muted);font-size:0.9rem;">${escapeHtml(state.question.fact)}</div></div>` +
        (info ? `<div style="margin-bottom:10px;color:${info.correct ? '#86efac' : '#fca5a5'};font-weight:600;">${info.playerName ? `${escapeHtml(info.playerName)}: «${escapeHtml(info.text)}»` : escapeHtml(info.text)}</div>` : '') +
        `<div style="margin-bottom:10px;color:var(--green);font-size:0.9rem;font-weight:700;">👍 Жмите «ГОТОВ» на телефонах (${state.readyCount}/${state.players.length}) — или вручную:</div>` +
        `<div style="display:flex;gap:10px;justify-content:center;flex-wrap:wrap;"><button id="nextRoundBtn" class="btn btn-primary btn-sm">Следующий вопрос →</button>${canO ? `<button id="overrideBtn" class="btn btn-secondary btn-sm">Засчитать вручную</button>` : ''}</div>`;
      document.getElementById('nextRoundBtn').onclick = () => { unlockAudioNow(); socket.emit('host:next', { code: roomCode }); };
      const ov = document.getElementById('overrideBtn'); if (ov) ov.onclick = () => { unlockAudioNow(); socket.emit('host:override', { code: roomCode, accept: true }); };
    } else if (state.phase === 'FINALE') {
      phaseBadge.textContent = '🥂 ФИНАЛ ШОУ'; const top = state.players[0];
      stageEl.innerHTML = `<h2 style="font-size:1.9rem;margin:6px 0 10px;">🏆 Чемпион вечера</h2>` + (top ? `<div class="card" style="background:linear-gradient(135deg,rgba(251,191,36,0.22),rgba(239,68,68,0.18));border-color:var(--gold);margin-bottom:14px;padding:14px;"><div style="font-size:2rem;">${escapeHtml(top.avatar)} ${escapeHtml(top.name)}</div><div style="font-size:1.25rem;font-weight:800;color:var(--gold);">${top.score} баллов</div></div>` : '<p>Игроки не набрали баллов.</p>') + `<button id="playAgainBtn" class="btn btn-primary">Сыграть ещё раз 🎄</button>`;
      document.getElementById('playAgainBtn').onclick = () => { unlockAudioNow(); socket.emit('host:restart', { code: roomCode }); };
    }
  });
})();
