'use strict';
require('dotenv').config();
const express=require('express');
const path=require('path');
const {createWeatherService,keyConfigured}=require('./weather-service');
const {createAssistant}=require('./assistant-service');
/** Small in-memory limiter so one device cannot burn the AI quota. */
function rateLimit({max,windowMs,now=()=>Date.now()}){
  const hits=new Map();
  return (req,res,next)=>{
    const t=now(),ip=req.ip||'unknown';
    const list=(hits.get(ip)||[]).filter(x=>t-x<windowMs);
    if(list.length>=max){hits.set(ip,list);return res.status(429).json({error:'Too many questions. Please wait a minute and try again.'})}
    list.push(t);hits.set(ip,list);
    if(hits.size>5000)for(const [k,v] of hits)if(!v.some(x=>t-x<windowMs))hits.delete(k);
    next();
  };
}
function createApp({apiKey=process.env.ACCUWEATHER_API_KEY,geminiKey=process.env.GEMINI_API_KEY,geminiModel=process.env.GEMINI_MODEL,fetchImpl,aiLimit=12}={}){
  const app=express();
  const weather=createWeatherService({apiKey,...(fetchImpl?{fetchImpl}:{})});
  const assistant=createAssistant({apiKey:geminiKey,model:geminiModel,...(fetchImpl?{fetchImpl}:{})});
  app.disable('x-powered-by');
  // Existing GitHub project has index.html at root. Serve it until a reviewed UI migration.
  app.get('/',(_req,res)=>res.sendFile(path.join(__dirname,'index.html')));
  app.use(express.static(path.join(__dirname,'public')));
  app.get('/api/health',(_req,res)=>res.json({
    ok:true,accuWeatherConfigured:keyConfigured(apiKey),liveSources:weather.sources(),
    aiConfigured:assistant.configured,aiProvider:assistant.configured?'Gemini':null,emergencyDispatchEnabled:false
  }));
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
  return app;
}
if(require.main===module){
  const PORT=process.env.PORT||3000;
  createApp().listen(PORT,()=>{
    console.log('Fisher Safety running at http://localhost:'+PORT);
    console.log('Weather: '+(keyConfigured(process.env.ACCUWEATHER_API_KEY)?'AccuWeather (key set, not verified), Open-Meteo backup':'Open-Meteo (no AccuWeather key)')+' · Waves: Open-Meteo Marine');
    const ai=createAssistant({apiKey:process.env.GEMINI_API_KEY,model:process.env.GEMINI_MODEL});
    console.log('Live AI: '+(ai.configured?'Gemini '+ai.model+' (key set, not verified)':'not configured (offline guidance only)'));
    console.log('SOS dispatch: not configured (local siren only)');
  });
}
module.exports={createApp};
