const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const fs = require("node:fs");
const path = require("node:path");

const cdn = "https://cdn.bsky.app/img/avatar_thumbnail/plain/did:plc:3bclvyfokc6ft3pywudjpfg2/bafkreieocpgvas5vao7hkkfzasbc32u2fkr4nuothmo2r6vpgbgj3ppjx4";
const dataUrl = "data:image/png;base64,AAAA";
const source = "https://ganoderma.us-west.host.bsky.network/xrpc/com.atproto.sync.getBlob";
const tick = () => new Promise(resolve => setImmediate(resolve));

function setup() {
  let captureError, receive, completeRecovery;
  let requests = 0;
  let appErrors = 0;
  class MockEvent {
    constructor(type, trusted = false) { this.type = type; this.isTrusted = trusted; }
    stopImmediatePropagation() { this.stopped = true; }
  }
  class MockElement {}
  class MockImage extends MockElement {
    constructor(src) {
      super();
      this.attributes = new Map([["src", src]]);
      this.listeners = new Map();
      this.isConnected = true;
      this.complete = true;
      this.naturalWidth = 0;
    }
    get src() { return this.attributes.get("src"); }
    set src(value) {
      this.attributes.set("src", value);
      this.naturalWidth = 0;
      this.complete = false;
      if (value.startsWith("data:image/")) queueMicrotask(() => {
        if (this.src !== value) return;
        this.naturalWidth = 1;
        this.complete = true;
        this.dispatchEvent(new MockEvent("load", true));
      });
    }
    get currentSrc() { return this.src; }
    getAttribute(key) { return this.attributes.get(key) ?? null; }
    setAttribute(key, value) { this.attributes.set(key, value); }
    removeAttribute(key) { this.attributes.delete(key); }
    addEventListener(type, cb) {
      if (!this.listeners.has(type)) this.listeners.set(type, new Set());
      this.listeners.get(type).add(cb);
    }
    removeEventListener(type, cb) { this.listeners.get(type)?.delete(cb); }
    dispatchEvent(event) {
      event.target = this;
      if (event.type === "error") captureError(event);
      if (event.stopped) return;
      for (const cb of [...(this.listeners.get(event.type) || [])]) cb(event);
      // Expo Image removes its element as soon as the error reaches the app.
      if (event.type === "error") { appErrors++; this.isConnected = false; }
    }
  }
  const image = new MockImage(cdn);
  const context = vm.createContext({
    URL, Event: MockEvent, Element: MockElement, HTMLImageElement: MockImage, Image: MockImage,
    setTimeout, clearTimeout,
    window: { addEventListener(type, listener, capture) { assert.equal(type, "error"); assert.equal(capture, true); captureError = listener; } },
    document: {
      images: [image], documentElement: null,
      addEventListener() {}, querySelectorAll() { return []; }
    },
    MutationObserver: class { observe() {} },
    browser: { runtime: {
      onMessage: { addListener(fn) { receive = fn; } },
      sendMessage() { requests++; return new Promise(resolve => { completeRecovery = resolve; }); }
    } }
  });
  for (const script of ["core.js", "content.js"]) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, "..", script), "utf8"), context);
  }
  return {
    image, captureError, receive,
    error() { image.dispatchEvent(new MockEvent("error", true)); },
    resolve(result = { ok: true, source, dataUrl }) { completeRecovery(result); },
    get requests() { return requests; },
    get appErrors() { return appErrors; },
    async counts() { const report = await receive({ type: "get-image-summary" }); return {...report.counts}; }
  };
}

test("hold native avatar error before Expo Image removes it; reveal recovered image", async () => {
  const mock = setup();
  mock.error();
  assert.equal(mock.appErrors, 0);
  assert.equal(mock.image.isConnected, true);
  assert.equal(mock.requests, 1);
  assert.equal((await mock.counts()).pending, 1);
  mock.resolve();
  await tick();
  assert.equal(mock.image.src, dataUrl);
  assert.equal(mock.image.naturalWidth, 1);
  assert.equal(mock.appErrors, 0);
  assert.deepEqual(await mock.counts(), {failed: 1, replaced: 1, pending: 0, unrecovered: 0});
});

test("network notification and DOM error join the same recovery", async () => {
  const mock = setup();
  mock.receive({ type: "cdn-image-failed", url: cdn, statusCode: 403 });
  mock.error();
  assert.equal(mock.appErrors, 0);
  assert.equal(mock.requests, 1);
  mock.resolve();
  await tick();
  assert.equal(mock.image.src, dataUrl);
  assert.equal((await mock.counts()).replaced, 1);
});

test("allow the app to remove an image when its original cannot be recovered", async () => {
  const mock = setup();
  mock.error();
  mock.resolve({ ok: false, error: "Original image download: HTTP 404.", attemptUrl: source });
  await tick();
  assert.equal(mock.appErrors, 1);
  assert.equal(mock.image.isConnected, false);
  assert.equal((await mock.counts()).unrecovered, 1);
  const report = await mock.receive({type:"get-image-summary"});
  assert.equal(report.entries[0].attemptUrl, source);
});

test("do not replay a held error or overwrite an image whose source has changed", async () => {
  const mock = setup();
  mock.error();
  mock.image.src = "https://example.test/other.png";
  mock.resolve();
  await tick();
  assert.equal(mock.appErrors, 0);
  assert.equal(mock.image.src, "https://example.test/other.png");
});
