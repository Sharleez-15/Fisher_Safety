'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {createApp}=require('./server');

// Every upstream call fails: these tests never touch the real internet.
const offline=async()=>({ok:false,status:502,json:async()=>({})});
async function withServer(fn,opts={}){
 const server=createApp({apiKey:'',geminiKey:'',fetchImpl:offline,...opts}).listen(0);
 await new Promise(r=>server.once('listening',r));
 try{await fn('http://127.0.0.1:'+server.address().port)}finally{server.close()}
}
test('serves the app page and its compiled stylesheet',()=>withServer(async base=>{
 const page=await fetch(base+'/');
 assert.equal(page.status,200);
 const html=await page.text();
 assert.match(html,/<link rel="stylesheet" href="\/app\.css">/);
 const css=await fetch(base+'/app.css');
 assert.equal(css.status,200);
 assert.match(css.headers.get('content-type'),/text\/css/);
 assert.match(await css.text(),/\.hero\[data-level=/);
}));
test('no live source reachable reports 503, bad coordinates 400',()=>withServer(async base=>{
 assert.equal((await fetch(base+'/api/weather?lat=22.2&lon=90.6')).status,503);
 assert.equal((await fetch(base+'/api/weather?lat=999&lon=90')).status,400);
 const health=await (await fetch(base+'/api/health')).json();
 assert.equal(health.accuWeatherConfigured,false);
 assert.equal(health.liveSources.weather,'Open-Meteo');
 assert.equal(health.liveSources.marine,'Open-Meteo Marine');
}));
const post=(base,body)=>fetch(base+'/api/assistant',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
test('assistant without a Gemini key: 503 so the app uses offline guidance',()=>withServer(async base=>{
 const r=await post(base,{question:'ঝড় হলে কী করব?'});
 assert.equal(r.status,503);
 assert.equal((await (await fetch(base+'/api/health')).json()).aiConfigured,false);
}));
test('assistant with a Gemini key answers, and limits each device',()=>{
 const gemini=async url=>String(url).includes('generativelanguage')
  ?{ok:true,status:200,json:async()=>({candidates:[{content:{parts:[{text:'লাইফ জ্যাকেট পরুন।'}]}}]})}
  :offline();
 return withServer(async base=>{
  const health=await (await fetch(base+'/api/health')).json();
  assert.equal(health.aiConfigured,true);
  assert.equal(health.aiProvider,'Gemini');
  const r=await post(base,{question:'q',language:'bn-BD',conditions:{weather:{wind_speed_kmh:20}}});
  assert.equal(r.status,200);
  assert.equal((await r.json()).answer,'লাইফ জ্যাকেট পরুন।');
  assert.equal((await post(base,{question:''})).status,400);
  assert.equal((await post(base,{question:'q'})).status,200);   // 3rd
  assert.equal((await post(base,{question:'q'})).status,429);   // 4th in a minute with a limit of 3
 },{geminiKey:'gem-test',fetchImpl:gemini,aiLimit:3});
});
test('voice route: 503 without a key, WAV audio with one',async()=>{
 await withServer(async base=>{
  const r=await fetch(base+'/api/tts',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({text:'সাবধান',lang:'bn'})});
  assert.equal(r.status,503);
  assert.equal((await (await fetch(base+'/api/health')).json()).ttsConfigured,false);
 });
 const gemini=async url=>String(url).includes('-tts:generateContent')
  ?{ok:true,status:200,json:async()=>({candidates:[{content:{parts:[{inlineData:{mimeType:'audio/L16;rate=24000',data:Buffer.from([0,0,1,0]).toString('base64')}}]}}]})}
  :offline();
 await withServer(async base=>{
  const r=await fetch(base+'/api/tts',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({text:'সাবধান',lang:'bn'})});
  assert.equal(r.status,200);
  assert.equal(r.headers.get('content-type'),'audio/wav');
  const buf=Buffer.from(await r.arrayBuffer());
  assert.equal(buf.toString('ascii',0,4),'RIFF');
 },{geminiKey:'gem-test',fetchImpl:gemini});
});
test('nearby SOS over HTTP: register, raise, see it nearby, cancel',()=>withServer(async base=>{
 const json=(p,b)=>fetch(base+p,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(b)});
 const me='phone-me-1234567890',other='phone-other-12345678';
 assert.equal((await json('/api/devices',{deviceId:other,lat:21.83,lon:90.13})).status,200);
 const r=await json('/api/sos',{deviceId:me,lat:21.8167,lon:90.1203,kinds:['lost']});
 assert.equal(r.status,200);
 const sent=await r.json();
 assert.equal(sent.nearby,1);assert.equal(sent.radiusKm,10);
 const near=await (await fetch(base+'/api/sos/near?lat=21.83&lon=90.13&device='+other)).json();
 assert.equal(near.alerts.length,1);assert.deepEqual(near.alerts[0].kinds,['lost']);
 assert.ok(near.alerts[0].distanceKm<2);assert.equal(near.mine,null);
 const own=await (await fetch(base+'/api/sos/near?lat=21.8167&lon=90.1203&device='+me)).json();
 assert.equal(own.alerts.length,0);assert.equal(own.mine.id,sent.id);
 assert.equal((await json('/api/sos/cancel',{deviceId:other,id:sent.id})).status,404);
 assert.equal((await json('/api/sos/cancel',{deviceId:me,id:sent.id})).status,200);
 assert.equal((await (await fetch(base+'/api/sos/near?lat=21.83&lon=90.13')).json()).alerts.length,0);
 assert.equal((await json('/api/sos',{deviceId:me,lat:'x',lon:1})).status,400);
 assert.equal((await fetch(base+'/api/sos/near')).status,400);
 const health=await (await fetch(base+'/api/health')).json();
 assert.equal(health.nearbySos.radiusKm,10);
 assert.equal(health.emergencyDispatchEnabled,false);
}));
test('page mode and shared browser code: names stay private, JBGeo/JBWeather are set',()=>withServer(async base=>{
 assert.match(await (await fetch(base+'/config.js')).text(),/JB_MODE='server'/);
 const vm=require('node:vm');
 const sandbox={globalThis:null,AbortSignal,URL};sandbox.globalThis=sandbox;vm.createContext(sandbox);
 for(const f of ['/lib/geo.js','/lib/weather-service.js']){
  const r=await fetch(base+f);assert.equal(r.status,200);assert.match(r.headers.get('content-type'),/javascript/);
  vm.runInContext(await r.text(),sandbox);
 }
 assert.equal(sandbox.JBGeo.geohash(57.64911,10.40744,6),'u4pruy');
 assert.equal(typeof sandbox.JBWeather.createWeatherService,'function');
 assert.equal(sandbox.BASE32,undefined,'top-level names do not leak into the page');
}));
test('fish route: 503 without a key, a Bangla name with one, 400 for no photo',async()=>{
 await withServer(async base=>{
  const r=await fetch(base+'/api/fish',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({image:'AAAA',mimeType:'image/jpeg'})});
  assert.equal(r.status,503);
 });
 const gemini=async url=>String(url).includes('generativelanguage')
  ?{ok:true,status:200,json:async()=>({candidates:[{content:{parts:[{text:JSON.stringify({found:true,name_bn:'রূপচাঁদা',name_en:'Silver pomfret',confidence:'high',edible:'yes'})}]}}]})}
  :offline();
 await withServer(async base=>{
  const send=body=>fetch(base+'/api/fish',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
  const r=await send({image:Buffer.from('photo').toString('base64'),mimeType:'image/jpeg'});
  assert.equal(r.status,200);
  const j=await r.json();
  assert.equal(j.name_bn,'রূপচাঁদা');
  assert.equal(j.edible,'yes');
  assert.equal((await send({})).status,400);
  assert.equal((await (await fetch(base+'/api/health')).json()).fishConfigured,true);
  assert.match(await (await fetch(base+'/lib/fish-service.js')).text(),/globalThis\.JBFish/);
 },{geminiKey:'test-key',fetchImpl:gemini});
});
