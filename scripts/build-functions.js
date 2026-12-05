// Copies the server code into functions/lib and writes functions/.env (settings only, no secrets) before deploy.
const fs = require('fs'), path = require('path');
const root = path.join(__dirname, '..'), lib = path.join(root, 'functions', 'lib');
fs.rmSync(lib, { recursive: true, force: true }); fs.mkdirSync(lib, { recursive: true });
for (const f of ['server.js', 'weather-service.js', 'assistant-service.js', 'fish-service.js', 'tts-service.js', 'sos-service.js', 'geo.js', 'push-service.js', 'firestore-store.js'])
  fs.copyFileSync(path.join(root, f), path.join(lib, f));
// server.js serves the pages locally; on Firebase, Hosting serves them, so the function needs no public/ folder.
const env = require('dotenv').parse(fs.existsSync(path.join(root, '.env')) ? fs.readFileSync(path.join(root, '.env')) : '');
const keep = ['GEMINI_MODEL', 'GEMINI_FALLBACK_MODELS', 'GEMINI_TTS_MODEL', 'GEMINI_TTS_FALLBACK_MODELS', 'GEMINI_TTS_VOICE', 'VAPID_PUBLIC_KEY', 'VAPID_SUBJECT'];
const lines = keep.filter(k => env[k]).map(k => `${k}=${env[k]}`);
fs.writeFileSync(path.join(root, 'functions', '.env'), lines.join('\n') + '\n');
console.log('functions/lib ready (' + fs.readdirSync(lib).length + ' files); settings: ' + keep.filter(k => env[k]).join(', '));
