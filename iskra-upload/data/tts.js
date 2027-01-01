const ttsCache = new Map();
const inFlight = new Map();
let queueTail = Promise.resolve();

function enqueue(fn) {
  const next = queueTail.then(fn, fn);
  queueTail = next.catch(() => {});
  return next;
}

function saveToCache(key, buf) {
  if (ttsCache.size >= 250) ttsCache.delete(ttsCache.keys().next().value);
  ttsCache.set(key, buf);
}

async function fetchProviderAudio({ provider, apiKey, voiceId, folderId, text }) {
  if (provider === 'elevenlabs') {
    const res = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voiceId)}`, {
      method: 'POST',
      headers: { 'xi-api-key': apiKey, 'Content-Type': 'application/json', Accept: 'audio/mpeg' },
      body: JSON.stringify({
        text, model_id: 'eleven_multilingual_v2',
        voice_settings: { stability: 0.45, similarity_boost: 0.78 }
      }),
      signal: AbortSignal.timeout(12000)
    });
    if (!res.ok) throw new Error(`ElevenLabs (${res.status}): ${(await res.text().catch(() => '')).slice(0, 150)}`);
    return Buffer.from(await res.arrayBuffer());
  }
  if (provider === 'yandex') {
    const params = new URLSearchParams({ text, lang: 'ru-RU', voice: voiceId, speed: '1.15', format: 'mp3' });
    if (folderId) params.set('folderId', folderId);
    const res = await fetch('https://tts.api.cloud.yandex.net/speech/v1/tts:synthesize', {
      method: 'POST',
      headers: { Authorization: `Api-Key ${apiKey}`, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: params.toString(), signal: AbortSignal.timeout(12000)
    });
    if (!res.ok) throw new Error(`Yandex TTS (${res.status})`);
    return Buffer.from(await res.arrayBuffer());
  }
  if (provider === 'openai') {
    const res = await fetch('https://api.openai.com/v1/audio/speech', {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: 'tts-1', input: text, voice: voiceId, speed: 1.15 }),
      signal: AbortSignal.timeout(12000)
    });
    if (!res.ok) throw new Error(`OpenAI TTS (${res.status})`);
    return Buffer.from(await res.arrayBuffer());
  }
  return null;
}

async function synthesizeSpeech({ provider, apiKey, voice, folderId, text }) {
  const cleanText = String(text || '').trim().slice(0, 500);
  if (!provider || provider === 'browser' || !apiKey || !cleanText) return null;
  const voiceId = (voice || '').trim() || (provider === 'elevenlabs' ? 'pNInz6obpgDQGcFmaJgB' : provider === 'yandex' ? 'filipp' : 'onyx');
  const key = `${provider}:${voiceId}:${cleanText}`;

  if (ttsCache.has(key)) return ttsCache.get(key);
  if (inFlight.has(key)) return inFlight.get(key);

  const task = enqueue(async () => {
    if (ttsCache.has(key)) return ttsCache.get(key);
    const buf = await fetchProviderAudio({ provider, apiKey, voiceId, folderId, text: cleanText });
    if (buf && buf.length > 0) saveToCache(key, buf);
    return buf;
  }).finally(() => inFlight.delete(key));

  inFlight.set(key, task);
  return task;
}

module.exports = { synthesizeSpeech };