const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..");
const manifest = require("../manifest.json");

test("all extension and toolbar icon variants are valid transparent PNG sizes", () => {
  for (const [size, file] of [...Object.entries(manifest.icons), ...Object.entries(manifest.action.default_icon)]) {
    const bytes = fs.readFileSync(path.join(root, file));
    assert.deepEqual(bytes.subarray(0, 8), Buffer.from([137,80,78,71,13,10,26,10]));
    assert.equal(bytes.readUInt32BE(16), Number(size));
    assert.equal(bytes.readUInt32BE(20), Number(size));
    assert.equal(bytes[25], 6);
  }
  assert.ok(fs.readFileSync(path.join(root, "popup.html"), "utf8").includes(manifest.icons["32"]));
});
