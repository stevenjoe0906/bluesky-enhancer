const { chromium } = require("playwright");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const assert = require("node:assert/strict");
const dir=path.resolve(__dirname,"..");
const read=f=>fs.readFileSync(path.join(dir,f),"utf8");
const did="did:plc:3bclvyfokc6ft3pywudjpfg2";
const original=Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7+2pYAAAAASUVORK5CYII=","base64");
function cidFor(bytes) {
  let bits=0,acc=0,cid="b";
  for(const v of Buffer.concat([Buffer.from([1,85,18,32]),crypto.createHash("sha256").update(bytes).digest()])) {
    acc=(acc<<8)|v;bits+=8;
    while(bits>=5){bits-=5;cid+="abcdefghijklmnopqrstuvwxyz234567"[(acc>>bits)&31];}
  }
  if(bits)cid+="abcdefghijklmnopqrstuvwxyz234567"[(acc<<(5-bits))&31];
  return cid;
}
const cid=cidFor(original);
const url="https://cdn.bsky.app/img/avatar_thumbnail/plain/"+did+"/"+cid;
const backgroundUrl=url.replace("avatar_thumbnail","banner");
const healthyUrl=url.replace("avatar_thumbnail","feed_thumbnail");
const badDid="did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";
const badUrl=url.replace(did,badDid).replace(cid,cidFor(Buffer.from("unavailable")));
const pds="https://ganoderma.us-west.host.bsky.network";
(async()=>{
 const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH || undefined,headless:true,args:["--no-sandbox"]});
 try {
 const page=await browser.newPage();
 page.on("pageerror",error=>console.error("Page error:",error.message));
 let requests=0;
 await page.route("**/*",async route=>{
  const u=route.request().url();
  if(u==="https://bsky.app/")return route.fulfill({contentType:"text/html",body:`<img id="broken"><img id="unrecoverable"><img id="healthy" src="${healthyUrl}"><div id="background" style="width:100px;height:40px;background-image:url('${backgroundUrl}')"></div>
<script>
window.appErrors = [];
for (const [id, source] of [["broken", "${url}"],["unrecoverable", "${badUrl}"]]) {
  const img = document.getElementById(id);
  // Model Expo Image's animation manager: remove the native image on error.
  img.addEventListener("error", () => { window.appErrors.push(id); img.remove(); });
  img.src = source;
}
</script>`});
  if(u===url||u===badUrl)return route.fulfill({status:403,body:"Forbidden"});
  if(u===backgroundUrl)return route.abort("connectionfailed");
  if(u===healthyUrl)return route.fulfill({status:200,body:original,contentType:"image/png"});
  if(u==="https://plc.directory/"+badDid)return route.fulfill({status:404,headers:{"access-control-allow-origin":"*"}});
  if(u==="https://plc.directory/"+did)return route.fulfill({json:{id:did,service:[{id:"#atproto_pds",type:"AtprotoPersonalDataServer",serviceEndpoint:pds}]},headers:{"access-control-allow-origin":"*"}});
  if(u.startsWith(pds+"/xrpc/")){requests++;return route.fulfill({body:original,contentType:"application/octet-stream",headers:{"access-control-allow-origin":"*"}})}
  return route.abort();
 });
 await page.addInitScript({content:`
 const listeners=[]; let networkError;
 window.browser={permissions:{contains:async()=>true},runtime:{getURL:path=>"moz-extension://smoke/"+path,onMessage:{addListener(fn){listeners.push(fn)}},sendMessage(message){for(const fn of listeners){const r=fn(message,{tab:{id:1},url:location.href});if(r!==undefined)return Promise.resolve(r)}return Promise.reject(Error("No listener"))}},webRequest:{onCompleted:{addListener(){}},onErrorOccurred:{addListener(fn){networkError=fn}}},tabs:{sendMessage(_id,message){return browser.runtime.sendMessage(message)}}};
 window.testCache=type=>{
   for(const fn of listeners) {
     const response=fn({type},{url:"moz-extension://smoke/popup.html"});
     if(response!==undefined) return Promise.resolve(response);
   }
   return Promise.reject(Error("No cache listener"));
 };
 window.testNetwork=(url)=>networkError({url,tabId:1,frameId:0,documentUrl:location.href,error:"NS_ERROR_CONNECTION_REFUSED"});
 `+read("core.js")+"\n"+read("media-cache.js")+"\n"+read("background.js")+"\n"+read("content.js")});
 await page.goto("https://bsky.app/");
 await page.evaluate(u=>window.testNetwork(u),backgroundUrl);
 await page.waitForFunction(()=>document.querySelector("#broken")?.naturalWidth>0 && document.querySelector("#broken")?.src.startsWith("data:image/") && document.querySelector("#background").style.backgroundImage.includes("data:image/") && !document.querySelector("#unrecoverable"));
 const report=await page.evaluate(()=>browser.runtime.sendMessage({type:"get-image-summary"}));
 console.log("Browser smoke report:",JSON.stringify(report.counts), "origin downloads:",requests);
 assert.deepEqual(report.counts,{failed:3,replaced:2,pending:0,unrecovered:1});
 assert.deepEqual(await page.evaluate(()=>window.appErrors),["unrecoverable"]);
 assert.equal(await page.locator("#healthy").getAttribute("src"),healthyUrl);
 assert.equal(requests,1);
 // Reload the page: the new cache instance should find the same persisted bytes.
 await page.reload();
 await page.waitForFunction(()=>document.querySelector("#broken")?.naturalWidth>0 && document.querySelector("#broken")?.src.startsWith("data:image/"));
 assert.equal(requests,1);
 assert.equal((await page.evaluate(()=>window.testCache("get-cache-summary"))).count,1);

 const popup=await browser.newPage({viewport:{width:1,height:640}});
 await popup.exposeFunction("cacheRequest", type=>page.evaluate(type=>window.testCache(type),type));
 await popup.addInitScript({content:`window.browser={runtime:{sendMessage:message=>window.cacheRequest(message.type)},tabs:{query:async()=>[{id:1}],sendMessage:async()=>${JSON.stringify(report)}}};`});
 await popup.route("https://popup.test/**",async route=>{
   const f=new URL(route.request().url()).pathname.slice(1);
   if (f.endsWith(".png")) return route.fulfill({contentType:"image/png", body:fs.readFileSync(path.join(dir,f))});
   return route.fulfill({contentType:f.endsWith(".js")?"application/javascript":f.endsWith(".css")?"text/css":"text/html",body:read(f)});
 });
 await popup.goto("https://popup.test/popup.html");
 await popup.waitForFunction(()=>document.getElementById("replaced").textContent==="2");
 assert.equal(await popup.evaluate(()=>document.body.getBoundingClientRect().width),350);
 await popup.setViewportSize({width:350,height:640});
 assert.equal(await popup.locator("#activity li").count(),3);
 await popup.waitForFunction(()=>document.getElementById("cache-usage").textContent.startsWith("1 image"));
 await popup.locator("#clear-cache").click();
 await popup.waitForFunction(()=>document.getElementById("cache-usage").textContent.startsWith("0 images"));
 assert.equal((await page.evaluate(()=>window.testCache("get-cache-summary"))).bytes,0);
 assert.equal(await popup.locator("#clear-cache").isDisabled(),true);
 await page.reload();
 await page.waitForFunction(()=>document.querySelector("#broken")?.naturalWidth>0 && document.querySelector("#broken")?.src.startsWith("data:image/"));
 assert.equal(requests,2);
 console.log("Popup, persistence and clear-cache smoke passed");
 }finally{await browser.close()}
})().catch(err=>{console.error(err);process.exitCode=1});
