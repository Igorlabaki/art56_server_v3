import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { spawn } from "node:child_process";
const [api, house, other, org, managerId, managerToken, operatorId, operatorToken] = JSON.parse(process.env.EVENTHUB_VENUE_BROWSER_FIXTURE);
const frontend = path.resolve("../eventhub-vista-dashboard");
process.chdir(frontend);
const { createServer } = await import(pathToFileURL(path.join(frontend, "node_modules/vite/dist/node/index.js")));
const bin = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const temp = await fs.mkdtemp(path.join(os.tmpdir(), "eventhub-access-browser-"));
const html = path.join(frontend, "__check-venue-access.html");
const tsx = path.join(frontend, "__check-venue-access.tsx");
const errors = [];
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let vite, edge;
const sockets = [];
try {
  await fs.writeFile(html, '<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div><script type="module" src="/__check-venue-access.tsx"></script>', {flag:"wx"});
  await fs.writeFile(tsx, `
import React from "react";
import {createRoot} from "react-dom/client";
import { BrowserRouter, Routes, Route } from "react-router-dom";
import { QueryClientProvider } from "@tanstack/react-query";
import { TooltipProvider } from "./src/components/ui/tooltip";
import { queryClient } from "./src/lib/query-client";
import { useUserStore } from "./src/store/userStore";
import { useVenueStore } from "./src/store/venueStore";
import { ProtectedRoute } from "./src/components/ProtectedRoute";
import VenueAccessUsers from "./src/pages/VenueAccessUsers";
import "./src/index.css";
const fixture = window.__venueAccessCheck;
localStorage.setItem("@EventHub:token", fixture.token);
useUserStore.setState({user:{id:fixture.id,username:fixture.username,name:fixture.username,email:"fixture@example.test"},isAuthenticated:true});
history.replaceState(null, "", fixture.pathname);
function TestList() {
  const venues = useVenueStore((state) => state.venues);
  return <main>Casas disponíveis {venues.map((item) => <a href={\`/venue/\${item.id}\`} key={item.id}>{item.name}</a>)}</main>;
}
createRoot(document.getElementById("root")).render(<QueryClientProvider client={queryClient}><TooltipProvider><BrowserRouter><Routes>
<Route path="/venue/:id/access-users" element={<ProtectedRoute requiredPermission="MANAGE_VENUE_ACCESS"><VenueAccessUsers /></ProtectedRoute>} />
<Route path="/venue/:id" element={<ProtectedRoute requiredPermission="VIEW_VENUE_INFO"><main>Conteúdo protegido da casa</main></ProtectedRoute>} />
<Route path="/organization/:id/venues" element={<TestList />} />
<Route path="/dashboard" element={<TestList />} />
</Routes></BrowserRouter></TooltipProvider></QueryClientProvider>);
`, {flag:"wx"});
  process.env.VITE_API_URL = api;
  vite = await createServer({root:frontend,envDir:temp,logLevel:"error", server:{host:"127.0.0.1",port:33220,strictPort:true}});
  await vite.listen();
  edge = spawn(bin, ["--headless=new","--no-first-run","--disable-gpu","--no-proxy-server","--remote-debugging-port=33222",`--user-data-dir=${path.join(temp,"edge")}`,"about:blank"], {stdio:"ignore",windowsHide:true});
  edge.on("error", (error) => errors.push(error.message));

  async function waitFor(fn, label) {
    const end = Date.now() + 30000;
    while (Date.now() < end) {
      const value = await fn();
      if (value) return value;
      await delay(250);
    }
    throw new Error(label + " " + errors.slice(-5).join(" | "));
  }
  function connect(target) {
    return new Promise((resolve,reject) => {
      const ws = new WebSocket(target);
      sockets.push(ws);
      let nextId = 0;
      const pending = new Map();
      ws.addEventListener("open", () => resolve((method, params={}) => new Promise((done, fail) => {
        const id = ++nextId;
        pending.set(id, {done,fail});
        ws.send(JSON.stringify({id,method,params}));
      })));
      ws.addEventListener("error",reject);
      ws.addEventListener("message", (event) => {
        const msg = JSON.parse(event.data);
        const call = pending.get(msg.id);
        if (call) {
          pending.delete(msg.id);
          if (msg.error) call.fail(Error(msg.error.message));
          else call.done(msg.result);
        }
        if (msg.method === "Runtime.exceptionThrown") errors.push(msg.params.exceptionDetails.exception?.description ?? msg.params.exceptionDetails.text);
      });
    });
  }
  const browser = await waitFor(async () => {
    try { return await (await fetch("http://127.0.0.1:33222/json/version")).json(); } catch { return null; }
  }, "Edge CDP");
  const cdp = await connect(browser.webSocketDebuggerUrl);
  async function tab(fixture, width) {
    const {browserContextId} = await cdp("Target.createBrowserContext");
    const {targetId} = await cdp("Target.createTarget",{url:"about:blank",browserContextId});
    const target = await waitFor(async () => (await (await fetch("http://127.0.0.1:33222/json/list")).json()).find((item) => item.id === targetId), "aba");
    const page = await connect(target.webSocketDebuggerUrl);
    await page("Page.enable");
    await page("Runtime.enable");
    await page("Emulation.setDeviceMetricsOverride",{width,height:820,mobile:width<500,deviceScaleFactor:1});
    await page("Page.addScriptToEvaluateOnNewDocument",{source:"window.__venueAccessCheck=" + JSON.stringify(fixture)});
    await page("Page.navigate",{url:"http://127.0.0.1:33220/__check-venue-access.html"});
    return async (expression) => {
      const reply = await page("Runtime.evaluate",{expression,returnByValue:true,awaitPromise:true});
      return reply.result.value;
    };
  }
  const desktop = await tab({id:managerId,token:managerToken,username:"gestor",pathname:`/venue/${house}/access-users`},1280);
  const click = (page, text, inDialog=false) => page(`(()=>{const element=[...document.querySelectorAll(${JSON.stringify(inDialog?"[role=dialog] button":"button")})].find(x=>x.textContent.trim()===${JSON.stringify(text)}&&!x.disabled);if(!element)return false;element.click();return true})()`);
  const hasText = (page, value) => page(`document.body.innerText.includes(${JSON.stringify(value)})`);
  const managerPath = await waitFor(() => desktop("document.querySelector('a[href$=\"/access-users\"]')?.textContent.includes('Usuários e acessos')"), "sidebar autorizada");
  await waitFor(() => click(desktop,"Conceder acesso"), "botão de concessão");
  await waitFor(() => desktop(`(()=>{const label=[...document.querySelectorAll("[role=dialog] label")].find(x=>x.textContent.trim()==="operador");if(!label)return false;label.click();return true})()`), "candidato");
  await waitFor(() => desktop(`(()=>{const label=[...document.querySelectorAll("[role=dialog] label")].find(x=>/Ver Informac/i.test(x.textContent)); if(!label)return false;label.querySelector("button").click();return true})()`), "permissão de leitura");
  await waitFor(() => click(desktop,"Conceder acesso",true), "confirmar concessão");
  await waitFor(() => desktop(`[...document.querySelectorAll("tr")].some(x=>x.innerText.includes("operador"))`), "usuário concedido");
  await waitFor(() => desktop(`(()=>{const row=[...document.querySelectorAll("tr")].find(x=>x.innerText.includes("operador")); const b=[...(row?.querySelectorAll("button")??[])].find(x=>x.innerText==="Editar"); if(!b)return false;b.click();return true})()`), "editar na tabela");
  await waitFor(() => desktop(`(()=>{const label=[...document.querySelectorAll("[role=dialog] label")].find(x=>/Calend/i.test(x.textContent)); if(!label)return false;label.querySelector("button").click();return true})()`), "editar permissão de calendário");
  await waitFor(() => click(desktop,"Salvar permissões",true), "salvar edição");
  await waitFor(() => desktop(`[...document.querySelectorAll("tr")].some(x=>x.innerText.includes("operador")&&/Calend/i.test(x.innerText))`), "permissão editada");
  const phoneManager = await tab({id:managerId,token:managerToken,username:"gestor",pathname:`/venue/${house}/access-users`},390);
  await waitFor(() => phoneManager(`window.innerWidth===390 && Boolean(document.querySelector('input[aria-label="Buscar usuários com acesso"]'))`), "tela de gestão mobile");
  await phoneManager(`(()=>{const el=document.querySelector('input[aria-label="Buscar usuários com acesso"]');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(el,"operador");el.dispatchEvent(new Event("input",{bubbles:true}));})()`);
  await waitFor(() => phoneManager(`(()=>{const rows=[...document.querySelectorAll("tbody tr")];return rows.length===1&&rows[0].innerText.includes("operador");})()`), "busca mobile limitada ao operador");
  await waitFor(() => click(phoneManager,"Revogar acesso"), "revogação disponível no mobile");
  await waitFor(() => phoneManager(`Boolean(document.querySelector("[role=dialog]")) && document.body.innerText.includes("operador")`), "diálogo de confirmação no mobile");
  await waitFor(() => click(phoneManager,"Cancelar",true), "cancelar no mobile");
  const mobile = await tab({id:operatorId,token:operatorToken,username:"operador",pathname:`/venue/${house}`},390);
  await waitFor(() => hasText(mobile,"Conteúdo protegido da casa"), "sessão mobile autorizada");
  if (await mobile("Boolean(document.querySelector('a[href$=\"/access-users\"]'))")) throw Error("Menu exibido para usuário comum");
  await waitFor(() => desktop(`(()=>{const row=[...document.querySelectorAll("tr")].find(x=>x.innerText.includes("operador")); const b=[...(row?.querySelectorAll("button")??[])].find(x=>x.innerText==="Revogar acesso"); if(!b)return false;b.click();return true})()`), "revogar na tabela");
  await waitFor(() => desktop(`[...document.querySelectorAll("[role=dialog] strong")].map(x=>x.textContent).join(" ").includes("operador principal-")`), "confirmação com usuário e casa");
  await waitFor(() => click(desktop,"Revogar acesso",true), "confirmar revogação");
  await waitFor(() => desktop(`!document.querySelector("[role=dialog]") && ![...document.querySelectorAll("tr")].some(x=>x.innerText.includes("operador"))`), "tabela atualizada");
  await mobile("window.dispatchEvent(new Event('focus'))");
  await waitFor(() => mobile(`location.pathname===${JSON.stringify("/organization/"+org+"/venues")} && document.body.innerText.includes("Casas disponíveis")`), "redirecionar usuário revogado");
  await waitFor(() => mobile(`[...document.links].some(link=>link.pathname===${JSON.stringify("/venue/"+other)})`), "segunda casa preservada");
  console.log(JSON.stringify({sidebar:managerPath,desktop:true,mobile:true,mobileFilters:true,mobileConfirmation:true,grant:true,edit:true,revoke:true,activeSessionRedirect:true,otherHouse:true}));
} finally {
  for (const socket of sockets) socket.close();
  if (edge) edge.kill();
  if (vite) await vite.close();
  await fs.unlink(html).catch(() => {});
  await fs.unlink(tsx).catch(() => {});
}
