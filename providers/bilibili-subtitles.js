/**
 * Testable Bilibili native-subtitle provider.
 *
 * This module intentionally has no Chrome, DOM, cookie, audio, or HTML access.
 * Callers may inject fetchImpl for tests; browser use defaults to global fetch.
 */
var YTD_BILIBILI_SUBTITLES = (() => {
  const platform =
    globalThis.YTD_BILIBILI_PLATFORM ||
    (typeof require !== "undefined"
      ? require("../platforms/bilibili-platform.js")
      : null);

  const DEFAULT_PREFERRED_LANGUAGES = Object.freeze(["en", "en-US"]);
  const DEFAULT_TIMEOUT_MS = 15_000;
  const DEFAULT_MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
  const DEFAULT_MAX_SUBTITLE_ENTRIES = 10_000;
  const REQUEST_INIT = Object.freeze({
    method: "GET",
    credentials: "include",
    headers: Object.freeze({ Accept: "application/json" }),
  });

  class BilibiliTranscriptError extends Error {
    constructor(code, message, details = {}) {
      super(message);
      this.name = "BilibiliTranscriptError";
      this.code = code;
      Object.assign(this, details);
    }
  }

  function providerError(code, message, details) {
    return new BilibiliTranscriptError(code, message, details);
  }

  function positiveLimit(value, fallback) {
    const number = Number(value);
    return Number.isFinite(number) && number > 0
      ? Math.floor(number)
      : fallback;
  }

  function resolveRequestLimits(options = {}) {
    return Object.freeze({
      timeoutMs: positiveLimit(options.timeoutMs, DEFAULT_TIMEOUT_MS),
      maxResponseBytes: positiveLimit(
        options.maxResponseBytes,
        DEFAULT_MAX_RESPONSE_BYTES,
      ),
      maxSubtitleEntries: positiveLimit(
        options.maxSubtitleEntries,
        DEFAULT_MAX_SUBTITLE_ENTRIES,
      ),
    });
  }

  function requireBvid(ref) {
    const identity = platform?.resolveBilibiliVideoIdentity(ref);
    if (!identity?.bvid) {
      throw providerError(
        "METADATA_API_ERROR",
        "A valid Bilibili BV video reference is required.",
      );
    }
    return identity;
  }

  function buildMetadataUrl(ref) {
    const identity = requireBvid(ref);
    const url = new URL("https://api.bilibili.com/x/web-interface/view");
    url.searchParams.set("bvid", identity.bvid);
    return url.toString();
  }

  function buildSubtitleIndexUrl(ref, cid, useFallback = false) {
    const identity = requireBvid(ref);
    const safeCid = Number(cid);
    if (!Number.isSafeInteger(safeCid) || safeCid <= 0) {
      throw providerError("PART_NOT_FOUND", "A valid Bilibili cid is required.");
    }
    const path = useFallback ? "/x/player/v2" : "/x/player/wbi/v2";
    const url = new URL(`https://api.bilibili.com${path}`);
    url.searchParams.set("bvid", identity.bvid);
    url.searchParams.set("cid", String(safeCid));
    return url.toString();
  }

  function normalizeSubtitleUrl(value) {
    const raw = String(value || "").trim();
    if (!raw) return null;
    const candidate = raw.startsWith("//") ? `https:${raw}` : raw;
    let url;
    try {
      url = new URL(candidate);
    } catch (_error) {
      return null;
    }
    const hostname = url.hostname.toLowerCase();
    if (
      url.protocol !== "https:" ||
      url.username ||
      url.password ||
      !(
        hostname === "aisubtitle.hdslb.com" ||
        hostname.endsWith(".hdslb.com")
      )
    ) {
      return null;
    }
    return url.toString();
  }

  function trackLanguage(track) {
    return String(track?.lan || "").trim();
  }

  function isAiTrack(track) {
    const language = trackLanguage(track).toLowerCase();
    return (
      language.startsWith("ai-") ||
      Number(track?.ai_type) > 0 ||
      Number(track?.ai_status) > 0
    );
  }

  function selectSubtitleTrack(tracks, preferredLanguages) {
    const candidates = Array.isArray(tracks)
      ? tracks.filter((track) => normalizeSubtitleUrl(track?.subtitle_url))
      : [];
    if (!candidates.length) return null;

    const preferences = Array.isArray(preferredLanguages)
      ? preferredLanguages
          .map((language) => String(language || "").trim().toLowerCase())
          .filter(Boolean)
      : DEFAULT_PREFERRED_LANGUAGES.map((language) => language.toLowerCase());

    for (const preference of preferences) {
      const exact = candidates.find(
        (track) => trackLanguage(track).toLowerCase() === preference,
      );
      if (exact) return exact;
      if (!preference.includes("-")) {
        const regional = candidates.find((track) =>
          trackLanguage(track).toLowerCase().startsWith(`${preference}-`),
        );
        if (regional) return regional;
      }
    }
    return candidates.find((track) => !isAiTrack(track)) || candidates[0];
  }

  function normalizeSubtitleBody(
    payload,
    language = "",
    maxEntries = DEFAULT_MAX_SUBTITLE_ENTRIES,
  ) {
    const entries = Array.isArray(payload?.body) ? payload.body : [];
    const entryLimit = positiveLimit(maxEntries, DEFAULT_MAX_SUBTITLE_ENTRIES);
    if (entries.length > entryLimit) {
      throw providerError(
        "EMPTY_TRANSCRIPT",
        "Bilibili subtitle entry limit was exceeded.",
      );
    }
    return entries
      .map((entry) => {
        const start = Number(entry?.from);
        const end = Number(entry?.to);
        const text = String(entry?.content || "").trim();
        if (!Number.isFinite(start) || !Number.isFinite(end) || !text) {
          return null;
        }
        const safeStart = Math.max(0, start);
        return {
          text,
          start: safeStart,
          duration: Math.max(0, end - safeStart),
          language: String(language || ""),
        };
      })
      .filter(Boolean)
      .sort((left, right) => left.start - right.start);
  }

  function formatTimestamp(seconds) {
    const total = Math.max(0, Math.floor(Number(seconds) || 0));
    const minutes = Math.floor(total / 60);
    const remainder = String(total % 60).padStart(2, "0");
    return `${minutes}:${remainder}`;
  }

  function summarizeTracks(tracks) {
    return (Array.isArray(tracks) ? tracks : []).map((track) => ({
      id: String(track?.id_str || track?.id || ""),
      language: trackLanguage(track),
      label: String(track?.lan_doc || ""),
      isAi: isAiTrack(track),
    }));
  }

  async function fetchJson(fetchImpl, url, limits) {
    const Controller = globalThis.AbortController;
    const controller = typeof Controller === "function" ? new Controller() : null;
    const init = {
      method: REQUEST_INIT.method,
      credentials: REQUEST_INIT.credentials,
      headers: { ...REQUEST_INIT.headers },
    };
    if (controller) init.signal = controller.signal;
    const timer = controller
      ? setTimeout(() => controller.abort(), limits.timeoutMs)
      : null;
    try {
      return await fetchImpl(url, init);
    } finally {
      if (timer !== null) clearTimeout(timer);
    }
  }

  function assertNotRiskControlled(response, payload) {
    if (
      response?.status === 412 ||
      payload?.code === 412 ||
      payload?.code === -412
    ) {
      throw providerError(
        "RISK_CONTROLLED",
        "Bilibili rejected the request through risk control.",
      );
    }
  }

  function utf8ByteLength(value) {
    const text = String(value || "");
    if (typeof TextEncoder === "function") {
      return new TextEncoder().encode(text).byteLength;
    }
    return unescape(encodeURIComponent(text)).length;
  }

  async function readJson(response, errorCode, message, limits) {
    let text;
    try {
      if (typeof response.text === "function") {
        text = await response.text();
      } else {
        text = JSON.stringify(await response.json());
      }
    } catch (_error) {
      throw providerError(errorCode, message, { status: response.status });
    }
    if (utf8ByteLength(text) > limits.maxResponseBytes) {
      throw providerError(errorCode, `${message} Response exceeded the byte limit.`, {
        status: response.status,
      });
    }
    let payload;
    try {
      payload = JSON.parse(text);
    } catch (_error) {
      throw providerError(errorCode, message, { status: response.status });
    }
    assertNotRiskControlled(response, payload);
    return payload;
  }

  async function fetchMetadata(fetchImpl, ref, limits) {
    let response;
    try {
      response = await fetchJson(fetchImpl, buildMetadataUrl(ref), limits);
    } catch (error) {
      if (error instanceof BilibiliTranscriptError) throw error;
      throw providerError("METADATA_HTTP_ERROR", "Bilibili metadata request failed.");
    }
    assertNotRiskControlled(response);
    if (!response.ok) {
      throw providerError("METADATA_HTTP_ERROR", "Bilibili metadata request failed.", {
        status: response.status,
      });
    }
    const payload = await readJson(
      response,
      "METADATA_API_ERROR",
      "Bilibili metadata response was not valid JSON.",
      limits,
    );
    if (payload?.code !== 0 || !payload.data) {
      throw providerError("METADATA_API_ERROR", "Bilibili metadata API returned an error.", {
        apiCode: payload?.code,
      });
    }
    return payload.data;
  }

  async function fetchSubtitleIndex(fetchImpl, identity, limits) {
    let lastStatus = null;
    for (const useFallback of [false, true]) {
      let response;
      try {
        response = await fetchJson(
          fetchImpl,
          buildSubtitleIndexUrl(identity, identity.cid, useFallback),
          limits,
        );
      } catch (error) {
        if (error instanceof BilibiliTranscriptError) throw error;
        continue;
      }
      lastStatus = response.status;
      assertNotRiskControlled(response);
      if (!response.ok) continue;
      let payload;
      try {
        payload = await readJson(
          response,
          "SUBTITLE_INDEX_ERROR",
          "Bilibili subtitle index response was not valid JSON.",
          limits,
        );
      } catch (error) {
        if (error?.code === "RISK_CONTROLLED") throw error;
        continue;
      }
      if (payload?.code === 0 && payload.data) return payload.data;
    }
    throw providerError(
      "SUBTITLE_INDEX_ERROR",
      "Bilibili subtitle index request failed.",
      { status: lastStatus },
    );
  }

  function subtitleTracksFromIndex(index) {
    return Array.isArray(index?.subtitle?.subtitles)
      ? index.subtitle.subtitles
      : [];
  }

  async function fetchBilibiliMetadata(ref, options = {}) {
    const fetchImpl = options.fetchImpl || globalThis.fetch;
    if (typeof fetchImpl !== "function") {
      throw providerError("METADATA_HTTP_ERROR", "No fetch implementation is available.");
    }
    const limits = resolveRequestLimits(options);
    const parsed = requireBvid(ref);
    const metadata = await fetchMetadata(fetchImpl, parsed, limits);
    if (metadata.bvid !== parsed.bvid) {
      throw providerError(
        "METADATA_API_ERROR",
        "Bilibili metadata identity did not match the requested video.",
      );
    }
    const pages = Array.isArray(metadata.pages) ? metadata.pages : [];
    const page = pages.find((candidate) => Number(candidate?.page) === parsed.page);
    const cid = Number(page?.cid);
    if (!page || !Number.isSafeInteger(cid) || cid <= 0) {
      throw providerError(
        "PART_NOT_FOUND",
        "The selected Bilibili part was not present in metadata.",
      );
    }
    const identity = platform.resolveBilibiliVideoIdentity(parsed, {
      bvid: metadata.bvid,
      aid: metadata.aid,
      page: Number(page.page),
      cid,
    });
    if (!identity) {
      throw providerError("METADATA_API_ERROR", "Bilibili metadata identity was invalid.");
    }
    return {
      success: true,
      identity,
      metadata: {
        title: String(metadata.title || ""),
        description: String(metadata.desc || ""),
        channelName: String(metadata.owner?.name || ""),
        duration: Number(page.duration) || 0,
        part: String(page.part || ""),
        pages: pages.map((candidate) => ({
          page: Number(candidate?.page) || 0,
          cid: Number(candidate?.cid) || 0,
          part: String(candidate?.part || ""),
          duration: Number(candidate?.duration) || 0,
        })),
      },
    };
  }

  async function fetchSelectedSubtitle(
    fetchImpl,
    identity,
    preferredLanguages,
    initialIndex,
    limits,
  ) {
    let index = initialIndex;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const tracks = subtitleTracksFromIndex(index);
      if (!tracks.length) {
        if (index?.need_login_subtitle) {
          throw providerError(
            "LOGIN_REQUIRED_FOR_SUBTITLE",
            "Log in to Bilibili to access this video's subtitles.",
          );
        }
        throw providerError(
          "NO_NATIVE_SUBTITLE",
          "This Bilibili part has no native subtitle track.",
        );
      }
      const track = selectSubtitleTrack(tracks, preferredLanguages);
      const subtitleUrl = normalizeSubtitleUrl(track?.subtitle_url);
      if (!track || !subtitleUrl) {
        throw providerError(
          "SUBTITLE_INDEX_ERROR",
          "Bilibili returned no allowed subtitle resource URL.",
        );
      }

      let response;
      try {
        response = await fetchJson(fetchImpl, subtitleUrl, limits);
      } catch (_error) {
        throw providerError(
          "SUBTITLE_INDEX_ERROR",
          "Bilibili subtitle resource request failed.",
        );
      }
      assertNotRiskControlled(response);
      if (response.status === 401 || response.status === 403) {
        if (attempt === 0) {
          index = await fetchSubtitleIndex(fetchImpl, identity, limits);
          continue;
        }
        throw providerError(
          "SUBTITLE_URL_EXPIRED",
          "Bilibili subtitle resource URL expired.",
          { status: response.status },
        );
      }
      if (!response.ok) {
        throw providerError(
          "SUBTITLE_INDEX_ERROR",
          "Bilibili subtitle resource request failed.",
          { status: response.status },
        );
      }
      const payload = await readJson(
        response,
        "EMPTY_TRANSCRIPT",
        "Bilibili subtitle resource was not valid JSON.",
        limits,
      );
      const language = trackLanguage(track);
      const transcript = normalizeSubtitleBody(
        payload,
        language,
        limits.maxSubtitleEntries,
      );
      if (!transcript.length) {
        throw providerError("EMPTY_TRANSCRIPT", "Bilibili returned an empty transcript.");
      }
      return { transcript, language, tracks: summarizeTracks(tracks) };
    }
    throw providerError("SUBTITLE_URL_EXPIRED", "Bilibili subtitle resource URL expired.");
  }

  async function fetchBilibiliTranscript(ref, options = {}) {
    const fetchImpl = options.fetchImpl || globalThis.fetch;
    if (typeof fetchImpl !== "function") {
      throw providerError("METADATA_HTTP_ERROR", "No fetch implementation is available.");
    }
    const limits = resolveRequestLimits(options);
    const metadataResult = await fetchBilibiliMetadata(ref, {
      ...options,
      fetchImpl,
    });
    const { identity, metadata } = metadataResult;
    const index = await fetchSubtitleIndex(fetchImpl, identity, limits);
    const selected = await fetchSelectedSubtitle(
      fetchImpl,
      identity,
      options.preferredLanguages,
      index,
      limits,
    );
    const transcriptText = selected.transcript.map((entry) => entry.text).join(" ");
    const transcriptTextTimestamped = selected.transcript
      .map((entry) => `[${formatTimestamp(entry.start)}] ${entry.text}`)
      .join("\n");
    return {
      success: true,
      identity,
      metadata,
      transcript: selected.transcript,
      transcriptText,
      transcriptTextTimestamped,
      language: selected.language,
      tracks: selected.tracks,
    };
  }

  return Object.freeze({
    BilibiliTranscriptError,
    buildMetadataUrl,
    buildSubtitleIndexUrl,
    normalizeSubtitleBody,
    selectSubtitleTrack,
    normalizeSubtitleUrl,
    resolveRequestLimits,
    fetchBilibiliMetadata,
    fetchBilibiliTranscript,
  });
})();

if (typeof module !== "undefined" && module.exports) {
  module.exports = YTD_BILIBILI_SUBTITLES;
}
