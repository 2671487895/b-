/**
 * Pure Bilibili URL and identity adapter.
 *
 * This module deliberately performs no network or DOM access. A later page
 * adapter/provider can resolve a stable cid and pass it to
 * resolveBilibiliVideoIdentity().
 */
var YTD_BILIBILI_PLATFORM = (() => {
  const ALLOWED_HOSTS = new Set([
    "www.bilibili.com",
    "m.bilibili.com",
  ]);
  const BV_ID = /^BV[A-Za-z0-9]{10}$/;
  const AV_ID = /^av([1-9]\d*)$/i;

  function positiveInteger(value) {
    if (value === null || value === undefined || value === "") return null;
    const number = Number(value);
    return Number.isSafeInteger(number) && number > 0 ? number : null;
  }

  function normalizeVideoId(value) {
    const raw = String(value || "").trim();
    if (BV_ID.test(raw)) return `BV${raw.slice(2)}`;
    const avMatch = raw.match(AV_ID);
    return avMatch ? `av${Number(avMatch[1])}` : null;
  }

  function parseBilibiliUrl(value) {
    try {
      const url = new URL(String(value || ""));
      if (url.protocol !== "https:") return null;
      if (!ALLOWED_HOSTS.has(url.hostname.toLowerCase())) return null;
      const pathMatch = url.pathname.match(/^\/video\/([^/?#]+)\/?$/i);
      if (!pathMatch) return null;
      const videoId = normalizeVideoId(decodeURIComponent(pathMatch[1]));
      if (!videoId) return null;

      const page = positiveInteger(url.searchParams.get("p")) || 1;
      // cid is platform metadata, not URL identity. Query parameters are user
      // controlled and must never be trusted as a resolved part identifier.
      return resolveBilibiliVideoIdentity({ videoId, page });
    } catch (_error) {
      return null;
    }
  }

  function resolveBilibiliVideoIdentity(input, resolved = {}) {
    const parsed =
      typeof input === "string" ? parseBilibiliUrl(input) : input || {};
    if (!parsed) return null;

    const videoId =
      normalizeVideoId(parsed.videoId) ||
      normalizeVideoId(parsed.bvid) ||
      normalizeVideoId(parsed.aid && `av${parsed.aid}`);
    if (!videoId) return null;

    // Resolved metadata may confirm the parsed URL identity, but it must not
    // silently replace it. A mismatch means the response belongs to another
    // video (or is malformed), so reject the resolution entirely.
    const resolvedVideoId = normalizeVideoId(resolved.videoId);
    if (resolvedVideoId && resolvedVideoId !== videoId) return null;
    if (videoId.startsWith("BV")) {
      const resolvedBvid = normalizeVideoId(resolved.bvid);
      if (resolvedBvid && resolvedBvid !== videoId) return null;
    } else {
      const resolvedAid = normalizeVideoId(resolved.aid && `av${resolved.aid}`);
      if (resolvedAid && resolvedAid !== videoId) return null;
    }

    const page = positiveInteger(resolved.page) || positiveInteger(parsed.page) || 1;
    // cid is trusted platform metadata. Never inherit it from the parsed/input
    // identity, whose fields may ultimately originate in a user-controlled URL.
    const cid = positiveInteger(resolved.cid);
    const isBvid = videoId.startsWith("BV");

    return Object.freeze({
      platform: "bilibili",
      videoId,
      bvid: isBvid ? videoId : null,
      aid: isBvid ? null : videoId.slice(2),
      page,
      cid,
      partId: cid ? `cid:${cid}` : `p:${page}`,
    });
  }

  function requireIdentity(value) {
    const identity = resolveBilibiliVideoIdentity(value);
    if (!identity) throw new Error("Invalid Bilibili video identity.");
    return identity;
  }

  function videoKey(value) {
    const identity = requireIdentity(value);
    return `bilibili:${identity.videoId}`;
  }

  function cacheKey(value, resolved = {}) {
    const identity = resolveBilibiliVideoIdentity(value, resolved);
    if (!identity) throw new Error("Invalid Bilibili video identity.");
    return `${videoKey(identity)}:${identity.partId}`;
  }

  function canonicalUrl(value) {
    const identity = requireIdentity(value);
    const url = new URL(`https://www.bilibili.com/video/${identity.videoId}`);
    if (identity.page > 1) url.searchParams.set("p", String(identity.page));
    return url.toString();
  }

  function buildTimestampUrl(value, seconds) {
    const identity = requireIdentity(value);
    const numericSeconds = Number(seconds);
    const safeSeconds = Number.isFinite(numericSeconds)
      ? Math.max(0, Math.floor(numericSeconds))
      : 0;
    const url = new URL(canonicalUrl(identity));
    url.searchParams.set("t", String(safeSeconds));
    return url.toString();
  }

  const adapter = Object.freeze({
    id: "bilibili",
    displayName: "Bilibili",
    tabQueryPatterns: Object.freeze([
      "https://www.bilibili.com/video/*",
      "https://m.bilibili.com/video/*",
    ]),
    matchesUrl: (url) => parseBilibiliUrl(url) !== null,
    parseVideoRef: parseBilibiliUrl,
    parseBilibiliUrl,
    resolveVideoIdentity: resolveBilibiliVideoIdentity,
    resolveBilibiliVideoIdentity,
    canonicalUrl,
    buildTimestampUrl,
    videoKey,
    cacheKey,
  });

  if (globalThis.YTD_PLATFORMS?.register) {
    globalThis.YTD_PLATFORMS.register(adapter);
  }

  return adapter;
})();

if (typeof module !== "undefined" && module.exports) {
  module.exports = YTD_BILIBILI_PLATFORM;
}
