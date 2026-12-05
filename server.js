'use strict';
require('dotenv').config();
const express=require('express');
const path=require('path');
const {createWeatherService,keyConfigured}=require('./weather-service');
const {createAssistant}=require('./assistant-service');
const {createFishId}=require('./fish-service');
const {createTts}=require('./tts-service');
const {createSos}=require('./sos-service');
const {createNotifier}=require('./push-service');
/** Small in-memory limiter so one device cannot burn the AI quota. */
function rateLimit({max,windowMs,now=()=>Date.now(),message='Too many questions. Please wait a minute and try again.'}){
  const hits=new Map();
  return (req,res,next)=>{
    const t=now(),ip=req.ip||'unknown';
    const list=(hits.get(ip)||[]).filter(x=>t-x<windowMs);
    if(list.length>=max){hits.set(ip,list);return res.status(429).json({error:message})}
    list.push(t);hits.set(ip,list);
    if(hits.size>5000)for(const [k,v] of hits)if(!v.some(x=>t-x<windowMs))hits.delete(k);
    next();
  };
}
/** Wraps a Node module for a <script> tag: its top-level names stay private; it sets globalThis.JB… itself. */
const wrapForBrowser=src=>'(function(){\n'+src+'\n})();\n';
function createApp({apiKey=process.env.ACCUWEATHER_API_KEY,geminiKey=process.env.GEMINI_API_KEY,geminiModel=process.env.GEMINI_MODEL,ttsModel=process.env.GEMINI_TTS_MODEL,fetchImpl,aiLimit=12,ttsLimit=40,sosLimit=10,fishLimit=10,notifier,sos,trustProxy=process.env.TRUST_PROXY==='1'}={}){
  const app=express();
  const weather=createWeatherService({apiKey,...(fetchImpl?{fetchImpl}:{})});
  const assistant=createAssistant({apiKey:geminiKey,model:geminiModel,...(fetchImpl?{fetchImpl}:{})});
  const fish=createFishId({apiKey:geminiKey,...(fetchImpl?{fetchImpl}:{})});
  const tts=createTts({apiKey:geminiKey,model:ttsModel,...(fetchImpl?{fetchImpl}:{})});
  notifier=notifier||createNotifier();
  sos=sos||createSos({notify:notifier.notify});
  app.disable('x-powered-by');
  if(trustProxy)app.set('trust proxy',true);
  // Existing GitHub project has index.html at root. Serve it until a reviewed UI migration.
  app.get('/',(_req,res)=>res.sendFile(path.join(__dirname,'index.html')));
  // Download page for the Android app and the installable web app.
  app.get(['/get','/get/'],(_req,res)=>res.sendFile(path.join(__dirname,'public','get.html')));
  // Mode for the page: this server answers /api/… itself. (The free Firebase build writes JB_MODE='free'.)
  app.get('/config.js',(_req,res)=>{res.type('application/javascript').set('Cache-Control','no-cache').send("window.JB_MODE='server';\n")});
  // Shared code the page needs in free mode, wrapped so its names stay out of the page's global scope.
  const shared={'/lib/geo.js':'geo.js','/lib/weather-service.js':'weather-service.js','/lib/fish-service.js':'fish-service.js'};
  app.get(Object.keys(shared),(req,res)=>{res.type('application/javascript').send(wrapForBrowser(require('fs').readFileSync(path.join(__dirname,shared[req.path]),'utf8')))});
  app.get('/sw.js',(_req,res)=>{res.set({'Cache-Control':'no-cache','Service-Worker-Allowed':'/'});res.sendFile(path.join(__dirname,'public','sw.js'))});
  app.use(express.static(path.join(__dirname,'public'),{setHeaders:(res,file)=>{if(/latest\.json$|\.webmanifest$/.test(file))res.set('Cache-Control','no-cache')}}));
  app.get('/api/health',(_req,res)=>res.json({
    ok:true,accuWeatherConfigured:keyConfigured(apiKey),liveSources:weather.sources(),
    aiConfigured:assistant.configured,aiProvider:assistant.configured?'Gemini':null,
    aiStatus:assistant.status().state,aiModel:assistant.configured?assistant.status().model:null,aiCheckedAt:assistant.status().checkedAt,ttsConfigured:tts.configured,fishConfigured:fish.configured,
    emergencyDispatchEnabled:false,
    nearbySos:{radiusKm:sos.radiusKm,store:sos.store.kind,webPush:Boolean(notifier.webPushKey),androidPush:notifier.fcm}
  }));
  // ---- Nearby SOS: a phone holding SOS makes every other phone within 10 km sound its siren. ----
  const sosError=(res,error,what)=>{
    if(!error.status||error.status>=500)console.error(what+' failed:',error.message);
    const status=[400,404].includes(error.status)?error.status:502;
    res.status(status).json({error:status===502?'The SOS service is unavailable right now. Call 999.':error.message});
  };
  app.get('/api/push/key',(_req,res)=>res.json({webPushKey:notifier.webPushKey}));
  app.post('/api/devices',rateLimit({max:30,windowMs:60*1000,message:'Too many updates. Please wait a minute.'}),express.json({limit:'8kb'}),async(req,res)=>{
    res.set('Cache-Control','no-store');
    const {deviceId,lat,lon,push}=req.body||{};
    try{res.json(await sos.register({deviceId,lat,lon,push}))}catch(error){sosError(res,error,'Device update')}
  });
  app.post('/api/sos',rateLimit({max:sosLimit,windowMs:60*1000,message:'Too many SOS requests. Please wait a minute. In danger, call 999.'}),express.json({limit:'4kb'}),async(req,res)=>{
    res.set('Cache-Control','no-store');
    const {deviceId,lat,lon,kinds,note}=req.body||{};
    try{res.json(await sos.raise({deviceId,lat,lon,kinds,note}))}catch(error){sosError(res,error,'SOS')}
  });
  app.post('/api/sos/cancel',express.json({limit:'2kb'}),async(req,res)=>{
    res.set('Cache-Control','no-store');
    const {deviceId,id}=req.body||{};
    try{res.json(await sos.cancel({deviceId,id}))}catch(error){sosError(res,error,'SOS cancel')}
  });
  app.get('/api/sos/near',rateLimit({max:120,windowMs:60*1000,message:'Too many checks. Please wait a minute.'}),async(req,res)=>{
    res.set('Cache-Control','no-store');
    try{
      const [alerts,mine]=await Promise.all([sos.near({lat:req.query.lat,lon:req.query.lon,deviceId:req.query.device}),sos.mine(req.query.device)]);
      res.json({alerts,mine,radiusKm:sos.radiusKm});
    }catch(error){sosError(res,error,'SOS check')}
  });
  app.get('/api/weather',async(req,res)=>{
    res.set('Cache-Control','no-store');
    const lat=Number(req.query.lat),lon=Number(req.query.lon);
    if(!req.query.lat||!req.query.lon||!Number.isFinite(lat)||!Number.isFinite(lon)||lat< -90||lat>90||lon< -180||lon>180)
      return res.status(400).json({error:'Valid latitude and longitude are required.'});
    try{res.json(await weather.getWeather(lat,lon));}
    catch(error){
      console.error('Live weather request failed:',error.message);
      const status=[401,403,404,429,503].includes(error.status)?error.status:502;
      const messages={
        401:'AccuWeather rejected the API key (401).',
        403:'AccuWeather denied this endpoint (403). Check subscription access.',
        404:'AccuWeather could not identify this location.',
        429:'AccuWeather quota exceeded (429).',
        503:'Live weather is unavailable right now. Check the internet connection and try again.'
      };
      res.status(status).json({error:messages[status]||'Live weather temporarily unavailable.'});
    }
  });
  // Bangla voice for devices without one installed. Returns audio/wav.
  app.post('/api/tts',rateLimit({max:ttsLimit,windowMs:60*1000}),express.json({limit:'8kb'}),async(req,res)=>{
    const {text,lang}=req.body||{};
    try{
      const {wav,cached}=await tts.say(text,lang);
      res.set({'Content-Type':'audio/wav','Cache-Control':'private, max-age=86400','X-Voice-Cache':cached?'hit':'miss'});
      res.send(wav);
    }catch(error){
      if(error.status!==503&&error.status!==400)console.error('Voice request failed:',error.message);
      const status=[400,429,503].includes(error.status)?error.status:502;
      res.status(status).json({error:status===400||status===503?error.message:'Server voice is unavailable right now.'});
    }
  });
  app.post('/api/assistant',rateLimit({max:aiLimit,windowMs:60*1000}),express.json({limit:'32kb'}),async(req,res)=>{
    res.set('Cache-Control','no-store');
    const {question,conditions,language}=req.body||{};
    try{res.json(await assistant.ask({question,conditions,language}));}
    catch(error){
      if(error.status!==503&&error.status!==400)console.error('Live AI request failed:',error.message);
      const status=[400,503].includes(error.status)?error.status:error.status===429?429:502;
      const messages={429:'The AI service is busy (quota reached). Offline guidance only.',502:'Live AI is unavailable right now. Offline guidance only.'};
      res.status(status).json({error:status===400||status===503?error.message:messages[status]});
    }
  });
  // Fish identification from a photo (camera page). The photo goes to Gemini only; it is not stored.
  app.post('/api/fish',rateLimit({max:fishLimit,windowMs:60*1000,message:'Too many photos. Please wait a minute.'}),express.json({limit:'6mb'}),async(req,res)=>{
    res.set('Cache-Control','no-store');
    try{res.json(await fish.identify(req.body||{}));}
    catch(error){
      if(![400,413,503].includes(error.status))console.error('Fish identification failed:',error.message);
      const status=[400,413,429,503].includes(error.status)?error.status:502;
      res.status(status).json({error:error.message});
    }
  });
  app.locals.assistant=assistant;
  app.locals.notifier=notifier;
  return app;
}
if(require.main===module){
  const PORT=process.env.PORT||3000;
  const app=createApp();
  app.listen(PORT,async()=>{
    console.log('Jele Barta running at http://localhost:'+PORT);
    console.log('Weather: '+(keyConfigured(process.env.ACCUWEATHER_API_KEY)?'AccuWeather (key set, not verified), Open-Meteo backup':'Open-Meteo (no AccuWeather key)')+' · Waves: Open-Meteo Marine');
    const n=app.locals.notifier;
    console.log('Nearby SOS: on (10 km) · push to closed apps: '+(n.webPushKey?'web push ready':'off (set VAPID keys in .env)')+' · 999 is not dispatched by the app');
    const ai=app.locals.assistant;
    if(!ai.configured){console.log('Live AI: not configured. Set GEMINI_API_KEY in .env (offline guidance until then).');return}
    const report=s=>console.log('Live AI: Gemini '+({connected:'connected ('+s.model+')',key_rejected:'KEY REJECTED, check GEMINI_API_KEY',busy:'busy (quota), will retry',unreachable:'unreachable, will retry'}[s.state]||s.state));
    let last=(await ai.check()).state;report(ai.status());
    // Re-check every 10 minutes so /api/health shows the real state; log only when it changes.
    setInterval(async()=>{const s=await ai.check();if(s.state!==last){last=s.state;report(s)}},10*60*1000).unref();
  });
}
module.exports={createApp,wrapForBrowser};
