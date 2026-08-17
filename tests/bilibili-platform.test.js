const test = require("node:test");
const assert = require("node:assert/strict");

const bilibili = require("../platforms/bilibili-platform.js");

test("parseBilibiliUrl parses BV and av video URLs without network access", () => {
  const bv = bilibili.parseBilibiliUrl(
    "https://www.bilibili.com/video/BV1xx411c7mD?p=2&cid=123&utm_source=test",
  );
  assert.deepEqual(bv, {
    platform: "bilibili",
    videoId: "BV1xx411c7mD",
    bvid: "BV1xx411c7mD",
    aid: null,
    page: 2,
    cid: null,
    partId: "p:2",
  });

  const av = bilibili.parseBilibiliUrl(
    "https://m.bilibili.com/video/av170001",
  );
  assert.equal(av.videoId, "av170001");
  assert.equal(av.aid, "170001");
  assert.equal(av.page, 1);
});

test("parseBilibiliUrl rejects non-video, foreign, and malformed URLs", () => {
  assert.equal(bilibili.parseBilibiliUrl("https://www.bilibili.com/"), null);
  assert.equal(
    bilibili.parseBilibiliUrl("https://example.com/video/BV1xx411c7mD"),
    null,
  );
  assert.equal(
    bilibili.parseBilibiliUrl("https://www.bilibili.com/video/not-a-video"),
    null,
  );
  assert.equal(bilibili.parseBilibiliUrl("not a url"), null);
  assert.equal(
    bilibili.parseBilibiliUrl("http://www.bilibili.com/video/BV1xx411c7mD"),
    null,
  );
  assert.equal(
    bilibili.parseBilibiliUrl("https://bilibili.com/video/BV1xx411c7mD"),
    null,
  );
});

test("resolved cid becomes the stable part identity and cache key", () => {
  const parsed = bilibili.parseBilibiliUrl(
    "https://www.bilibili.com/video/BV1xx411c7mD?p=3",
  );
  const resolved = bilibili.resolveBilibiliVideoIdentity(parsed, {
    cid: 987654,
  });

  assert.equal(resolved.partId, "cid:987654");
  assert.equal(bilibili.videoKey(resolved), "bilibili:BV1xx411c7mD");
  assert.equal(
    bilibili.cacheKey(parsed, { cid: 987654 }),
    "bilibili:BV1xx411c7mD:cid:987654",
  );
  assert.notEqual(
    bilibili.cacheKey(parsed),
    bilibili.cacheKey({ ...parsed, page: 4, partId: "p:4" }),
  );
});

test("cid is accepted only from the trusted resolved parameter", () => {
  const parsed = bilibili.parseBilibiliUrl(
    "https://www.bilibili.com/video/BV1xx411c7mD?p=2",
  );
  const forgedInput = { ...parsed, cid: 111, partId: "cid:111" };

  const unresolved = bilibili.resolveBilibiliVideoIdentity(forgedInput);
  assert.equal(unresolved.cid, null);
  assert.equal(unresolved.partId, "p:2");
  assert.equal(
    bilibili.cacheKey(forgedInput),
    "bilibili:BV1xx411c7mD:p:2",
  );

  const trusted = bilibili.resolveBilibiliVideoIdentity(forgedInput, {
    cid: 222,
  });
  assert.equal(trusted.cid, 222);
  assert.equal(trusted.partId, "cid:222");
  assert.equal(
    bilibili.cacheKey(forgedInput, { cid: 222 }),
    "bilibili:BV1xx411c7mD:cid:222",
  );
});

test("trusted resolution cannot replace the parsed video identity", () => {
  const parsed = bilibili.parseBilibiliUrl(
    "https://www.bilibili.com/video/BV1xx411c7mD?p=2",
  );
  assert.equal(
    bilibili.resolveBilibiliVideoIdentity(parsed, {
      bvid: "BV1Q541167Qg",
      cid: 987654,
    }),
    null,
  );
  assert.equal(
    bilibili.resolveBilibiliVideoIdentity(parsed, {
      videoId: "av170001",
      cid: 987654,
    }),
    null,
  );

  const confirmed = bilibili.resolveBilibiliVideoIdentity(parsed, {
    bvid: parsed.bvid,
    aid: 170001,
    page: 3,
    cid: 987654,
  });
  assert.equal(confirmed.videoId, parsed.videoId);
  assert.equal(confirmed.page, 3);
  assert.equal(confirmed.cid, 987654);

  const parsedAv = bilibili.parseBilibiliUrl(
    "https://m.bilibili.com/video/av170001",
  );
  assert.equal(
    bilibili.resolveBilibiliVideoIdentity(parsedAv, { aid: 170002 }),
    null,
  );
});

test("canonical and timestamp URLs retain the selected part and drop tracking", () => {
  const identity = bilibili.parseBilibiliUrl(
    "https://www.bilibili.com/video/BV1xx411c7mD?p=2&utm_source=test",
  );
  assert.equal(
    bilibili.canonicalUrl(identity),
    "https://www.bilibili.com/video/BV1xx411c7mD?p=2",
  );
  assert.equal(
    bilibili.buildTimestampUrl(identity, 91.9),
    "https://www.bilibili.com/video/BV1xx411c7mD?p=2&t=91",
  );
  assert.equal(
    bilibili.buildTimestampUrl(identity, -5),
    "https://www.bilibili.com/video/BV1xx411c7mD?p=2&t=0",
  );
  for (const invalidSeconds of [Infinity, -Infinity, NaN, undefined]) {
    assert.equal(
      bilibili.buildTimestampUrl(identity, invalidSeconds),
      "https://www.bilibili.com/video/BV1xx411c7mD?p=2&t=0",
    );
  }
});

test("identity and key helpers reject invalid values", () => {
  assert.equal(bilibili.resolveBilibiliVideoIdentity({ videoId: "bad" }), null);
  assert.throws(() => bilibili.videoKey({ videoId: "bad" }), /Invalid/);
  assert.throws(() => bilibili.cacheKey(null), /Invalid/);
});
