'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {createWeatherService}=require('./weather-service');
const ok=body=>({ok:true,json:async()=>body});
const fail=status=>({ok:false,status,json:async()=>({})});
const isAccu=url=>url.host==='dataservice.accuweather.com';
const isOmWeather=url=>url.host==='api.open-meteo.com';
const isMarine=url=>url.host==='marine-api.open-meteo.com';

const sample={
  Temperature:{Metric:{Value:28}},Visibility:{Metric:{Value:4.2}},
  Pressure:{Metric:{Value:1007}},Wind:{Speed:{Metric:{Value:22}},Direction:{Localized:'SW',Degrees:225}},
  WindGust:{Speed:{Metric:{Value:34}}},RelativeHumidity:87,HasPrecipitation:false,
  LocalObservationDateTime:'2026-11-20T10:00:00+06:00'
};
const omWeather={utc_offset_seconds:21600,
  current:{time:'2026-12-04T16:00',temperature_2m:25,relative_humidity_2m:61,weather_code:95,pressure_msl:1004.5,wind_speed_10m:41.2,wind_direction_10m:340,wind_gusts_10m:66,visibility:800,precipitation:1.2},
  daily:{time:['2026-12-04','2026-12-05'],weather_code:[95,0],temperature_2m_max:[29,30],temperature_2m_min:[24,23],precipitation_probability_max:[80,5],wind_speed_10m_max:[44,12],wind_gusts_10m_max:[70,22]}};
const omMarine={utc_offset_seconds:21600,current:{time:'2026-12-04T16:00',wave_height:2.8,wave_direction:190,wave_period:9.5,swell_wave_height:1.9},
  daily:{time:['2026-12-04','2026-12-05'],wave_height_max:[3.1,0.6]}};

/** Routes each provider to a handler; anything unexpected fails the test loudly. */
function router({accu,om=()=>ok(omWeather),marine=()=>ok(omMarine)}){
  const urls=[];
  const fetchImpl=async(url,opts)=>{urls.push({url:new URL(String(url)),opts});
    if(isAccu(url))return accu?accu(url,opts):fail(500);
    if(isOmWeather(url))return om(url);
    if(isMarine(url))return marine(url);
    throw new Error('unexpected host '+url.host)};
  return {fetchImpl,urls};
}
const accuOk=url=>url.pathname.includes('geoposition')?ok({Key:'123',LocalizedName:'Coast'}):url.pathname.includes('currentconditions')?ok([sample]):ok({DailyForecasts:[{Date:'2026-12-04T07:00:00+06:00',Day:{IconPhrase:'Sunny'}}]});

test('with a key: AccuWeather weather, apikey sent, measurements mapped, cached',async()=>{
 const {fetchImpl,urls}=router({accu:accuOk});
 const svc=createWeatherService({apiKey:'test-secret',fetchImpl,now:()=>Date.parse('2026-11-20T05:00:00Z')});
 const first=await svc.getWeather(22.2,90.6);
 assert.equal(first.source,'AccuWeather');
 assert.equal(first.weather.visibility_km,4.2);
 assert.equal(first.weather.pressure_hpa,1007);
 assert.equal(first.weather.wind_speed_kmh,22);
 assert.equal(first.weather.wind_gust_kmh,34);
 assert.equal(first.weather.wind_direction_degrees,225);
 assert.equal(first.weather.observation_time,sample.LocalObservationDateTime);
 assert.equal(first.notice,null);
 assert.equal(first.cached,false);
 assert.equal((await svc.getWeather(22.2,90.6)).cached,true);
 const accuUrls=urls.filter(u=>isAccu(u.url));
 assert.equal(accuUrls.length,3);
 for(const {url} of accuUrls)assert.equal(url.searchParams.get('apikey'),'test-secret');
 assert.ok(urls.every(u=>isAccu(u.url)||!String(u.url).includes('test-secret')),'key never sent to other providers');
});
test('sends the AccuWeather key both ways so old and new keys work',async()=>{
 const {fetchImpl,urls}=router({accu:accuOk});
 await createWeatherService({apiKey:'k123',fetchImpl}).getWeather(22,90);
 assert.deepEqual(urls.filter(u=>isAccu(u.url)).map(u=>u.opts.headers.Authorization),['Bearer k123','Bearer k123','Bearer k123']);
 assert.ok(urls.filter(u=>!isAccu(u.url)).every(u=>!u.opts.headers.Authorization));
});
test('waves come from Open-Meteo Marine and are added to each forecast day',async()=>{
 const {fetchImpl}=router({accu:accuOk});
 const r=await createWeatherService({apiKey:'k',fetchImpl}).getWeather(21.8,90.1);
 assert.equal(r.marine.wave_height,2.8);
 assert.equal(r.marine.wave_period_s,9.5);
 assert.equal(r.marine.swell_wave_height,1.9);
 assert.equal(r.marine.observation_time,'2026-12-04T16:00:00+06:00');
 assert.equal(r.fiveDayForecast[0].Day.WaveHeightMax,3.1);
});
test('no key: live weather from Open-Meteo in the same shape',async()=>{
 const {fetchImpl,urls}=router({});
 const r=await createWeatherService({apiKey:'PASTE_YOUR_NEW_KEY_HERE',fetchImpl}).getWeather(21.8,90.1);
 assert.equal(urls.filter(u=>isAccu(u.url)).length,0);
 assert.equal(r.source,'Open-Meteo');
 assert.equal(r.weather.condition,'Thunderstorms');
 assert.equal(r.weather.visibility_km,0.8);            // metres → km
 assert.equal(r.weather.wind_speed_kmh,41.2);
 assert.equal(r.weather.wind_gust_kmh,66);
 assert.equal(r.weather.wind_direction,'NNW');
 assert.equal(r.weather.observation_time,'2026-12-04T16:00:00+06:00');
 assert.equal(r.fiveDayForecast.length,2);
 const d0=r.fiveDayForecast[0];
 assert.equal(d0.Date,'2026-12-04T00:00:00+06:00');
 assert.equal(d0.Temperature.Maximum.Value,29);
 assert.equal(d0.Day.WindGust.Speed.Value,70);
 assert.equal(d0.Day.WaveHeightMax,3.1);
});
test('AccuWeather failure falls back to Open-Meteo and says so',async()=>{
 const {fetchImpl}=router({accu:()=>fail(401)});
 const r=await createWeatherService({apiKey:'bad-key',fetchImpl}).getWeather(22,90);
 assert.equal(r.source,'Open-Meteo');
 assert.match(r.notice,/AccuWeather unavailable \(401\)/);
});
test('if every weather source fails, the AccuWeather status is kept',async()=>{
 const {fetchImpl}=router({accu:()=>fail(429),om:()=>fail(500)});
 await assert.rejects(createWeatherService({apiKey:'key',fetchImpl}).getWeather(22,90),{status:429});
});
test('no key and Open-Meteo down: fails closed with 503',async()=>{
 const {fetchImpl}=router({om:()=>fail(502)});
 await assert.rejects(createWeatherService({apiKey:'',fetchImpl}).getWeather(22,90),{status:503});
});
test('waves failing never blocks the weather',async()=>{
 const {fetchImpl}=router({marine:()=>fail(500)});
 const r=await createWeatherService({apiKey:'',fetchImpl}).getWeather(22,90);
 assert.equal(r.source,'Open-Meteo');
 assert.deepEqual(r.marine,{});
});
test('unavailable values stay null, not zero',async()=>{
 const {fetchImpl}=router({accu:url=>url.pathname.includes('geoposition')?ok({Key:'1'}):url.pathname.includes('currentconditions')?ok([{}]):ok({}),marine:()=>ok({current:{time:'2026-12-04T16:00',wave_height:null}})});
 const result=await createWeatherService({apiKey:'key',fetchImpl}).getWeather(20,90);
 assert.equal(result.weather.visibility_km,null);
 assert.equal(result.weather.wind_direction_degrees,null);
 assert.equal(result.weather.precipitation,null);
 assert.equal(result.marine.wave_height,null);
});
test('caches location for a day, conditions 10 min, forecast 1 hour, waves 30 min',async()=>{
 let t=Date.parse('2026-11-20T05:00:00Z');const calls={geo:0,cur:0,fc:0,sea:0};
 const {fetchImpl}=router({accu:url=>{
   if(url.pathname.includes('geoposition')){calls.geo++;return ok({Key:'9',LocalizedName:'Coast'})}
   if(url.pathname.includes('currentconditions')){calls.cur++;return ok([sample])}
   calls.fc++;return ok({DailyForecasts:[{Date:'2026-11-20'}]})},
   marine:()=>{calls.sea++;return ok(omMarine)}});
 const svc=createWeatherService({apiKey:'key',fetchImpl,now:()=>t});
 const first=await svc.getWeather(22.201,90.601);
 assert.equal(first.fetched,new Date(t).toISOString());
 await svc.getWeather(22.204,90.604);           // boat moved ~400 m: same grid square
 assert.deepEqual(calls,{geo:1,cur:1,fc:1,sea:1});
 t+=11*60*1000;                                  // 11 minutes later
 const later=await svc.getWeather(22.204,90.604);
 assert.deepEqual(calls,{geo:1,cur:2,fc:1,sea:1}); // only current conditions refreshed
 assert.equal(later.fetched,new Date(t).toISOString());
 t+=50*60*1000;                                  // past one hour
 await svc.getWeather(22.204,90.604);
 assert.deepEqual(calls,{geo:1,cur:3,fc:2,sea:2});
});
