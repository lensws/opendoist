import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Store} from '../server/store.js';
import {UpdateManager,newerVersion,releaseInfo} from '../server/updates.js';
const release={tag_name:'v0.3.0',draft:false,prerelease:false,published_at:'2026-12-08T10:00:00Z'};
const response=value=>({ok:true,status:200,text:async()=>JSON.stringify(value)});
test('only stable newer semantic versions produce an update',()=>{
 assert.equal(newerVersion('1.10.0','1.9.9'),true);assert.equal(newerVersion('1.2.0','1.2.0'),false);assert.equal(newerVersion('1.2.0','1.10.0'),false);assert.equal(newerVersion('1.2.0-beta','1.0.0'),false);
 for(const value of [{...release,prerelease:true},{...release,draft:true},{...release,tag_name:'main'},{...release,tag_name:'v1.2.3/evil'}])assert.throws(()=>releaseInfo(value));
 assert.equal(releaseInfo({...release,html_url:'https://evil.example'}).url,'https://github.com/lensws/opendoist/releases/tag/v0.3.0');
});
test('checks are opt-in, cached, persistent and handle absent releases/network errors',async()=>{
 const store=new Store(':memory:');let now=100000,calls=0;
 let fetcher=async()=>{calls++;return response(release);};
 const manager=new UpdateManager(store,{version:'0.2.0',now:()=>now,fetcher:(...args)=>fetcher(...args)});
 try{
  await manager.tick();assert.equal(calls,0);
  manager.configure({autoCheck:true});await manager.tick();assert.equal(calls,1);assert.equal((await manager.status()).available,true);
  await Promise.all([manager.check(),manager.check()]);assert.equal(calls,1);
  now+=86400000;await manager.tick();assert.equal(calls,2);
  assert.equal(new UpdateManager(store).state().autoCheck,true);
  now+=60001;fetcher=async()=>({ok:false,status:404});assert.equal((await manager.check()).latest,null);
  now+=60001;fetcher=async()=>{throw Error('secret response');};assert.match((await manager.check()).error,/Не удалось/);assert.doesNotMatch(JSON.stringify(manager.state()),/secret response/);
  assert.throws(()=>manager.configure({autoCheck:'yes'}),{status:400});
 }finally{await manager.stop();store.close();}
});
test('install accepts only latest checked release and atomically queues a single request',async()=>{
 const directory=mkdtempSync(join(tmpdir(),'opendoist-updates-')),store=new Store(':memory:');const now=Date.now();
 const status=state=>writeFileSync(join(directory,'status.json'),JSON.stringify({protocol:1,state,updatedAt:new Date(now).toISOString()}));status('idle');
 const manager=new UpdateManager(store,{directory,version:'0.2.0',now:()=>now,fetcher:async()=>response(release)});
 try{
  await assert.rejects(manager.request('main'),{status:409});
  const results=await Promise.allSettled([manager.request('v0.3.0'),manager.request('v0.3.0')]);
  assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
  assert.deepEqual(JSON.parse(readFileSync(join(directory,'request.json'))),{tag:'v0.3.0'});
  assert.equal((await manager.status()).agent.state,'queued');
  rmSync(join(directory,'request.json'));status('building');await assert.rejects(manager.request('v0.3.0'),{status:409});
  writeFileSync(join(directory,'status.json'),JSON.stringify({protocol:1,state:'idle',updatedAt:'2020-01-01'}));assert.equal((await manager.status()).agent.available,false);
 }finally{await manager.stop();store.close();rmSync(directory,{recursive:true,force:true});}
});
