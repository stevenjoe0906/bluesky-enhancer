(() => {
  "use strict";
  const core = globalThis.BlueskyEnhancerCore;
  const mediaCache = globalThis.BlueskyMediaCache.create(globalThis.indexedDB);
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

  function failure(stage, url, message) {
    const error = new Error(stage + " (" + new URL(url).hostname + "): " + message);
    error.stage = stage;
    error.attemptUrl = url;
    return error;
  }

  async function request(url, timeout, reader, { stage, allowRedirect = false }) {
    const origin = new URL(url).origin;
    if (!(await browser.permissions.contains({ origins: [origin + "/*"] }))) {
      throw failure(stage, url, "Host permission is missing. Enable it in Firefox Add-ons Manager → Permissions.");
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    try {
      const response = await fetch(url, {
        credentials: "omit", redirect: allowRedirect ? "follow" : "error",
        referrerPolicy: "no-referrer", signal: controller.signal
      });
      // The authorized PDS may issue a short-lived URL for its blob storage.
      // No new host permissions, cookies or referrers are sent, and the blob
      // still has to pass raster-format and SHA-256 CID verification.
      if (response.url) {
        const final = new URL(response.url);
        if (final.protocol !== "https:" || final.username || final.password) {
          await response.body?.cancel();
          throw new Error("Unsafe redirect destination.");
        }
      }
      if (!response.ok) {
        await response.body?.cancel();
        const via = response.redirected && response.url
          ? " after redirect to " + new URL(response.url).hostname : "";
        throw new Error("HTTP " + response.status + via + ".");
      }
      return await reader(response);
    } catch (error) {
      // Firefox often exposes transport/CORS/redirect failures only as a
      // generic TypeError. Identify the exact step and stable request URL.
      const message = error.name === "AbortError" ? "Request timed out." :
        error.name === "TypeError" ? "Network request failed (connection, DNS, TLS or CORS)." :
        error.message || "Request failed.";
      throw failure(stage, url, message);
    } finally { clearTimeout(timer); }
  }

  async function resolvePds(did) {
    const cached = pdsCache.get(did);
    if (cached && cached.expires > Date.now()) return cached.promise;
    if (pdsCache.size >= MAX_RESOLVERS) pdsCache.delete(pdsCache.keys().next().value);
    const promise = request("https://plc.directory/" + did, 10000, async response => {
      const bytes = await core.readLimited(response, 128 * 1024);
      return core.pdsOrigin(JSON.parse(new TextDecoder().decode(bytes)), did);
    }, { stage: "DID resolution" });
    const entry = { promise, expires: Date.now() + PDS_TTL };
    pdsCache.set(did, entry);
    promise.catch(() => { if (pdsCache.get(did) === entry) pdsCache.delete(did); });
    return promise;
  }

  function recover(parsed) {
    const key = parsed.did + "/" + parsed.cid;
    if (inFlight.has(key)) return inFlight.get(key);
    const epoch = mediaCache.epoch;
    const task = schedule(async () => {
      // The CID identifies the bytes, independently of image preset or DID.
      // Storage failure or corruption is a cache miss, not a recovery failure.
      try {
        const cached = await mediaCache.get(parsed.cid);
        if (cached) {
          const mime = core.imageType(cached);
          if (cached.byteLength <= core.MAX_BYTES && mime && await core.verifyCid(cached, parsed.cid)) {
            return { ok: true, dataUrl: core.toDataUrl(cached, mime), cached: true, source: null };
          }
          await mediaCache.remove(parsed.cid, epoch);
        }
      } catch {}
      const pds = await resolvePds(parsed.did);
      const url = core.blobUrl(pds, parsed.did, parsed.cid);
      return request(url, 25000, async response => {
        const bytes = await core.readLimited(response, core.MAX_BYTES);
        const mime = core.imageType(bytes);
        if (!mime) throw new Error("Original resource is not a supported image.");
        if (!(await core.verifyCid(bytes, parsed.cid))) throw new Error("Original image failed hash verification.");
        try { await mediaCache.put(parsed.cid, bytes, epoch); } catch {}
        return { ok: true, dataUrl: core.toDataUrl(bytes, mime), source: url, cached: false };
      }, { stage: "Original image download", allowRedirect: true });
    }).catch(error => ({
      ok: false, error: error.message || "Recovery failed.",
      stage: error.stage || null, attemptUrl: error.attemptUrl || null
    }));
    inFlight.set(key, task);
    task.finally(() => { if (inFlight.get(key) === task) inFlight.delete(key); });
    return task;
  }

  function isBluesky(value) {
    try { return new URL(value).origin === "https://bsky.app"; }
    catch { return false; }
  }

  browser.runtime.onMessage.addListener((message, sender) => {
    if (message?.type === "get-cache-summary" || message?.type === "clear-media-cache") {
      // Only our toolbar popup may inspect or clear extension-private storage.
      if (sender.url !== browser.runtime.getURL("popup.html")) return undefined;
      if (message.type === "clear-media-cache") inFlight.clear();
      const action = message.type === "clear-media-cache" ? mediaCache.clear() : mediaCache.summary();
      return action.then(summary => ({ ok: true, ...summary }),
        () => ({ ok: false, error: "Media cache is unavailable." }));
    }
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
