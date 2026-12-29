/** Persistence: JSON file (Node, injected fs) + localStorage (browser). */
export interface KvStore{get<T>(k:string):Promise<T|null>;set<T>(k:string,v:T):Promise<void>;delete(k:string):Promise<void>;keys():Promise<string[]>}
export class MemoryKv implements KvStore{ private m=new Map<string,string>();
  async get<T>(k:string){const v=this.m.get(k);return v?JSON.parse(v) as T:null}
  async set<T>(k:string,v:T){if(v===undefined)throw new Error('cannot store undefined');this.m.set(k,JSON.stringify(v))}
  async delete(k:string){this.m.delete(k)} async keys(){return [...this.m.keys()]} }
export class LocalStorageKv implements KvStore{
  prefix:string; ls:Storage|undefined;
  constructor(prefix="cheapclic:",ls:Storage|undefined=(globalThis as any).localStorage){this.prefix=prefix;this.ls=ls;}
  private need(){ if(!this.ls) throw new Error("localStorage unavailable"); return this.ls; }
  async get<T>(k:string){const v=this.need().getItem(this.prefix+k);return v?JSON.parse(v) as T:null}
  async set<T>(k:string,v:T){this.need().setItem(this.prefix+k,JSON.stringify(v))}
  async delete(k:string){this.need().removeItem(this.prefix+k)}
  async keys(){const ls=this.need();return Object.keys(ls).filter(k=>k.startsWith(this.prefix)).map(k=>k.slice(this.prefix.length))}
}
/** Node JSON file store; fs functions injected so browser bundles stay clean. */
export class JsonFileKv implements KvStore{
  path:string; io:{read:(p:string)=>Promise<string>;write:(p:string,s:string)=>Promise<void>};
  constructor(path:string,io:{read:(p:string)=>Promise<string>;write:(p:string,s:string)=>Promise<void>} ){this.path=path;this.io=io;}
  private async load():Promise<Record<string,unknown>>{ let raw:string; try{raw=await this.io.read(this.path)}catch{return{}}
    if(!raw.trim())return{}; const d=JSON.parse(raw); // corrupt JSON throws instead of silently wiping data
    if(!d||typeof d!=="object"||Array.isArray(d))throw new Error("kv file is not a JSON object"); return d; }
  private async save(d:Record<string,unknown>){ await this.io.write(this.path,JSON.stringify(d,null,2)); }
  async get<T>(k:string){const d=await this.load();return (d[k] as T)??null}
  async set<T>(k:string,v:T){const d=await this.load();d[k]=v;await this.save(d)}
  async delete(k:string){const d=await this.load();delete d[k];await this.save(d)}
  async keys(){return Object.keys(await this.load())}
}
export async function nodeJsonFileKv(path:string):Promise<JsonFileKv>{
  const fs=await import("node:fs/promises");
  return new JsonFileKv(path,{read:p=>fs.readFile(p,"utf8"),write:async(p,s)=>{await fs.mkdir(p.split("/").slice(0,-1).join("/")||".",{recursive:true});await fs.writeFile(p,s)}});
}
