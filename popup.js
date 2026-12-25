(() => {
  "use strict";
  const get = id => document.getElementById(id);
  const presetNames = { avatar: "Avatar", avatar_thumbnail: "Avatar", banner: "Banner",
    feed_thumbnail: "Post image", feed_fullsize: "Full-size image" };
  const labels = { replaced: "Replaced", pending: "Pending", unrecovered: "Unrecovered" };
  const colors = { replaced: "success", pending: "pending", unrecovered: "failure" };
  let busy = false;
  let lastSnapshot = "";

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
      if (entry.source) {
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
  setInterval(refresh, 1000);
})();
