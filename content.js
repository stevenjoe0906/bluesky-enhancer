(() => {
  "use strict";
  const core = globalThis.BlueskyEnhancerCore;
  const records = new Map();
  const attempts = new WeakMap();
  const runningImages = new WeakMap();
  const recoveredCache = new Map();
  const inflight = new Map();
  const MAX_RECORDS = 1000;
  const MAX_CACHE = 24 * 1024 * 1024;
  let cachedChars = 0;

  function record(url, statusCode, networkError) {
    const parsed = core.parseCdnUrl(url);
    if (!parsed) return null;
    let entry = records.get(parsed.url);
    if (!entry) {
      if (records.size >= MAX_RECORDS) records.delete(records.keys().next().value);
      entry = { url: parsed.url, preset: parsed.preset, status: "unrecovered", reason: "No image element recovered yet.",
        pending: 0, time: Date.now(), http: statusCode || null, networkError: networkError || null, source: null, attemptUrl: null };
      records.set(parsed.url, entry);
    }
    if (statusCode) entry.http = statusCode;
    if (networkError) entry.networkError = networkError;
    return entry;
  }

  function begin(entry) {
    entry.pending++;
    if (entry.status !== "replaced") { entry.status = "pending"; entry.reason = ""; }
  }

  function finish(entry, success, reason, source, attemptUrl) {
    entry.pending = Math.max(0, entry.pending - 1);
    if (success) { entry.status = "replaced"; entry.source = source; entry.reason = ""; entry.attemptUrl = null; }
    else if (entry.status !== "replaced") {
      entry.status = entry.pending ? "pending" : "unrecovered";
      entry.reason = reason || "Image could not be displayed.";
      entry.attemptUrl = attemptUrl || null;
    }
  }

  function original(entry) {
    const parsed = core.parseCdnUrl(entry.url);
    const key = parsed.did + "/" + parsed.cid;
    if (recoveredCache.has(key)) {
      const cached = recoveredCache.get(key);
      recoveredCache.delete(key); recoveredCache.set(key, cached);
      return Promise.resolve(cached);
    }
    if (inflight.has(key)) return inflight.get(key);
    const promise = browser.runtime.sendMessage({ type: "recover-image", url: entry.url }).then(result => {
      if (!result?.ok || typeof result.dataUrl !== "string" ||
          !/^data:image\/(?:jpeg|png|gif|webp|avif);base64,/.test(result.dataUrl)) {
        const error = new Error(result?.error || "Original image is unavailable.");
        error.attemptUrl = result?.attemptUrl || null;
        throw error;
      }
      const size = result.dataUrl.length * 2;
      if (size <= MAX_CACHE) {
        while (recoveredCache.size && (cachedChars + size > MAX_CACHE || recoveredCache.size >= 32)) {
          const first = recoveredCache.keys().next().value;
          cachedChars -= recoveredCache.get(first).dataUrl.length * 2;
          recoveredCache.delete(first);
        }
        recoveredCache.set(key, result); cachedChars += size;
      }
      return result;
    });
    inflight.set(key, promise);
    promise.then(() => inflight.delete(key), () => inflight.delete(key));
    return promise;
  }

  function claim(element, url, signature) {
    let byUrl = attempts.get(element);
    if (!byUrl) { byUrl = new Map(); attempts.set(element, byUrl); }
    if (byUrl.get(url) === signature) return false;
    if (byUrl.size >= 16) byUrl.delete(byUrl.keys().next().value);
    byUrl.set(url, signature);
    return true;
  }

  const candidate = image => image.currentSrc || image.src;
  const signature = image => [image.getAttribute("src"), image.getAttribute("srcset"), image.getAttribute("sizes")].join("\n");

  function waitForImage(image, dataUrl) {
    return new Promise((resolve, reject) => {
      let timer;
      function cleanup() {
        clearTimeout(timer);
        image.removeEventListener("load", loaded);
        image.removeEventListener("error", failed);
      }
      function loaded() {
        if (candidate(image) === dataUrl && image.naturalWidth > 0) { cleanup(); resolve(); }
        else { cleanup(); reject(new Error("Image source changed before recovery.")); }
      }
      function failed() { cleanup(); reject(new Error("Browser could not display original image.")); }
      image.addEventListener("load", loaded);
      image.addEventListener("error", failed);
      timer = setTimeout(failed, 10000);
      image.removeAttribute("srcset");
      image.src = dataUrl;
      if (image.complete && candidate(image) === dataUrl && image.naturalWidth > 0) loaded();
    });
  }

  function handleImage(image, knownUrl) {
    const url = candidate(image);
    const parsed = core.parseCdnUrl(url);
    if (!parsed || (knownUrl && parsed.url !== knownUrl)) return;
    if (!knownUrl && (!image.complete || image.naturalWidth > 0)) return;
    const before = signature(image);
    const running = runningImages.get(image);
    if (running?.url === parsed.url && running.before === before) return running;
    const entry = record(parsed.url);
    if (!entry || !claim(image, entry.url, before)) return;
    begin(entry);
    const attempt = { url: parsed.url, before, held: false };
    attempt.promise = recoverImage(image, url, entry, before);
    runningImages.set(image, attempt);
    void attempt.promise.finally(() => {
      if (runningImages.get(image) === attempt) runningImages.delete(image);
    });
    return attempt;
  }

  async function recoverImage(image, url, entry, before) {
    let dataUrl;
    let previousSrc, previousSrcset;
    const sources = [];
    try {
      const result = await original(entry);
      if (!image.isConnected || signature(image) !== before || candidate(image) !== url) {
        throw new Error("Image is no longer on the page.");
      }
      if (image.complete && image.naturalWidth > 0) {
        finish(entry, false, "CDN image loaded without fallback."); return true;
      }
      dataUrl = result.dataUrl;
      previousSrc = image.getAttribute("src");
      previousSrcset = image.getAttribute("srcset");
      if (image.parentElement?.tagName === "PICTURE") {
        for (const source of image.parentElement.querySelectorAll("source[srcset]")) {
          sources.push([source, source.getAttribute("srcset")]);
          source.removeAttribute("srcset");
        }
      }
      await waitForImage(image, dataUrl);
      finish(entry, true, "", result.source);
      return true;
    } catch (error) {
      if (dataUrl && image.src === dataUrl) {
        for (const [source, value] of sources) {
          if (!source.hasAttribute("srcset")) source.setAttribute("srcset", value);
        }
        if (previousSrc === null) image.removeAttribute("src"); else image.setAttribute("src", previousSrc);
        if (previousSrcset !== null) image.setAttribute("srcset", previousSrcset);
      }
      finish(entry, false, error.message, null, error.attemptUrl);
      return false;
    }
  }

  function backgroundUrls(value) {
    const found = [];
    for (const match of value.matchAll(/url\(\s*(?:"([^"]+)"|'([^']+)'|([^\s)]+))\s*\)/gi)) {
      const parsed = core.parseCdnUrl(match[1] || match[2] || match[3]);
      if (parsed) found.push({ url: parsed.url, token: match[0] });
    }
    return found;
  }

  async function handleBackground(element, knownUrl) {
    const before = element.style?.backgroundImage || "";
    const match = backgroundUrls(before).find(item => item.url === knownUrl);
    const entry = match && records.get(match.url);
    if (!entry || !claim(element, entry.url, before)) return;
    begin(entry);
    try {
      const result = await original(entry);
      const probe = new Image();
      probe.src = result.dataUrl;
      await probe.decode();
      const current = element.style.backgroundImage;
      const activeMatch = backgroundUrls(current).find(item => item.url === knownUrl);
      if (!element.isConnected || !activeMatch) {
        throw new Error("Background image changed before recovery.");
      }
      const replacement = current.split(activeMatch.token).join('url("' + result.dataUrl + '")');
      element.style.backgroundImage = replacement;
      if (!element.style.backgroundImage.includes(result.dataUrl)) throw new Error("Browser rejected background image.");
      finish(entry, true, "", result.source);
    } catch (error) { finish(entry, false, error.message, null, error.attemptUrl); }
  }

  function inspect(element) {
    if (element instanceof HTMLImageElement) {
      const known = core.parseCdnUrl(candidate(element));
      if (known && records.has(known.url)) void handleImage(element, known.url);
      else if (element.complete && element.naturalWidth === 0) void handleImage(element);
    }
    if (element.style?.backgroundImage) {
      for (const image of backgroundUrls(element.style.backgroundImage)) {
        if (records.has(image.url)) void handleBackground(element, image.url);
      }
    }
  }
  function scan(root) {
    if (!(root instanceof Element) && root !== document) return;
    if (root instanceof Element) inspect(root);
    for (const element of root.querySelectorAll("img, [style*='background']")) inspect(element);
  }

  // Expo Image (used for Bluesky avatars) removes its <img> on error.
  // Hold the original CDN error before React sees it; let the real load event
  // reveal the recovered image, or replay the error if recovery fails.
  window.addEventListener("error", event => {
    const image = event.target;
    if (!event.isTrusted || !(image instanceof HTMLImageElement)) return;
    const url = core.parseCdnUrl(candidate(image));
    if (!url) return;
    const attempt = handleImage(image, url.url);
    if (!attempt) return;
    event.stopImmediatePropagation();
    if (attempt.held) return;
    attempt.held = true;
    void attempt.promise.then(success => {
      if (!success && image.isConnected && signature(image) === attempt.before) {
        image.dispatchEvent(new Event("error"));
      }
    });
  }, true);

  const observer = new MutationObserver(mutations => {
    for (const mutation of mutations) {
      if (mutation.type === "attributes") inspect(mutation.target);
      else for (const node of mutation.addedNodes) scan(node);
    }
  });
  observer.observe(document, {
    subtree: true, childList: true, attributes: true, attributeFilter: ["src", "srcset", "sizes", "style"]
  });
  if (document.documentElement) scan(document);
  else document.addEventListener("DOMContentLoaded", () => scan(document), { once: true });

  browser.runtime.onMessage.addListener(message => {
    if (message?.type === "cdn-image-failed") {
      const entry = record(message.url, message.statusCode, message.networkError);
      if (entry) {
        for (const image of document.images) {
          if (core.parseCdnUrl(candidate(image))?.url === entry.url) void handleImage(image, entry.url);
        }
        for (const element of document.querySelectorAll("[style*='background']")) {
          if (element.style.backgroundImage.includes("cdn.bsky.app")) void handleBackground(element, entry.url);
        }
      }
      return undefined;
    }
    if (message?.type === "get-image-summary") {
      const entries = Array.from(records.values());
      return Promise.resolve({ counts: core.summarize(entries), entries: entries.slice(-12).reverse(), limit: MAX_RECORDS });
    }
    return undefined;
  });
})();
