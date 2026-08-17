/**
 * Bilibili page-side adapter. All Bilibili DOM selectors live in this file.
 */
var YTD_BILIBILI_PAGE_ADAPTER = (() => {
  const platform =
    globalThis.YTD_BILIBILI_PLATFORM ||
    (typeof require !== "undefined" ? require("./bilibili-platform.js") : null);
  const provider =
    globalThis.YTD_BILIBILI_SUBTITLES ||
    (typeof require !== "undefined"
      ? require("../providers/bilibili-subtitles.js")
      : null);

  function createBilibiliPageAdapter(options = {}) {
    const currentWindow = () => options.windowObj || globalThis.window;
    const currentDocument = () => options.documentObj || globalThis.document;
    const currentHref = () => String(currentWindow()?.location?.href || "");
    const fetchSubtitleResourceViaBackground = async (url) => {
      const runtime = globalThis.chrome?.runtime;
      if (!runtime?.sendMessage) {
        return globalThis.fetch(url, {
          method: "GET",
          credentials: "omit",
          headers: { Accept: "application/json" },
        });
      }
      const result = await runtime.sendMessage({
        action: "fetchBilibiliSubtitleResource",
        url,
      });
      if (!result?.success) {
        throw new Error(result?.message || result?.error || "Subtitle resource request failed.");
      }
      const responseText = String(result.text || "");
      const status = Number(result.status) || 0;
      return {
        ok: Boolean(result.ok),
        status,
        async text() {
          return responseText;
        },
      };
    };
    const fetchOptions = () => ({
      fetchImpl: options.fetchImpl,
      // The Bilibili page APIs are fetched in-page to reuse its session. The
      // signed subtitle CDN URL is fetched by the service worker, whose exact
      // host permission avoids the CDN's content-script CORS rejection.
      subtitleFetchImpl:
        options.subtitleFetchImpl ||
        (options.fetchImpl ? undefined : fetchSubtitleResourceViaBackground),
      timeoutMs: options.timeoutMs,
      maxResponseBytes: options.maxResponseBytes,
      maxSubtitleEntries: options.maxSubtitleEntries,
      preferredLanguages: options.preferredLanguages,
    });

    function isVisible(element) {
      if (!element || element.isConnected === false) return false;
      const rect = element.getBoundingClientRect?.();
      if (!rect || rect.width <= 0 || rect.height <= 0) return false;
      const win = currentWindow();
      const style = win?.getComputedStyle?.(element);
      return !style || (style.display !== "none" && style.visibility !== "hidden");
    }

    function visibleCandidates(selector) {
      const doc = currentDocument();
      return Array.from(doc?.querySelectorAll?.(selector) || []).filter(isVisible);
    }

    function findVideoElement() {
      const preferred = visibleCandidates(".bpx-player-video-wrap video")[0];
      return preferred || visibleCandidates("video")[0] || null;
    }

    function findPlayerContainer() {
      for (const selector of [
        ".bpx-player-video-wrap",
        ".bpx-player-container",
      ]) {
        const match = visibleCandidates(selector)[0];
        if (match) return match;
      }
      const video = findVideoElement();
      return video && isVisible(video.parentElement) ? video.parentElement : null;
    }

    function findDigestButtonHost() {
      for (const selector of [
        "#arc_toolbar_report .video-toolbar-left",
        ".video-toolbar-container .video-toolbar-left",
        ".video-toolbar-left",
      ]) {
        const match = visibleCandidates(selector)[0];
        if (match) return match;
      }
      return null;
    }

    async function getVideoInfo() {
      const result = await provider.fetchBilibiliMetadata(
        currentHref(),
        fetchOptions(),
      );
      return {
        title: result.metadata.title,
        channelName: result.metadata.channelName,
        duration: result.metadata.duration,
        description: result.metadata.description,
        part: result.metadata.part,
        pages: result.metadata.pages,
        identity: result.identity,
      };
    }

    function getPlaybackState() {
      const video = findVideoElement();
      return {
        currentTime: Number.isFinite(Number(video?.currentTime))
          ? Number(video.currentTime)
          : 0,
        duration: Number.isFinite(Number(video?.duration)) ? Number(video.duration) : 0,
        paused: video ? Boolean(video.paused) : true,
      };
    }

    async function seekTo(seconds) {
      const video = findVideoElement();
      if (!video) return { success: false, error: "PLAYER_NOT_READY" };
      const numericSeconds = Number(seconds);
      video.currentTime = Number.isFinite(numericSeconds)
        ? Math.max(0, numericSeconds)
        : 0;
      if (video.paused && typeof video.play === "function") {
        try {
          await video.play();
        } catch (_error) {
          // Seeking succeeded even if autoplay policy rejected play().
        }
      }
      return { success: true, currentTime: video.currentTime };
    }

    async function fetchTranscript() {
      return provider.fetchBilibiliTranscript(currentHref(), fetchOptions());
    }

    function subscribeNavigation(callback) {
      if (typeof callback !== "function") {
        throw new TypeError("Navigation callback must be a function.");
      }
      const win = currentWindow();
      const doc = currentDocument();
      const setTimeoutImpl = options.setTimeoutImpl || globalThis.setTimeout;
      const clearTimeoutImpl = options.clearTimeoutImpl || globalThis.clearTimeout;
      const setIntervalImpl = options.setIntervalImpl || globalThis.setInterval;
      const clearIntervalImpl = options.clearIntervalImpl || globalThis.clearInterval;
      const Observer = options.MutationObserverImpl || globalThis.MutationObserver;
      let lastHref = currentHref();
      let debounceTimer = null;

      const checkUrl = () => {
        debounceTimer = null;
        const nextHref = currentHref();
        if (nextHref === lastHref) return;
        lastHref = nextHref;
        callback({ url: nextHref, ref: platform.parseBilibiliUrl(nextHref) });
      };
      const scheduleCheck = () => {
        if (debounceTimer !== null && typeof clearTimeoutImpl === "function") {
          clearTimeoutImpl(debounceTimer);
        }
        debounceTimer = setTimeoutImpl(checkUrl, 80);
      };

      win?.addEventListener?.("popstate", scheduleCheck);
      const observer =
        typeof Observer === "function" && doc?.body
          ? new Observer(scheduleCheck)
          : null;
      observer?.observe(doc.body, { childList: true, subtree: true });
      const pollTimer =
        typeof setIntervalImpl === "function"
          ? setIntervalImpl(scheduleCheck, 1000)
          : null;

      return () => {
        win?.removeEventListener?.("popstate", scheduleCheck);
        observer?.disconnect?.();
        if (debounceTimer !== null && typeof clearTimeoutImpl === "function") {
          clearTimeoutImpl(debounceTimer);
        }
        if (pollTimer !== null && typeof clearIntervalImpl === "function") {
          clearIntervalImpl(pollTimer);
        }
      };
    }

    return Object.freeze({
      matchesCurrentPage: () => platform.parseBilibiliUrl(currentHref()) !== null,
      getVideoInfo,
      getPlaybackState,
      seekTo,
      findVideoElement,
      findPlayerContainer,
      findDigestButtonHost,
      subscribeNavigation,
      fetchTranscript,
    });
  }

  const defaultAdapter = createBilibiliPageAdapter();
  return Object.freeze({
    createBilibiliPageAdapter,
    ...defaultAdapter,
  });
})();

if (typeof module !== "undefined" && module.exports) {
  module.exports = YTD_BILIBILI_PAGE_ADAPTER;
}
