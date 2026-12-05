'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {createTts,pcmToWav}=require('./tts-service');

const pcm=Buffer.from([1,0,2,0,3,0,4,0]);
const audio=(mime='audio/L16;codec=pcm;rate=24000')=>({ok:true,status:200,json:async()=>({candidates:[{content:{parts:[{inlineData:{mimeType:mime,data:pcm.toString('base64')}}]}}]})});
const bad=status=>({ok:false,status,json:async()=>({})});
const fast={sleep:async()=>{}};
function queue(...replies){const calls=[];return {calls,fetchImpl:async(url,opts)=>{calls.push({url:String(url),opts,body:JSON.parse(opts.body)});const r=replies.shift();if(r instanceof Error)throw r;return r||bad(500)}}}

test('WAV header wraps 16-bit mono PCM',()=>{
  const wav=pcmToWav(pcm,24000);
  assert.equal(wav.toString('ascii',0,4),'RIFF');
  assert.equal(wav.toString('ascii',8,12),'WAVE');
  assert.equal(wav.readUInt32LE(24),24000);
  assert.equal(wav.readUInt32LE(40),pcm.length);
  assert.equal(wav.length,44+pcm.length);
});
test('asks Gemini TTS for Bangla audio, key in header only, and caches the phrase',async()=>{
  const {calls,fetchImpl}=queue(audio());
  const tts=createTts({apiKey:'gem-secret',fetchImpl,...fast});
  const first=await tts.say('সাবধান! সমুদ্রে যাবেন না।','bn');
  assert.equal(first.cached,false);
  assert.equal(first.wav.toString('ascii',0,4),'RIFF');
  const {url,opts,body}=calls[0];
  assert.equal(url,'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash-tts:generateContent');
  assert.equal(opts.headers['x-goog-api-key'],'gem-secret');
  assert.ok(!url.includes('gem-secret'));
  assert.deepEqual(body.generationConfig.responseModalities,['AUDIO']);
  assert.equal(body.generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName,'Kore');
  assert.match(body.contents[0].parts[0].text,/Bangladeshi Bangla[\s\S]*সাবধান! সমুদ্রে যাবেন না।/);
  const again=await tts.say('সাবধান!  সমুদ্রে যাবেন না।','bn');   // same words, extra space
  assert.equal(again.cached,true);
  assert.equal(calls.length,1);
});
test('reads the sample rate Gemini reports',async()=>{
  const {fetchImpl}=queue(audio('audio/L16;rate=16000'));
  const {wav}=await createTts({apiKey:'k',fetchImpl,...fast}).say('hi','en');
  assert.equal(wav.readUInt32LE(24),16000);
});
test('retries, then uses the lighter backup voice model',async()=>{
  const {calls,fetchImpl}=queue(bad(503),bad(503),audio());
  const r=await createTts({apiKey:'k',fetchImpl,...fast}).say('ঢেউ বড়','bn');
  assert.equal(r.model,'gemini-3.8-flash-lite-tts');
  assert.deepEqual(calls.map(c=>c.url.match(/models\/([^:]+)/)[1]),['gemini-3.8-flash-tts','gemini-3.8-flash-tts','gemini-3.8-flash-lite-tts']);
});
test('no key, empty or long text, rejected key and no audio fail clearly',async()=>{
  const none=queue();
  await assert.rejects(createTts({apiKey:'PASTE_YOUR_GEMINI_KEY_HERE',fetchImpl:none.fetchImpl}).say('x'),{status:503});
  assert.equal(none.calls.length,0);
  const tts=createTts({apiKey:'k',fetchImpl:queue().fetchImpl,...fast});
  await assert.rejects(tts.say('  '),{status:400});
  await assert.rejects(tts.say('x'.repeat(601)),{status:400});
  await assert.rejects(createTts({apiKey:'k',fetchImpl:queue(bad(401)).fetchImpl,...fast}).say('x'),/rejected the API key/);
  const silent={ok:true,status:200,json:async()=>({candidates:[{content:{parts:[{text:'no audio'}]}}]})};
  await assert.rejects(createTts({apiKey:'k',fetchImpl:queue(silent,silent,silent).fetchImpl,...fast}).say('x'),/no audio/);
});
