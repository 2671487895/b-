const test = require("node:test");
const assert = require("node:assert/strict");

const pageModule = require("../platforms/bilibili-page-adapter.js");

const BV = "BV1xx411c7mD";

function element({ visible = true, parentElement = null } = {}) {
  return {
    isConnected: true,
    parentElement,
    getBoundingClientRect() {
      return visible
        ? { width: 640, height: 360 }
        : { width: 0, height: 0 };
    },
  };
}

function createDom(selectors = {}) {
  return {
    body: {},
    querySelectorAll(selector) {
      return selectors[selector] || [];
    },
  };
}

function createWindow(href) {
  const listeners = new Map();
  return {
    location: { href },
    getComputedStyle(target) {
      return target.style || { display: "block", visibility: "visible" };
    },
    addEventListener(name, callback) {
      listeners.set(name, callback);
    },
    removeEventListener(name) {
      listeners.delete(name);
    },
    dispatch(name) {
      listeners.get(name)?.();
    },
  };
}

function jsonResponse(payload, status = 200) {
  const text = JSON.stringify(payload);
  return {
    ok: status >= 200 && status < 300,
    status,
    async text() {
      return text;
    },
  };
}

test("getVideoInfo resolves metadata for the current location only", async () => {
  const calls = [];
  const adapter = pageModule.createBilibiliPageAdapter({
    windowObj: createWindow(`https://www.bilibili.com/video/${BV}?p=2`),
    documentObj: createDom(),
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      return jsonResponse({
        code: 0,
        data: {
          aid: 170001,
          bvid: BV,
          title: "Algorithms",
          desc: "Course",
          owner: { name: "Teacher" },
          pages: [
            { page: 1, cid: 111, part: "P1", duration: 60 },
            { page: 2, cid: 222, part: "P2", duration: 70 },
          ],
        },
      });
    },
  });
  const info = await adapter.getVideoInfo();
  assert.equal(info.title, "Algorithms");
  assert.equal(info.channelName, "Teacher");
  assert.equal(info.duration, 70);
  assert.equal(info.part, "P2");
  assert.equal(info.identity.cid, 222);
  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /\/x\/web-interface\/view/);
  assert.equal(calls[0].init.credentials, "include");
});

test("reads playback state and seeks through the visible video", async () => {
  const parent = element();
  const video = {
    ...element({ parentElement: parent }),
    currentTime: 12.5,
    duration: 90,
    paused: true,
    playCalls: 0,
    async play() {
      this.playCalls += 1;
      this.paused = false;
    },
  };
  const adapter = pageModule.createBilibiliPageAdapter({
    windowObj: createWindow(`https://www.bilibili.com/video/${BV}`),
    documentObj: createDom({
      ".bpx-player-video-wrap video": [video],
      video: [video],
    }),
  });
  assert.deepEqual(adapter.getPlaybackState(), {
    currentTime: 12.5,
    duration: 90,
    paused: true,
  });
  assert.deepEqual(await adapter.seekTo(31.25), {
    success: true,
    currentTime: 31.25,
  });
  assert.equal(video.playCalls, 1);
  assert.equal(adapter.findPlayerContainer(), parent);
});

test("finds only visible player and toolbar candidates and tolerates missing DOM", async () => {
  const hidden = element({ visible: false });
  const player = element();
  const toolbar = element();
  const adapter = pageModule.createBilibiliPageAdapter({
    windowObj: createWindow(`https://www.bilibili.com/video/${BV}`),
    documentObj: createDom({
      ".bpx-player-video-wrap": [hidden],
      ".bpx-player-container": [player],
      "#arc_toolbar_report .video-toolbar-left": [hidden, toolbar],
    }),
  });
  assert.equal(adapter.findPlayerContainer(), player);
  assert.equal(adapter.findDigestButtonHost(), toolbar);

  const empty = pageModule.createBilibiliPageAdapter({
    windowObj: createWindow(`https://www.bilibili.com/video/${BV}`),
    documentObj: createDom(),
  });
  assert.equal(empty.findPlayerContainer(), null);
  assert.equal(empty.findDigestButtonHost(), null);
  assert.deepEqual(empty.getPlaybackState(), {
    currentTime: 0,
    duration: 0,
    paused: true,
  });
  assert.deepEqual(await empty.seekTo(10), {
    success: false,
    error: "PLAYER_NOT_READY",
  });
});

test("subscribeNavigation reports URL changes without performing network work", () => {
  const win = createWindow(`https://www.bilibili.com/video/${BV}?p=1`);
  let observerCallback = null;
  let observerDisconnected = false;
  let intervalCallback = null;
  let intervalCleared = false;
  class FakeMutationObserver {
    constructor(callback) {
      observerCallback = callback;
    }
    observe() {}
    disconnect() {
      observerDisconnected = true;
    }
  }
  const events = [];
  const adapter = pageModule.createBilibiliPageAdapter({
    windowObj: win,
    documentObj: createDom(),
    fetchImpl: () => {
      throw new Error("navigation observer must not fetch");
    },
    MutationObserverImpl: FakeMutationObserver,
    setTimeoutImpl(callback) {
      callback();
      return 1;
    },
    clearTimeoutImpl() {},
    setIntervalImpl(callback) {
      intervalCallback = callback;
      return 2;
    },
    clearIntervalImpl(id) {
      assert.equal(id, 2);
      intervalCleared = true;
    },
  });
  const unsubscribe = adapter.subscribeNavigation((event) => events.push(event));

  win.location.href = `https://www.bilibili.com/video/${BV}?p=2`;
  observerCallback();
  assert.equal(events.length, 1);
  assert.equal(events[0].ref.page, 2);

  win.location.href = `https://www.bilibili.com/video/${BV}?p=3`;
  win.dispatch("popstate");
  assert.equal(events.length, 2);
  assert.equal(events[1].ref.page, 3);

  win.location.href = `https://www.bilibili.com/video/${BV}?p=4`;
  intervalCallback();
  assert.equal(events.length, 3);
  assert.equal(events[2].ref.page, 4);

  unsubscribe();
  assert.equal(observerDisconnected, true);
  assert.equal(intervalCleared, true);
});
