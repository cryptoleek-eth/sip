// Run with Node 24. Only local fixtures are evaluated.
import assert from "node:assert/strict";
import { runInNewContext } from "node:vm";
import { test } from "node:test";
import { youtubeProbe, youtubeChannelRows, channelChoices } from "../src/utils/youtubeWeb.ts";

function page(signed, rows = []) {
  return {
    location: { origin: "https://www.youtube.com", pathname: "/feed/channels" },
    document: { querySelector: () => null, querySelectorAll: () => rows },
    window: { ytcfg: { get: key => key === "LOGGED_IN" ? signed : undefined } },
  };
}

test("distinguishes authenticated, signed-out and loading states", () => {
  for (const [flag, expected] of [[true,"in"],[false,"out"],[undefined,"loading"]]) {
    assert.equal(runInNewContext(youtubeProbe, page(flag)).state, expected);
  }
});

test("visible avatar works if the page config is unavailable", () => {
  const p = page(undefined);
  p.document.querySelector = selector => selector.includes("#avatar-btn") ? {} : null;
  assert.equal(runInNewContext(youtubeProbe, p).state, "in");
  p.window.ytcfg.get = () => false;
  assert.equal(runInNewContext(youtubeProbe, p).state, "out");
});

test("no login or channel extraction on a different origin", () => {
  const p = page(true, [{}]);
  p.location.origin += ".example.org";
  assert.equal(runInNewContext(youtubeProbe, p).state, "outside");
  assert.equal(runInNewContext(youtubeChannelRows, p).length, 0);
});

test("subscription rows become unique YouTube feeds and handles", () => {
  const id = "UCXuqSBlHAE6Xw-yeJA0Tunw";
  const row = (href, video = false) => ({ querySelector: selector =>
    selector.includes("/watch") && !video ? null : { getAttribute: () => href, textContent: "Sample" } });
  const p = page(true, [row("/channel/" + id),row("/channel/" + id),row("/@example"),row("/@video-author", true),row("https://example.org")]);
  const options = channelChoices(runInNewContext(youtubeChannelRows, p));
  assert.equal(options.length, 2);
  assert.equal(options[0].feedUrl, "https://www.youtube.com/feeds/videos.xml?channel_id=" + id);
  assert.equal(options[1].feedUrl, "https://www.youtube.com/@example");
  p.location.pathname = "/";
  assert.equal(runInNewContext(youtubeChannelRows, p).length, 0);
});
