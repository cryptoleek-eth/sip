// Run only in Sip's visible WebView. Never return cookies or account identifiers.
export const youtubeProbe = `(() => {
  if (location.origin !== "https://www.youtube.com") return { state: "outside" };
  const signed = window.ytcfg?.get?.("LOGGED_IN");
  const avatar = document.querySelector("ytd-masthead #avatar-btn, #masthead #avatar-btn");
  const login = document.querySelector('ytd-masthead a[href*="ServiceLogin"], #masthead a[href*="accounts.google.com"]');
  return { state: signed === true || (signed !== false && avatar && !login) ? "in" :
    signed === false || login ? "out" : "loading", path: location.pathname };
})()`;

export const youtubeChannelRows = `(() => {
  if (location.origin !== "https://www.youtube.com" || location.pathname !== "/feed/channels") return [];
  const rows = [];
  for (const row of document.querySelectorAll("ytd-browse:not([hidden]) ytd-channel-renderer, ytd-browse:not([hidden]) yt-lockup-view-model, ytd-browse:not([hidden]) .yt-lockup-view-model")) {
    const a = row.querySelector('a[href^="/channel/"], a[href^="/@"]');
    const href = a?.getAttribute("href") || "";
    const id = row.data?.channelId || row.data?.navigationEndpoint?.browseEndpoint?.browseId ||
      (href.startsWith("/channel/") ? href.split("/")[2] : "");
    if (!id && row.querySelector('a[href^="/watch"], a[href^="/shorts/"]')) continue;
    const title = row.querySelector("#channel-title, #channel-name, .yt-lockup-metadata-view-model__title")?.textContent?.trim() || a?.textContent?.trim();
    if (id || href) rows.push({ id, href, title });
  }
  return rows;
})()`;

export function channelChoices(rows: unknown) {
  if (!Array.isArray(rows)) return [];
  const seen = new Set<string>();
  return rows.flatMap(row => {
    if (!row || typeof row !== "object") return [];
    const id = typeof row.id === "string" && /^UC[\w-]{22}$/.test(row.id) ? row.id : "";
    const handle = typeof row.href === "string" ? row.href.match(/^\/@([\w.%-]{1,200})\/?$/)?.[1] : "";
    const key = id || (handle && "@" + handle);
    if (!key || seen.has(key)) return [];
    seen.add(key);
    const title = typeof row.title === "string" && row.title.trim() ? row.title.trim().slice(0, 200) : key;
    const feedUrl = id ? "https://www.youtube.com/feeds/videos.xml?channel_id=" + id
      : "https://www.youtube.com/" + key;
    return [{ id: key, title, author: title, feedUrl, source: "youtube" as const, subscribed: false }];
  });
}
