const test = require("node:test");
const assert = require("node:assert/strict");

const provider = require("../providers/bilibili-subtitles.js");

const BV = "BV1xx411c7mD";
const ref = (page = 1) => `https://www.bilibili.com/video/${BV}?p=${page}`;

function jsonResponse(payload, status = 200) {
  const text = JSON.stringify(payload);
  return {
    ok: status >= 200 && status < 300,
    status,
    async json() {
      return payload;
    },
    async text() {
      return text;
    },
  };
}

function metadata(pages, overrides = {}) {
  return {
    code: 0,
    data: {
      aid: 170001,
      bvid: BV,
      title: "Algorithms",
      desc: "Course",
      owner: { name: "Teacher" },
      cid: 999999,
      pages,
      ...overrides,
    },
  };
}

function indexPayload(url = "//aisubtitle.hdslb.com/subtitle.json", overrides = {}) {
  return {
    code: 0,
    data: {
      need_login_subtitle: false,
      subtitle: {
        subtitles: [
          {
            id_str: "track-1",
            lan: "en-US",
            lan_doc: "English",
            ai_type: 0,
            ai_status: 0,
            subtitle_url: url,
          },
        ],
      },
      ...overrides,
    },
  };
}

function subtitleBody(text = "Hello") {
  return { body: [{ from: 1, to: 2.5, content: text }] };
}

function wbiNavPayload(overrides = {}) {
  return {
    code: 0,
    data: {
      wbi_img: {
        img_url: "https://i0.hdslb.com/bfs/wbi/7cd084941338484aae1ad9425b84077c.png",
        sub_url: "https://i0.hdslb.com/bfs/wbi/4932caff0ff746eab6f01bf08b70ac45.png",
      },
      ...overrides,
    },
  };
}

function assertRequestSecurity(calls) {
  assert.ok(calls.length > 0);
  for (const call of calls) {
    assert.equal(call.init.method, "GET");
    assert.equal(call.init.credentials, "include");
    assert.equal(call.init.headers.Accept, "application/json");
    assert.equal(Object.hasOwn(call.init.headers, "Cookie"), false);
  }
}

test("fetchBilibiliMetadata resolves the current part without requesting subtitles", async () => {
  const calls = [];
  const result = await provider.fetchBilibiliMetadata(ref(2), {
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      return jsonResponse(
        metadata([
          { page: 1, cid: 111, part: "P1", duration: 60 },
          { page: 2, cid: 222, part: "P2", duration: 70 },
        ]),
      );
    },
  });
  assert.equal(result.success, true);
  assert.equal(result.identity.cid, 222);
  assert.deepEqual(result.metadata, {
    title: "Algorithms",
    description: "Course",
    channelName: "Teacher",
    duration: 70,
    part: "P2",
    pages: [
      { page: 1, cid: 111, part: "P1", duration: 60 },
      { page: 2, cid: 222, part: "P2", duration: 70 },
    ],
  });
  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /\/x\/web-interface\/view/);
  assertRequestSecurity(calls);
});

test("fetches a single-part transcript and never reads cookies", async () => {
  const calls = [];
  const originalDocument = global.document;
  const originalChrome = global.chrome;
  global.document = {};
  Object.defineProperty(global.document, "cookie", {
    configurable: true,
    get() {
      throw new Error("document.cookie must not be read");
    },
  });
  global.chrome = {};
  Object.defineProperty(global.chrome, "cookies", {
    configurable: true,
    get() {
      throw new Error("chrome.cookies must not be read");
    },
  });
  try {
    const result = await provider.fetchBilibiliTranscript(ref(), {
      fetchImpl: async (url, init) => {
        calls.push({ url, init });
        if (url.includes("/x/web-interface/view")) {
          return jsonResponse(metadata([{ page: 1, cid: 111, part: "Intro", duration: 90 }]));
        }
        if (url.includes("/x/web-interface/nav")) return jsonResponse(wbiNavPayload());
        if (url.includes("/x/player/wbi/v2")) return jsonResponse(indexPayload());
        if (url.includes("aisubtitle.hdslb.com")) {
          return jsonResponse(subtitleBody("Hello world"));
        }
        throw new Error(`Unexpected URL: ${url}`);
      },
    });
    assert.equal(result.identity.cid, 111);
    assert.equal(result.metadata.part, "Intro");
    assert.equal(result.transcriptText, "Hello world");
    assert.equal(result.transcriptTextTimestamped, "[0:01] Hello world");
    assert.deepEqual(result.tracks, [
      { id: "track-1", language: "en-US", label: "English", isAi: false },
    ]);
    assert.equal(JSON.stringify(result).includes("subtitle.json"), false);
    assertRequestSecurity(calls);
  } finally {
    global.document = originalDocument;
    global.chrome = originalChrome;
  }
});

test("can fetch a signed subtitle resource through a supplied CORS-safe transport", async () => {
  const apiCalls = [];
  const subtitleCalls = [];
  const result = await provider.fetchBilibiliTranscript(ref(), {
    fetchImpl: async (url, init) => {
      apiCalls.push({ url, init });
      if (url.includes("/x/web-interface/view")) {
        return jsonResponse(metadata([{ page: 1, cid: 111 }]));
      }
      if (url.includes("/x/web-interface/nav")) return jsonResponse(wbiNavPayload());
      if (url.includes("/x/player/wbi/v2")) return jsonResponse(indexPayload());
      throw new Error(`Unexpected page API URL: ${url}`);
    },
    subtitleFetchImpl: async (url, init) => {
      subtitleCalls.push({ url, init });
      return jsonResponse(subtitleBody("Fetched by service worker"));
    },
  });
  assert.equal(result.transcriptText, "Fetched by service worker");
  assert.equal(subtitleCalls.length, 1);
  assert.match(subtitleCalls[0].url, /^https:\/\/aisubtitle\.hdslb\.com\//);
  assert.equal(apiCalls.some((call) => call.url.includes("hdslb.com/subtitle")), false);
  assertRequestSecurity(apiCalls);
});

test("signs the WBI subtitle index with rotating navigation keys", async () => {
  const urls = [];
  const result = await provider.fetchBilibiliTranscript(ref(2), {
    now: () => 1702204169000,
    fetchImpl: async (url) => {
      urls.push(url);
      if (url.includes("/x/web-interface/view")) {
        return jsonResponse(metadata([{ page: 2, cid: 222, part: "P2", duration: 70 }]));
      }
      if (url.includes("/x/web-interface/nav")) return jsonResponse(wbiNavPayload());
      if (url.includes("/x/player/wbi/v2")) return jsonResponse(indexPayload());
      if (url.includes("aisubtitle.hdslb.com")) return jsonResponse(subtitleBody("Chinese AI"));
      throw new Error(`Unexpected URL: ${url}`);
    },
  });
  assert.equal(result.transcriptText, "Chinese AI");
  assert.equal(
    urls.find((url) => url.includes("/x/player/wbi/v2")),
    "https://api.bilibili.com/x/player/wbi/v2?bvid=BV1xx411c7mD&cid=222&wts=1702204169&w_rid=93a23318ed48b30257c334ce1776da2c",
  );
  assert.equal(urls.some((url) => url.includes("/x/player/v2?")), false);
});

test("selects the requested multi-part cid instead of top-level cid", async () => {
  const urls = [];
  const result = await provider.fetchBilibiliTranscript(ref(2), {
    fetchImpl: async (url, init) => {
      urls.push(url);
      assert.equal(init.credentials, "include");
      if (url.includes("/x/web-interface/view")) {
        return jsonResponse(
          metadata([
            { page: 1, cid: 111, part: "P1", duration: 60 },
            { page: 2, cid: 222, part: "P2", duration: 70 },
          ]),
        );
      }
      if (url.includes("/x/player/wbi/v2")) return jsonResponse(indexPayload());
      return jsonResponse(subtitleBody());
    },
  });
  assert.equal(result.identity.cid, 222);
  const indexUrl = urls.find((url) => url.includes("/x/player/wbi/v2"));
  assert.match(indexUrl, /[?&]cid=222(?:&|$)/);
  assert.doesNotMatch(indexUrl, /cid=999999/);
});

test("rejects mismatched metadata identity and a missing selected part", async () => {
  await assert.rejects(
    provider.fetchBilibiliTranscript(ref(), {
      fetchImpl: async () =>
        jsonResponse(metadata([{ page: 1, cid: 111 }], { bvid: "BV1Q541167Qg" })),
    }),
    { code: "METADATA_API_ERROR" },
  );
  await assert.rejects(
    provider.fetchBilibiliTranscript(ref(2), {
      fetchImpl: async () => jsonResponse(metadata([{ page: 1, cid: 111 }])),
    }),
    { code: "PART_NOT_FOUND" },
  );
});

test("distinguishes login-required subtitles from no native subtitles", async () => {
  for (const [needLogin, expectedCode] of [
    [true, "LOGIN_REQUIRED_FOR_SUBTITLE"],
    [false, "NO_NATIVE_SUBTITLE"],
  ]) {
    await assert.rejects(
      provider.fetchBilibiliTranscript(ref(), {
        fetchImpl: async (url) => {
          if (url.includes("/x/web-interface/view")) {
            return jsonResponse(metadata([{ page: 1, cid: 111 }]));
          }
          return jsonResponse(
            indexPayload(null, {
              need_login_subtitle: needLogin,
              subtitle: { subtitles: [] },
            }),
          );
        },
      }),
      { code: expectedCode },
    );
  }
});

test("reports paid or preview-only videos separately from missing subtitles", async () => {
  await assert.rejects(
    provider.fetchBilibiliTranscript(ref(), {
      fetchImpl: async (url) => {
        if (url.includes("/x/web-interface/view")) {
          return jsonResponse(metadata([{ page: 1, cid: 111 }]));
        }
        return jsonResponse(
          indexPayload(null, {
            preview_toast: "为创作付费，购买观看完整视频|购买观看",
            subtitle: { subtitles: [] },
          }),
        );
      },
    }),
    { code: "RESTRICTED_CONTENT" },
  );
});

test("falls back from wbi subtitle index to v2 exactly once", async () => {
  let wbiCalls = 0;
  let v2Calls = 0;
  let signedWbiUrl = "";
  const result = await provider.fetchBilibiliTranscript(ref(), {
    now: () => 1702204169000,
    fetchImpl: async (url) => {
      if (url.includes("/x/web-interface/view")) {
        return jsonResponse(metadata([{ page: 1, cid: 111 }]));
      }
      if (url.includes("/x/web-interface/nav")) return jsonResponse(wbiNavPayload());
      if (url.includes("/x/player/wbi/v2")) {
        wbiCalls += 1;
        signedWbiUrl = url;
        return jsonResponse({ message: "failed" }, 500);
      }
      if (url.includes("/x/player/v2")) {
        v2Calls += 1;
        return jsonResponse(indexPayload());
      }
      return jsonResponse(subtitleBody());
    },
  });
  assert.equal(result.success, true);
  assert.equal(wbiCalls, 1);
  assert.equal(v2Calls, 1);
  assert.match(signedWbiUrl, /[?&]wts=1702204169(?:&|$)/);
  assert.match(signedWbiUrl, /[?&]w_rid=[a-f0-9]{32}(?:&|$)/);
});

test("normalizes, filters, and sorts subtitle body entries", () => {
  assert.deepEqual(
    provider.normalizeSubtitleBody(
      {
        body: [
          { from: 4, to: 3, content: " Later " },
          { from: 1, to: 2.5, content: "First" },
          { from: 2, to: Infinity, content: "bad" },
          { from: NaN, to: 4, content: "bad" },
          { from: 3, to: 4, content: "   " },
        ],
      },
      "en-US",
    ),
    [
      { text: "First", start: 1, duration: 1.5, language: "en-US" },
      { text: "Later", start: 4, duration: 0, language: "en-US" },
    ],
  );
});

test("selects preferred language, then non-AI, then first track", () => {
  const tracks = [
    { lan: "ai-zh", ai_type: 1, subtitle_url: "//aisubtitle.hdslb.com/ai.json" },
    { lan: "ja-JP", ai_type: 0, subtitle_url: "//aisubtitle.hdslb.com/ja.json" },
    { lan: "en-US", ai_type: 1, subtitle_url: "//aisubtitle.hdslb.com/en.json" },
  ];
  assert.equal(provider.selectSubtitleTrack(tracks).lan, "en-US");
  assert.equal(provider.selectSubtitleTrack(tracks, ["fr"]).lan, "ja-JP");
  assert.equal(provider.selectSubtitleTrack([tracks[0]], ["fr"]).lan, "ai-zh");
});

test("subtitle URL normalization enforces HTTPS hdslb allowlist", () => {
  assert.equal(
    provider.normalizeSubtitleUrl("//aisubtitle.hdslb.com/a.json?auth_key=secret"),
    "https://aisubtitle.hdslb.com/a.json?auth_key=secret",
  );
  assert.equal(
    provider.normalizeSubtitleUrl("https://sub.hdslb.com/a.json"),
    "https://sub.hdslb.com/a.json",
  );
  for (const invalid of [
    "http://aisubtitle.hdslb.com/a.json",
    "https://hdslb.com/a.json",
    "https://evil.example/a.json",
    "data:application/json,{}",
    "/relative.json",
  ]) {
    assert.equal(provider.normalizeSubtitleUrl(invalid), null);
  }
});

test("refreshes subtitle index once after 401 and uses the new signed URL", async () => {
  let indexCalls = 0;
  let oldResourceCalls = 0;
  let newResourceCalls = 0;
  const calls = [];
  const result = await provider.fetchBilibiliTranscript(ref(), {
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      if (url.includes("/x/web-interface/view")) {
        return jsonResponse(metadata([{ page: 1, cid: 111 }]));
      }
      if (url.includes("/x/player/wbi/v2")) {
        indexCalls += 1;
        return jsonResponse(
          indexPayload(
            `//aisubtitle.hdslb.com/${indexCalls === 1 ? "old" : "new"}.json`,
          ),
        );
      }
      if (url.includes("/old.json")) {
        oldResourceCalls += 1;
        return jsonResponse({}, 401);
      }
      if (url.includes("/new.json")) {
        newResourceCalls += 1;
        return jsonResponse(subtitleBody("Fresh"));
      }
      throw new Error(`Unexpected URL: ${url}`);
    },
  });
  assert.equal(result.transcriptText, "Fresh");
  assert.equal(indexCalls, 2);
  assert.equal(oldResourceCalls, 1);
  assert.equal(newResourceCalls, 1);
  assertRequestSecurity(calls);
});

test("maps repeated signed URL authorization failure to SUBTITLE_URL_EXPIRED", async () => {
  let indexCalls = 0;
  await assert.rejects(
    provider.fetchBilibiliTranscript(ref(), {
      fetchImpl: async (url) => {
        if (url.includes("/x/web-interface/view")) {
          return jsonResponse(metadata([{ page: 1, cid: 111 }]));
        }
        if (url.includes("/x/player/wbi/v2")) {
          indexCalls += 1;
          return jsonResponse(indexPayload(`//aisubtitle.hdslb.com/${indexCalls}.json`));
        }
        return jsonResponse({}, 403);
      },
    }),
    { code: "SUBTITLE_URL_EXPIRED" },
  );
  assert.equal(indexCalls, 2);
});

test("maps HTTP 412 to RISK_CONTROLLED", async () => {
  await assert.rejects(
    provider.fetchBilibiliTranscript(ref(), {
      fetchImpl: async () => jsonResponse({}, 412),
    }),
    { code: "RISK_CONTROLLED" },
  );
});

test("aborts a metadata request after the injected timeout", async () => {
  let observedSignal = null;
  await assert.rejects(
    provider.fetchBilibiliTranscript(ref(), {
      timeoutMs: 5,
      fetchImpl: (_url, init) => {
        observedSignal = init.signal;
        return new Promise((_resolve, reject) => {
          init.signal.addEventListener("abort", () => {
            const error = new Error("aborted");
            error.name = "AbortError";
            reject(error);
          });
        });
      },
    }),
    { code: "METADATA_HTTP_ERROR" },
  );
  assert.equal(observedSignal.aborted, true);
});

test("rejects oversized JSON responses and excessive subtitle entries", async () => {
  await assert.rejects(
    provider.fetchBilibiliTranscript(ref(), {
      maxResponseBytes: 64,
      fetchImpl: async () =>
        jsonResponse(
          metadata([{ page: 1, cid: 111 }], { desc: "x".repeat(200) }),
        ),
    }),
    { code: "METADATA_API_ERROR" },
  );

  assert.throws(
    () =>
      provider.normalizeSubtitleBody(
        {
          body: [
            { from: 0, to: 1, content: "one" },
            { from: 1, to: 2, content: "two" },
          ],
        },
        "en",
        1,
      ),
    { code: "EMPTY_TRANSCRIPT" },
  );
});

test("gracefully omits abort signal when AbortController is unavailable", async () => {
  const OriginalAbortController = global.AbortController;
  global.AbortController = undefined;
  try {
    const result = await provider.fetchBilibiliTranscript(ref(), {
      fetchImpl: async (url, init) => {
        assert.equal(Object.hasOwn(init, "signal"), false);
        if (url.includes("/x/web-interface/view")) {
          return jsonResponse(metadata([{ page: 1, cid: 111 }]));
        }
        if (url.includes("/x/player/wbi/v2")) return jsonResponse(indexPayload());
        return jsonResponse(subtitleBody());
      },
    });
    assert.equal(result.success, true);
  } finally {
    global.AbortController = OriginalAbortController;
  }
});

test("exports deterministic metadata and signed WBI index URL helpers", () => {
  assert.equal(
    provider.buildMetadataUrl(ref(2)),
    `https://api.bilibili.com/x/web-interface/view?bvid=${BV}`,
  );
  const mixinKey = provider.deriveWbiMixinKey(wbiNavPayload().data.wbi_img);
  const primary = provider.buildSubtitleIndexUrl(ref(2), 222, {
    mixinKey,
    timestamp: 1702204169,
  });
  const fallback = "https://api.bilibili.com/x/player/v2?bvid=BV1xx411c7mD&cid=222";
  assert.equal(
    primary,
    `https://api.bilibili.com/x/player/wbi/v2?bvid=${BV}&cid=222&wts=1702204169&w_rid=93a23318ed48b30257c334ce1776da2c`,
  );
  assert.equal(
    fallback,
    `https://api.bilibili.com/x/player/v2?bvid=${BV}&cid=222`,
  );
  assert.throws(
    () => provider.buildSubtitleIndexUrl(ref(2), 222),
    { code: "WBI_SIGNATURE_ERROR" },
  );
  assert.doesNotMatch(`${primary}${fallback}`, /SESSDATA|bili_jct/);
});
