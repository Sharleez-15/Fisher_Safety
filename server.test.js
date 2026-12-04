'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {createApp}=require('./server');

// Every upstream call fails: these tests never touch the real internet.
const offline=async()=>({ok:false,status:502,json:async()=>({})});
async function withServer(fn){
 const server=createApp({apiKey:'',fetchImpl:offline}).listen(0);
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
