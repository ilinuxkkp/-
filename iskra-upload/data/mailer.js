const nodemailer = require('nodemailer');

function detectSmtpHost(email) {
  if (process.env.SMTP_HOST) return process.env.SMTP_HOST.trim();
  const domain = (String(email || '').split('@')[1] || '').toLowerCase();
  if (domain.includes('yandex') || domain === 'ya.ru') return 'smtp.yandex.ru';
  if (['mail.ru', 'bk.ru', 'list.ru', 'inbox.ru', 'internet.ru'].includes(domain)) return 'smtp.mail.ru';
  return 'smtp.gmail.com';
}

async function sendOrderEmail(order, siteUrl) {
  if (!order || !order.email || !order.roomCode) {
    console.log('[MAIL] Ошибка: нет почты или кода комнаты');
    return { ok: false, error: 'Нет почты или кода комнаты' };
  }

  const cleanBase = String(siteUrl || 'https://iskra-show-2026.onrender.com').replace(/\/$/, '');
  const orderLink = `${cleanBase}/order/${order.id}`;
  const tvLink = `${cleanBase}/game/${order.roomCode}`;
  const playLink = `${cleanBase}/play/${order.roomCode}`;
  const subject = `🎄 Ваш доступ к игре ИСКРА (Код: ${order.roomCode})`;
  const html = `<div style="font-family:Arial,sans-serif;max-width:560px;margin:0 auto;background:#0f172a;color:#f8fafc;padding:28px;border-radius:16px;"><h1 style="margin:0 0 12px;color:#fbbf24;">🎄 Ваш доступ к игре «ИСКРА» готов!</h1><p style="color:#cbd5e1;">Спасибо за заказ <strong>${order.id}</strong>!</p><div style="background:#1e293b;border:2px solid #ef4444;border-radius:12px;padding:18px;text-align:center;margin:20px 0;"><div style="font-size:12px;color:#94a3b8;text-transform:uppercase;">Код комнаты</div><div style="font-size:36px;font-weight:900;letter-spacing:6px;color:#fff;">${order.roomCode}</div></div><p style="text-align:center;"><a href="${orderLink}" style="display:inline-block;background:#ef4444;color:#fff;text-decoration:none;font-weight:bold;padding:14px 24px;border-radius:10px;">Открыть мой заказ</a></p><div style="background:#1e293b;border-radius:12px;padding:16px;font-size:14px;color:#cbd5e1;">1. Экран ТВ: <a href="${tvLink}" style="color:#38bdf8;">${tvLink}</a><br/>2. Телефоны: <a href="${playLink}" style="color:#38bdf8;">${playLink}</a></div></div>`;

  const webhookUrl = (process.env.MAIL_WEBHOOK_URL || '').trim();
  if (webhookUrl) {
    console.log(`[MAIL] Отправляю через Google-скрипт на ${order.email}...`);
    try {
      const res = await fetch(webhookUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ to: order.email, subject, html }),
        signal: AbortSignal.timeout(12000)
      });
      const txt = await res.text();
      let parsed = null;
      try { parsed = JSON.parse(txt); } catch (_) {}
      if (!res.ok || !parsed || !parsed.ok) {
        const msg = txt.includes('accounts.google.com')
          ? 'Google-скрипт закрыт: в настройках доступа выберите «Все» (Anyone)'
          : `Ошибка Google-скрипта (${res.status})`;
        console.log('[MAIL]', msg);
        return { ok: false, error: msg };
      }
      console.log('[MAIL] Успешно отправлено через Google-скрипт!');
      return { ok: true };
    } catch (err) {
      console.log('[MAIL] Сбой Google-скрипта:', err.message);
      return { ok: false, error: err.message || 'Таймаут Google-скрипта' };
    }
  }

  const mailFrom = (process.env.MAIL_FROM || '').trim();
  const mailPass = (process.env.MAIL_PASS || '').trim();
  if (!mailFrom || !mailPass) {
    console.log('[MAIL] Не заданы MAIL_WEBHOOK_URL и MAIL_FROM/MAIL_PASS');
    return { ok: false, error: 'Не заданы MAIL_WEBHOOK_URL или MAIL_FROM/MAIL_PASS в Environment на Render' };
  }

  const host = detectSmtpHost(mailFrom);
  console.log(`[MAIL] Пробую SMTP (${host}) от ${mailFrom} к ${order.email}...`);
  try {
    const transporter = nodemailer.createTransport({
      host, port: Number(process.env.SMTP_PORT || 465), secure: true,
      connectionTimeout: 7000, greetingTimeout: 7000, socketTimeout: 9000,
      auth: { user: mailFrom, pass: mailPass }
    });
    await transporter.sendMail({ from: `"ИСКРА" <${mailFrom}>`, to: order.email, subject, html });
    console.log('[MAIL] Успешно отправлено через SMTP!');
    return { ok: true };
  } catch (err) {
    console.log('[MAIL] Ошибка SMTP:', err.message);
    return { ok: false, error: err.message || 'Ошибка SMTP (возможно порт закрыт на Render)' };
  }
}

module.exports = { sendOrderEmail };