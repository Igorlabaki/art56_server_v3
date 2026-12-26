import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { RequestHandler, Router, Request } from "express";
import { json } from "express";
import type { PrivateBinding } from "./private-ar756";
import type { ConsentStore } from "./policy-store";
import type { AuthenticatedRequest } from "../types/authenticated-request";
const jose: () => Promise<typeof import("jose")> = require("./load-jose.cjs");
const random = () => randomBytes(32).toString("base64url");
const valid = (x:unknown): x is string => typeof x === "string" && /^[\w-]{43}$/.test(x);
const cookie = (req:Request) => req.get("cookie")?.match(/(?:^|; *)__Host-eh-proof=([\w-]{43})(?:;|$)/)?.[1];
const failure = "Não foi possível confirmar sua conta. Reinicie a conexão pelo ChatGPT.";
export async function checkGoogleProfile(payload: {nonce?:unknown;sub?:string;email_verified?:unknown},
  nonce:string, googleId:string, userInfo:()=>Promise<{sub?:string;email_verified?:unknown}>) {
  if(!nonce || payload.nonce!==nonce || payload.sub!=="google-oauth2|"+googleId) return false;
  if(payload.email_verified!==undefined) return payload.email_verified===true;
  const profile=await userInfo();
  return profile.sub===payload.sub && profile.email_verified===true;
}

export function privateIdentity(router:Router, opts:{
  binding:PrivateBinding;google?:{client:string;secret:string};issuer:string;panel:string;
  store:ConsentStore;prefix:string;digest:(...args:string[])=>string;
}):RequestHandler {
  const {binding,google,issuer,panel,store,prefix,digest}=opts;
  if(!google || !google.client || !google.secret) throw Error("Missing confirmation client");
  const origin=new URL(panel).origin, callback=origin+"/mcp/confirm";
  const now=()=>Math.floor(Date.now()/1000);
  router.get("/mcp/consent",(_req,res)=>{
    const nonce=random();
    res.set({"Referrer-Policy":"no-referrer","X-Content-Type-Options":"nosniff",
      "Content-Security-Policy":"default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'; connect-src 'self'; script-src 'nonce-"+nonce+"'; style-src 'nonce-"+nonce+"'"});
    res.type("html").send(`<!doctype html><html lang="pt-BR"><meta charset="utf-8">
    <meta name="viewport" content="width=device-width,initial-scale=1"><title>EventHub · AR756</title>
    <style nonce="${nonce}">body{font:17px/1.6 system-ui;color:#182239;background:#f4f6fa;margin:0}main{max-width:30rem;margin:8vh auto;padding:2rem;background:white;border-radius:20px}b{color:#5140bd}button{font:inherit;background:#4935af;color:white;padding:.7em 1em;border:none;border-radius:10px;cursor:pointer;margin:4px}button+button{background:#eef;color:#272449}button:disabled{opacity:.55}</style>
    <main><b>EventHub · AR756</b><h1>Conectar ao ChatGPT</h1>
    <p id="status" role="status">Verificando solicitação…</p><div id="buttons"></div></main>
    <script nonce="${nonce}">
    const [ticket,proof]=location.hash.slice(1).split("."), state=new URLSearchParams(location.search).get("state");
    history.replaceState(null,"",location.pathname);
    const statusText=document.getElementById("status"),buttons=document.getElementById("buttons");
    function fail(){statusText.textContent="${failure}";buttons.replaceChildren()}
    async function post(route,body){
      const r=await fetch("/mcp/"+route,{method:"POST",headers:{"Content-Type":"application/json",Authorization:"Bearer "+(proof||"")},body:JSON.stringify({ticket,...body})});
      if(!r.ok)throw Error();return r.json()
    }
    function button(label,run){const b=document.createElement("button");b.textContent=label;
      b.onclick=()=>{if(label==="Autorizar leitura" && buttons.querySelector("[required]") && !buttons.querySelector(":checked")){statusText.textContent="Selecione uma consulta autorizada ou cancele.";return}buttons.replaceChildren();statusText.textContent="Aguarde…";run().catch(fail)};buttons.append(b)}
    async function init(){
      if(!state||!ticket)throw Error();
      if(!proof){statusText.textContent="Confirme a conta Google vinculada ao seu cadastro da AR756 para revisar o acesso de leitura.";
        button("Confirmar com Google",async()=>location.replace((await post("identity",{state})).url));return}
      const p=await post("consent",{action:"preview"});
      if(p.venues.length!==1||p.venues[0].name!=="AR756")throw Error();
      const names={"pricing:read":"locação se marcada","services:read":"serviços se marcados","agenda:read":"somente opções de agenda marcadas abaixo","context:read":"perfil","commercial:read":"totais comerciais, antecedência dos orçamentos aprovados e estatísticas de visitas agendadas","finance:read":"recebimentos e saldos"};
      statusText.textContent="Permitir que o ChatGPT consulte "+p.scopes.map(s=>names[s]).join(", ")+" da AR756 até "+new Date(p.expiresAt*1000).toLocaleString("pt-BR")+"? Os totais podem representar uma única ocorrência. Sem edição ou acesso a registros individuais. Substitui o consentimento anterior.";
      const choices={};
      const restricted=p.scopes.every(s=>["agenda:read","pricing:read","services:read"].includes(s));
      for(const [key,label] of [["pricing","Consultar valores e regras de locação"],["services","Consultar serviços, valores e cardápios em texto"],["availability","Consultar conflitos de datas, horários e alternativas"],["occupancy","Analisar minutos de ocupação agregados"]]){
        if(!p.offered?.[key])continue;
        const line=document.createElement("label"),box=document.createElement("input");
        box.type="checkbox";box.required=restricted;choices[key]=box;line.append(box," "+label);
        buttons.append(line,document.createElement("br"));
      }
      for(const [action,title] of [["allow","Autorizar leitura"],["cancel","Cancelar"],["revoke","Revogar acesso"]]){
        button(title,async()=>{await post("consent",{action,venueId:p.venues[0].id,
          ...(action==="allow" && p.offer ? {offer:p.offer,...Object.fromEntries(Object.entries(choices).filter(([,box])=>box.checked).map(([key])=>[key,true]))}:{}),
          ...(action==="allow" && p.scopes.includes("commercial:read") ? {commercialStudies:true} : {})});
          const next=new URL("${new URL(issuer).origin}/continue");next.searchParams.set("state",state);location.replace(next.href)})}
    }init().catch(fail)</script></html>`);
  });
  router.post("/mcp/identity",json({limit:4096}),async(req,res)=>{
    try {
      const {ticket,state}=req.body;
      if(req.get("origin")!==origin || !valid(ticket) || typeof state!=="string" || !/^[\w.~-]{10,2048}$/.test(state))
        return void res.sendStatus(403);
      const pending=await store.get(prefix+"pending:"+digest(ticket));
      if(!pending || JSON.parse(pending).sub!==binding.sub) return void res.sendStatus(403);
      const browser=random(), flow=random(), verifier=random(), nonce=random();
      await store.insert(prefix+"google:"+digest(flow,browser),JSON.stringify({ticket,state,nonce,verifier}),now()+300);
      const url=new URL("authorize",issuer);
      url.search=new URLSearchParams({client_id:google.client,redirect_uri:callback,response_type:"code",
        scope:"openid email",state:flow,nonce,connection:"google-oauth2",prompt:"login",
        code_challenge_method:"S256",code_challenge:createHash("sha256").update(verifier).digest("base64url")}).toString();
      res.cookie("__Host-eh-proof",browser,{httpOnly:true,secure:true,sameSite:"lax",path:"/",maxAge:480000});
      res.json({url:url.href});
    } catch {res.sendStatus(403)}
  });
  router.get("/mcp/confirm",async(req,res)=>{
    res.set("Referrer-Policy","no-referrer");
    let stage="browser";
    try {
      const browser=cookie(req),{state,code}=req.query;
      if(!browser||!valid(state)||typeof code!=="string")throw Error();
      stage="transaction";
      const flow=await store.take(prefix+"google:"+digest(state,browser));
      if(!flow)throw Error();
      const tx=JSON.parse(flow);
      stage="exchange";
      const response=await fetch(new URL("oauth/token",issuer),{method:"POST",redirect:"error",
        body:new URLSearchParams({grant_type:"authorization_code",client_id:google.client,client_secret:google.secret,
          redirect_uri:callback,code,code_verifier:tx.verifier}),signal:AbortSignal.timeout(5000)});
      if(!response.ok)throw Error();
      stage="signature";
      const tokens=await response.json() as {id_token:string;access_token:string};
      const {jwtVerify,createRemoteJWKSet}=await jose();
      const {payload}=await jwtVerify(tokens.id_token,
        createRemoteJWKSet(new URL(".well-known/jwks.json",issuer)),{issuer,audience:google.client,
          algorithms:["RS256"],maxTokenAge:"5m",requiredClaims:["exp","iat","sub","nonce"]});
      stage="identity";
      if(!await checkGoogleProfile(payload,tx.nonce,binding.googleId,async()=>{
        stage="userinfo";
        if(!tokens.access_token)throw Error();
        const info=await fetch(new URL("userinfo",issuer),{redirect:"error",signal:AbortSignal.timeout(4000),
          headers:{Authorization:"Bearer "+tokens.access_token}});
        if(!info.ok)throw Error();
        return await info.json() as {sub:string;email_verified:boolean};
      }))throw Error();
      stage="return";
      const dest=new URL("/mcp/consent",origin);
      dest.searchParams.set("state",tx.state);
      dest.hash=tx.ticket+"."+digest("google",browser,tx.ticket,binding.googleId);
      res.redirect(303,dest.href);
    } catch {res.status(403).type("text").send(failure+" ["+stage+"]")}
  });
  return (req,res,next)=>{
    const browser=cookie(req),ticket=req.body?.ticket;
    if(!browser||!valid(ticket)||req.get("origin")!==origin)return void res.sendStatus(403);
    const actual=Buffer.from(req.get("authorization")||"");
    const expected=Buffer.from("Bearer "+digest("google",browser,ticket,binding.googleId));
    if(actual.length!==expected.length||!timingSafeEqual(actual,expected))return void res.sendStatus(403);
    (req as AuthenticatedRequest).user={id:binding.userId};
    next();
  };
}
