const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const background = fs.readFileSync(path.join(root, "background.js"), "utf8");
const bilibili = require("../platforms/bilibili-platform.js");

test("Bilibili transcript relay is bound to the requested tab", () => {
  assert.match(background, /getBoundVideoTab\(message\.tabId, "bilibili"\)/);
  assert.match(
    background,
    /chrome\.tabs\.sendMessage\(message\.tabId, \{\s*action: "fetchBilibiliTranscript"/,
  );
  assert.match(background, /const tab = await chrome\.tabs\.get\(tabId\)/);
  assert.match(
    background,
    /if \(!platform \|\| \(expectedPlatform && platform !== expectedPlatform\)\)/,
  );
});

test("relay preserves a content-script failure envelope", () => {
  assert.match(
    background,
    /if \(response\?\.success === false\) \{\s*sendResponse\(response\);\s*return;/,
  );
});

test("subtitle CDN fetches are service-worker-only and host-validated", () => {
  assert.match(background, /importScripts\("providers\/bilibili-subtitles\.js"\)/);
  assert.match(
    background,
    /message\.action === "fetchBilibiliSubtitleResource"/,
  );
  assert.match(
    background,
    /supportedPlatformForUrl\(sender\.tab\?\.url\) !== "bilibili"/,
  );
  assert.match(
    background,
    /YTD_BILIBILI_SUBTITLES\.normalizeSubtitleUrl\(value\)/,
  );
  assert.match(background, /credentials: "omit"/);
});

test("Bilibili notes use trusted part cache keys and timestamp URLs", () => {
  const parsed = bilibili.parseBilibiliUrl(
    "https://www.bilibili.com/video/BV1xx411c7mD?p=2",
  );
  const first = bilibili.cacheKey(parsed, { cid: 111 });
  const second = bilibili.cacheKey(parsed, { cid: 222 });
  assert.notEqual(first, second);
  assert.equal(
    bilibili.buildTimestampUrl(parsed, 93),
    "https://www.bilibili.com/video/BV1xx411c7mD?p=2&t=93",
  );
  assert.match(background, /chrome\.storage\.local\.get\(`digest_\$\{cacheKey\}`\)/);
  assert.match(background, /Bilibili cacheKey does not match videoRef/);
  assert.match(background, /Bilibili videoRef does not match the bound tab/);
});

test("YouTube transcript fetching still uses canonical Supadata requests", () => {
  assert.match(
    background,
    /if \(message\.platform !== "bilibili"\) \{\s*return handleFetchTranscript\(message\.videoId\)/,
  );
  assert.match(background, /new URL\("https:\/\/api\.supadata\.ai\/v1\/transcript"\)/);
  assert.match(background, /YTD_SETTINGS\.canonicalYouTubeUrl\(videoId\)/);
});
