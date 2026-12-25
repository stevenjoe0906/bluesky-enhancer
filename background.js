(() => {
  "use strict";
  const core = globalThis.BlueskyEnhancerCore;
  const pdsCache = new Map();
  const inFlight = new Map();
  const PDS_TTL = 60 * 60 * 1000;
  const MAX_RESOLVERS = 512;
  const MAX_CONCURRENT = 4;
  const MAX_QUEUE = 64;
  let active = 0;
  const queue = [];

  function schedule(task) {
    return new Promise((resolve, reject) => {
      if (queue.length >= MAX_QUEUE) { reject(new Error("Recovery queue is full.")); return; }
      queue.push({ task, resolve, reject });
      drain();
    });
  }
  function drain() {
    while (active < MAX_CONCURRENT && queue.length) {
      const next = queue.shift();
      active++;
      Promise.resolve().then(next.task).then(next.resolve, next.reject).finally(() => { active--; drain(); });
    }
  }

  async function request(url, timeout, reader) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    try {
      const response = await fetch(url, {
        credentials: "omit", redirect: "error", referrerPolicy: "no-referrer",
        signal: controller.signal
      });
      if (!response.ok) {
        await response.body?.cancel();
        throw new Error("Original server returned HTTP " + response.status + ".");
      }
      return await reader(response);
    } catch (error) {
      if (error.name === "AbortError") throw new Error("Original server timed out.");
      throw error;
    } finally { clearTimeout(timer); }
  }

  async function resolvePds(did) {
    const cached = pdsCache.get(did);
    if (cached && cached.expires > Date.now()) return cached.promise;
    if (pdsCache.size >= MAX_RESOLVERS) pdsCache.delete(pdsCache.keys().next().value);
    const promise = request("https://plc.directory/" + did, 10000, async response => {
      const bytes = await core.readLimited(response, 128 * 1024);
      return core.pdsOrigin(JSON.parse(new TextDecoder().decode(bytes)), did);
    });
    const entry = { promise, expires: Date.now() + PDS_TTL };
    pdsCache.set(did, entry);
    promise.catch(() => { if (pdsCache.get(did) === entry) pdsCache.delete(did); });
    return promise;
  }

  function recover(parsed) {
    const key = parsed.did + "/" + parsed.cid;
    if (inFlight.has(key)) return inFlight.get(key);
    const task = schedule(async () => {
      const pds = await resolvePds(parsed.did);
      const url = core.blobUrl(pds, parsed.did, parsed.cid);
      const bytes = await request(url, 25000, response => core.readLimited(response, core.MAX_BYTES));
      const mime = core.imageType(bytes);
      if (!mime) throw new Error("Original resource is not a supported image.");
      if (!(await core.verifyCid(bytes, parsed.cid))) throw new Error("Original image failed hash verification.");
      return { ok: true, dataUrl: core.toDataUrl(bytes, mime), source: url };
    }).catch(error => ({ ok: false, error: error.message || "Recovery failed." }));
    inFlight.set(key, task);
    task.finally(() => inFlight.delete(key));
    return task;
  }

  function isBluesky(value) {
    try { return new URL(value).origin === "https://bsky.app"; }
    catch { return false; }
  }

  browser.runtime.onMessage.addListener((message, sender) => {
    if (message?.type !== "recover-image" || !sender.tab || !isBluesky(sender.url)) return undefined;
    const parsed = core.parseCdnUrl(message.url);
    return parsed ? recover(parsed) : Promise.resolve({ ok: false, error: "Unsupported CDN image URL." });
  });

  // Observation only: do not block, redirect or change HTTP requests.
  const filter = { urls: ["https://cdn.bsky.app/img/*"], types: ["image"] };
  function notifyFailure(details, failure) {
    if (details.tabId < 0 ||
        !isBluesky(details.documentUrl || details.originUrl) || !core.parseCdnUrl(details.url)) return;
    browser.tabs.sendMessage(details.tabId, {
      type: "cdn-image-failed", url: details.url, ...failure
    }, { frameId: details.frameId }).catch(() => {});
  }
  browser.webRequest.onCompleted.addListener(details => {
    if (details.statusCode >= 400) notifyFailure(details, { statusCode: details.statusCode });
  }, filter);
  browser.webRequest.onErrorOccurred.addListener(details => {
    // Navigation, lazy-loading and changed image sources may cancel requests.
    if (!details.error || /ABORT|CANCEL/i.test(details.error)) return;
    notifyFailure(details, { networkError: details.error });
  }, filter);
})();
