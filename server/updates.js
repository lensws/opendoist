import { readFileSync } from 'node:fs';
import { readFile, writeFile, link, unlink, access } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { AppError } from './store.js';
const installedVersion = JSON.parse(readFileSync(new URL('../package.json', import.meta.url))).version;
const repository = 'https://api.github.com/repos/lensws/opendoist';
const day = 86400000;
export const stableVersion = value => typeof value === 'string' && /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(value) && value.length < 40;
export function newerVersion(a, b) {
  if (!stableVersion(a) || !stableVersion(b)) return false;
  const left=a.split('.').map(Number), right=b.split('.').map(Number);
  for(let i=0;i<3;i++) if(left[i]!==right[i]) return left[i]>right[i];
  return false;
}
export function releaseInfo(value) {
  const version=value?.tag_name?.replace(/^v/,'');
  if (!value || value.draft || value.prerelease || value.tag_name !== `v${version}` || !stableVersion(version)) throw Error('Invalid release');
  return {version, tag:value.tag_name, url:`https://github.com/lensws/opendoist/releases/tag/${value.tag_name}`, publishedAt:value.published_at || null};
}
export class UpdateManager {
  constructor(store,{fetcher=fetch,now=Date.now,directory=process.env.OPENDOIST_UPDATE_DIR || '',version=installedVersion}={}) {
    this.store=store;this.fetcher=fetcher;this.now=now;this.directory=directory;this.version=version;this.running=null;
    store.db.exec('CREATE TABLE IF NOT EXISTS update_state (id INTEGER PRIMARY KEY CHECK(id=1), data TEXT NOT NULL)');
  }
  state(){return JSON.parse(this.store.db.prepare('SELECT data FROM update_state WHERE id=1').get()?.data || '{"autoCheck":false}');}
  save(patch){const next={...this.state(),...patch};this.store.db.prepare('INSERT INTO update_state VALUES(1,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data').run(JSON.stringify(next));return next;}
  configure(body){if(typeof body.autoCheck!=='boolean' || Object.keys(body).some(k=>k!=='autoCheck'))throw new AppError(400,'Некорректная настройка обновлений');this.save({autoCheck:body.autoCheck});}
  async agent(){
    if(!this.directory)return {available:false,state:'unavailable'};
    try {
      const raw=await readFile(join(this.directory,'status.json'),'utf8');if(raw.length>16384)throw Error();
      const status=JSON.parse(raw);
      if(status.protocol!==1 || !['idle','checking','building','backup','installing','success','failed','rolled_back','rollback_failed'].includes(status.state))throw Error();
      const age=this.now()-Date.parse(status.updatedAt);
      const limit=['checking','building','backup','installing'].includes(status.state) ? 43*60000 : 120000;
      if(!Number.isFinite(age) || age>limit)throw Error();
      let pending=false;try{await access(join(this.directory,'request.json'));pending=true;}catch{}
      return {available:true,state:pending ? 'queued' : status.state,tag:/^v\d+\.\d+\.\d+$/.test(status.tag || '') ? status.tag : null,updatedAt:status.updatedAt || null};
    } catch {return {available:false,state:'unavailable'};}
  }
  async status(){const state=this.state();return {...state,current:this.version,available:!!state.latest && newerVersion(state.latest.version,this.version),agent:await this.agent()};}
  async check() {
    if(this.running)return this.running;
    if(this.state().checkedAt && this.now()-this.state().checkedAt < 60000)return this.status();
    this.running=(async()=>{
      try {
        const response=await this.fetcher(`${repository}/releases/latest`,{headers:{Accept:'application/vnd.github+json'},signal:AbortSignal.timeout(15000),redirect:'error'});
        if(response.status===404)this.save({latest:null,checkedAt:this.now(),error:null});
        else {if(!response.ok)throw Error();const raw=await response.text();if(raw.length>1000000)throw Error();this.save({latest:releaseInfo(JSON.parse(raw)),checkedAt:this.now(),error:null});}
      } catch {this.save({checkedAt:this.now(),error:'Не удалось проверить GitHub. Повторите позже.'});}
      return this.status();
    })().finally(()=>{this.running=null;});
    return this.running;
  }
  async request(tag) {
    const status=await this.check();
    if(status.error || !status.available || tag!==status.latest?.tag)throw new AppError(409,'Сначала проверьте доступную версию обновления');
    if(!status.agent.available)throw new AppError(409,'Сервис обновления на сервере не подключён');
    if(['queued','checking','building','backup','installing'].includes(status.agent.state))throw new AppError(409,'Обновление уже выполняется');
    const temp=join(this.directory,`.request-${randomUUID()}`);
    try {
      await writeFile(temp,JSON.stringify({tag}),{flag:'wx',mode:0o600});
      await link(temp,join(this.directory,'request.json'));
    } catch(error) {throw new AppError(error.code==='EEXIST' ? 409 : 503,error.code==='EEXIST' ? 'Обновление уже запрошено' : 'Не удалось передать запрос сервису обновления');}
    finally {await unlink(temp).catch(()=>{});}
    return this.status();
  }
  start(){this.timer=setInterval(()=>this.tick().catch(()=>{}),60000);this.timer.unref();this.tick().catch(()=>{});}
  async tick(){const s=this.state();if(s.autoCheck && (!s.checkedAt || this.now()-s.checkedAt>=day))await this.check();}
  async stop(){clearInterval(this.timer);await this.running;}
}
