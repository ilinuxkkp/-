(function () {
  const socket = io(), parts = window.location.pathname.split('/').filter(Boolean);
  const prefilledCode = parts[0] === 'play' && parts[1] ? parts[1].toUpperCase() : '';
  const joinScreen = document.getElementById('joinScreen'), padScreen = document.getElementById('padScreen');
  const joinCode = document.getElementById('joinCode'), joinName = document.getElementById('joinName'), joinError = document.getElementById('joinError');
  const scoreBadge = document.getElementById('playerScoreBadge'), connBadge = document.getElementById('connStatusBadge'), leaveBtn = document.getElementById('leaveRoomBtn');
  const padQuestion = document.getElementById('padQuestion'), buzzerArea = document.getElementById('buzzerArea'), bigBuzzer = document.getElementById('bigBuzzer'), buzzerHint = document.getElementById('buzzerHint');
  const readyArea = document.getElementById('readyArea'), readyAnswerTitle = document.getElementById('readyAnswerTitle'), readyNextBtn = document.getElementById('readyNextBtn'), readyProgressText = document.getElementById('readyProgressText');
  const answerArea = document.getElementById('answerArea'), answerInput = document.getElementById('answerInput'), voiceBtn = document.getElementById('voiceBtn'), voiceStatus = document.getElementById('voiceStatus');

  const SESSION_KEY = 'iskra_player_session';
  let saved = null;
  try { saved = JSON.parse(localStorage.getItem(SESSION_KEY) || 'null'); } catch (_) {}

  let myId = (saved && saved.playerId) || ('p_' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36));
  let selectedAvatar = (saved && saved.avatar) || '🎄';
  let currentCode = prefilledCode || (saved && saved.code) || '';
  let myName = (saved && saved.name) || '';
  let hasJoined = false, autoJoining = false, activeRec = null, isListening = false, answeredSent = false;

  if (currentCode) joinCode.value = currentCode;
  if (myName) joinName.value = myName;

  document.querySelectorAll('.avatar-opt').forEach((btn) => {
    btn.classList.toggle('selected', btn.textContent === selectedAvatar);
    btn.onclick = () => {
      document.querySelectorAll('.avatar-opt').forEach((b) => b.classList.remove('selected'));
      btn.classList.add('selected'); selectedAvatar = btn.textContent;
    };
  });

  function saveSession() {
    try { localStorage.setItem(SESSION_KEY, JSON.stringify({ code: currentCode, name: myName, avatar: selectedAvatar, playerId: myId })); } catch (_) {}
  }

  function joinRoom(isAuto = false) {
    autoJoining = isAuto;
    socket.emit('player:join', { code: currentCode, name: myName, avatar: selectedAvatar, playerId: myId });
  }

  // Если игрок уже входил в эту комнату (обновил страницу или проснулся телефон) — возвращаем сразу
  if (saved && saved.code && saved.name && (!prefilledCode || prefilledCode === saved.code)) {
    joinRoom(true);
  }

  document.getElementById('joinForm').onsubmit = (e) => {
    e.preventDefault(); joinError.textContent = '';
    currentCode = joinCode.value.trim().toUpperCase();
    myName = joinName.value.trim();
    if (!currentCode || !myName) return;
    joinRoom(false);
  };

  socket.on('connect', () => {
    if (connBadge) { connBadge.textContent = '🟢'; connBadge.style.color = '#86efac'; }
    if (hasJoined && currentCode) joinRoom(true);
  });
  socket.on('disconnect', () => {
    if (connBadge) { connBadge.textContent = '🟡'; connBadge.style.color = '#fde047'; }
  });

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && hasJoined && currentCode) {
      if (!socket.connected) socket.connect();
      else socket.emit('player:sync', { code: currentCode });
    }
  });
  window.addEventListener('pageshow', () => {
    if (hasJoined && currentCode) {
      if (!socket.connected) socket.connect();
      else socket.emit('player:sync', { code: currentCode });
    }
  });

  socket.on('player:error', ({ message }) => {
    if (autoJoining) {
      autoJoining = false; hasJoined = false;
      try { localStorage.removeItem(SESSION_KEY); } catch (_) {}
      joinScreen.style.display = 'block'; padScreen.style.display = 'none';
      if (scoreBadge) scoreBadge.style.display = 'none';
      if (connBadge) connBadge.style.display = 'none';
      if (leaveBtn) leaveBtn.style.display = 'none';
      return;
    }
    joinError.textContent = message;
  });

  socket.on('player:joined', ({ playerId, code }) => {
    myId = playerId; currentCode = code; hasJoined = true; autoJoining = false;
    saveSession();
    joinScreen.style.display = 'none'; padScreen.style.display = 'block';
    if (scoreBadge) scoreBadge.style.display = 'inline';
    if (connBadge) connBadge.style.display = 'inline';
    if (leaveBtn) leaveBtn.style.display = 'inline-flex';
  });

  if (leaveBtn) {
    leaveBtn.onclick = () => {
      if (currentCode) socket.emit('player:leave', { code: currentCode });
      hasJoined = false;
      try { localStorage.removeItem(SESSION_KEY); } catch (_) {}
      padScreen.style.display = 'none'; joinScreen.style.display = 'block';
      scoreBadge.style.display = 'none'; connBadge.style.display = 'none'; leaveBtn.style.display = 'none';
    };
  }

  function sendAnswer(text) {
    const clean = String(text || '').trim();
    if (!clean || answeredSent) return;
    answeredSent = true; stopVoice(false);
    socket.emit('player:answer', { code: currentCode, text: clean }); answerInput.value = '';
  }
  bigBuzzer.onclick = () => { if (navigator.vibrate) navigator.vibrate(40); socket.emit('player:buzz', { code: currentCode }); };
  readyNextBtn.onclick = () => { if (navigator.vibrate) navigator.vibrate(25); socket.emit('player:ready', { code: currentCode }); };
  document.getElementById('answerForm').onsubmit = (e) => { e.preventDefault(); sendAnswer(answerInput.value); };

  const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
  function stopVoice(shouldSend = false) {
    isListening = false; if (activeRec) { try { activeRec.stop(); } catch (_) {} activeRec = null; }
    voiceBtn.textContent = '🎙️ Нажать и сказать голосом'; voiceBtn.className = 'btn btn-cyan';
    if (shouldSend && answerInput.value.trim()) sendAnswer(answerInput.value);
  }
  voiceBtn.onclick = () => {
    if (isListening) { stopVoice(true); return; }
    if (!window.isSecureContext) { voiceStatus.textContent = 'Микрофон работает только по https://. Используйте 🎤 на клавиатуре.'; voiceStatus.style.color = '#fca5a5'; return; }
    if (!SpeechRec) { voiceStatus.textContent = 'Нажмите 🎤 прямо на клавиатуре телефона.'; voiceStatus.style.color = '#fde68a'; answerInput.focus(); return; }
    try {
      const rec = new SpeechRec(); activeRec = rec; isListening = true;
      rec.lang = 'ru-RU'; rec.interimResults = true; rec.maxAlternatives = 1;
      voiceBtn.textContent = '🔴 Говорите... (нажмите чтобы отправить)'; voiceBtn.className = 'btn btn-primary';
      voiceStatus.textContent = 'Слушаю микрофон...'; voiceStatus.style.color = 'var(--cyan)';
      rec.onresult = (ev) => { let full = '', fin = false; for (let i = 0; i < ev.results.length; i++) { full += ev.results[i][0].transcript; if (ev.results[i].isFinal) fin = true; } answerInput.value = full.trim(); if (fin && full.trim()) sendAnswer(full); };
      rec.onerror = (ev) => { isListening = false; activeRec = null; voiceBtn.textContent = '🎙️ Нажать и сказать голосом'; voiceBtn.className = 'btn btn-cyan'; voiceStatus.textContent = `Используйте 🎤 на клавиатуре (${ev.error}).`; voiceStatus.style.color = '#fca5a5'; };
      rec.onend = () => { if (isListening) { isListening = false; activeRec = null; voiceBtn.textContent = '🎙️ Нажать и сказать голосом'; voiceBtn.className = 'btn btn-cyan'; if (answerInput.value.trim() && !answeredSent) sendAnswer(answerInput.value); } };
      rec.start();
    } catch (_) { isListening = false; voiceStatus.textContent = 'Используйте 🎤 на клавиатуре.'; }
  };

  socket.on('room:state', (state) => {
    if (!hasJoined) return;
    const me = state.players.find((p) => p.id === myId);
    if (me) scoreBadge.textContent = `${me.score} баллов`;
    if (state.phase !== 'ANSWERING') { answeredSent = false; if (isListening) stopVoice(false); }
    if (state.phase === 'LOBBY') {
      padQuestion.textContent = `Комната ${state.code}`; buzzerArea.style.display = 'block'; answerArea.style.display = 'none'; readyArea.style.display = 'none';
      bigBuzzer.disabled = true; buzzerHint.textContent = 'Вы в игре! Ждём старта на экране ТВ.';
    } else if (state.phase === 'QUESTION') {
      padQuestion.textContent = state.question ? state.question.question : ''; buzzerArea.style.display = 'block'; answerArea.style.display = 'none'; readyArea.style.display = 'none';
      if (me && me.lockedOut) { bigBuzzer.disabled = true; buzzerHint.textContent = 'Ваша попытка сгорела.'; } else { bigBuzzer.disabled = false; buzzerHint.textContent = 'Жмите на кнопку, если знаете ответ!'; }
    } else if (state.phase === 'ANSWERING') {
      padQuestion.textContent = state.question ? state.question.question : ''; readyArea.style.display = 'none';
      if (state.answeringPlayerId === myId) { buzzerArea.style.display = 'none'; answerArea.style.display = 'block'; }
      else { buzzerArea.style.display = 'block'; answerArea.style.display = 'none'; bigBuzzer.disabled = true; const o = state.players.find((p) => p.id === state.answeringPlayerId); buzzerHint.textContent = o ? `${o.name} отвечает...` : 'Кто-то отвечает...'; }
    } else if (state.phase === 'REVEAL') {
      padQuestion.textContent = `Раунд ${state.currentRound} из ${state.totalRounds}`; buzzerArea.style.display = 'none'; answerArea.style.display = 'none'; readyArea.style.display = 'block';
      readyAnswerTitle.textContent = `Ответ: ${state.question?.displayAnswer || ''}`;
      if (me && me.ready) { readyNextBtn.disabled = true; readyNextBtn.textContent = '✅ ВЫ ГОТОВЫ! ЖДЁМ ОСТАЛЬНЫХ...'; readyNextBtn.style.background = '#2b334d'; }
      else { readyNextBtn.disabled = false; readyNextBtn.textContent = '👍 ГОТОВ К СЛЕДУЮЩЕМУ!'; readyNextBtn.style.background = 'linear-gradient(135deg, #16a34a, #22c55e)'; }
      readyProgressText.textContent = `Готовы к следующему: ${state.readyCount} из ${state.players.length}`;
    } else if (state.phase === 'FINALE') {
      padQuestion.textContent = 'Шоу завершено!'; buzzerArea.style.display = 'block'; answerArea.style.display = 'none'; readyArea.style.display = 'none';
      bigBuzzer.disabled = true; buzzerHint.textContent = `Ваш итоговый счёт: ${me ? me.score : 0} баллов`;
    }
  });
})();