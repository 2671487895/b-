/**
 * Registry for serializable, platform-level video URL adapters.
 *
 * Page DOM and playback methods intentionally do not belong here: background,
 * side-panel, and content-script contexts each load their own copy of this
 * registry, and functions cannot be sent through Chrome runtime messages.
 */
var YTD_PLATFORMS = (() => {
  const REQUIRED_METHODS = Object.freeze([
    "matchesUrl",
    "parseVideoRef",
    "canonicalUrl",
    "buildTimestampUrl",
    "videoKey",
    "cacheKey",
  ]);

  function validateAdapter(adapter) {
    if (!adapter || typeof adapter !== "object") {
      throw new TypeError("Platform adapter must be an object.");
    }
    if (!/^[a-z][a-z0-9-]{0,31}$/.test(adapter.id || "")) {
      throw new TypeError("Platform adapter id is invalid.");
    }
    for (const method of REQUIRED_METHODS) {
      if (typeof adapter[method] !== "function") {
        throw new TypeError(`Platform adapter ${adapter.id} is missing ${method}().`);
      }
    }
    const invalidTabPattern = (pattern) => {
      if (
        typeof pattern !== "string" ||
        pattern !== pattern.trim() ||
        pattern === "<all_urls>"
      ) {
        return true;
      }
      const match = pattern.match(/^https:\/\/([^/\s]+)\/\S*$/);
      // A bare wildcard host is effectively all HTTPS pages. Restricted
      // wildcard hosts such as *.example.com remain valid match patterns.
      return !match || match[1] === "*";
    };
    if (
      !Array.isArray(adapter.tabQueryPatterns) ||
      !adapter.tabQueryPatterns.length ||
      adapter.tabQueryPatterns.some(invalidTabPattern)
    ) {
      throw new TypeError(
        `Platform adapter ${adapter.id} must define tabQueryPatterns.`,
      );
    }
    return adapter;
  }

  function createRegistry() {
    const adapters = new Map();

    function register(adapter) {
      validateAdapter(adapter);
      if (adapters.has(adapter.id)) {
        throw new Error(`Platform adapter already registered: ${adapter.id}`);
      }
      adapters.set(adapter.id, adapter);
      return adapter;
    }

    function get(id) {
      return adapters.get(id) || null;
    }

    function detect(url) {
      for (const adapter of adapters.values()) {
        try {
          if (adapter.matchesUrl(url)) return adapter;
        } catch (_error) {
          // One malformed URL or adapter must not prevent other adapters from
          // being considered.
        }
      }
      return null;
    }

    return Object.freeze({ register, get, detect });
  }

  const defaultRegistry = createRegistry();
  return Object.freeze({
    REQUIRED_METHODS,
    validateAdapter,
    createRegistry,
    register: defaultRegistry.register,
    get: defaultRegistry.get,
    detect: defaultRegistry.detect,
  });
})();

if (typeof module !== "undefined" && module.exports) {
  module.exports = YTD_PLATFORMS;
}
