(() => {
  "use strict";
  const get = id => document.getElementById(id);
  const presetNames = { avatar: "Avatar", avatar_thumbnail: "Avatar", banner: "Banner",
    feed_thumbnail: "Post image", feed_fullsize: "Full-size image" };
  const labels = { replaced: "Replaced", pending: "Pending", unrecovered: "Unrecovered" };
  const colors = { replaced: "success", pending: "pending", unrecovered: "failure" };
  let busy = false;
  let lastSnapshot = "";
  let cacheBusy = false;
  let clearing = false;
  let cacheRevision = 0;

  function formatBytes(bytes) {
    if (bytes < 1024) return bytes + " B";
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + " KiB";
    return (bytes / (1024 * 1024)).toFixed(1).replace(/\.0$/, "") + " MiB";
  }

  function cacheStatus(message) {
    get("cache-status").textContent = message;
    get("cache-status").hidden = !message;
  }

  function renderCache(result) {
    if (!result?.ok) {
      get("cache-usage").textContent = "Unavailable";
      get("clear-cache").disabled = false;
      return false;
    }
    get("cache-usage").textContent = result.count + (result.count === 1 ? " image · " : " images · ") +
      formatBytes(result.bytes) + " / " + formatBytes(result.maxBytes);
    get("clear-cache").disabled = !result.count;
    return true;
  }

  async function refreshCache() {
    if (cacheBusy || clearing) return;
    cacheBusy = true;
    const revision = cacheRevision;
    try {
      const result = await browser.runtime.sendMessage({ type: "get-cache-summary" });
      if (revision === cacheRevision && !clearing) renderCache(result);
    } catch {
      if (revision === cacheRevision && !clearing) renderCache(null);
    } finally { cacheBusy = false; }
  }

  async function clearCache() {
    if (clearing) return;
    clearing = true;
    cacheRevision++;
    get("clear-cache").disabled = true;
    get("clear-cache").textContent = "Clearing…";
    cacheStatus("");
    try {
      const result = await browser.runtime.sendMessage({ type: "clear-media-cache" });
      if (renderCache(result)) cacheStatus("Cache cleared.");
      else cacheStatus("Could not clear the cache. Try again.");
    } catch {
      renderCache(null);
      cacheStatus("Could not clear the cache. Try again.");
    } finally {
      clearing = false;
      get("clear-cache").textContent = "Clear Cache";
    }
  }
  get("clear-cache").addEventListener("click", clearCache);

  function element(tag, value, className) {
    const node = document.createElement(tag);
    if (value) node.textContent = value;
    if (className) node.className = className;
    return node;
  }

  function render(report) {
    get("report").hidden = false;
    get("unavailable").hidden = true;
    get("connection").textContent = "Current tab";
    for (const key of ["failed", "replaced", "unrecovered", "pending"]) {
      get(key).textContent = String(report.counts[key] || 0);
    }
    const snapshot = JSON.stringify(report.entries);
    if (lastSnapshot === snapshot) return;
    lastSnapshot = snapshot;
    const opened = new Set(Array.from(get("activity").querySelectorAll("details[open]")).map(node => node.dataset.url));
    const list = document.createDocumentFragment();
    for (const entry of report.entries) {
      const row = element("li");
      const head = element("div", "", "resource-head");
      head.append(element("span", presetNames[entry.preset] || "Image", "resource-title"));
      head.append(element("span", labels[entry.status] || "Unrecovered", "resource-status " + (colors[entry.status] || "failure")));
      row.append(head);
      const status = entry.http ? "HTTP " + entry.http : entry.networkError || "CDN load failed";
      const time = new Date(entry.time).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
      row.append(element("span", status + " · " + time, "resource-detail"));
      if (entry.reason && entry.status !== "replaced") row.append(element("span", entry.reason, "resource-detail"));
      if (entry.cached) row.append(element("span", "From local cache", "resource-detail"));
      else if (entry.source) {
        try { row.append(element("span", "From " + new URL(entry.source).hostname, "resource-detail")); } catch {}
      }
      const details = element("details");
      details.dataset.url = entry.url;
      details.open = opened.has(entry.url);
      details.append(element("summary", "Resource URLs"));
      details.append(element("div", "CDN: " + entry.url, "url"));
      if (entry.source) details.append(element("div", "Original: " + entry.source, "url"));
      if (entry.attemptUrl && entry.status !== "replaced") details.append(element("div", "Failed request: " + entry.attemptUrl, "url"));
      row.append(details);
      list.append(row);
    }
    get("activity").replaceChildren(list);
    get("empty").hidden = report.entries.length > 0;
  }

  function unavailable() {
    get("report").hidden = true;
    get("unavailable").hidden = false;
    get("connection").textContent = "Not connected";
    lastSnapshot = "";
  }

  async function refresh() {
    if (busy) return;
    busy = true;
    try {
      const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
      if (!tab?.id) { unavailable(); return; }
      const result = await browser.tabs.sendMessage(tab.id, { type: "get-image-summary" }, { frameId: 0 });
      if (result?.counts && Array.isArray(result.entries)) render(result);
      else unavailable();
    } catch { unavailable(); }
    finally { busy = false; }
  }

  void refresh();
  void refreshCache();
  setInterval(() => { void refresh(); void refreshCache(); }, 1000);
})();
