/** Store integration (Feature 3 live): static storefront generator +
 * generic REST commerce adapter. No credentials in code — env/config only. */
import type { Business, Product, StoreAdapter } from "../auto-business.ts";
const esc=(s:string)=>s.replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]!));
export function renderStorefrontHtml(b:Business, opts:{currency?:string; upiId?:string}={}):string{
  const cur=esc(opts.currency??"$");
  const cards=b.products.map(p=>`<article class="card"><h3>${esc(p.name)}</h3><p class="price">${cur}${p.priceUsd.toFixed(2)}</p><p>${p.stock>0?`In stock: ${p.stock}`:"Out of stock"}</p>${opts.upiId&&p.stock>0?`<a class="buy" href="upi://pay?pa=${encodeURIComponent(opts.upiId)}&pn=${encodeURIComponent(b.name)}&am=${p.priceUsd.toFixed(2)}&cu=INR&tn=${encodeURIComponent(p.name)}">Buy with UPI</a>`:`<button ${p.stock<=0?"disabled":""}>Buy</button>`}</article>`).join("\n");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(b.name)} — Cheapclic Store</title><style>body{font-family:system-ui;background:#0b0b0f;color:#f5efe0;margin:0;padding:32px}h1{font-size:40px}.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:16px}.card{background:#17171f;border:1px solid #2a2a35;border-radius:16px;padding:20px}.price{font-size:24px;font-weight:700}.buy,button{display:inline-block;background:#7c5cff;color:#fff;padding:10px 18px;border-radius:999px;text-decoration:none;border:0}</style></head><body><h1>${esc(b.name)}</h1><p>Powered by Cheapclic Auto Business</p><div class="grid">${cards||"<p>No products yet.</p>"}</div></body></html>`;
}
/** Writes a real index.html via injected writer (fs in Node, download in browser). */
export class StaticStoreAdapter implements StoreAdapter {
  writeFile:(path:string,html:string)=>Promise<void>; opts:{outDir?:string;publicUrl?:string;upiId?:string};
  constructor(writeFile:(path:string,html:string)=>Promise<void>, opts:{outDir?:string;publicUrl?:string;upiId?:string}={}){this.writeFile=writeFile;this.opts=opts;}
  async buildStore(b:Business){ if(!/^[A-Za-z0-9._-]+$/.test(b.id)||b.id.includes('..'))throw new Error('invalid business id for path'); const dir=this.opts.outDir??`store/${b.id}`; await this.writeFile(`${dir}/index.html`,renderStorefrontHtml(b,{upiId:this.opts.upiId})); return {url:this.opts.publicUrl??`${dir}/index.html`}; }
  async publishProduct(b:Business,_p:Product){ await this.buildStore(b); }
}
/** Generic REST commerce (Shopify/Woo/custom behind your own API gateway). */
export class RestCommerceAdapter implements StoreAdapter {
  cfg:{baseUrl?:string;apiKey?:string}; fetchFn:typeof fetch;
  constructor(cfg:{baseUrl?:string;apiKey?:string}, fetchFn:typeof fetch=fetch){this.cfg=cfg;this.fetchFn=fetchFn;}
  private async post(path:string,body:unknown){
    if(!this.cfg.baseUrl) return {mock:true,path,body}; // mock until env configured
    const res=await this.fetchFn(`${this.cfg.baseUrl.replace(/\/$/,"")}${path}`,{method:"POST",headers:{"content-type":"application/json",...(this.cfg.apiKey?{authorization:`Bearer ${this.cfg.apiKey}`}:{})},body:JSON.stringify(body)});
    if(!res.ok) throw new Error(`commerce API ${res.status}`);
    return res.json().catch(()=>({ok:true}));
  }
  async buildStore(b:Business){ const r:any=await this.post("/stores",{id:b.id,name:b.name}); return {url:r.url??(r.mock?`mock://store/${b.id}`:"")}; }
  async publishProduct(b:Business,p:Product){ await this.post(`/stores/${encodeURIComponent(b.id)}/products`,p); }
}
export function restCommerceFromEnv(env:Record<string,string|undefined>=(globalThis as any).process?.env??{}){
  return new RestCommerceAdapter({baseUrl:env.COMMERCE_API_BASE_URL,apiKey:env.COMMERCE_API_KEY});
}
