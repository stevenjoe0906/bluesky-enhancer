const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const fs = require("node:fs");
const path = require("node:path");
const { createHash, webcrypto } = require("node:crypto");
const { createMockIndexedDB } = require("./mock-indexeddb.cjs");
const did = "did:plc:3bclvyfokc6ft3pywudjpfg2";
const pds = "https://ganoderma.us-west.host.bsky.network";
const bytes = Buffer.from([255, 216, 255, 0, 1]);
function cidFor(value) {
  const b = Buffer.concat([Buffer.from([1,85,18,32]), createHash("sha256").update(value).digest()]);
  let bits=0, acc=0, result="b";
  for (const byte of b) {
    acc=(acc<<8)|byte; bits+=8;
    while(bits>=5) { bits-=5; result+="abcdefghijklmnopqrstuvwxyz234567"[(acc>>bits)&31]; }
  }
  if(bits) result+="abcdefghijklmnopqrstuvwxyz234567"[(acc<<(5-bits))&31];
  return result;
}
const cid=cidFor(bytes);
const url="https://cdn.bsky.app/img/avatar_thumbnail/plain/"+did+"/"+cid;

function mockBackground({ altered = false, missingHost = null, failAt = null, status = 200, redirectTo = null, indexedDB = createMockIndexedDB(), beforeBlob = null } = {}) {
  let listener, networkListener, errorListener;
  const calls = [], messages = [];
  const ctx=vm.createContext({
    URL, Uint8Array, TextDecoder, btoa, crypto: webcrypto, AbortController, setTimeout, clearTimeout, indexedDB,
    fetch: async (target, options) => {
      calls.push({target,options});
      const isPlc = target.startsWith("https://plc.directory/");
      if ((failAt === "plc" && isPlc) || (failAt === "blob" && !isPlc)) {
        throw new TypeError("NetworkError when attempting to fetch resource.");
      }
      if(isPlc) {
        return Response.json({id:did,service:[{id:"#atproto_pds",type:"AtprotoPersonalDataServer",serviceEndpoint:pds}]});
      }
      if (beforeBlob) await beforeBlob();
      const response = new Response(altered ? Buffer.from([255,216,255,1,1]) : bytes, {status});
      if (redirectTo) {
        if (options.redirect === "error") throw new TypeError("NetworkError when attempting to fetch resource.");
        Object.defineProperty(response, "url", {value: redirectTo});
        Object.defineProperty(response, "redirected", {value: true});
      }
      return response;
    },
    browser:{
      permissions:{contains:async ({origins}) => !origins.some(origin => origin === missingHost)},
      runtime:{getURL:path => "moz-extension://test/" + path,onMessage:{addListener(fn){listener=fn;}}},
      webRequest:{onCompleted:{addListener(fn){networkListener=fn;}},onErrorOccurred:{addListener(fn){errorListener=fn;}}},
      tabs:{sendMessage(...args){messages.push(args);return Promise.resolve();}}
    }
  });
  for (const script of ["core.js","media-cache.js","background.js"]) vm.runInContext(fs.readFileSync(path.join(__dirname,"..",script),"utf8"),ctx);
  return { listener, networkListener, errorListener, calls, messages };
}
const sender={tab:{id:1},url:"https://bsky.app/"};
test("background recovers one verified original for concurrent thumbnail variants", async()=>{
  const mock=mockBackground();
  const [a,b]=await Promise.all([mock.listener({type:"recover-image",url},sender),
    mock.listener({type:"recover-image",url:url.replace("avatar_thumbnail","avatar")},sender)]);
  assert.equal(a.ok,true); assert.equal(b.dataUrl,a.dataUrl);
  assert.equal(mock.calls.length,2);
  assert.equal(new URL(a.source).origin,pds);
  for(const {options, target} of mock.calls) {
    assert.equal(options.credentials,"omit");
    assert.equal(options.redirect,target.startsWith("https://plc.directory/") ? "error" : "follow");
    assert.equal(options.referrerPolicy,"no-referrer");
  }
  const cached = await mock.listener({type:"recover-image",url},sender);
  assert.equal(cached.cached,true);
  assert.equal(mock.calls.length,2);
});
test("background rejects malicious senders and altered originals", async()=>{
  const mock=mockBackground({altered:true});
  assert.equal(mock.listener({type:"recover-image",url},{tab:{id:1},url:"https://evil.test/"}),undefined);
  assert.equal((await mock.listener({type:"recover-image",url:"https://evil.test"},sender)).ok,false);
  assert.equal(mock.calls.length,0);
  assert.match((await mock.listener({type:"recover-image",url},sender)).error,/hash verification/);
});
test("network observation reports failed image requests only", ()=>{
  const mock=mockBackground();
  const details={url,statusCode:403,tabId:1,frameId:0,documentUrl:"https://bsky.app/"};
  mock.networkListener({...details,statusCode:200});
  mock.networkListener({...details,documentUrl:"https://evil.test/"});
  mock.networkListener(details);
  assert.equal(mock.messages.length,1);
  assert.equal(mock.messages[0][1].statusCode,403);
});

test("network observation reports real transport errors but ignores cancellation", ()=> {
  const mock=mockBackground();
  const details={url,tabId:1,frameId:0,documentUrl:"https://bsky.app/"};
  mock.errorListener({...details,error:"NS_BINDING_ABORTED"});
  mock.errorListener({...details,documentUrl:"https://evil.test/",error:"NS_ERROR_UNKNOWN_HOST"});
  mock.errorListener({...details,error:"NS_ERROR_UNKNOWN_HOST"});
  assert.equal(mock.messages.length,1);
  assert.equal(mock.messages[0][1].networkError,"NS_ERROR_UNKNOWN_HOST");
});


test("follows a trusted PDS storage redirect, verifies blob and keeps only stable URL", async()=>{
  const mock=mockBackground({redirectTo:"https://storage.example/public/object?signature=temporary-secret"});
  const result=await mock.listener({type:"recover-image",url},sender);
  assert.equal(result.ok,true);
  assert.equal(new URL(result.source).origin,pds);
  assert.equal(JSON.stringify(result).includes("temporary-secret"),false);
  assert.equal(mock.calls[1].options.redirect,"follow");
  const invalid=mockBackground({altered:true,redirectTo:"https://storage.example/public/object"});
  assert.match((await invalid.listener({type:"recover-image",url},sender)).error,/hash verification/);
});

test("network errors distinguish DID resolution from original download", async()=>{
  for (const [failAt, stage, origin] of [["plc","DID resolution","https://plc.directory"],["blob","Original image download",pds]]) {
    const mock=mockBackground({failAt});
    const result=await mock.listener({type:"recover-image",url},sender);
    assert.equal(result.ok,false);
    assert.equal(result.stage,stage);
    assert.equal(new URL(result.attemptUrl).origin,origin);
    assert.match(result.error,/Network request failed/);
  }
});

test("identifies missing host permissions before issuing a request", async()=>{
  const mock=mockBackground({missingHost:pds+"/*"});
  const result=await mock.listener({type:"recover-image",url},sender);
  assert.match(result.error,/Host permission is missing/);
  assert.equal(result.stage,"Original image download");
  assert.equal(new URL(result.attemptUrl).origin,pds);
  assert.equal(mock.calls.length,1);
});

test("reports redirected HTTP failures without revealing signed URL", async()=>{
  const mock=mockBackground({status:403,redirectTo:"https://storage.example/object?signature=secret"});
  const result=await mock.listener({type:"recover-image",url},sender);
  assert.equal(result.ok,false);
  assert.match(result.error,/HTTP 403 after redirect to storage.example/);
  assert.equal(JSON.stringify(result).includes("signature=secret"),false);
});

test("rejects a non-HTTPS final response", async()=>{
  const mock=mockBackground({redirectTo:"http://storage.example/object"});
  const result=await mock.listener({type:"recover-image",url},sender);
  assert.equal(result.ok,false);
  assert.match(result.error,/Unsafe redirect destination/);
});


const popupSender = {url:"moz-extension://test/popup.html"};

test("recover cached media without any network fetch after background restart", async()=>{
  const indexedDB = createMockIndexedDB();
  const first = mockBackground({indexedDB});
  await first.listener({type:"recover-image",url},sender);
  const restarted = mockBackground({indexedDB,failAt:"plc"});
  const result = await restarted.listener({type:"recover-image",url},sender);
  assert.equal(result.ok,true);
  assert.equal(result.cached,true);
  assert.equal(restarted.calls.length,0);
  const summary = await restarted.listener({type:"get-cache-summary"},popupSender);
  assert.equal(summary.count,1);
  assert.equal(summary.bytes,bytes.length);
});

test("only extension popup may clear the cache, forcing a new download next time", async()=>{
  const mock=mockBackground();
  await mock.listener({type:"recover-image",url},sender);
  assert.equal(mock.listener({type:"clear-media-cache"},sender),undefined);
  assert.equal(mock.listener({type:"get-cache-summary"},sender),undefined);
  const result=await mock.listener({type:"clear-media-cache"},popupSender);
  assert.equal(result.ok,true);
  assert.equal(result.bytes,0);
  assert.equal(result.count,0);
  assert.equal((await mock.listener({type:"recover-image",url},sender)).cached,false);
  assert.equal(mock.calls.filter(c=>c.target.includes("/xrpc/")).length,2);
});

test("a download in progress when cleared does not repopulate the persistent cache", async()=>{
  let begin, release;
  const started = new Promise(resolve=>{begin=resolve;});
  const gate = new Promise(resolve=>{release=resolve;});
  const mock=mockBackground({beforeBlob:async()=>{begin();await gate;}});
  const task=mock.listener({type:"recover-image",url},sender);
  await started;
  await mock.listener({type:"clear-media-cache"},popupSender);
  release();
  assert.equal((await task).ok,true);
  assert.equal((await mock.listener({type:"get-cache-summary"},popupSender)).count,0);
});

test("storage failure does not interrupt successful image recovery", async()=>{
  const mock=mockBackground({indexedDB:null});
  const result=await mock.listener({type:"recover-image",url},sender);
  assert.equal(result.ok,true);
  assert.equal(result.cached,false);
  assert.equal((await mock.listener({type:"get-cache-summary"},popupSender)).ok,false);
});

test("corrupted cached bytes are not displayed and are replaced by the verified original", async()=>{
  const indexedDB = createMockIndexedDB();
  const { create } = require("../media-cache.js");
  const database = create(indexedDB);
  await database.put(cid, Uint8Array.from([255,216,255,1,1]));
  const mock=mockBackground({indexedDB});
  const result=await mock.listener({type:"recover-image",url},sender);
  assert.equal(result.ok,true);
  assert.equal(result.cached,false);
  assert.equal(mock.calls.length,2);
  assert.deepEqual(await database.get(cid), Uint8Array.from(bytes));
});
