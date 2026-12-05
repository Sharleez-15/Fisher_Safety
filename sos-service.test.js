'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {createSos,cleanPush}=require('./sos-service');
const {geohash,nearbyCells,distanceKm,bearingDeg}=require('./geo');

// Kuakata beach and points around it.
const KUAKATA={lat:21.8167,lon:90.1203};
const east=km=>({lat:KUAKATA.lat,lon:KUAKATA.lon+km/(111.32*Math.cos(KUAKATA.lat*Math.PI/180))});
const id=n=>('device-'+n).padEnd(20,'x');
const web=n=>({type:'web',subscription:{endpoint:'https://push.example/'+n,keys:{p256dh:'p'.repeat(80),auth:'a'.repeat(22)}}});

test('geo helpers: geohash, neighbour cells, distance and bearing',()=>{
  assert.equal(geohash(57.64911,10.40744,6),'u4pruy');                    // reference value
  const cells=nearbyCells(KUAKATA.lat,KUAKATA.lon);
  assert.equal(cells.length,9);
  assert.ok(cells.includes(geohash(KUAKATA.lat,KUAKATA.lon)));
  assert.ok(Math.abs(distanceKm(KUAKATA,east(10))-10)<0.05);
  assert.equal(bearingDeg(KUAKATA,east(5)),90);
  assert.equal(bearingDeg(KUAKATA,{lat:KUAKATA.lat+0.1,lon:KUAKATA.lon}),0);
  // A point 9.9 km away in any direction is always inside the 9 cells.
  for(let b=0;b<360;b+=15){const r=9.9/111.32,p={lat:KUAKATA.lat+r*Math.cos(b*Math.PI/180),lon:KUAKATA.lon+r*Math.sin(b*Math.PI/180)/Math.cos(KUAKATA.lat*Math.PI/180)};
    assert.ok(cells.includes(geohash(p.lat,p.lon)),'bearing '+b)}
});

test('SOS reaches phones within 10 km, not farther ones and not the sender',async()=>{
  const sent=[];let t=1e12;
  const sos=createSos({clock:()=>t,notify:async(push,payload)=>{sent.push({to:push.subscription.endpoint,payload});return true}});
  await sos.register({deviceId:id('me'),...KUAKATA,push:web('me')});
  await sos.register({deviceId:id('near'),...east(3),push:web('near')});
  await sos.register({deviceId:id('edge'),...east(9.5),push:web('edge')});
  await sos.register({deviceId:id('far'),...east(14),push:web('far')});
  await sos.register({deviceId:id('nopush'),...east(1)});
  const r=await sos.raise({deviceId:id('me'),...KUAKATA,kinds:['engine','pirates','hack'],note:'<b>ইঞ্জিন বন্ধ</b>'});
  assert.equal(r.nearby,3);                                   // near, edge, nopush
  assert.equal(r.pushed,2);                                   // nopush has no push address
  assert.deepEqual(sent.map(s=>s.to).sort(),['https://push.example/edge','https://push.example/near']);
  const p=sent.find(s=>s.to.endsWith('near')).payload;
  assert.equal(p.type,'sos');assert.equal(p.distanceKm,3);assert.equal(p.bearing,270);   // the person is to the west
  assert.deepEqual(p.kinds,['engine','pirates']);
  assert.equal(p.note,'b ইঞ্জিন বন্ধ /b');
  assert.equal(p.deviceId,undefined,'device ids are never sent to other phones');

  // Phones with the app open see it by polling; the sender and far phones do not.
  const seen=await sos.near({...east(3),deviceId:id('near')});
  assert.equal(seen.length,1);assert.equal(seen[0].id,r.id);assert.equal(seen[0].distanceKm,3);
  assert.equal((await sos.near({...KUAKATA,deviceId:id('me')})).length,0);
  assert.equal((await sos.near({...east(14),deviceId:id('far')})).length,0);
  assert.equal((await sos.mine(id('me'))).id,r.id);

  // Holding SOS again renews the same alert and does not spam pushes within 2 minutes.
  t+=30*1000;const again=await sos.raise({deviceId:id('me'),...KUAKATA,kinds:[]});
  assert.equal(again.id,r.id);assert.equal(again.renewed,true);assert.equal(again.pushed,0);assert.equal(sent.length,2);
  t+=3*60*1000;assert.equal((await sos.raise({deviceId:id('me'),...KUAKATA})).pushed,2);

  // Only the sender can end it; after that nobody is alerted.
  await assert.rejects(sos.cancel({deviceId:id('near'),id:r.id}),{status:404});
  await sos.cancel({deviceId:id('me'),id:r.id});
  assert.equal((await sos.near({...east(3)})).length,0);
  assert.equal(await sos.mine(id('me')),null);
});

test('SOS expires after 30 minutes; stale phones and unsubscribed phones are skipped',async()=>{
  let t=1e12;const sent=[];
  const sos=createSos({clock:()=>t,notify:async push=>{sent.push(push.subscription.endpoint);return push.subscription.endpoint.endsWith('gone')?'gone':true}});
  await sos.register({deviceId:id('old'),...east(2),push:web('old')});
  t+=8*24*3600*1000;                                            // not seen for 8 days
  await sos.register({deviceId:id('gone'),...east(2),push:web('gone')});
  const r=await sos.raise({deviceId:id('me'),...KUAKATA});
  assert.equal(r.nearby,1);assert.deepEqual(sent,['https://push.example/gone']);
  assert.equal((await sos.store.getDevice(id('gone'))).push,null);  // unsubscribed: push address removed
  t+=31*60*1000;
  assert.equal((await sos.near(east(2))).length,0);
});

test('bad input is refused',async()=>{
  const sos=createSos();
  await assert.rejects(sos.raise({deviceId:'short',...KUAKATA}),{status:400});
  await assert.rejects(sos.raise({deviceId:id('a'),lat:200,lon:90}),{status:400});
  await assert.rejects(sos.register({deviceId:id('a'),lat:'x',lon:1}),{status:400});
  await assert.rejects(sos.near({lat:null,lon:null}),{status:400});
  assert.equal(cleanPush({type:'web',subscription:{endpoint:'http://insecure',keys:{p256dh:'p',auth:'a'}}}),null);
  assert.equal(cleanPush({type:'fcm',token:'x'}),null);
  assert.deepEqual(cleanPush({type:'fcm',token:'t'.repeat(150)}),{type:'fcm',token:'t'.repeat(150)});
});
