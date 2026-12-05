'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), path = require('path');
const { normalize, checkImage, createFishId, promptTemplate, SYSTEM } = require('./fish-service');

const JPEG = Buffer.from('fake jpeg bytes').toString('base64');
const answer = { found: true, name_bn: 'ইলিশ', name_en: 'Hilsa shad', scientific_name: 'Tenualosa ilisha', other_names_bn: 'ইলশা',
  confidence: 'high', description_bn: 'রুপালি চকচকে মাছ।', description_en: 'A silvery fish.', edible: 'yes', warning_bn: '', warning_en: '' };
const ok = obj => ({ ok: true, status: 200, json: async () => ({ candidates: [{ content: { parts: [{ text: JSON.stringify(obj) }] } }] }) });

test('normalize keeps known fields, strips markup and odd values', () => {
  const r = normalize('```json\n' + JSON.stringify({ ...answer, name_bn: '<b>ইলিশ</b>', confidence: 'very', edible: 'maybe', extra: 'x' }) + '\n```');
  assert.doesNotMatch(r.name_bn, /[<>]/);
  assert.match(r.name_bn, /ইলিশ/);
  assert.equal(r.confidence, 'low');
  assert.equal(r.edible, 'unknown');
  assert.equal(r.extra, undefined);
  assert.equal(normalize({ found: false, name_bn: 'x' }).found, false);
  assert.equal(normalize({ found: true }).found, false, 'found without any name is not a result');
  assert.throws(() => normalize('not json'), /could not be read/);
});

test('checkImage accepts base64 or a data URL and refuses bad input', () => {
  assert.deepEqual(checkImage({ image: JPEG, mimeType: 'image/jpeg' }), { image: JPEG, mimeType: 'image/jpeg' });
  assert.deepEqual(checkImage({ image: 'data:image/png;base64,' + JPEG }), { image: JPEG, mimeType: 'image/png' });
  assert.equal(checkImage({ image: JPEG }).mimeType, 'image/jpeg');
  for (const [body, status] of [[{}, 400], [{ image: 'not base64!' }, 400], [{ image: JPEG, mimeType: 'text/html' }, 400], [{ image: 'A'.repeat(5 * 1024 * 1024) }, 413]])
    assert.equal((() => { try { checkImage(body); } catch (e) { return e.status; } })(), status);
});

test('identify sends the photo to Gemini and falls back when a model is busy', async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push(String(url).match(/models\/([^:]+)/)[1]);
    const body = JSON.parse(init.body);
    assert.equal(init.headers['x-goog-api-key'], 'test-key');
    assert.equal(body.contents[0].parts[1].inline_data.data, JPEG);
    assert.equal(body.generationConfig.responseMimeType, 'application/json');
    return calls.length === 1 ? { ok: false, status: 503, json: async () => ({}) } : ok(answer);
  };
  const fish = createFishId({ apiKey: 'test-key', models: ['m-flash', 'm-lite'], fetchImpl });
  const r = await fish.identify({ image: JPEG, mimeType: 'image/jpeg' });
  assert.equal(r.name_bn, 'ইলিশ');
  assert.equal(r.model, 'm-lite');
  await fish.identify({ image: JPEG });
  assert.deepEqual(calls, ['m-flash', 'm-lite', 'm-lite'], 'the busy model is skipped for a while');
});

test('identify without a key is 503; all models busy is 429', async () => {
  await assert.rejects(createFishId({ apiKey: '' }).identify({ image: JPEG }), e => e.status === 503);
  const busy = createFishId({ apiKey: 'k', models: ['a', 'b'], fetchImpl: async () => ({ ok: false, status: 429, json: async () => ({}) }) });
  await assert.rejects(busy.identify({ image: JPEG }), e => e.status === 429);
});

test('prompt templates in prompts/ match fish-service.js (run: node scripts/build-prompts.js)', () => {
  const { TEMPLATES } = require('./scripts/build-prompts');
  for (const [id, model] of Object.entries(TEMPLATES)) {
    const file = fs.readFileSync(path.join(__dirname, 'prompts', id + '.prompt'), 'utf8').replace(/\r\n/g, '\n');   // git may check it out with CRLF
    assert.equal(file, promptTemplate(model));
    assert.ok(file.includes(SYSTEM) && file.includes('{{media type=mimeType data=imageData}}'));
  }
});
