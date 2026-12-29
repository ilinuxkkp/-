const ttsCache = new Map();

function saveToCache(key, buf) {
  if (ttsCache.size >= 250) ttsCache.delete(ttsCache.keys().next().value);
  ttsCache.set(key, buf);
}

async function synthesizeSpeech({ provider, apiKey, voice, folderId, text }) {
  const cleanText = String(text || '').trim().slice(0, 500);
  if (!provider || provider === 'browser' || !apiKey || !cleanText) return null;

  const voiceId = (voice || '').trim() || (
    provider === 'elevenlabs' ? 'pNInz6obpgDQGcFmaJgB' :
    provider === 'yandex' ? 'filipp' : 'onyx'
  );
  const key = `${provider}:${voiceId}:${cleanText}`;
  if (ttsCache.has(key)) return ttsCache.get(key);

  let buf = null;
  if (provider === 'elevenlabs') {
    const res = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voiceId)}`, {
      method: 'POST',
      headers: { 'xi-api-key': apiKey, 'Content-Type': 'application/json', Accept: 'audio/mpeg' },
      body: JSON.stringify({
        text: cleanText,
        model_id: 'eleven_multilingual_v2',
        voice_settings: { stability: 0.45, similarity_boost: 0.78 }
      }),
      signal: AbortSignal.timeout(15000)
    });
    if (!res.ok) {
      const errTxt = await res.text().catch(() => '');
      throw new Error(`ElevenLabs (${res.status}): ${errTxt.slice(0, 180)}`);
    }
    buf = Buffer.from(await res.arrayBuffer());
  } else if (provider === 'yandex') {
    const params = new URLSearchParams({ text: cleanText, lang: 'ru-RU', voice: voiceId, speed: '1.15', format: 'mp3' });
    if (folderId) params.set('folderId', folderId);
    const res = await fetch('https://tts.api.cloud.yandex.net/speech/v1/tts:synthesize', {
      method: 'POST',
      headers: { Authorization: `Api-Key ${apiKey}`, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: params.toString(),
      signal: AbortSignal.timeout(15000)
    });
    if (!res.ok) throw new Error(`Yandex TTS (${res.status}): ${(await res.text().catch(() => '')).slice(0, 150)}`);
    buf = Buffer.from(await res.arrayBuffer());
  } else if (provider === 'openai') {
    const res = await fetch('https://api.openai.com/v1/audio/speech', {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: 'tts-1', input: cleanText, voice: voiceId, speed: 1.15 }),
      signal: AbortSignal.timeout(15000)
    });
    if (!res.ok) throw new Error(`OpenAI TTS (${res.status})`);
    buf = Buffer.from(await res.arrayBuffer());
  }
  if (buf && buf.length > 0) saveToCache(key, buf);
  return buf;
}

module.exports = { synthesizeSpeech };