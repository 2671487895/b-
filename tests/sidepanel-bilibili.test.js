const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const sidepanel = fs.readFileSync(path.join(root, "sidepanel.js"), "utf8");
const html = fs.readFileSync(path.join(root, "sidepanel.html"), "utf8");

test("side panel loads Bilibili identity helpers before its controller", () => {
  const core = html.indexOf('src="core/platform-registry.js"');
  const platform = html.indexOf('src="platforms/bilibili-platform.js"');
  const controller = html.indexOf('src="sidepanel.js"');
  assert.ok(core >= 0 && core < platform && platform < controller);
});

test("side panel separates route identity from resolved cache identity", () => {
  assert.match(
    sidepanel,
    /routeKey: `\$\{YTD_BILIBILI_PLATFORM\.videoKey\(bilibiliRef\)\}:p:\$\{bilibiliRef\.page\}`/,
  );
  assert.match(sidepanel, /currentRouteKey !== loadedRouteKey \|\| digestKey !== loadedVideoKey/);
  assert.match(sidepanel, /translationGeneration \+= 1/);
  assert.match(
    sidepanel,
    /YTD_BILIBILI_PLATFORM\.cacheKey\(identity, \{\s*cid: identity\?\.cid/,
  );
});

test("Bilibili digest, notes, and playback messages carry the bound tab", () => {
  assert.match(
    sidepanel,
    /action: "fetchTranscript",\s*platform: currentPlatform,\s*videoRef: currentVideoRef,\s*tabId: videoTabId/,
  );
  assert.match(sidepanel, /action: "saveNote",\s*platform: currentPlatform/);
  assert.match(sidepanel, /action: "getNotes",[\s\S]{0,180}tabId: videoTabId/);
  const relayMessages = [...sidepanel.matchAll(/action: "relayToContent",/g)];
  assert.ok(relayMessages.length >= 4);
  for (const match of relayMessages) {
    assert.match(sidepanel.slice(match.index, match.index + 100), /tabId: videoTabId/);
  }
});

test("Bilibili initialization does not require a Supadata key", () => {
  assert.match(
    sidepanel,
    /currentPlatform === "youtube" && !configStatus\.hasSupadataKey/,
  );
  assert.doesNotMatch(
    sidepanel,
    /if \(!configStatus\.hasSupadataKey \|\| !configStatus\.hasAiKey\)/,
  );
});

test("Bilibili initialization stops on invalid video-info responses", () => {
  assert.match(
    sidepanel,
    /resolveBilibiliVideoIdentity\(\s*described\.videoRef,\s*result\.response\.identity,\s*\)/,
  );
  assert.match(
    sidepanel,
    /else if \(currentPlatform === "bilibili"\) \{\s*showError\([\s\S]{0,200}result\?\.error[\s\S]{0,120}return;/,
  );
});
