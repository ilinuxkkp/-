const nodemailer = require('nodemailer');
function detectSmtpHost(email) {
  if (process.env.SMTP_HOST) return process.env.SMTP_HOST.trim();
  const domain = (String(email || '').split('@')[1] || '').toLowerCase();
  if (domain.includes('yandex') || domain === 'ya.ru') return 'smtp.yandex.ru';
  if (['mail.ru', 'bk.ru', 'list.ru', 'inbox.ru', 'internet.ru'].includes(domain)) return 'smtp.mail.ru';
  if (domain.includes('gmail')) return 'smtp.gmail.com';
  return 'smtp.mail.ru';
}
async function sendOrderEmail(order, siteUrl) {
  const mailFrom = (process.env.MAIL_FROM || '').trim();
  const mailPass = (process.env.MAIL_PASS || '').trim();
  if (!mailFrom || !mailPass) return { ok: false, error: 'Не заданы MAIL_FROM или MAIL_PASS в Render' };
  if (!order || !order.email || !order.roomCode) return { ok: false, error: 'Нет почты или кода комнаты' };
  const cleanBase = String(siteUrl || 'https://iskra-show-2026.onrender.com').replace(/\/$/, '');
  const orderLink = `${cleanBase}/order/${order.id}`, tvLink = `${cleanBase}/game/${order.roomCode}`, playLink = `${cleanBase}/play/${order.roomCode}`;
  const html = `<div style="font-family:Arial,sans-serif;max-width:560px;margin:0 auto;background:#0f172a;color:#f8fafc;padding:28px;border-radius:16px;"><h1 style="margin:0 0 12px;color:#fbbf24;">🎄 Ваш доступ к игре «ИСКРА» готов!</h1><p style="color:#cbd5e1;">Спасибо за заказ <strong>${order.id}</strong>! Ваша комната создана.</p><div style="background:#1e293b;border:2px solid #ef4444;border-radius:12px;padding:18px;text-align:center;margin:20px 0;"><div style="font-size:12px;color:#94a3b8;text-transform:uppercase;">Код комнаты</div><div style="font-size:36px;font-weight:900;letter-spacing:6px;color:#fff;">${order.roomCode}</div></div><p style="text-align:center;"><a href="${orderLink}" style="display:inline-block;background:#ef4444;color:#fff;text-decoration:none;font-weight:bold;padding:14px 24px;border-radius:10px;">Открыть мой заказ</a></p><div style="background:#1e293b;border-radius:12px;padding:16px;font-size:14px;color:#cbd5e1;">1. ТВ: <a href="${tvLink}" style="color:#38bdf8;">${tvLink}</a><br/>2. Телефоны: <a href="${playLink}" style="color:#38bdf8;">${playLink}</a></div></div>`;
  try {
    const transporter = nodemailer.createTransport({ host: detectSmtpHost(mailFrom), port: Number(process.env.SMTP_PORT || 465), secure: true, auth: { user: mailFrom, pass: mailPass } });
    await transporter.sendMail({ from: `"ИСКРА • Шоу-викторина" <${mailFrom}>`, to: order.email, subject: `🎄 Ваш доступ к игре ИСКРА (Код: ${order.roomCode})`, html });
    return { ok: true };
  } catch (err) { return { ok: false, error: err.message || 'Ошибка SMTP' }; }
}
module.exports = { sendOrderEmail };