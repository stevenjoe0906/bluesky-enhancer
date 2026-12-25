const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const fs = require("node:fs");
const path = require("node:path");
const { createHash, webcrypto } = require("node:crypto");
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

function mockBackground({ altered = false } = {}) {
  let listener, networkListener, errorListener;
  const calls = [], messages = [];
  const ctx=vm.createContext({
    URL, Uint8Array, TextDecoder, btoa, crypto: webcrypto, AbortController, setTimeout, clearTimeout,
    fetch: async (target, options) => {
      calls.push({target,options});
      if(target.startsWith("https://plc.directory/")) {
        return Response.json({id:did,service:[{id:"#atproto_pds",type:"AtprotoPersonalDataServer",serviceEndpoint:pds}]});
      }
      return new Response(altered ? Buffer.from([255,216,255,1,1]) : bytes);
    },
    browser:{
      runtime:{onMessage:{addListener(fn){listener=fn;}}},
      webRequest:{onCompleted:{addListener(fn){networkListener=fn;}},onErrorOccurred:{addListener(fn){errorListener=fn;}}},
      tabs:{sendMessage(...args){messages.push(args);return Promise.resolve();}}
    }
  });
  for (const script of ["core.js","background.js"]) vm.runInContext(fs.readFileSync(path.join(__dirname,"..",script),"utf8"),ctx);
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
  for(const {options} of mock.calls) {
    assert.equal(options.credentials,"omit"); assert.equal(options.redirect,"error");
    assert.equal(options.referrerPolicy,"no-referrer");
  }
  await mock.listener({type:"recover-image",url},sender);
  assert.equal(mock.calls.filter(c=>c.target.includes("plc.directory")).length,1);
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
