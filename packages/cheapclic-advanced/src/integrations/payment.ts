/** Payment integration: UPI deep links + Razorpay/Stripe adapters.
 * NO real charges here without user's own keys; mock mode by default.
 * Webhook verification uses HMAC-SHA256 (WebCrypto, works Node+browser). */
export function upiPaymentLink(o:{upiId:string;payeeName:string;amountInr:number;note?:string;txnRef?:string}):string{
  if(!/^[\w.\-]{2,}@[a-zA-Z][a-zA-Z0-9.\-]*$/.test(o.upiId)) throw new Error("invalid UPI id");
  if(!Number.isFinite(o.amountInr)||o.amountInr<=0) throw new Error("amount must be finite and > 0");
  if(!o.payeeName?.trim()) throw new Error("payeeName required");
  const q=new URLSearchParams({pa:o.upiId,pn:o.payeeName,am:o.amountInr.toFixed(2),cu:"INR",tn:o.note??"Cheapclic payment"});
  if(o.txnRef) q.set("tr",o.txnRef);
  return `upi://pay?${q.toString()}`;
}
/** QR payload = same UPI string; render with any QR lib in UI. */
export const upiQrPayload = upiPaymentLink;

async function hmacHex(secret:string,data:string):Promise<string>{
  const enc=new TextEncoder();
  const key=await crypto.subtle.importKey("raw",enc.encode(secret),{name:"HMAC",hash:"SHA-256"},false,["sign"]);
  const sig=await crypto.subtle.sign("HMAC",key,enc.encode(data));
  return [...new Uint8Array(sig)].map(b=>b.toString(16).padStart(2,"0")).join("");
}
export function timingSafeEqual(a:string,b:string):boolean{
  if(a.length!==b.length) return false; let d=0; for(let i=0;i<a.length;i++) d|=a.charCodeAt(i)^b.charCodeAt(i); return d===0;
}
export async function verifyRazorpayWebhook(body:string,signature:string,secret:string){ return timingSafeEqual(await hmacHex(secret,body),signature); }
export async function verifyStripeWebhook(body:string,header:string,secret:string,toleranceSec=300,nowSec=Math.floor(Date.now()/1000)){
  const parts:Record<string,string[]>={};
  for(const p of header.split(",")){const i=p.indexOf("=");if(i<1)continue;(parts[p.slice(0,i)]??=[]).push(p.slice(i+1));}
  const t=parts.t?.[0]; if(!t||!parts.v1?.length) return false;
  const ts=Number(t); if(!Number.isFinite(ts)||Math.abs(nowSec-ts)>toleranceSec) return false; // replay protection
  const expected=await hmacHex(secret,`${t}.${body}`);
  return parts.v1.some(sig=>timingSafeEqual(expected,sig));
}
export interface CheckoutSession{id:string;url:string;mock:boolean;provider:string}
export class RazorpayAdapter{
  cfg:{keyId?:string;keySecret?:string}; fetchFn:typeof fetch;
  constructor(cfg:{keyId?:string;keySecret?:string}={},fetchFn:typeof fetch=fetch){this.cfg=cfg;this.fetchFn=fetchFn;}
  async createOrder(amountInr:number,receipt:string):Promise<CheckoutSession>{
    if(!Number.isFinite(amountInr)||amountInr<=0)throw new Error("amountInr must be finite and > 0");
    if(!receipt?.trim())throw new Error("receipt required");
    if(!this.cfg.keyId||!this.cfg.keySecret) return {id:`mock_order_${receipt}`,url:"mock://razorpay/checkout",mock:true,provider:"razorpay"};
    const auth=btoa(`${this.cfg.keyId}:${this.cfg.keySecret}`);
    const res=await this.fetchFn("https://api.razorpay.com/v1/orders",{method:"POST",headers:{authorization:`Basic ${auth}`,"content-type":"application/json"},body:JSON.stringify({amount:Math.round(amountInr*100),currency:"INR",receipt})});
    if(!res.ok) throw new Error(`Razorpay ${res.status}`);
    const d:any=await res.json(); return {id:d.id,url:`https://checkout.razorpay.com/v1/checkout.js?order_id=${d.id}`,mock:false,provider:"razorpay"};
  }
}
export class StripeAdapter{
  cfg:{secretKey?:string}; fetchFn:typeof fetch;
  constructor(cfg:{secretKey?:string}={},fetchFn:typeof fetch=fetch){this.cfg=cfg;this.fetchFn=fetchFn;}
  async createCheckout(amountUsd:number,productName:string,successUrl:string,cancelUrl:string):Promise<CheckoutSession>{
    if(!Number.isFinite(amountUsd)||amountUsd<=0)throw new Error("amountUsd must be finite and > 0");
    if(!productName?.trim())throw new Error("productName required");
    for(const u of [successUrl,cancelUrl]){let p:URL;try{p=new URL(u)}catch{throw new Error("invalid redirect URL")}if(p.protocol!=="https:"&&p.hostname!=="localhost")throw new Error("redirect URL must be https");}
    if(!this.cfg.secretKey) return {id:"mock_cs",url:"mock://stripe/checkout",mock:true,provider:"stripe"};
    const body=new URLSearchParams({mode:"payment",success_url:successUrl,cancel_url:cancelUrl,"line_items[0][quantity]":"1","line_items[0][price_data][currency]":"usd","line_items[0][price_data][unit_amount]":String(Math.round(amountUsd*100)),"line_items[0][price_data][product_data][name]":productName});
    const res=await this.fetchFn("https://api.stripe.com/v1/checkout/sessions",{method:"POST",headers:{authorization:`Bearer ${this.cfg.secretKey}`,"content-type":"application/x-www-form-urlencoded"},body});
    if(!res.ok) throw new Error(`Stripe ${res.status}`);
    const d:any=await res.json(); return {id:d.id,url:d.url,mock:false,provider:"stripe"};
  }
}
export function paymentsFromEnv(env:Record<string,string|undefined>=(globalThis as any).process?.env??{}){
  return { razorpay:new RazorpayAdapter({keyId:env.RAZORPAY_KEY_ID,keySecret:env.RAZORPAY_KEY_SECRET}),
           stripe:new StripeAdapter({secretKey:env.STRIPE_SECRET_KEY}), upiId:env.UPI_ID };
}
