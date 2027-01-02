(function () {
  const socket = io(), parts = window.location.pathname.split('/').filter(Boolean);
  const prefilledCode = parts[0] === 'play' && parts[1] ? parts[1].toUpperCase() : '';
  const joinScreen = document.getElementById('joinScreen'), padScreen = document.getElementById('padScreen');
  const joinCode = document.getElementById('joinCode'), joinName = document.getElementById('joinName'), joinError = document.getElementById('joinError');
  const scoreBadge = document.getElementById('playerScoreBadge'), connBadge = document.getElementById('connStatusBadge'), leaveBtn = document.getElementById('leaveRoomBtn');
  const presetBlock = document.getElementById('presetBlock'), customBlock = document.getElementById('customBlock'), presetGrid = document.getElementById('presetNamesGrid'), themeHint = document.getElementById('themeNameHint');
  const randomNameBtn = document.getElementById('randomNameBtn'), toggleCustomBtn = document.getElementById('toggleCustomBtn'), backToPresetsBtn = document.getElementById('backToPresetsBtn');
  const padQuestion = document.getElementById('padQuestion'), buzzerArea = document.getElementById('buzzerArea'), bigBuzzer = document.getElementById('bigBuzzer'), buzzerHint = document.getElementById('buzzerHint');
  const readyArea = document.getElementById('readyArea'), readyAnswerTitle = document.getElementById('readyAnswerTitle'), readyNextBtn = document.getElementById('readyNextBtn'), readyProgressText = document.getElementById('readyProgressText');
  const answerArea = document.getElementById('answerArea'), voiceBtn = document.getElementById('voiceBtn'), voiceBtnLabel = document.getElementById('voiceBtnLabel'), voiceTranscript = document.getElementById('voiceTranscript'), voiceStatus = document.getElementById('voiceStatus');

  const SESSION_KEY = 'iskra_player_session'; let saved = null;
  try { saved = JSON.parse(localStorage.getItem(SESSION_KEY) || 'null'); } catch (_) {}
  let myId = saved?.playerId || ('p_' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36));
  let selectedAvatar = saved?.avatar || '🎄', currentCode = prefilledCode || saved?.code || '', myName = saved?.name || '', selectedNameId = saved?.nameId || null;
  let customMode = false, activeCategory = 'holiday', themedNamesMap = {}, catTitles = {}, sttActive = false;
  let hasJoined = false, autoJoining = false, answeredSent = false;
  let activeRec = null, mediaRec = null, mediaStream = null, audioChunks = [], isListening = false, recTimer = null, autoStopTimer = null;

  if (currentCode) joinCode.value = currentCode; if (myName) joinName.value = myName;

  function renderPresets(cat) {
    const list = themedNamesMap[cat] || themedNamesMap.holiday || [];
    themeHint.textContent = catTitles[cat] ? `(${catTitles[cat]})` : ''; presetGrid.innerHTML = ''; if (!list.length) return;
    let found = list.find((x) => x.id === selectedNameId); if (!found) { found = list[Math.floor(Math.random() * list.length)]; selectedNameId = found.id; }
    list.forEach((item) => {
      const b = document.createElement('button'); b.type = 'button'; b.className = 'preset-name-btn' + (item.id === selectedNameId ? ' selected' : '');
      b.innerHTML = `<span>${item.icon}</span><span>${item.name}</span>`; b.onclick = () => { selectedNameId = item.id; renderPresets(cat); }; presetGrid.appendChild(b);
    });
  }
  async function detectRoomCategory(code) {
    const clean = String(code || '').trim().toUpperCase(); if (clean.length < 3) return;
    try { const r = await fetch(`/api/rooms/${clean}`); if (r.ok) { const st = await r.json(); if (st.category) { activeCategory = st.category === 'all' ? 'holiday' : st.category; renderPresets(activeCategory); } } } catch (_) {}
  }
  fetch('/api/meta').then((r) => r.json()).then((m) => {
    themedNamesMap = m.themedNames || {}; sttActive = !!m.sttActive; (m.categories || []).forEach((c) => { catTitles[c.id] = c.title; });
    renderPresets(activeCategory); if (joinCode.value.trim().length >= 3) detectRoomCategory(joinCode.value);
  }).catch(() => {});

  joinCode.addEventListener('input', () => { if (joinCode.value.trim().length >= 4) detectRoomCategory(joinCode.value); });
  randomNameBtn.onclick = () => { const l = themedNamesMap[activeCategory] || themedNamesMap.holiday || []; if (l.length) { selectedNameId = l[Math.floor(Math.random() * l.length)].id; renderPresets(activeCategory); } };
  toggleCustomBtn.onclick = () => { customMode = true; presetBlock.style.display = 'none'; customBlock.style.display = 'block'; joinName.focus(); };
  backToPresetsBtn.onclick = () => { customMode = false; customBlock.style.display = 'none'; presetBlock.style.display = 'block'; };
  document.querySelectorAll('.avatar-opt').forEach((btn) => { btn.classList.toggle('selected', btn.textContent === selectedAvatar); btn.onclick = () => { document.querySelectorAll('.avatar-opt').forEach((b) => b.classList.remove('selected')); btn.classList.add('selected'); selectedAvatar = btn.textContent; }; });

  function saveSession() { try { localStorage.setItem(SESSION_KEY, JSON.stringify({ code: currentCode, name: myName, avatar: selectedAvatar, playerId: myId, nameId: selectedNameId })); } catch (_) {} }
  function joinRoom(isAuto = false) { autoJoining = isAuto; socket.emit('player:join', { code: currentCode, name: myName, avatar: selectedAvatar, playerId: myId, nameId: customMode ? null : selectedNameId }); }
  if (saved?.code && saved?.name && (!prefilledCode || prefilledCode === saved.code)) joinRoom(true);

  document.getElementById('joinForm').onsubmit = (e) => {
    e.preventDefault(); joinError.textContent = ''; currentCode = joinCode.value.trim().toUpperCase(); if (!currentCode) return;
    if (customMode) { myName = joinName.value.trim(); selectedNameId = null; if (!myName) { joinError.textContent = 'Введите имя!'; return; } }
    else { const l = themedNamesMap[activeCategory] || themedNamesMap.holiday || [], f = l.find((x) => x.id === selectedNameId) || l[0]; if (f) { myName = f.name; selectedAvatar = f.icon; selectedNameId = f.id; } else { myName = joinName.value.trim() || 'Гость'; selectedNameId = null; } }
    joinRoom(false);
  };

  socket.on('connect', () => { if (connBadge) { connBadge.textContent = '🟢'; connBadge.style.color = '#86efac'; } if (hasJoined && currentCode) joinRoom(true); });
  socket.on('disconnect', () => { if (connBadge) { connBadge.textContent = '🟡'; connBadge.style.color = '#fde047'; } });
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && hasJoined && currentCode) { if (!socket.connected) socket.connect(); else socket.emit('player:sync', { code: currentCode }); } });
  window.addEventListener('pageshow', () => { if (hasJoined && currentCode) { if (!socket.connected) socket.connect(); else socket.emit('player:sync', { code: currentCode }); } });

  socket.on('player:error', ({ message }) => {
    if (autoJoining) { autoJoining = false; hasJoined = false; try { localStorage.removeItem(SESSION_KEY); } catch (_) {} joinScreen.style.display = 'block'; padScreen.style.display = 'none'; scoreBadge.style.display = 'none'; connBadge.style.display = 'none'; leaveBtn.style.display = 'none'; return; }
    joinError.textContent = message;
  });
  socket.on('player:joined', ({ playerId, code }) => { myId = playerId; currentCode = code; hasJoined = true; autoJoining = false; saveSession(); joinScreen.style.display = 'none'; padScreen.style.display = 'block'; scoreBadge.style.display = 'inline'; connBadge.style.display = 'inline'; leaveBtn.style.display = 'inline-flex'; });
  if (leaveBtn) leaveBtn.onclick = () => { if (currentCode) socket.emit('player:leave', { code: currentCode }); hasJoined = false; try { localStorage.removeItem(SESSION_KEY); } catch (_) {} padScreen.style.display = 'none'; joinScreen.style.display = 'block'; scoreBadge.style.display = 'none'; connBadge.style.display = 'none'; leaveBtn.style.display = 'none'; };

  function resetMicUi() { isListening = false; if (recTimer) { clearInterval(recTimer); recTimer = null; } if (autoStopTimer) { clearTimeout(autoStopTimer); autoStopTimer = null; } voiceBtn.classList.remove('recording'); voiceBtn.disabled = false; voiceBtnLabel.textContent = 'НАЖМИ И ГОВОРИ'; }
  function cleanupAudio() {
    if (activeRec) { try { activeRec.onend = null; activeRec.stop(); } catch (_) {} activeRec = null; }
    if (mediaRec && mediaRec.state !== 'inactive') { try { mediaRec.onstop = null; mediaRec.stop(); } catch (_) {} } mediaRec = null;
    if (mediaStream) { try { mediaStream.getTracks().forEach((t) => t.stop()); } catch (_) {} mediaStream = null; } resetMicUi();
  }
  function sendTextAnswer(text) { const c = String(text || '').trim(); if (!c || answeredSent) return; answeredSent = true; cleanupAudio(); socket.emit('player:answer', { code: currentCode, text: c }); }

  async function uploadVoiceBlob(blob, mimeType) {
    if (answeredSent) return;
    voiceBtn.disabled = true; voiceBtn.classList.remove('recording'); voiceBtnLabel.textContent = 'ОТПРАВЛЯЮ...'; voiceStatus.textContent = 'Проверяем голос...'; voiceStatus.style.color = 'var(--cyan)';
    try {
      const dataUrl = await new Promise((res, rej) => { const r = new FileReader(); r.onloadend = () => res(r.result); r.onerror = rej; r.readAsDataURL(blob); });
      const res = await fetch('/api/voice-answer', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: currentCode, playerId: myId, audioBase64: String(dataUrl).split(',')[1] || '', mimeType }) });
      const data = await res.json().catch(() => ({})); if (!res.ok) throw new Error(data.error || 'Не удалось распознать');
      answeredSent = true; if (data.text) voiceTranscript.textContent = `«${data.text}»`; voiceStatus.textContent = data.mode === 'tv_judge' ? 'Голос отправлен на экран ТВ!' : 'Ответ принят!';
    } catch (err) { resetMicUi(); voiceStatus.textContent = `❌ ${err.message}. Нажмите кнопку и повторите!`; voiceStatus.style.color = '#fca5a5'; }
  }

  async function startMediaRecorder() {
    if (!navigator.mediaDevices?.getUserMedia) { voiceStatus.textContent = 'Откройте сайт по https:// ссылке!'; voiceStatus.style.color = '#fca5a5'; return; }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true }); mediaStream = stream;
      const mime = (window.MediaRecorder?.isTypeSupported && ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'].find((c) => MediaRecorder.isTypeSupported(c))) || '';
      mediaRec = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream);
      const actualMime = mediaRec.mimeType || mime || 'audio/webm'; audioChunks = []; isListening = true;
      voiceBtn.classList.add('recording'); voiceBtnLabel.textContent = 'ГОВОРИ... (ЖМИ ЧТОБЫ СДАТЬ)'; voiceTranscript.textContent = '';
      let sec = 0; voiceStatus.textContent = '🔴 Идёт запись: 0 с'; voiceStatus.style.color = '#fca5a5';
      recTimer = setInterval(() => { sec++; voiceStatus.textContent = `🔴 Идёт запись: ${sec} с`; }, 1000);
      mediaRec.ondataavailable = (e) => { if (e.data && e.data.size > 0) audioChunks.push(e.data); };
      mediaRec.onstop = () => {
        const blob = new Blob(audioChunks, { type: actualMime });
        if (mediaStream) { try { mediaStream.getTracks().forEach((t) => t.stop()); } catch (_) {} mediaStream = null; }
        if (recTimer) { clearInterval(recTimer); recTimer = null; } if (autoStopTimer) { clearTimeout(autoStopTimer); autoStopTimer = null; } isListening = false;
        if (blob.size < 400) { resetMicUi(); voiceStatus.textContent = 'Слишком тихо. Нажмите и говорите чётче!'; return; }
        uploadVoiceBlob(blob, actualMime);
      };
      mediaRec.start(); autoStopTimer = setTimeout(() => { if (mediaRec && mediaRec.state === 'recording') mediaRec.stop(); }, 8000);
    } catch (_) { cleanupAudio(); voiceStatus.textContent = 'Нет доступа к микрофону! Нажмите 🔒 вверху → Микрофон → Разрешить.'; voiceStatus.style.color = '#fca5a5'; }
  }

  const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
  function startSpeechRecognition() {
    let lastWords = '';
    try {
      const rec = new SpeechRec(); activeRec = rec; isListening = true; rec.lang = 'ru-RU'; rec.interimResults = true; rec.maxAlternatives = 1;
      voiceBtn.classList.add('recording'); voiceBtnLabel.textContent = 'СЛУШАЮ... (ЖМИ ЧТОБЫ СДАТЬ)'; voiceTranscript.textContent = ''; voiceStatus.textContent = '🔴 Говорите громко в микрофон...'; voiceStatus.style.color = 'var(--cyan)';
      rec.onresult = (ev) => { let f = '', fin = false; for (let i = 0; i < ev.results.length; i++) { f += ev.results[i][0].transcript; if (ev.results[i].isFinal) fin = true; } lastWords = f.trim(); voiceTranscript.textContent = lastWords ? `«${lastWords}»` : ''; if (fin && lastWords) sendTextAnswer(lastWords); };
      rec.onerror = (ev) => { cleanupAudio(); if (ev.error === 'not-allowed') { voiceStatus.textContent = 'Разрешите микрофон (🔒 вверху)!'; voiceStatus.style.color = '#fca5a5'; } else startMediaRecorder(); };
      rec.onend = () => { if (isListening) { isListening = false; activeRec = null; resetMicUi(); if (lastWords && !answeredSent) sendTextAnswer(lastWords); else voiceStatus.textContent = 'Не расслышал — нажмите ещё раз!'; } };
      rec.start();
    } catch (_) { cleanupAudio(); startMediaRecorder(); }
  }

  voiceBtn.onclick = () => {
    if (answeredSent) return;
    if (isListening) { if (mediaRec && mediaRec.state === 'recording') { mediaRec.stop(); return; } if (activeRec) { const sp = voiceTranscript.textContent.replace(/[«»]/g, '').trim(); try { activeRec.stop(); } catch (_) {} if (sp) sendTextAnswer(sp); return; } return; }
    if (!window.isSecureContext) { voiceStatus.textContent = 'Микрофон работает только по https:// ссылке!'; voiceStatus.style.color = '#fca5a5'; return; }
    if (sttActive || !SpeechRec) startMediaRecorder(); else startSpeechRecognition();
  };

  bigBuzzer.onclick = () => { if (navigator.vibrate) navigator.vibrate(40); socket.emit('player:buzz', { code: currentCode }); };
  readyNextBtn.onclick = () => { if (navigator.vibrate) navigator.vibrate(25); socket.emit('player:ready', { code: currentCode }); };

  socket.on('room:state', (state) => {
    if (!hasJoined) return;
    const me = state.players.find((p) => p.id === myId); if (me) scoreBadge.textContent = `${me.score} баллов`;
    if (state.phase !== 'ANSWERING') { answeredSent = false; cleanupAudio(); voiceTranscript.textContent = ''; }
    if (state.phase === 'READING') {
      padQuestion.textContent = state.question ? state.question.question : ''; buzzerArea.style.display = 'block'; answerArea.style.display = 'none'; readyArea.style.display = 'none';
      bigBuzzer.disabled = true; bigBuzzer.textContent = '🎧'; buzzerHint.textContent = 'Слушайте Арчи! Кнопка откроется после отсчёта...';
    } else if (state.phase === 'COUNTDOWN') {
      padQuestion.textContent = state.question ? state.question.question : ''; buzzerArea.style.display = 'block'; answerArea.style.display = 'none'; readyArea.style.display = 'none';
      bigBuzzer.disabled = true; bigBuzzer.textContent = String(state.countdownValue || '...'); buzzerHint.textContent = 'Приготовьте палец! На старт...';
    } else if (state.phase === 'LOBBY') {
      bigBuzzer.textContent = 'ЖАТЬ!'; padQuestion.textContent = `Комната ${state.code}`; buzzerArea.style.display = 'block'; answerArea.style.display = 'none'; readyArea.style.display = 'none'; bigBuzzer.disabled = true; buzzerHint.textContent = 'Вы в игре! Ждём старта на экране ТВ.';
    } else if (state.phase === 'QUESTION') {
      if (bigBuzzer.textContent !== 'ЖАТЬ!' && !(me && me.lockedOut) && navigator.vibrate) navigator.vibrate([50, 30, 50]);
      bigBuzzer.textContent = 'ЖАТЬ!'; padQuestion.textContent = state.question ? state.question.question : ''; buzzerArea.style.display = 'block'; answerArea.style.display = 'none'; readyArea.style.display = 'none';
      if (me && me.lockedOut) { bigBuzzer.disabled = true; buzzerHint.textContent = 'Ваша попытка сгорела.'; } else { bigBuzzer.disabled = false; buzzerHint.textContent = 'Жмите на кнопку, если знаете ответ!'; }
    } else if (state.phase === 'ANSWERING') {
      padQuestion.textContent = state.question ? state.question.question : ''; readyArea.style.display = 'none';
      if (state.answeringPlayerId === myId) { buzzerArea.style.display = 'none'; answerArea.style.display = 'block'; if (!isListening && !answeredSent) { voiceStatus.textContent = 'Нажмите синий микрофон и чётко скажите ответ'; voiceStatus.style.color = 'var(--muted)'; } }
      else { buzzerArea.style.display = 'block'; answerArea.style.display = 'none'; bigBuzzer.disabled = true; const o = state.players.find((p) => p.id === state.answeringPlayerId); buzzerHint.textContent = o ? `${o.name} отвечает голосом...` : 'Кто-то отвечает...'; }
    } else if (state.phase === 'REVEAL') {
      padQuestion.textContent = `Раунд ${state.currentRound} из ${state.totalRounds}`; buzzerArea.style.display = 'none'; answerArea.style.display = 'none'; readyArea.style.display = 'block'; readyAnswerTitle.textContent = `Ответ: ${state.question?.displayAnswer || ''}`;
      if (me && me.ready) { readyNextBtn.disabled = true; readyNextBtn.textContent = '✅ ВЫ ГОТОВЫ! ЖДЁМ ОСТАЛЬНЫХ...'; readyNextBtn.style.background = '#2b334d'; }
      else { readyNextBtn.disabled = false; readyNextBtn.textContent = '👍 ГОТОВ К СЛЕДУЮЩЕМУ!'; readyNextBtn.style.background = 'linear-gradient(135deg,#16a34a,#22c55e)'; }
      readyProgressText.textContent = `Готовы к следующему: ${state.readyCount} из ${state.players.length}`;
    } else if (state.phase === 'FINALE') {
      padQuestion.textContent = 'Шоу завершено!'; buzzerArea.style.display = 'block'; answerArea.style.display = 'none'; readyArea.style.display = 'none'; bigBuzzer.disabled = true; buzzerHint.textContent = `Ваш итоговый счёт: ${me ? me.score : 0} баллов`;
    }
  });
})();
