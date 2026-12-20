/**
 * [INPUT]: depends on state::SipState, rss_api::sha256_short, rss_db::RssArticle, social::{format_jike_followers, get_secret, normalize_social_media_url, plain_social_text_to_html, proxy_if_needed, SocialFetchOutcome, SocialPostMeta, SocialSearchPerson, SocialVideoMeta, KEY_XHS_COOKIE}, wk_cookies::fetch_page_via_wkwebview, chrono, once_cell, regex, reqwest, serde_json, tokio, urlencoding
 * [OUTPUT]: exports is_xiaohongshu_note_url, extract_and_remember_xhs_profile_xsec, build_profile_url_with_xsec, is_xhs_circuit_open, trip_xhs_circuit, reset_xhs_circuit, search_xiaohongshu_live, fetch_xiaohongshu_user, hydrate_xiaohongshu_article, test_xiaohongshu_connection, clip_xiaohongshu_note, and pure parsers
 * [POS]: Native Xiaohongshu WKWebView engine in ext/sip-native with serial rate-limiting gate, 15-min captcha circuit breaker, xsec_token cache, creator search, profile note stream stubbing, and on-demand note hydration
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
use crate::rss_api::sha256_short;
use crate::rss_db::RssArticle;
use crate::social::{
    format_jike_followers, get_secret,
    normalize_social_media_url, plain_social_text_to_html, proxy_if_needed, SocialFetchOutcome,
    SocialPostMeta, SocialSearchPerson, SocialVideoMeta, KEY_XHS_COOKIE,
};
use crate::state::SipState;
use anyhow::{anyhow, Result};
use once_cell::sync::Lazy;
#[cfg(test)]
use regex::Regex;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::time::{Duration, Instant};

const XHS_WK_MIN_GAP_MS: u64 = 2_500;
const XHS_CIRCUIT_COOLDOWN_SECS: u64 = 900;
const XHS_XSEC_TTL_SECS: u64 = 6 * 3600;

#[derive(Default)]
struct XhsRuntimeState {
    circuit_open_until: Option<Instant>,
    circuit_reason: Option<String>,
    profile_xsec_cache: HashMap<String, (String, String, Instant)>,
}

static XHS_RUNTIME_STATE: Lazy<std::sync::Mutex<XhsRuntimeState>> =
    Lazy::new(|| std::sync::Mutex::new(XhsRuntimeState::default()));
static XHS_WK_GATE: Lazy<tokio::sync::Mutex<Option<Instant>>> =
    Lazy::new(|| tokio::sync::Mutex::new(None));

pub(crate) fn is_xiaohongshu_note_url(url: &str) -> bool {
    let low = url.to_ascii_lowercase();
    low.contains("xiaohongshu.com/explore/")
        || low.contains("xiaohongshu.com/discovery/item/")
        || low.contains("xhslink.com/")
}

pub(crate) fn remember_profile_xsec(user_id: &str, xsec_token: &str, xsec_source: &str) {
    let (uid, tok) = (user_id.trim(), xsec_token.trim());
    if uid.is_empty() || tok.is_empty() { return; }
    let src = if xsec_source.trim().is_empty() { "pc_search" } else { xsec_source.trim() };
    if let Ok(mut guard) = XHS_RUNTIME_STATE.lock() {
        guard.profile_xsec_cache.insert(uid.to_string(), (tok.to_string(), src.to_string(), Instant::now()));
    }
}

pub(crate) fn extract_and_remember_xhs_profile_xsec(raw_url: &str) {
    let Ok(url) = reqwest::Url::parse(raw_url.trim()) else { return };
    let host = url.host_str().unwrap_or("").to_ascii_lowercase();
    if host != "www.xiaohongshu.com" && host != "xiaohongshu.com" { return; }
    let segs: Vec<&str> = url.path_segments().map(|it| it.filter(|s| !s.is_empty()).collect()).unwrap_or_default();
    if segs.len() < 3 || segs[0] != "user" || segs[1] != "profile" { return; }
    let (mut token, mut source) = (String::new(), String::new());
    for (k, v) in url.query_pairs() {
        if k == "xsec_token" && !v.trim().is_empty() { token = v.trim().to_string(); }
        else if k == "xsec_source" && !v.trim().is_empty() { source = v.trim().to_string(); }
    }
    remember_profile_xsec(segs[2], &token, &source);
}

pub(crate) fn build_profile_url_with_xsec(user_id: &str) -> String {
    let uid = user_id.trim();
    let base = format!("https://www.xiaohongshu.com/user/profile/{uid}");
    let cached = XHS_RUNTIME_STATE.lock().ok().and_then(|mut guard| {
        let (tok, src, at) = guard.profile_xsec_cache.get(uid)?.clone();
        if at.elapsed() > Duration::from_secs(XHS_XSEC_TTL_SECS) {
            guard.profile_xsec_cache.remove(uid);
            None
        } else { Some((tok, src)) }
    });
    match cached {
        Some((tok, src)) => format!("{base}?xsec_token={}&xsec_source={}", urlencoding::encode(&tok), urlencoding::encode(&src)),
        None => base,
    }
}

pub(crate) fn is_xhs_circuit_open() -> Option<String> {
    let mut guard = XHS_RUNTIME_STATE.lock().ok()?;
    let until = guard.circuit_open_until?;
    if Instant::now() < until {
        return Some(guard.circuit_reason.clone().unwrap_or_else(|| "小红书触发安全验证，已暂停自动请求以保护账号".into()));
    }
    guard.circuit_open_until = None;
    guard.circuit_reason = None;
    None
}

pub(crate) fn trip_xhs_circuit(reason: impl Into<String>) {
    if let Ok(mut guard) = XHS_RUNTIME_STATE.lock() {
        guard.circuit_open_until = Some(Instant::now() + Duration::from_secs(XHS_CIRCUIT_COOLDOWN_SECS));
        guard.circuit_reason = Some(reason.into());
    }
}

pub(crate) fn reset_xhs_circuit() {
    if let Ok(mut guard) = XHS_RUNTIME_STATE.lock() {
        guard.circuit_open_until = None;
        guard.circuit_reason = None;
    }
}

async fn run_xhs_wk(url: &str, js: &str, timeout_ms: i32) -> Option<Value> {
    let mut last_at = XHS_WK_GATE.lock().await;
    if let Some(prev) = *last_at {
        let gap = Duration::from_millis(XHS_WK_MIN_GAP_MS);
        let elapsed = prev.elapsed();
        if elapsed < gap { tokio::time::sleep(gap - elapsed).await; }
    }
    let (target, script) = (url.to_string(), js.to_string());
    let res = tokio::task::spawn_blocking(move || crate::wk_cookies::fetch_page_via_wkwebview(&target, &script, timeout_ms))
        .await.ok().flatten();
    *last_at = Some(Instant::now());
    res
}

fn check_wk_captcha(val: &Value, reason: &str) -> Result<()> {
    if val.get("captcha").and_then(Value::as_bool).unwrap_or(false) {
        trip_xhs_circuit(reason);
        return Err(anyhow!("{reason}"));
    }
    Ok(())
}

fn val_str(v: Option<&Value>) -> String {
    v.and_then(|x| {
        x.as_str().map(str::trim).map(String::from)
            .or_else(|| x.as_i64().map(|n| n.to_string()))
            .or_else(|| x.as_u64().map(|n| n.to_string()))
    }).unwrap_or_default()
}

fn xhs_str_count(v: Option<&Value>) -> i64 {
    let Some(val) = v else { return 0 };
    if let Some(n) = val.as_i64() { return n; }
    if let Some(s) = val.as_str() {
        let clean = s.trim();
        if let Some(w) = clean.strip_suffix('万') {
            if let Ok(f) = w.parse::<f64>() { return (f * 10_000.0) as i64; }
        }
        return clean.parse::<i64>().unwrap_or(0);
    }
    0
}

fn xhs_upgrade_url(raw: &str) -> String {
    let s = raw.trim().replace("\\u002F", "/").replace("\\u0026", "&");
    if s.starts_with("//") { format!("https:{s}") }
    else if let Some(rest) = s.strip_prefix("http://") { format!("https://{rest}") }
    else { s }
}

fn normalize_and_proxy(raw: &str, state: Option<&SipState>) -> Option<String> {
    let norm = normalize_social_media_url(&xhs_upgrade_url(raw));
    if norm.is_empty() { return None; }
    Some(match state { Some(st) => proxy_if_needed(st, &norm), None => norm })
}

fn format_xhs_handle(red_id: &str, user_id: &str) -> String {
    if !red_id.trim().is_empty() { format!("小红书号：{}", red_id.trim()) }
    else if !user_id.trim().is_empty() { format!("xhs:{}", user_id.trim().chars().take(10).collect::<String>()) }
    else { "xiaohongshu.com".to_string() }
}

fn compose_title_and_body(title: &str, desc: &str, fallback: &str) -> (String, String) {
    let resolved = if !title.is_empty() { title.to_string() }
        else { desc.lines().next().unwrap_or(fallback).chars().take(60).collect() };
    let body = if !title.is_empty() && !desc.is_empty() && !desc.starts_with(title) { format!("{title}\n\n{desc}") }
        else if !desc.is_empty() { desc.to_string() }
        else { resolved.clone() };
    (resolved, body)
}

pub(crate) fn build_xhs_note_url(note_id: &str, xsec_token: &str, xsec_source: &str) -> String {
    let base = format!("https://www.xiaohongshu.com/explore/{}", note_id.trim());
    let tok = xsec_token.trim();
    if tok.is_empty() { return base; }
    let src = if xsec_source.trim().is_empty() { "pc_user" } else { xsec_source.trim() };
    format!("{base}?xsec_token={}&xsec_source={}", urlencoding::encode(tok), urlencoding::encode(src))
}

#[allow(clippy::too_many_arguments)]
fn make_xhs_article(
    id: String, source_id: String, source_name: String, title: String, summary: String,
    link: String, image: Option<String>, video_url: Option<String>, ts_ms: i64,
    content_html: Option<String>, reading_minutes: i32, meta: &SocialPostMeta,
) -> RssArticle {
    RssArticle {
        id, source_id, source_name, origin: "social".to_string(), title, title_zh: None, summary,
        link, image, audio_url: None, video_url,
        published: chrono::DateTime::from_timestamp_millis(ts_ms).map(|dt| dt.to_rfc3339()),
        published_ts: ts_ms, content_html, rewrite_title: None, rewrite_body: None, translation_md: None,
        is_read: false, is_bookmarked: false, has_rewrite: false, has_translation: false, local_path: None,
        labels: vec!["小红书".to_string()], doc_note: None, triage_status: String::new(),
        reading_minutes, highlight_count: 0, social_meta_json: serde_json::to_string(meta).ok(),
    }
}

#[derive(Debug, Default)]
pub(crate) struct XhsNoteParsed {
    pub title: String, pub desc: String, pub author_name: String, pub author_id: String,
    pub avatar: Option<String>, pub images: Vec<String>, pub video: Option<SocialVideoMeta>,
    pub likes: i64, pub comments: i64,
}

#[cfg(test)]
pub(crate) fn parse_xiaohongshu_note_html(html: &str) -> Option<XhsNoteParsed> {
    static INIT_STATE_RE: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?is)window\.__INITIAL_STATE__\s*=\s*(\{[\s\S]*?\})\s*</script>").unwrap());
    let raw_state = INIT_STATE_RE.captures(html)?.get(1)?.as_str();
    let root: Value = serde_json::from_str(&raw_state.replace(":undefined", ":null").replace(",undefined", ",null").replace("[undefined", "[null")).ok()?;
    let mut note_val = None;
    if let Some(map) = root.pointer("/note/noteDetailMap").and_then(Value::as_object) {
        for entry in map.values() {
            if let Some(n) = entry.get("note") {
                if n.get("noteId").is_some() || n.get("title").is_some() || n.get("desc").is_some() || n.get("imageList").is_some() {
                    note_val = Some(n); break;
                }
            }
        }
    }
    let note = note_val.or_else(|| root.pointer("/noteData/data/noteData"))?;
    let (title, desc) = (val_str(note.get("title")), val_str(note.get("desc")));
    let user = note.get("user");
    let author_name = user.map(|u| val_str(u.get("nickname").or_else(|| u.get("nickName")))).unwrap_or_default();
    let author_id = user.map(|u| val_str(u.get("userId").or_else(|| u.get("userid")))).unwrap_or_default();
    let avatar = user.and_then(|u| normalize_and_proxy(&val_str(u.get("avatar").or_else(|| u.get("images"))), None));
    let (mut images, mut seen) = (Vec::new(), HashSet::new());
    if let Some(arr) = note.get("imageList").and_then(Value::as_array) {
        for item in arr {
            let cand = val_str(item.get("urlDefault").or_else(|| item.get("url")).or_else(|| item.get("urlPre")));
            let cand = if !cand.is_empty() { cand } else {
                item.get("infoList").and_then(Value::as_array)
                    .and_then(|infos| infos.iter().map(|i| val_str(i.get("url"))).find(|s| !s.is_empty())).unwrap_or_default()
            };
            if let Some(norm) = normalize_and_proxy(&cand, None) { if seen.insert(norm.clone()) { images.push(norm); } }
        }
    }
    let video = note.pointer("/video/media/stream/h264/0/masterUrl")
        .or_else(|| note.pointer("/video/media/stream/h265/0/masterUrl"))
        .and_then(Value::as_str).map(xhs_upgrade_url).filter(|s| !s.is_empty())
        .map(|u| SocialVideoMeta {
            url: u, poster: images.first().cloned(),
            duration_ms: note.pointer("/video/media/video/duration").and_then(Value::as_i64).map(|sec| if sec > 10_000 { sec } else { sec * 1000 }),
            is_gif: false,
        });
    if title.is_empty() && desc.is_empty() && images.is_empty() && video.is_none() { return None; }
    Some(XhsNoteParsed {
        title, desc, author_name, author_id, avatar, images, video,
        likes: xhs_str_count(note.pointer("/interactInfo/likedCount")),
        comments: xhs_str_count(note.pointer("/interactInfo/commentCount")),
    })
}

const XHS_WK_AUTH_TEST_JS: &str = r##"(() => { try {
  const href = location.href || "", text = (document.body && document.body.innerText) || "";
  if (href.includes("/website-login/captcha") || href.includes("captcha") || document.querySelector('[class*="captcha"], .red-captcha') || text.includes("安全验证") || text.includes("拖动滑块"))
    return JSON.stringify({ ready: true, blocked: true, captcha: true, loggedIn: false });
  const unwrap = (v) => (v && typeof v === "object" ? (v._value ?? v.value ?? v._rawValue ?? v) : v);
  const st = window.__INITIAL_STATE__ || {}, u = st.user || {}, info = unwrap(u.userInfo) || {};
  const hasUid = typeof info.userId === "string" && info.userId.trim().length > 0 && !info.guest;
  const hasSidebar = Boolean(document.querySelector('.user.side-bar-component a[href*="/user/profile/"]'));
  const hasLoginModal = Boolean(document.querySelector('.login-container, .login-modal'));
  const loggedIn = unwrap(u.loggedIn) === true || hasUid || (hasSidebar && !hasLoginModal);
  const nickname = typeof info.nickname === "string" ? info.nickname.trim() : "";
  if (loggedIn || hasLoginModal || u.loggedIn !== undefined) return JSON.stringify({ ready: true, loggedIn, nickname });
  return JSON.stringify({ ready: false });
} catch { return JSON.stringify({ ready: false }); } })()"##;

const XHS_WK_EXTRACT_JS: &str = r##"(() => { try {
  const href = location.href || "", pageTitle = document.title || "", bodyText = (document.body && document.body.innerText) || "";
  if (href.includes("/website-login/captcha") || href.includes("captcha") || document.querySelector('[class*="captcha"], .red-captcha') || bodyText.includes("安全验证") || bodyText.includes("拖动滑块"))
    return JSON.stringify({ blocked: true, captcha: true, finalUrl: href, pageTitle });
  const unwrap = (v) => (v && typeof v === "object" ? (v._value ?? v.value ?? v._rawValue ?? v) : v);
  const st = window.__INITIAL_STATE__ || {}, u = st.user || {}, info = unwrap(u.userInfo) || {};
  const hasUid = typeof info.userId === "string" && info.userId.trim().length > 0 && !info.guest;
  const hasLoginModal = Boolean(document.querySelector('.login-container, .login-modal'));
  const loggedIn = unwrap(u.loggedIn) === true || hasUid || (Boolean(document.querySelector('.user.side-bar-component a[href*="/user/profile/"]')) && !hasLoginModal);
  const is404 = href.includes("/404") || href.includes("error_code=300031") || pageTitle.includes("页面不见了");
  let note = null;
  const ndMap = unwrap(st.note && st.note.noteDetailMap) || null;
  if (ndMap && typeof ndMap === "object") {
    for (const k of Object.keys(ndMap)) {
      const e = ndMap[k];
      if (e && e.note && (e.note.noteId || e.note.title || e.note.desc || (e.note.imageList && e.note.imageList.length))) { note = e.note; break; }
    }
  }
  if (!note && st.noteData && st.noteData.data && st.noteData.data.noteData) note = st.noteData.data.noteData;
  let title = note && typeof note.title === "string" ? note.title.trim() : "", desc = note && typeof note.desc === "string" ? note.desc.trim() : "";
  const nu = (note && note.user) || {};
  let authorName = (nu.nickname || nu.nickName || "").trim(), authorId = (nu.userId || nu.userid || "").trim(), avatar = (nu.avatar || nu.images || "").trim();
  const imgs = [], seen = new Set();
  const addImg = (u) => { if (!u || typeof u !== "string") return; const c = u.trim(); if (c && !c.startsWith("data:") && !/picasso-static|fe-platform|avatar|emoji|\.svg/i.test(c) && !seen.has(c)) { seen.add(c); imgs.push(c); } };
  if (note && Array.isArray(note.imageList)) for (const it of note.imageList) addImg(it.urlDefault || it.url || it.urlPre || (Array.isArray(it.infoList) && (it.infoList.find((x) => x && x.url) || {}).url) || "");
  let videoUrl = "";
  try { const s = note && note.video && note.video.media && note.video.media.stream; if (s) videoUrl = (s.h264 && s.h264[0] && s.h264[0].masterUrl) || (s.h265 && s.h265[0] && s.h265[0].masterUrl) || ""; } catch {}
  if (!title) { const el = document.querySelector("#detail-title, .note-content .title"); if (el) title = (el.textContent || "").trim(); }
  if (!desc) { const el = document.querySelector("#detail-desc, .note-content .desc"); if (el) desc = (el.textContent || "").trim(); }
  if (!authorName) { const el = document.querySelector(".author-wrapper .username, .author-container .username, .username"); if (el) authorName = (el.textContent || "").trim(); }
  if (!avatar) { const el = document.querySelector(".author-wrapper img.avatar-item, .author-container img"); if (el) avatar = (el.getAttribute("src") || "").trim(); }
  if (imgs.length === 0) document.querySelectorAll(".swiper-slide img, .note-slider-img img, .media-container img").forEach((el) => addImg(el.getAttribute("src") || el.getAttribute("data-src") || ""));
  if (!videoUrl) { const vel = document.querySelector("video source[src], video[src]"); if (vel) videoUrl = (vel.getAttribute("src") || "").trim(); }
  const ii = (note && note.interactInfo) || {};
  if (title || desc || imgs.length > 0 || videoUrl) return JSON.stringify({ ready: true, finalUrl: href, loggedIn, title, desc, authorName, authorId, avatar, images: imgs, videoUrl, likes: ii.likedCount || 0, comments: ii.commentCount || 0 });
  if (is404) return JSON.stringify({ blocked: true, is404: true, loggedIn, finalUrl: href, pageTitle });
  if (hasLoginModal && !loggedIn) return JSON.stringify({ blocked: true, needsLogin: true, loggedIn: false, finalUrl: href, pageTitle });
  return JSON.stringify({ ready: false, loggedIn, finalUrl: href, pageTitle });
} catch (e) { return JSON.stringify({ ready: false, err: String(e) }); } })()"##;

const XHS_WK_SEARCH_USERS_JS: &str = r##"(() => { try {
  const href = location.href || "", text = (document.body && document.body.innerText) || "";
  if (href.includes("/website-login/captcha") || href.includes("captcha") || document.querySelector('[class*="captcha"], .red-captcha') || text.includes("安全验证") || text.includes("拖动滑块"))
    return JSON.stringify({ blocked: true, captcha: true, loggedIn: false, users: [] });
  const unwrap = (v) => (v && typeof v === "object" ? (v._value ?? v.value ?? v._rawValue ?? v) : v);
  const st = window.__INITIAL_STATE__ || {}, u = st.user || {}, info = unwrap(u.userInfo) || {};
  const hasUid = typeof info.userId === "string" && info.userId.trim().length > 0 && !info.guest;
  const hasLoginModal = Boolean(document.querySelector('.login-container, .login-modal'));
  const loggedIn = unwrap(u.loggedIn) === true || hasUid || (Boolean(document.querySelector('.user.side-bar-component a[href*="/user/profile/"]')) && !hasLoginModal);
  if (hasLoginModal && !loggedIn) return JSON.stringify({ blocked: true, needsLogin: true, loggedIn: false, users: [] });
  const sState = unwrap(st.search) || {}, users = [], seen = new Set();
  for (const arr of [unwrap(sState.users), unwrap(sState.userSearch), unwrap(sState.userList), unwrap(sState.items)]) {
    if (!Array.isArray(arr)) continue;
    for (const raw of arr) {
      const it = (raw && (raw.user || raw.user_info || raw)) || {};
      const uid = String(it.userId || it.userid || it.id || "").trim(), nick = String(it.nickname || it.nickName || it.name || "").trim();
      if (!uid || !nick || seen.has(uid)) continue;
      seen.add(uid);
      users.push({ userId: uid, nickname: nick, redId: String(it.redId || it.red_id || it.xhsId || "").trim(), avatar: String(it.avatar || it.image || it.images || "").trim(), desc: String(it.desc || it.subTitle || it.profession || "").trim(), fans: String(it.fans || it.fansCount || it.subTitle || "").trim(), xsecToken: String(raw.xsecToken || raw.xsec_token || it.xsecToken || it.xsec_token || "").trim(), xsecSource: String(raw.xsecSource || raw.xsec_source || it.xsecSource || "pc_search").trim(), verified: Boolean(it.redOfficialVerifyType || it.officialVerified) });
    }
  }
  if (users.length === 0) {
    document.querySelectorAll('.user-item-box, .user-list-item, a[href*="/user/profile/"]').forEach((node) => {
      const a = node.tagName === "A" ? node : node.querySelector('a[href*="/user/profile/"]');
      if (!a) return;
      const ha = a.getAttribute("href") || "", m = ha.match(/\/user\/profile\/([a-zA-Z0-9]+)/);
      if (!m || seen.has(m[1])) return;
      const card = node.closest('.user-item-box, .user-list-item, .user-info, li, section') || node;
      const nick = ((card.querySelector('.user-name, .nickname, .name') || a).textContent || "").trim();
      if (!nick || nick.length > 60) return;
      let tok = "", src = "pc_search";
      try { const p = new URL(ha, location.origin); tok = p.searchParams.get("xsec_token") || ""; src = p.searchParams.get("xsec_source") || "pc_search"; } catch {}
      const img = card.querySelector("img"), desc = card.querySelector(".user-desc, .desc, .sub-title");
      seen.add(m[1]);
      users.push({ userId: m[1], nickname: nick, redId: "", avatar: img ? (img.getAttribute("src") || "") : "", desc: desc ? (desc.textContent || "").trim() : "", fans: "", xsecToken: tok, xsecSource: src, verified: false });
    });
  }
  if (users.length > 0 || document.querySelector('.empty-container, .no-result, .search-empty') || sState.users !== undefined || sState.userSearch !== undefined) return JSON.stringify({ ready: true, loggedIn, users: users.slice(0, 24) });
  return JSON.stringify({ ready: false, loggedIn });
} catch (e) { return JSON.stringify({ ready: false, err: String(e) }); } })()"##;

const XHS_WK_PROFILE_JS: &str = r##"(() => { try {
  const href = location.href || "", pageTitle = document.title || "", text = (document.body && document.body.innerText) || "";
  if (href.includes("/website-login/captcha") || href.includes("captcha") || document.querySelector('[class*="captcha"], .red-captcha') || text.includes("安全验证") || text.includes("拖动滑块"))
    return JSON.stringify({ blocked: true, captcha: true, finalUrl: href });
  const unwrap = (v) => (v && typeof v === "object" ? (v._value ?? v.value ?? v._rawValue ?? v) : v);
  const st = window.__INITIAL_STATE__ || {}, u = st.user || {}, info = unwrap(u.userInfo) || {};
  const hasUid = typeof info.userId === "string" && info.userId.trim().length > 0 && !info.guest;
  const hasLoginModal = Boolean(document.querySelector('.login-container, .login-modal'));
  const loggedIn = unwrap(u.loggedIn) === true || hasUid || (Boolean(document.querySelector('.user.side-bar-component a[href*="/user/profile/"]')) && !hasLoginModal);
  if (href.includes("/404") || pageTitle.includes("页面不见了") || text.includes("该用户不存在")) return JSON.stringify({ blocked: true, is404: true, loggedIn, finalUrl: href });
  if (hasLoginModal && !loggedIn) return JSON.stringify({ blocked: true, needsLogin: true, loggedIn: false, finalUrl: href });
  const pd = unwrap(u.userPageData) || {}, basic = unwrap(pd.basicInfo) || pd;
  let nickname = String(basic.nickname || basic.nickName || "").trim(), avatar = String(basic.images || basic.imageb || basic.avatar || "").trim();
  const desc = String(basic.desc || "").trim(), redId = String(basic.redId || "").trim();
  const notes = [], seen = new Set(), rawNotes = unwrap(u.notes), flat = [];
  if (Array.isArray(rawNotes)) for (const b of rawNotes) { if (Array.isArray(b)) flat.push(...b); else if (b && typeof b === "object") flat.push(b); }
  for (const raw of flat) {
    const c = (raw && (raw.noteCard || raw.note || raw)) || {}, nid = String(raw.id || c.noteId || c.id || "").trim();
    if (!nid || seen.has(nid)) continue;
    seen.add(nid);
    const cov = c.cover || {}, ii = c.interactInfo || {}, cu = c.user || {};
    const coverUrl = String(cov.urlDefault || cov.url || cov.urlPre || (Array.isArray(cov.infoList) && cov.infoList[0] && cov.infoList[0].url) || "").trim();
    if (!nickname && cu.nickname) nickname = String(cu.nickname).trim();
    if (!avatar && cu.avatar) avatar = String(cu.avatar).trim();
    notes.push({ noteId: nid, title: String(c.displayTitle || c.title || "").trim(), coverUrl, xsecToken: String(raw.xsecToken || raw.xsec_token || c.xsecToken || "").trim(), xsecSource: String(raw.xsecSource || raw.xsec_source || "pc_user").trim(), noteType: String(c.type || "normal").trim(), likes: ii.likedCount || 0, publishedTs: Number(c.time || raw.time || 0) || 0 });
  }
  if (notes.length === 0) {
    document.querySelectorAll('section.note-item, a[href*="/explore/"]').forEach((node) => {
      const a = node.tagName === "A" ? node : node.querySelector('a[href*="/explore/"], a.cover');
      if (!a) return;
      const ha = a.getAttribute("href") || "", m = ha.match(/\/explore\/([a-zA-Z0-9]+)/);
      if (!m || seen.has(m[1])) return;
      seen.add(m[1]);
      const card = node.closest("section.note-item") || node;
      let tok = "", src = "pc_user";
      try { const p = new URL(ha, location.origin); tok = p.searchParams.get("xsec_token") || ""; src = p.searchParams.get("xsec_source") || "pc_user"; } catch {}
      const te = card.querySelector(".title, .footer .title span"), ie = card.querySelector("img"), le = card.querySelector(".like-wrapper .count, .count");
      notes.push({ noteId: m[1], title: te ? (te.textContent || "").trim() : "", coverUrl: ie ? (ie.getAttribute("src") || ie.getAttribute("data-src") || "").trim() : "", xsecToken: tok, xsecSource: src, noteType: "normal", likes: le ? (le.textContent || "").trim() : 0, publishedTs: 0 });
    });
  }
  if (!nickname) { const el = document.querySelector(".user-name, .info .user-nickname"); if (el) nickname = (el.textContent || "").trim(); }
  if (notes.length > 0 || nickname || document.querySelector(".user-page, .user-info")) return JSON.stringify({ ready: true, finalUrl: href, loggedIn, nickname, avatar, desc, redId, notes: notes.slice(0, 24) });
  return JSON.stringify({ ready: false, loggedIn, finalUrl: href });
} catch (e) { return JSON.stringify({ ready: false, err: String(e) }); } })()"##;

pub(crate) fn parse_xiaohongshu_wk_payload(val: &Value) -> Option<XhsNoteParsed> {
    if !val.get("ready").and_then(Value::as_bool).unwrap_or(false) { return None; }
    let (title, desc) = (val_str(val.get("title")), val_str(val.get("desc")));
    let (author_name, author_id) = (val_str(val.get("authorName")), val_str(val.get("authorId")));
    let avatar = normalize_and_proxy(&val_str(val.get("avatar")), None);
    let (mut images, mut seen) = (Vec::new(), HashSet::new());
    if let Some(arr) = val.get("images").and_then(Value::as_array) {
        for item in arr {
            if let Some(norm) = item.as_str().and_then(|s| normalize_and_proxy(s, None)) {
                if seen.insert(norm.clone()) { images.push(norm); }
            }
        }
    }
    let video = val.get("videoUrl").and_then(Value::as_str).map(xhs_upgrade_url).filter(|s| !s.is_empty())
        .map(|u| SocialVideoMeta { url: u, poster: images.first().cloned(), duration_ms: None, is_gif: false });
    if title.is_empty() && desc.is_empty() && images.is_empty() && video.is_none() { return None; }
    Some(XhsNoteParsed {
        title, desc, author_name, author_id, avatar, images, video,
        likes: xhs_str_count(val.get("likes")), comments: xhs_str_count(val.get("comments")),
    })
}

#[derive(Debug, Default)]
pub(crate) struct XhsSearchParsed { pub users: Vec<SocialSearchPerson>, pub needs_login: bool, pub captcha: bool }

pub(crate) fn parse_xiaohongshu_search_payload(val: &Value, state: Option<&SipState>) -> XhsSearchParsed {
    let captcha = val.get("captcha").and_then(Value::as_bool).unwrap_or(false);
    let needs_login = val.get("needsLogin").and_then(Value::as_bool).unwrap_or(false);
    let (mut users, mut seen) = (Vec::new(), HashSet::new());
    if let Some(arr) = val.get("users").and_then(Value::as_array) {
        for item in arr {
            let (uid, nickname) = (val_str(item.get("userId")), val_str(item.get("nickname")));
            if uid.is_empty() || nickname.is_empty() || !seen.insert(uid.clone()) { continue; }
            remember_profile_xsec(&uid, &val_str(item.get("xsecToken")), &val_str(item.get("xsecSource")));
            let desc = val_str(item.get("desc"));
            let fans_raw = val_str(item.get("fans"));
            let followers = if fans_raw.is_empty() { None }
                else if let Ok(n) = fans_raw.parse::<i64>() { Some(format_jike_followers(n)) }
                else { Some(fans_raw) };
            let verified = item.get("verified").and_then(Value::as_bool).unwrap_or(false);
            users.push(SocialSearchPerson {
                id: format!("xhs:{uid}"), platform: "xiaohongshu".to_string(), name: nickname,
                handle: format_xhs_handle(&val_str(item.get("redId")), &uid),
                bio: if desc.is_empty() { "小红书创作者".to_string() } else { desc },
                avatar: normalize_and_proxy(&val_str(item.get("avatar")), state), followers,
                input_url: format!("https://www.xiaohongshu.com/user/profile/{uid}"),
                category: if verified { "认证创作者".to_string() } else { "小红书博主".to_string() },
                curated: false, subscribed: false,
            });
        }
    }
    XhsSearchParsed { users, needs_login, captcha }
}

pub(crate) async fn search_xiaohongshu_live(state: &SipState, query: &str, max_items: usize) -> (Vec<SocialSearchPerson>, bool, bool, bool) {
    if get_secret(state, KEY_XHS_COOKIE).is_none() { return (Vec::new(), false, false, false); }
    if is_xhs_circuit_open().is_some() { return (Vec::new(), true, false, true); }
    let clean_q = query.trim();
    if clean_q.is_empty() { return (Vec::new(), true, false, false); }
    let url = format!("https://www.xiaohongshu.com/search_result?keyword={}&source=web_search_result_notes&type=51", urlencoding::encode(clean_q));
    let Some(val) = run_xhs_wk(&url, XHS_WK_SEARCH_USERS_JS, 12_000).await else { return (Vec::new(), true, false, false); };
    let mut parsed = parse_xiaohongshu_search_payload(&val, Some(state));
    if parsed.captcha {
        trip_xhs_circuit("小红书搜索触发安全验证，已暂停 15 分钟以保护账号");
        return (Vec::new(), true, false, true);
    }
    if parsed.needs_login { return (Vec::new(), true, true, false); }
    parsed.users.truncate(max_items);
    (parsed.users, true, false, false)
}

#[derive(Debug)]
pub(crate) struct XhsProfileParsed { pub nickname: String, pub avatar: Option<String>, pub articles: Vec<RssArticle> }

pub(crate) fn parse_xiaohongshu_profile_payload(val: &Value, user_id: &str, feed_id: &str, state: Option<&SipState>) -> Option<XhsProfileParsed> {
    if !val.get("ready").and_then(Value::as_bool).unwrap_or(false) { return None; }
    let nickname = val_str(val.get("nickname"));
    let display_name = if nickname.is_empty() { format!("小红书用户 {user_id}") } else { nickname };
    let handle = format_xhs_handle(&val_str(val.get("redId")), user_id);
    let avatar = normalize_and_proxy(&val_str(val.get("avatar")), state);
    let (mut articles, now_ms) = (Vec::new(), chrono::Utc::now().timestamp_millis());
    if let Some(arr) = val.get("notes").and_then(Value::as_array) {
        for (idx, item) in arr.iter().enumerate() {
            let note_id = val_str(item.get("noteId"));
            if note_id.is_empty() { continue; }
            let raw_title = val_str(item.get("title"));
            let title = if !raw_title.is_empty() { raw_title }
                else if val_str(item.get("noteType")) == "video" { "小红书视频笔记".to_string() }
                else { "小红书图文笔记".to_string() };
            let link = build_xhs_note_url(&note_id, &val_str(item.get("xsecToken")), &val_str(item.get("xsecSource")));
            let cover = normalize_and_proxy(&val_str(item.get("coverUrl")), state);
            let raw_ts = item.get("publishedTs").and_then(Value::as_i64).unwrap_or(0);
            let ts_ms = if raw_ts > 1_000_000_000_000 { raw_ts } else if raw_ts > 1_000_000_000 { raw_ts * 1000 } else { now_ms - (idx as i64) * 1000 };
            let meta = SocialPostMeta {
                platform: "xiaohongshu".to_string(), author: display_name.clone(), handle: handle.clone(),
                avatar: avatar.clone(), images: cover.iter().cloned().collect(), likes: xhs_str_count(item.get("likes")), ..Default::default()
            };
            let article_id = if feed_id.starts_with("social:") { format!("{feed_id}:{note_id}") } else { format!("social:{feed_id}:{note_id}") };
            articles.push(make_xhs_article(article_id, feed_id.to_string(), display_name.clone(), title.clone(), title, link, cover, None, ts_ms, None, 1, &meta));
        }
    }
    Some(XhsProfileParsed { nickname: display_name, avatar, articles })
}

pub(crate) async fn fetch_xiaohongshu_user(state: &SipState, feed_id: &str, user_id: &str) -> Result<SocialFetchOutcome> {
    if get_secret(state, KEY_XHS_COOKIE).is_none() {
        return Err(anyhow!(
            "请先一键扫码登录小红书，登录后即可订阅博主主页并直读完整图文视频。"
        ));
    }
    if let Some(reason) = is_xhs_circuit_open() { return Err(anyhow!("{reason}")); }
    let val = run_xhs_wk(&build_profile_url_with_xsec(user_id), XHS_WK_PROFILE_JS, 14_000).await
        .ok_or_else(|| anyhow!("小红书主页原生浏览器会话读取超时，请稍后重试"))?;
    check_wk_captcha(&val, "小红书主页访问触发安全验证，已暂停 15 分钟以保护账号")?;
    if val.get("is404").and_then(Value::as_bool).unwrap_or(false) {
        return Err(anyhow!("未找到该小红书博主主页（可能链接缺少有效 xsec_token 或用户不存在）"));
    }
    if val.get("needsLogin").and_then(Value::as_bool).unwrap_or(false) || !val.get("loggedIn").and_then(Value::as_bool).unwrap_or(false) {
        return Err(anyhow!("小红书登录态已失效，请重新扫码登录小红书"));
    }
    let mut parsed = parse_xiaohongshu_profile_payload(&val, user_id, feed_id, Some(state))
        .ok_or_else(|| anyhow!("未能从小红书博主主页解析到笔记列表"))?;
    // Preserve already-hydrated full note bodies/media while rotating the fresh xsec_token link.
    for art in &mut parsed.articles {
        if let Ok(Some(existing)) = state.rss_read().get_article(&art.id) {
            if existing.content_html.is_some() {
                art.content_html = existing.content_html;
                if !existing.summary.trim().is_empty() { art.summary = existing.summary; }
                if existing.video_url.is_some() { art.video_url = existing.video_url; }
                if existing.social_meta_json.is_some() { art.social_meta_json = existing.social_meta_json; }
                if existing.image.is_some() { art.image = existing.image; }
                art.reading_minutes = existing.reading_minutes;
            }
        }
    }
    Ok(SocialFetchOutcome {
        title: parsed.nickname, avatar: parsed.avatar, site_url: Some(format!("https://www.xiaohongshu.com/user/profile/{user_id}")),
        articles: parsed.articles, fetch_mode: "xhs_wkwebview",
        notice: Some("小红书博主通过原生浏览器会话低频直连，点开单篇笔记时按需加载完整图文与视频。".to_string()),
    })
}

pub(crate) fn merge_hydrated_xhs_article(existing: &RssArticle, note: XhsNoteParsed, final_url: &str) -> RssArticle {
    let mut out = existing.clone();
    let author_name = if !note.author_name.is_empty() { note.author_name.clone() } else { existing.source_name.clone() };
    let (title, body_text) = compose_title_and_body(&note.title, &note.desc, &existing.title);
    let prev_meta = existing.social_meta_json.as_deref().and_then(|s| serde_json::from_str::<SocialPostMeta>(s).ok());
    let handle = if !note.author_id.is_empty() { format_xhs_handle("", &note.author_id) }
        else { prev_meta.as_ref().map(|m| m.handle.clone()).unwrap_or_else(|| "xiaohongshu.com".to_string()) };
    let avatar = note.avatar.or_else(|| prev_meta.as_ref().and_then(|m| m.avatar.clone()));
    let images = if !note.images.is_empty() { note.images.clone() } else { prev_meta.map(|m| m.images).unwrap_or_default() };
    let meta = SocialPostMeta {
        platform: "xiaohongshu".to_string(), author: author_name, handle, avatar, images: images.clone(),
        video: note.video.clone(), likes: note.likes, replies: note.comments, ..Default::default()
    };
    out.title = title;
    out.summary = body_text.chars().take(240).collect();
    if !final_url.trim().is_empty() { out.link = final_url.trim().to_string(); }
    if let Some(first_img) = images.first() { out.image = Some(first_img.clone()); }
    out.video_url = meta.video.as_ref().map(|v| v.url.clone());
    out.content_html = Some(plain_social_text_to_html(&body_text));
    out.reading_minutes = ((body_text.chars().count() / 350).max(1)) as i32;
    out.social_meta_json = serde_json::to_string(&meta).ok();
    out
}

pub(crate) async fn hydrate_xiaohongshu_article(state: &SipState, existing: &RssArticle) -> Result<RssArticle> {
    if get_secret(state, KEY_XHS_COOKIE).is_none() { return Err(anyhow!("尚未登录小红书，无法按需读取单篇笔记正文")); }
    if let Some(reason) = is_xhs_circuit_open() { return Err(anyhow!("{reason}")); }
    let val = run_xhs_wk(&existing.link, XHS_WK_EXTRACT_JS, 12_000).await.ok_or_else(|| anyhow!("小红书笔记原生浏览器会话读取超时"))?;
    check_wk_captcha(&val, "小红书读取笔记触发安全验证，已暂停 15 分钟以保护账号")?;
    let final_url = val.get("finalUrl").and_then(Value::as_str).filter(|s| !s.is_empty()).unwrap_or(&existing.link).to_string();
    let note = parse_xiaohongshu_wk_payload(&val).ok_or_else(|| {
        if val.get("needsLogin").and_then(Value::as_bool).unwrap_or(false) || !val.get("loggedIn").and_then(Value::as_bool).unwrap_or(false) {
            anyhow!("需要扫码登录小红书才能读取该笔记完整正文")
        } else if val.get("is404").and_then(Value::as_bool).unwrap_or(false) {
            anyhow!("该笔记暂不可浏览（xsec_token 可能已过期，请刷新博主主页后重试）")
        } else {
            anyhow!("未能解析该小红书笔记的完整内容")
        }
    })?;
    let hydrated = merge_hydrated_xhs_article(existing, note, &final_url);
    state.rss_db.lock().upsert_articles(&[hydrated.clone()])?;
    Ok(hydrated)
}

pub(crate) fn build_xhs_clip_response(note: XhsNoteParsed, final_url: &str) -> (RssArticle, Value) {
    let author_name = if !note.author_name.is_empty() { note.author_name.clone() } else { "小红书作者".to_string() };
    let (title, body_text) = compose_title_and_body(&note.title, &note.desc, "小红书笔记");
    let author_feed_url = (!note.author_id.is_empty()).then(|| format!("https://www.xiaohongshu.com/user/profile/{}", note.author_id));
    let meta = SocialPostMeta {
        platform: "xiaohongshu".to_string(), author: author_name.clone(), handle: format_xhs_handle("", &note.author_id),
        avatar: note.avatar, images: note.images.clone(), video: note.video, likes: note.likes, replies: note.comments, ..Default::default()
    };
    let h = sha256_short(final_url);
    let article = make_xhs_article(
        format!("clip:{h}"), format!("preview-clip:{h}"), format!("小红书 · {author_name}"),
        title, body_text.chars().take(240).collect(), final_url.to_string(), note.images.first().cloned(),
        meta.video.as_ref().map(|v| v.url.clone()), chrono::Utc::now().timestamp_millis(),
        Some(plain_social_text_to_html(&body_text)), ((body_text.chars().count() / 350).max(1)) as i32, &meta,
    );
    let resp = json!({ "article": article, "platform": "xiaohongshu", "authorName": author_name, "authorFeedUrl": author_feed_url });
    (article, resp)
}

pub(crate) async fn test_xiaohongshu_connection(state: &SipState, started: Instant) -> Result<Value> {
    let has_cookie = get_secret(state, KEY_XHS_COOKIE).is_some();
    if let Some(reason) = is_xhs_circuit_open() { return Err(anyhow!("{reason}")); }
    if let Some(val) = run_xhs_wk("https://www.xiaohongshu.com/explore", XHS_WK_AUTH_TEST_JS, 10_000).await {
        check_wk_captcha(&val, "小红书连接检测触发安全验证，已暂停 15 分钟以保护账号")?;
        if !val.get("loggedIn").and_then(Value::as_bool).unwrap_or(false) {
            return Err(anyhow!("当前为小红书访客态或登录已失效，请点击「重新登录」扫码授权"));
        }
        let nickname = val.get("nickname").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()).unwrap_or("");
        let msg = if nickname.is_empty() { "小红书浏览器会话已连接，支持搜索博主、主页订阅与单篇笔记直读".to_string() }
            else { format!("小红书浏览器会话已连接（{nickname}），支持搜索博主、主页订阅与单篇笔记直读") };
        return Ok(json!({ "ok": true, "ms": started.elapsed().as_millis() as i64, "message": msg }));
    }
    if !has_cookie { return Err(anyhow!("尚未登录小红书，请点击「登录小红书」扫码授权")); }
    Err(anyhow!("小红书原生浏览器会话检测超时，请稍后重试或点击「重新登录」"))
}

pub(crate) async fn clip_xiaohongshu_note(state: &SipState, url: &str) -> Result<Value> {
    if let Some(reason) = is_xhs_circuit_open() { return Err(anyhow!("{reason}")); }
    if let Some(val) = run_xhs_wk(url, XHS_WK_EXTRACT_JS, 12_000).await {
        check_wk_captcha(&val, "小红书读取笔记触发安全验证，已暂停 15 分钟以保护账号")?;
        let wk_final = val.get("finalUrl").and_then(Value::as_str).filter(|s| !s.is_empty()).unwrap_or(url).to_string();
        if let Some(note) = parse_xiaohongshu_wk_payload(&val) {
            let (article, resp) = build_xhs_clip_response(note, &wk_final);
            state.cache_preview_article(article);
            return Ok(resp);
        }
        if val.get("needsLogin").and_then(Value::as_bool).unwrap_or(false) || !val.get("loggedIn").and_then(Value::as_bool).unwrap_or(false) {
            return Err(anyhow!("需要扫码登录小红书才能读取该笔记（请点击登录小红书完成扫码，登录成功后将自动重试）。"));
        }
        if val.get("is404").and_then(Value::as_bool).unwrap_or(false) {
            return Err(anyhow!("小红书页面提示「当前笔记暂时无法浏览」（可能链接中的 xsec_token 已失效或笔记不可见，请从小红书重新复制最新链接，或点「原链接」在浏览器打开）。"));
        }
        return Err(anyhow!("未能从小红书浏览器会话中解析出该笔记内容，请确认链接有效或点「原链接」查看。"));
    }
    Err(anyhow!("小红书直读需要本机浏览器会话环境（macOS WKWebView），请检查小红书登录状态或直接点击原链接打开。"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extracts_and_reuses_profile_xsec_token() {
        extract_and_remember_xhs_profile_xsec("https://www.xiaohongshu.com/user/profile/5f_test_xsec?xsec_token=AB_TEST_TOK&xsec_source=pc_note");
        let rebuilt = build_profile_url_with_xsec("5f_test_xsec");
        assert!(rebuilt.contains("xsec_token=AB_TEST_TOK") && rebuilt.contains("xsec_source=pc_note"));
    }

    #[test]
    fn parses_xiaohongshu_initial_state_note_with_images_and_author() {
        let html = r#"<html><head><title>测试笔记</title></head><body><script>window.__INITIAL_STATE__={"note":{"noteDetailMap":{"6b1fa1a5":{"note":{"noteId":"6b1fa1a5","title":"Sip 阅读工作流实测","desc":"支持播客双语精读\n还支持 X 书签与小红书配图。","user":{"nickname":"向阳乔木","userId":"5f998877","avatar":"//sns-avatar-qc.xhscdn.com/a.jpg"},"imageList":[{"urlDefault":"http://sns-img-bd.xhscdn.com/pic1.jpg"},{"urlPre":"https://sns-img-bd.xhscdn.com/pic2.jpg"}],"interactInfo":{"likedCount":"1.2万","commentCount":"86"}}}}}}</script></body></html>"#;
        let parsed = parse_xiaohongshu_note_html(html).expect("parsed xhs note");
        assert_eq!((parsed.title.as_str(), parsed.author_name.as_str(), parsed.author_id.as_str()), ("Sip 阅读工作流实测", "向阳乔木", "5f998877"));
        assert_eq!(parsed.avatar.as_deref(), Some("https://sns-avatar-qc.xhscdn.com/a.jpg"));
        assert_eq!(parsed.images, vec!["https://sns-img-bd.xhscdn.com/pic1.jpg", "https://sns-img-bd.xhscdn.com/pic2.jpg"]);
        assert_eq!((parsed.likes, parsed.comments), (12_000, 86));
    }

    #[test]
    fn parses_xiaohongshu_wkwebview_dom_payload() {
        let payload = json!({
            "ready": true, "finalUrl": "https://www.xiaohongshu.com/explore/6b1fa1a5", "loggedIn": true,
            "title": "真浏览器会话提取成功", "desc": "完整正文段落一\n完整正文段落二", "authorName": "乔木", "authorId": "5f112233",
            "avatar": "//sns-avatar-qc.xhscdn.com/av.jpg",
            "images": ["http://sns-img-bd.xhscdn.com/img1.jpg", "https://sns-img-bd.xhscdn.com/img2.jpg"],
            "videoUrl": "https://sns-video-bd.xhscdn.com/v.mp4", "likes": "256", "comments": "19"
        });
        let note = parse_xiaohongshu_wk_payload(&payload).expect("valid wk payload");
        assert_eq!((note.title.as_str(), note.images[0].as_str()), ("真浏览器会话提取成功", "https://sns-img-bd.xhscdn.com/img1.jpg"));
        assert_eq!(note.video.as_ref().map(|v| v.url.as_str()), Some("https://sns-video-bd.xhscdn.com/v.mp4"));
        assert_eq!((note.likes, note.comments), (256, 19));
    }

    #[test]
    fn parses_xiaohongshu_search_payload_and_flags() {
        let ok_payload = json!({ "ready": true, "users": [{ "userId": "5f_search_user_1", "nickname": "独立开发者乔木", "redId": "vista8", "avatar": "//sns-avatar-qc.xhscdn.com/u1.jpg", "desc": "AI 产品与独立开发", "fans": "12500", "xsecToken": "TOK_SEARCH_1", "xsecSource": "pc_search", "verified": true }] });
        let parsed = parse_xiaohongshu_search_payload(&ok_payload, None);
        assert_eq!((parsed.users.len(), parsed.users[0].handle.as_str(), parsed.users[0].category.as_str()), (1, "小红书号：vista8", "认证创作者"));
        assert!(build_profile_url_with_xsec("5f_search_user_1").contains("TOK_SEARCH_1"));
        assert!(parse_xiaohongshu_search_payload(&json!({ "blocked": true, "captcha": true, "users": [] }), None).captcha);
        assert!(parse_xiaohongshu_search_payload(&json!({ "blocked": true, "needsLogin": true, "users": [] }), None).needs_login);
    }

    #[test]
    fn parses_xiaohongshu_profile_payload_as_lightweight_stubs() {
        let payload = json!({ "ready": true, "nickname": "乔木笔记", "avatar": "//sns-avatar-qc.xhscdn.com/av.jpg", "redId": "qiaomu_ai", "notes": [{ "noteId": "67abc123", "title": "用原生浏览器引擎精读长文", "coverUrl": "http://sns-img-bd.xhscdn.com/cover1.jpg", "xsecToken": "TOK_NOTE_1", "xsecSource": "pc_user", "noteType": "normal", "likes": "1.5万", "publishedTs": 1734000000 }] });
        let profile = parse_xiaohongshu_profile_payload(&payload, "5f999", "social:feed1", None).expect("profile parsed");
        let art = &profile.articles[0];
        assert_eq!(art.id, "social:feed1:67abc123");
        assert!(art.content_html.is_none() && art.link.contains("/explore/67abc123?xsec_token=TOK_NOTE_1"));
        assert_eq!(art.image.as_deref(), Some("https://sns-img-bd.xhscdn.com/cover1.jpg"));
    }

    #[test]
    fn merges_hydrated_xhs_article_preserving_identity_and_state() {
        let stub = RssArticle {
            id: "social:feed1:note99".into(), source_id: "feed1".into(), source_name: "乔木笔记".into(), origin: "social".into(),
            title: "原标题".into(), title_zh: None, summary: "原标题".into(), link: "https://www.xiaohongshu.com/explore/note99?xsec_token=OLD".into(),
            image: Some("https://sns-img-bd.xhscdn.com/cover.jpg".into()), audio_url: None, video_url: None,
            published: Some("2026-12-01T00:00:00Z".into()), published_ts: 1796083200000, content_html: None,
            rewrite_title: None, rewrite_body: None, translation_md: None, is_read: true, is_bookmarked: true,
            has_rewrite: false, has_translation: false, local_path: None, labels: vec!["小红书".into()],
            doc_note: Some("我的笔记".into()), triage_status: "keep".into(), reading_minutes: 1, highlight_count: 2, social_meta_json: None,
        };
        let note = XhsNoteParsed {
            title: "完整标题".into(), desc: "第一段正文\n第二段正文".into(), author_name: "乔木笔记".into(), author_id: "5f999".into(),
            avatar: Some("https://sns-avatar-qc.xhscdn.com/av.jpg".into()),
            images: vec!["https://sns-img-bd.xhscdn.com/p1.jpg".into(), "https://sns-img-bd.xhscdn.com/p2.jpg".into()],
            video: Some(SocialVideoMeta { url: "https://sns-video-bd.xhscdn.com/v.mp4".into(), poster: Some("https://sns-img-bd.xhscdn.com/p1.jpg".into()), duration_ms: None, is_gif: false }),
            likes: 320, comments: 14,
        };
        let merged = merge_hydrated_xhs_article(&stub, note, "https://www.xiaohongshu.com/explore/note99?xsec_token=NEW");
        assert_eq!((merged.id.as_str(), merged.source_id.as_str(), merged.is_read, merged.is_bookmarked), ("social:feed1:note99", "feed1", true, true));
        assert!(merged.content_html.as_deref().unwrap_or("").contains("第一段正文"));
        assert_eq!(merged.video_url.as_deref(), Some("https://sns-video-bd.xhscdn.com/v.mp4"));
        let meta: SocialPostMeta = serde_json::from_str(merged.social_meta_json.as_deref().unwrap()).unwrap();
        assert_eq!((meta.images.len(), meta.replies), (2, 14));
    }

    #[test]
    fn trips_and_resets_xhs_circuit_breaker() {
        reset_xhs_circuit();
        assert!(is_xhs_circuit_open().is_none());
        trip_xhs_circuit("测试风控熔断");
        assert_eq!(is_xhs_circuit_open().as_deref(), Some("测试风控熔断"));
        reset_xhs_circuit();
        assert!(is_xhs_circuit_open().is_none());
    }
}
