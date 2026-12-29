(function () {
  const socket = io(), parts = window.location.pathname.split('/').filter(Boolean);
  const prefilledCode = parts[0] === 'play' && parts[1] ? parts[1].toUpperCase() : '';
  const joinScreen = document.getElementById('joinScreen'), padScreen = document.getElementById('padScreen');
  const joinCode = document.getElementById('joinCode'), joinName = document.getElementById('joinName'), joinError = document.getElementById('joinError');
  const scoreBadge = document.getElementById('playerScoreBadge'), padQuestion = document.getElementById('padQuestion');
  const buzzerArea = document.getElementById('buzzerArea'), bigBuzzer = document.getElementById('bigBuzzer'), buzzerHint = document.getElementById('buzzerHint');
  const readyArea = document.getElementById('readyArea'), readyAnswerTitle = document.getElementById('readyAnswerTitle'), readyNextBtn = document.getElementById('readyNextBtn'), readyProgressText = document.getElementById('readyProgressText');
  const answerArea = document.getElementById('answerArea'), answerInput = document.getElementById('answerInput'), voiceBtn = document.getElementById('voiceBtn'), voiceStatus = document.getElementById('voiceStatus');
  if (prefilledCode) joinCode.value = prefilledCode;
  let selectedAvatar = '🎄', myId = null, currentCode = '', activeRec = null, isListening = false, answeredSent = false;

  document.querySelectorAll('.avatar-opt').forEach((btn) => { btn.onclick = () => { document.querySelectorAll('.avatar-opt').forEach((b) => b.classList.remove('selected')); btn.classList.add('selected'); selectedAvatar = btn.textContent; }; });
  document.getElementById('joinForm').onsubmit = (e) => { e.preventDefault(); joinError.textContent = ''; currentCode = joinCode.value.trim().toUpperCase(); socket.emit('player:join', { code: currentCode, name: joinName.value.trim(), avatar: selectedAvatar }); };
  socket.on('player:error', ({ message }) => { joinError.textContent = message; });
  socket.on('player:joined', ({ playerId, code }) => { myId = playerId; currentCode = code; joinScreen.style.display = 'none'; padScreen.style.display = 'block'; scoreBadge.style.display = 'inline'; });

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
    if (!window.isSecureContext) { voiceStatus.textContent = 'Микрофон работает только по https:// ссылке. Используйте 🎤 на клавиатуре.'; voiceStatus.style.color = '#fca5a5'; return; }
    if (!SpeechRec) { voiceStatus.textContent = 'Нажмите 🎤 прямо на клавиатуре телефона.'; voiceStatus.style.color = '#fde68a'; answerInput.focus(); return; }
    try {
      const rec = new SpeechRec(); activeRec = rec; isListening = true;
      rec.lang = 'ru-RU'; rec.interimResults = true; rec.maxAlternatives = 1;
      voiceBtn.textContent = '🔴 Говорите... (нажмите чтобы отправить)'; voiceBtn.className = 'btn btn-primary';
      voiceStatus.textContent = 'Слушаю микрофон...'; voiceStatus.style.color = 'var(--cyan)';
      rec.onresult = (ev) => { let full = '', fin = false; for (let i = 0; i < ev.results.length; i++) { full += ev.results[i][0].transcript; if (ev.results[i].isFinal) fin = true; } answerInput.value = full.trim(); if (fin && full.trim()) sendAnswer(full); };
      rec.onerror = (ev) => { isListening = false; activeRec = null; voiceBtn.textContent = '🎙️ Нажать и сказать голосом'; voiceBtn.className = 'btn btn-cyan'; voiceStatus.textContent = `Используйте 🎤 на клавиатуре телефона (${ev.error}).`; voiceStatus.style.color = '#fca5a5'; };
      rec.onend = () => { if (isListening) { isListening = false; activeRec = null; voiceBtn.textContent = '🎙️ Нажать и сказать голосом'; voiceBtn.className = 'btn btn-cyan'; if (answerInput.value.trim() && !answeredSent) sendAnswer(answerInput.value); } };
      rec.start();
    } catch (_) { isListening = false; voiceStatus.textContent = 'Используйте 🎤 на клавиатуре.'; }
  };

  socket.on('room:state', (state) => {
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