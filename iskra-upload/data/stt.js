function extFromMime(mime) {
  const m = String(mime || '').toLowerCase();
  if (m.includes('mp4') || m.includes('m4a') || m.includes('aac')) return 'm4a';
  if (m.includes('ogg')) return 'ogg';
  if (m.includes('wav')) return 'wav';
  return 'webm';
}

async function transcribeAudio({ provider, apiKey, buffer, mimeType }) {
  if (!provider || provider === 'none' || !apiKey || !buffer || !buffer.length) return null;
  const ext = extFromMime(mimeType), blob = new Blob([buffer], { type: mimeType || 'audio/webm' }), form = new FormData();
  if (provider === 'groq' || provider === 'openai') {
    const url = provider === 'groq' ? 'https://api.groq.com/openai/v1/audio/transcriptions' : 'https://api.openai.com/v1/audio/transcriptions';
    form.append('file', blob, `voice.${ext}`);
    form.append('model', provider === 'groq' ? 'whisper-large-v3-turbo' : 'whisper-1');
    form.append('language', 'ru'); form.append('response_format', 'json');
    const r = await fetch(url, { method: 'POST', headers: { Authorization: `Bearer ${apiKey}` }, body: form, signal: AbortSignal.timeout(15000) });
    if (!r.ok) throw new Error(`${provider} STT (${r.status}): ${(await r.text().catch(() => '')).slice(0, 140)}`);
    return String((await r.json()).text || '').trim();
  }
  if (provider === 'elevenlabs') {
    form.append('file', blob, `voice.${ext}`); form.append('model_id', 'scribe_v1'); form.append('language_code', 'rus');
    const r = await fetch('https://api.elevenlabs.io/v1/speech-to-text', { method: 'POST', headers: { 'xi-api-key': apiKey }, body: form, signal: AbortSignal.timeout(15000) });
    if (!r.ok) throw new Error(`ElevenLabs STT (${r.status})`);
    return String((await r.json()).text || '').trim();
  }
  return null;
}
module.exports = { transcribeAudio };
