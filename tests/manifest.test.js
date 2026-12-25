const test = require("node:test");
const assert = require("node:assert/strict");
const manifest = require("../manifest.json");

test("data collection disclosure uses compatible Firefox desktop and Android minimums", () => {
  const { gecko, gecko_android } = manifest.browser_specific_settings;
  assert.equal(gecko.strict_min_version, "140.0");
  assert.ok(Number(gecko_android.strict_min_version.split(".")[0]) >= 142);
  assert.deepEqual(gecko.data_collection_permissions.required, ["websiteContent", "browsingActivity"]);
});
