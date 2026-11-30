import {createClient} from '@supabase/supabase-js';
import nodemailer from 'nodemailer';
import {createHmac,timingSafeEqual,randomUUID} from 'node:crypto';
import {editions,emailHtml} from '../lib/email.mjs';
const env=process.env;
const eq=(a,b)=>{const x=Buffer.from(String(a)),y=Buffer.from(String(b));return x.length===y.length&&timingSafeEqual(x,y)};
const sign=x=>createHmac('sha256',env.SESSION_SECRET).update(x).digest('hex');
const session=()=>{let x=String(Date.now()+8*3600000)+'.'+randomUUID();return x+'.'+sign(x)};
function admin(req){const x=(req.headers.cookie||'').match(/(?:^|;\s*)scandal=([^;]+)/)?.[1];if(!x)return false;const [t,r,s]=x.split('.');return Number(t)>Date.now()&&!!r&&!!s&&eq(s,sign(t+'.'+r))}
const cookie=(v,age)=>`scandal=${v}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${age}`;
const clean=(v,n)=>typeof v==='string'?v.trim().slice(0,n):'';
const emailOK=x=>/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(x)&&!/[\r\n]/.test(x);
const fail=(res,n,error)=>res.status(n).json({error});
export default async function handler(req,res){
 res.setHeader('Cache-Control','no-store');
 try {
 if(!env.SUPABASE_URL||!env.SUPABASE_SECRET_KEY||!env.SESSION_SECRET||!env.ADMIN_PASSWORD||!env.SITE_URL) return fail(res,503,'Server setup incomplete.');
 const db=createClient(env.SUPABASE_URL,env.SUPABASE_SECRET_KEY,{auth:{persistSession:false,autoRefreshToken:false}});
 const run=async q=>{const {data,error}=await q;if(error)throw Error(error.message);return data};
 if(req.method==='GET'&&req.query.unsubscribe){const token=String(req.query.unsubscribe);if(!/^[0-9a-f-]{36}$/i.test(token))return fail(res,400,'Invalid link');res.setHeader('Content-Type','text/html; charset=utf-8');return res.end(`<form method="post" action="/api/action?unsubscribe=${token}"><h1>Unsubscribe from engagement reminders?</h1><button>Confirm unsubscribe</button></form>`)}
 if(req.method!=='POST')return fail(res,405,'Method not allowed');
 if(req.headers.origin!==new URL(env.SITE_URL).origin && req.headers.origin!==`https://${req.headers.host}`)return fail(res,403,'Invalid origin');
 if(req.query.unsubscribe){const token=String(req.query.unsubscribe);if(!/^[0-9a-f-]{36}$/i.test(token))return fail(res,400,'Invalid link');await run(db.from('subscribers').update({active:false}).eq('token',token));return res.status(200).send('You have unsubscribed.');}
 const b=req.body||{}, a=b.action; const ip=String(req.headers['x-vercel-forwarded-for']||req.headers['x-forwarded-for']||'unknown').split(',')[0].trim();
 const limit=async (key,max,mins)=>{const bucket=sign(key+':'+ip+':'+Math.floor(Date.now()/(mins*60000)));return (await run(db.rpc('hit_limit',{p_bucket:bucket})))<=max};
 if(a==='login'){if(!await limit('login',8,15))return fail(res,429,'Too many attempts. Try again later.');if(!eq(clean(b.username,100).toLowerCase(),env.ADMIN_USERNAME||'ahmed osama')||!eq(b.password||'',env.ADMIN_PASSWORD))return fail(res,401,'Incorrect username or password.');res.setHeader('Set-Cookie',cookie(session(),28800));return res.json({ok:true});}
 if(a==='logout'){res.setHeader('Set-Cookie',cookie('',0));return res.json({ok:true})}
 if(a==='subscribe'||a==='letter'){
 if(!await limit(a,8,60))return fail(res,429,'Too many requests. Try later.');const name=clean(b.name,100);if(!name)return fail(res,400,'Enter your name.');
 if(a==='subscribe'){const email=clean(b.email,254).toLowerCase();if(!emailOK(email)||b.consent!==true)return fail(res,400,'Enter a valid email and opt in.');await run(db.from('subscribers').upsert({name,email,active:true},{onConflict:'email'}));}
 else{const text=clean(b.text,1500);if(!text)return fail(res,400,'Enter your message.');await run(db.from('letters').insert({name,text}));}return res.json({ok:true});}
 if(!admin(req))return fail(res,401,'Sign in first.');
 if(a==='dashboard'){const [guests,messages,history]=await Promise.all([run(db.from('subscribers').select('name,email,active').eq('active',true).order('created_at',{ascending:false})),run(db.from('letters').select('name,text,created_at').order('created_at',{ascending:false})),run(db.from('email_log').select('*').order('created_at',{ascending:false}))]);return res.json({guests,messages,history});}
 if(a!=='send'&&a!=='test')return fail(res,400,'Unknown action');
 const edition=b.edition;if(!Object.hasOwn(editions,edition))return fail(res,400,'Invalid edition');
 if(!env.GMAIL_USER||!env.GMAIL_APP_PASSWORD||!env.TEST_EMAIL)return fail(res,503,'Email setup incomplete.');
 if(a==='test'&&!await limit('test',5,60))return fail(res,429,'Test limit reached.');
 const recipients=a==='test'?[{name:'Ahmed',email:env.TEST_EMAIL}]:await run(db.from('subscribers').select('*').eq('active',true).order('created_at').limit(1000));
 const transport=nodemailer.createTransport({service:'gmail',auth:{user:env.GMAIL_USER,pass:env.GMAIL_APP_PASSWORD.replace(/\s/g,'')},connectionTimeout:10000,greetingTimeout:10000,socketTimeout:20000});
 let accepted=0,failed=0,skipped=0,processed=0;const started=Date.now();const base=env.SITE_URL.replace(/\/$/,'');
 for(const g of recipients){if(Date.now()-started>220000||processed>=40)break;let id;
 if(a==='send'){
 const {data,error}=await db.from('email_log').insert({email:g.email,edition,kind:'reminder',state:'sending'}).select('id').single();
 if(error){if(error.code!=='23505')throw Error(error.message);const rows=await run(db.from('email_log').update({state:'sending',error:null}).eq('email',g.email).eq('edition',edition).eq('kind','reminder').eq('state','failed').select('id'));if(!rows.length){skipped++;continue;}id=rows[0].id;}else id=data.id;
 }else{id=(await run(db.from('email_log').insert({email:g.email,edition,kind:'test',state:'sending'}).select('id').single())).id;}
 processed++;const link=g.token?`${base}/api/action?unsubscribe=${g.token}`:'';
 let state='accepted',error=null;try{const result=await transport.sendMail({from:{name:'Ahmed & Gannah | The Love Scandal',address:env.GMAIL_USER},to:g.email,subject:editions[edition].subject,html:emailHtml(g.name,edition,`${base}/cover.jpg`,link),text:`Hey, ${g.name}! ${editions[edition].body}\n19 December 2026, 7 PM Cairo time, Le Mix Café.\nhttps://maps.app.goo.gl/CZX8k2EsdvU6ftgJ9?g_st=ic\n${link?'Unsubscribe: '+link:''}`});if(!result.accepted?.length)throw Error('SMTP did not accept recipient');accepted++;}catch(e){state='failed';error=String(e.code||'SMTP error').slice(0,100);failed++;}
 await run(db.from('email_log').update({state,error}).eq('id',id));
 }
 return res.json({accepted,failed,skipped,remaining:Math.max(0,recipients.length-processed-skipped)});
 }catch(e){console.error('Request failed:',e.message);return fail(res,500,'Request failed. Check server logs and configuration.');}
}
