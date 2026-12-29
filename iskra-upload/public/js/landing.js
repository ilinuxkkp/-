(function () {
  const prefersReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  function checkSavedOrder() {
    try {
      const saved = JSON.parse(localStorage.getItem('iskra_active_order') || 'null');
      if (saved && saved.status === 'paid' && saved.roomCode) {
        const pill = document.getElementById('headerReadyPill');
        const headerPlayBtn = document.getElementById('headerPlayBtn');
        const heroPlayBtn = document.getElementById('heroPlayBtn');
        if (pill) { pill.href = `/order/${saved.id}`; pill.classList.add('visible'); }
        if (headerPlayBtn) { headerPlayBtn.href = `/game/${saved.roomCode}`; headerPlayBtn.textContent = `Открыть игру (${saved.roomCode})`; }
        if (heroPlayBtn) { heroPlayBtn.href = `/game/${saved.roomCode}`; heroPlayBtn.textContent = 'Перейти в мою игру'; }
      }
    } catch (_) {}
  }

  function initHeroDemo() {
    const qEl = document.getElementById('demoQuestion'), archieEl = document.getElementById('demoArchie'), stepEl = document.getElementById('demoStepLabel');
    const phones = [0, 1, 2].map((i) => ({ box: document.getElementById(`demoPhone${i}`), status: document.getElementById(`demoStatus${i}`) }));
    const frames = [
      { label: 'ВОПРОС', question: 'Без какого салата не обходится ни один новогодний стол?', archie: 'Арчи: «Внимание! Кто первый нажмёт красную кнопку?»', states: ['Ждёт...', 'Ждёт...', 'Ждёт...'], classes: ['', '', ''] },
      { label: 'КНОПКА!', question: 'Без какого салата не обходится ни один новогодний стол?', archie: 'Арчи: «Дима нажал первым! Слушаем версию...»', states: ['Опоздала', 'Ответ: «Цезарь!»', 'Опоздала'], classes: ['', 'active pressed fail', ''] },
      { label: 'ПЕРЕХВАТ!', question: 'Без какого салата не обходится ни один новогодний стол?', archie: 'Арчи: «Цезарь — вообще мимо! Кнопка открыта, Катя перехватывает!»', states: ['Готова', 'Штраф −20', 'Ответ: «Оливье!»'], classes: ['', 'fail', 'active pressed success'] },
      { label: '+100 БАЛЛОВ', question: 'Правильный ответ: Оливье!', archie: 'Арчи: «Красота, Катя! Наливайте победительнице игристого!»', states: ['Аплодирует', '−20 очков', '+100 очков!'], classes: ['', '', 'success'] }
    ];
    let idx = 0;
    function renderFrame(frame) {
      stepEl.textContent = frame.label; qEl.textContent = frame.question; archieEl.textContent = frame.archie;
      phones.forEach((p, i) => { p.status.textContent = frame.states[i]; p.box.className = 'demo-phone ' + (frame.classes[i] || ''); });
    }
    renderFrame(frames[0]);
    if (!prefersReducedMotion) setInterval(() => { idx = (idx + 1) % frames.length; renderFrame(frames[idx]); }, 2800);
    else renderFrame(frames[3]);
  }

  async function initTopics() {
    const tabsEl = document.getElementById('topicTabs'), cardsEl = document.getElementById('topicCards');
    const res = await fetch('/api/meta'); const data = await res.json(); const pt = document.querySelector('.price-tag'); if (pt && data.price) pt.innerHTML = data.price + ' ₽ <span style="font-size:1rem;font-weight:500;color:var(--muted);">/ вечер</span>'; const sb = document.getElementById('orderSubmitBtn'); if (sb) { if (data.paymentMode === 'yookassa') sb.textContent = 'Перейти к оплате (' + data.price + ' ₽)'; else if (data.paymentMode === 'manual') sb.textContent = 'Отправить заявку на доступ'; else sb.textContent = 'Открыть демо-игру'; }
    let currentCat = data.categories[0].id;
    function render() {
      tabsEl.innerHTML = '';
      data.categories.forEach((cat) => {
        const btn = document.createElement('button');
        btn.className = 'tab-btn' + (cat.id === currentCat ? ' active' : '');
        btn.textContent = cat.title;
        btn.onclick = () => { currentCat = cat.id; render(); };
        tabsEl.appendChild(btn);
      });
      cardsEl.innerHTML = '';
      data.questions.filter((q) => q.category === currentCat).forEach((q) => {
        const card = document.createElement('div'); card.className = 'quiz-card';
        card.innerHTML = `<div class="quiz-card-q">${q.question}</div><div class="quiz-card-hint">Нажмите, чтобы открыть ответ</div><div class="quiz-card-a" style="display:none;"><strong>Ответ: ${q.displayAnswer}</strong><br/><span style="color:var(--muted);">${q.fact}</span></div>`;
        card.onclick = () => {
          const ans = card.querySelector('.quiz-card-a'), hint = card.querySelector('.quiz-card-hint');
          const open = ans.style.display === 'block';
          ans.style.display = open ? 'none' : 'block'; hint.style.display = open ? 'block' : 'none';
        };
        cardsEl.appendChild(card);
      });
    }
    render();
  }

  function initToneSwitch() {
    const copy = {
      adult18: {
        correct: '«Вот это реакция, Алиса! Стопроцентное попадание — забирай сотку баллов!»',
        wrong: '«Дима, ну как так?! Палец нажал на кнопку раньше, чем проснулась голова!»',
        timeout: '«Эй, вы там уснули все за столом?! Пока салаты доедали, время сгорело!»'
      },
      spicy: {
        correct: '«Ого, Алиса! Кто-то тайком читал энциклопедию под оливье?»',
        wrong: '«Дима, палец оказался быстрее мозга! Видимо, прошлый тост был лишним!»',
        timeout: '«Все так вежливо уступали друг другу кнопку, что вопрос успел состариться!»'
      },
      friendly: {
        correct: '«Блестяще, Алиса! Вот это новогодняя магия — забираете заслуженные сто баллов!»',
        wrong: '«Ох, совсем рядом, Дима! Ничего страшного, впереди ещё уйма шансов!»',
        timeout: '«Время истекло! Зато какой уютный момент тишины получился.»'
      }
    };
    const buttons = document.querySelectorAll('.tone-btn');
    const cEl = document.getElementById('toneCorrect'), wEl = document.getElementById('toneWrong'), tEl = document.getElementById('toneTimeout');
    function setTone(tone) {
      buttons.forEach((b) => b.classList.toggle('active', b.dataset.tone === tone));
      cEl.textContent = copy[tone].correct; wEl.textContent = copy[tone].wrong; tEl.textContent = copy[tone].timeout;
    }
    buttons.forEach((btn) => btn.addEventListener('click', () => setTone(btn.dataset.tone)));
    setTone('adult18');
  }

  function initOrderForm() {
    const form = document.getElementById('orderForm'), emailInput = document.getElementById('orderEmail');
    const consentInput = document.getElementById('orderConsent'), emailErr = document.getElementById('emailError'), consentErr = document.getElementById('consentError');
    form.addEventListener('submit', async (e) => {
      e.preventDefault(); emailErr.textContent = ''; consentErr.textContent = '';
      const email = emailInput.value.trim();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { emailErr.textContent = 'Проверьте адрес почты, например: name@mail.ru'; return; }
      if (!consentInput.checked) { consentErr.textContent = 'Отметьте согласие, чтобы продолжить.'; return; }
      const res = await fetch('/api/orders', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, plan: 'Новогодний безлимит' }) });
      const data = await res.json();
      if (!res.ok) { emailErr.textContent = data.error || 'Не удалось создать заказ'; return; }
      localStorage.setItem('iskra_active_order', JSON.stringify(data));
      window.location.href = `/checkout/${data.id}`;
    });
  }

  function initFaq() {
    const items = [
      { q: 'Нужно ли гостям скачивать приложение?', a: 'Нет. Игроки открывают сайт на телефоне, вводят код с экрана телевизора и сразу получают кнопку.' },
      { q: 'Можно ли настроить юмор ведущего под разную компанию?', a: 'Да! Перед стартом шоу справа на экране ТВ просто переключите характер Арчи на «Дружелюбный».' },
      { q: 'Как работает ответ голосом?', a: 'В мобильных браузерах по HTTPS-ссылке доступна кнопка микрофона, но можно и просто быстро напечатать ответ.' },
      { q: 'Как происходит оплата доступа?', a: 'После ввода почты вы переходите к безопасной оплате, и сразу после подтверждения сайт открывает код вашей игровой комнаты.' }
    ];
    const list = document.getElementById('faqList');
    items.forEach((item) => {
      const el = document.createElement('div'); el.className = 'faq-item';
      el.innerHTML = `<button class="faq-q"><span>${item.q}</span><span>+</span></button><div class="faq-a">${item.a}</div>`;
      el.querySelector('.faq-q').onclick = () => el.classList.toggle('open');
      list.appendChild(el);
    });
  }

  checkSavedOrder(); initHeroDemo(); initTopics(); initToneSwitch(); initOrderForm(); initFaq();
})();