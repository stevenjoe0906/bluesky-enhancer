const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const fs = require("node:fs");
const path = require("node:path");

const tick = () => new Promise(resolve => setImmediate(resolve));

function setup({ clearFails = false } = {}) {
  const elements = new Map();
  const messages = [];
  let summary = { ok: true, bytes: 2048, count: 2, maxBytes: 500 * 1024 * 1024 };
  const ctx = vm.createContext({
    document: {
      getElementById(id) {
        if (!elements.has(id)) elements.set(id, {
          textContent: "", hidden: false, disabled: false,
          addEventListener(event, callback) { this[event] = callback; }
        });
        return elements.get(id);
      }
    },
    setInterval() {},
    browser: {
      tabs: { query: async () => [] },
      runtime: {
        async sendMessage(message) {
          messages.push(message.type);
          if (message.type === "clear-media-cache") {
            if (clearFails) throw Error("Storage unavailable.");
            summary = { ...summary, bytes: 0, count: 0 };
          }
          return summary;
        }
      }
    }
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "popup.js"), "utf8"), ctx);
  return { elements, messages };
}

test("popup displays cache usage on any tab and clears it with a single click", async () => {
  const { elements, messages } = setup();
  await tick();
  assert.equal(elements.get("cache-usage").textContent, "2 images · 2.0 KiB / 500 MiB");
  assert.equal(elements.get("clear-cache").disabled, false);
  await elements.get("clear-cache").click();
  assert.deepEqual(messages, ["get-cache-summary", "clear-media-cache"]);
  assert.equal(elements.get("cache-usage").textContent, "0 images · 0 B / 500 MiB");
  assert.equal(elements.get("clear-cache").disabled, true);
  assert.equal(elements.get("cache-status").textContent, "Cache cleared.");
});

test("popup reports clearing failures rather than showing false success", async () => {
  const { elements } = setup({ clearFails: true });
  await tick();
  await elements.get("clear-cache").click();
  assert.equal(elements.get("cache-usage").textContent, "Unavailable");
  assert.equal(elements.get("clear-cache").disabled, false);
  assert.match(elements.get("cache-status").textContent, /Could not clear/);
});
