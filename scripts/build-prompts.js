// Writes the Firebase AI Logic prompt templates (prompts/*.prompt) from fish-service.js, so the phone
// (free plan) and the server use the same fish prompt. Deploy them with:  firebase deploy --only ailogic
//   fish-id       Gemini Flash, best at telling species apart
//   fish-id-lite  Gemini Flash-Lite, answers when Flash is overloaded
const fs = require('fs'), path = require('path');
const { promptTemplate } = require('../fish-service');
const dir = path.join(__dirname, '..', 'prompts');
const TEMPLATES = { 'fish-id': 'gemini-3.8-flash', 'fish-id-lite': 'gemini-3.1-flash-lite' };
fs.mkdirSync(dir, { recursive: true });
for (const [id, model] of Object.entries(TEMPLATES)) fs.writeFileSync(path.join(dir, id + '.prompt'), promptTemplate(model));
if (require.main === module) console.log('prompts ready: ' + Object.keys(TEMPLATES).join(', '));
module.exports = { TEMPLATES };
