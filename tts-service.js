'use strict';
/**
 * Bangla speech from Gemini TTS, for phones and computers that have no Bangla voice installed.
 * The key stays on the server (x-goog-api-key header only). Gemini returns raw 16-bit mono PCM;
 * we wrap it in a WAV header so any browser <audio> can play it. Each phrase is cached, so
 * repeated lines (status, tiles) are generated once.
 */
const ENDPOINT = 'https://generativelanguage.googleapis.com/v1beta/models/';
const DEFAULT_MODEL = 'gemini-3.8-flash-tts';
const DEFAULT_FALLBACKS = ['gemini-3.8-flash-lite-tts', 'gemini-3.1-flash-tts-preview'];
const MAX_TEXT = 600;
const RETRY_STATUS = new Set([429, 500, 502, 503, 504]);
const keyConfigured = key => Boolean(key && !/PASTE_YOUR_|YOUR_GEMINI/i.test(key));
const httpError = (message, status) => Object.assign(new Error(message), { status });
const wait = ms => new Promise(r => setTimeout(r, ms));

/** Wraps little-endian 16-bit PCM in a WAV container. */
function pcmToWav(pcm, sampleRate = 24000, channels = 1) {
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + pcm.length, 4); h.write('WAVE', 8);
  h.write('fmt ', 12); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(channels, 22);
  h.writeUInt32LE(sampleRate, 24); h.writeUInt32LE(sampleRate * channels * 2, 28); h.writeUInt16LE(channels * 2, 32);
  h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}

function createTts({ apiKey, model = DEFAULT_MODEL, fallbackModels = process.env.GEMINI_TTS_FALLBACK_MODELS,
  voice = process.env.GEMINI_TTS_VOICE || 'Kore', fetchImpl = globalThis.fetch, sleep = wait,
  cacheSize = 300, timeoutMs = 20000 } = {}) {
  model = (model || DEFAULT_MODEL).trim();
  const fallbacks = typeof fallbackModels === 'string' ? fallbackModels.split(',') : (fallbackModels || DEFAULT_FALLBACKS);
  const models = [...new Set([model, ...fallbacks].map(m => String(m).trim()).filter(Boolean))];
  const configured = keyConfigured(apiKey);
  const cache = new Map();                                   // insertion order = least recently used first

  async function say(text, lang = 'bn') {
    if (!configured) throw httpError('Server voice is not configured.', 503);
    const t = typeof text === 'string' ? text.replace(/\s+/g, ' ').trim() : '';
    if (!t) throw httpError('Text is required.', 400);
    if (t.length > MAX_TEXT) throw httpError(`Text is too long (max ${MAX_TEXT} characters).`, 400);
    const bn = /^bn/i.test(lang);
    const key = (bn ? 'bn|' : 'en|') + t;
    if (cache.has(key)) { const hit = cache.get(key); cache.delete(key); cache.set(key, hit); return { wav: hit, cached: true }; }

    const style = bn
      ? 'Read this aloud in natural, everyday Bangladeshi Bangla, calm and clear, at a steady pace, like a kind neighbour giving a weather warning:'
      : 'Read this aloud in a calm, clear voice:';
    const body = JSON.stringify({
      contents: [{ parts: [{ text: `${style}\n${t}` }] }],
      generationConfig: { responseModalities: ['AUDIO'], speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } } } }
    });
    let last = httpError('Server voice is unavailable.', 502);
    for (const m of models) {
      for (let attempt = 0; attempt < 2; attempt++) {
        let res;
        try {
          res = await fetchImpl(new URL(ENDPOINT + encodeURIComponent(m) + ':generateContent'), {
            method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey }, body,
            signal: AbortSignal.timeout(timeoutMs)
          });
        } catch { await sleep(500); continue; }
        if (res.ok) {
          const data = await res.json().catch(() => ({}));
          const part = (data.candidates?.[0]?.content?.parts || []).find(p => p.inlineData?.data || p.inline_data?.data);
          const inline = part && (part.inlineData || part.inline_data);
          if (!inline) { last = httpError('Gemini returned no audio.', 502); break; }
          const rate = Number(/rate=(\d+)/.exec(inline.mimeType || inline.mime_type || '')?.[1]) || 24000;
          const wav = pcmToWav(Buffer.from(inline.data, 'base64'), rate);
          cache.set(key, wav);
          if (cache.size > cacheSize) cache.delete(cache.keys().next().value);
          return { wav, cached: false, model: m };
        }
        if (res.status === 401 || res.status === 403) throw httpError(`Gemini rejected the API key (${res.status}).`, 502);
        last = httpError(`Gemini voice request failed (${res.status}).`, res.status === 429 ? 429 : 502);
        if (!RETRY_STATUS.has(res.status)) break;
        await sleep(600);
      }
    }
    throw last;
  }

  return { say, configured, models };
}

module.exports = { createTts, pcmToWav, DEFAULT_TTS_MODEL: DEFAULT_MODEL };
