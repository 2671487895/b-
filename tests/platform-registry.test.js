const test = require("node:test");
const assert = require("node:assert/strict");

const platforms = require("../core/platform-registry.js");
const bilibili = require("../platforms/bilibili-platform.js");

test("registry registers, gets, and detects a complete platform adapter", () => {
  const registry = platforms.createRegistry();
  assert.equal(registry.register(bilibili), bilibili);
  assert.equal(registry.get("bilibili"), bilibili);
  assert.equal(
    registry.detect("https://www.bilibili.com/video/BV1xx411c7mD?p=2"),
    bilibili,
  );
  assert.equal(registry.detect("https://example.com/video/BV1xx411c7mD"), null);
});

test("registry rejects incomplete and duplicate adapters", () => {
  const registry = platforms.createRegistry();
  assert.throws(
    () => registry.register({ id: "broken" }),
    /missing matchesUrl/,
  );
  registry.register(bilibili);
  assert.throws(() => registry.register(bilibili), /already registered/);
});

test("registry rejects broad, blank, and non-HTTPS tab query patterns", () => {
  const invalidPatterns = [
    ["<all_urls>"],
    [""],
    ["   "],
    [" https://www.bilibili.com/video/*"],
    ["http://www.bilibili.com/video/*"],
    ["https://*/*"],
  ];
  for (const tabQueryPatterns of invalidPatterns) {
    assert.throws(
      () =>
        platforms.validateAdapter({
          ...bilibili,
          id: `invalid-${invalidPatterns.indexOf(tabQueryPatterns)}`,
          tabQueryPatterns,
        }),
      /must define tabQueryPatterns/,
    );
  }

  assert.doesNotThrow(() =>
    platforms.validateAdapter({
      ...bilibili,
      id: "restricted-wildcard",
      tabQueryPatterns: ["https://*.example.com/video/*"],
    }),
  );
});

test("registry continues detection when one adapter throws", () => {
  const registry = platforms.createRegistry();
  registry.register({
    ...bilibili,
    id: "throwing",
    matchesUrl() {
      throw new Error("bad adapter");
    },
  });
  registry.register(bilibili);
  assert.equal(
    registry.detect("https://m.bilibili.com/video/BV1xx411c7mD"),
    bilibili,
  );
});
