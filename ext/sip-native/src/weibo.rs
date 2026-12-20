/**
 * [INPUT]: depends on state::SipState, rss_db::RssArticle, social::{DESKTOP_UA, MOBILE_UA, KEY_WEIBO_COOKIE, SocialSearchPerson, SocialPostMeta, clean_weibo_text, extract_xsrf_from_cookie, format_jike_followers, get_secret, make_post_title, parse_weibo_cards_json, parse_weibo_desktop_ajax_list, plain_social_text_to_html, proxy_if_needed, recover_weibo_html_links, strip_tags_keep_breaks}, reqwest, serde_json, tokio
 * [OUTPUT]: exports Weibo account verification, desktop/mobile & multi-tier resilient longtext hydration (`weibo_obj_needs_longtext`, `extract_embedded_weibo_longtext`, `needs_weibo_longtext_hydration`, `hydrate_weibo_article`), SuperTopic fetcher, live user & SuperTopic search, paginated following/SuperTopic import (`list_weibo_following`), single-post clipper (`clip_weibo_single_post`), and on-demand video URL resolver (`resolve_weibo_video_for_post`)
 * [POS]: Dedicated Weibo native API engine inside ext/sip-native bringing Weibo to parity with Jike
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use crate::rss_db::RssArticle;
use crate::social::{
    clean_weibo_text, extract_xsrf_from_cookie,
    format_jike_followers, get_secret, make_post_title, parse_weibo_cards_json,
    parse_weibo_desktop_ajax_list, plain_social_text_to_html, proxy_if_needed,
    recover_weibo_html_links, strip_tags_keep_breaks, SocialPostMeta, SocialSearchPerson,
    DESKTOP_UA, KEY_WEIBO_COOKIE, MOBILE_UA,
};
use crate::state::SipState;
use anyhow::{anyhow, Result};
use once_cell::sync::Lazy;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::time::Duration;

#[derive(Clone, Debug)]
struct WeiboFollowingCacheEntry {
    account_name: Option<String>,
    account_avatar: Option<String>,
    users: Vec<SocialSearchPerson>,
    topics: Vec<SocialSearchPerson>,
    has_more_users: bool,
    has_more_topics: bool,
}

static WEIBO_FOLLOWING_CACHE: Lazy<
    std::sync::Mutex<Option<(std::time::Instant, WeiboFollowingCacheEntry)>>,
> = Lazy::new(|| std::sync::Mutex::new(None));

pub(crate) fn invalidate_weibo_following_cache() {
    if let Ok(mut guard) = WEIBO_FOLLOWING_CACHE.lock() {
        *guard = None;
    }
}

#[derive(Clone, Debug)]
pub(crate) struct WeiboAccountInfo {
    pub uid: String,
    pub screen_name: String,
    pub avatar: Option<String>,
}

pub(crate) fn apply_weibo_desktop_headers(
    req: reqwest::RequestBuilder,
    cookie: &str,
    referer: &str,
) -> reqwest::RequestBuilder {
    let mut r = req
        .header("User-Agent", DESKTOP_UA)
        .header("Referer", referer)
        .header("X-Requested-With", "XMLHttpRequest")
        .header("Accept", "application/json, text/plain, */*")
        .header("Cookie", cookie);
    if let Some(xsrf) = extract_xsrf_from_cookie(cookie) {
        r = r.header("X-XSRF-TOKEN", xsrf);
    }
    r
}

pub(crate) fn apply_weibo_mobile_headers(
    req: reqwest::RequestBuilder,
    cookie: Option<&str>,
    referer: &str,
) -> reqwest::RequestBuilder {
    let mut r = req
        .header("User-Agent", MOBILE_UA)
        .header("Referer", referer)
        .header("MWeibo-Pwa", "1")
        .header("X-Requested-With", "XMLHttpRequest")
        .header("Accept", "application/json, text/plain, */*");
    if let Some(c) = cookie {
        r = r.header("Cookie", c);
        if let Some(xsrf) = extract_xsrf_from_cookie(c) {
            r = r.header("X-XSRF-TOKEN", xsrf);
        }
    }
    r
}

/// Extracts a post ID / mblogid from Weibo single-post URLs (desktop `weibo.com/<uid>/<mblogid>`, `/detail/<id>`, or `m.weibo.cn/status/<id>`).
pub(crate) fn extract_weibo_post_id_from_url(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    let with_scheme = if trimmed.starts_with("http://") || trimmed.starts_with("https://") {
        trimmed.to_string()
    } else {
        format!("https://{trimmed}")
    };
    let parsed = reqwest::Url::parse(&with_scheme).ok()?;
    let host = parsed.host_str()?.to_ascii_lowercase();
    if !matches!(
        host.as_str(),
        "weibo.com" | "www.weibo.com" | "m.weibo.cn" | "weibo.cn"
    ) {
        return None;
    }
    let segs: Vec<&str> = parsed
        .path_segments()
        .map(|s| s.filter(|p| !p.is_empty()).collect())
        .unwrap_or_default();
    if segs.len() >= 2 && (segs[0] == "detail" || segs[0] == "status") {
        let pid = segs[1].trim();
        if !pid.is_empty() && pid.chars().all(|c| c.is_ascii_alphanumeric()) {
            return Some(pid.to_string());
        }
    }
    if segs.len() >= 2
        && segs[0].len() >= 5
        && segs[0].chars().all(|c| c.is_ascii_digit())
    {
        let bid = segs[1].trim();
        if !bid.is_empty()
            && !matches!(
                bid.to_ascii_lowercase().as_str(),
                "profile" | "home" | "fans" | "follow" | "photos" | "videos"
            )
            && bid.chars().all(|c| c.is_ascii_alphanumeric())
        {
            return Some(bid.to_string());
        }
    }
    None
}

/// Extracts a Weibo SuperTopic container ID (`100808...`) from URLs or `weibo:topic:<id>` / `weibo:chaohua:<id>`.
pub(crate) fn extract_weibo_supertopic_id(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    let clean_cid = |s: &str| -> Option<String> {
        let stripped = s
            .trim()
            .split(['?', '#', '/'])
            .next()
            .unwrap_or("")
            .trim();
        let stripped = stripped.strip_prefix("1022:").unwrap_or(stripped);
        if stripped.starts_with("100808") && stripped.len() >= 10 {
            Some(stripped.to_string())
        } else {
            None
        }
    };

    if let Some(rest) = trimmed
        .strip_prefix("weibo:")
        .or_else(|| trimmed.strip_prefix("wb:"))
    {
        let r = rest.trim();
        for pfx in ["topic:", "topic/", "chaohua:", "chaohua/"] {
            if let Some(id) = r.strip_prefix(pfx) {
                return clean_cid(id);
            }
        }
        if r.starts_with("100808") || r.starts_with("1022:100808") {
            return clean_cid(r);
        }
    }

    let with_scheme = if trimmed.starts_with("http://") || trimmed.starts_with("https://") {
        trimmed.to_string()
    } else {
        format!("https://{trimmed}")
    };
    let parsed = reqwest::Url::parse(&with_scheme).ok()?;
    let host = parsed.host_str()?.to_ascii_lowercase();
    if !matches!(
        host.as_str(),
        "weibo.com" | "www.weibo.com" | "m.weibo.cn" | "weibo.cn"
    ) {
        return None;
    }
    let segs: Vec<&str> = parsed
        .path_segments()
        .map(|s| s.filter(|p| !p.is_empty()).collect())
        .unwrap_or_default();
    if segs.len() >= 2 && segs[0] == "p" {
        return clean_cid(segs[1]);
    }
    for (k, v) in parsed.query_pairs() {
        if k == "containerid" {
            if let Some(cid) = clean_cid(&v) {
                return Some(cid);
            }
        }
    }
    None
}

fn extract_balanced_json_object(json_slice: &str) -> Option<&str> {
    let mut depth = 0usize;
    let mut in_string = false;
    let mut escaped = false;
    let mut end_idx = None;
    for (i, ch) in json_slice.char_indices() {
        if in_string {
            if escaped {
                escaped = false;
            } else if ch == '\\' {
                escaped = true;
            } else if ch == '"' {
                in_string = false;
            }
            continue;
        }
        match ch {
            '"' => in_string = true,
            '{' => depth += 1,
            '}' => {
                depth = depth.saturating_sub(1);
                if depth == 0 {
                    end_idx = Some(i + 1);
                    break;
                }
            }
            _ => {}
        }
    }
    Some(&json_slice[..end_idx?])
}

pub(crate) fn parse_weibo_home_config(html: &str) -> Option<WeiboAccountInfo> {
    let marker = html.find("window.$CONFIG")?;
    let after_marker = &html[marker..];
    let eq_rel = after_marker.find('=')?;
    let after_eq = &after_marker[eq_rel + 1..];
    let brace_rel = after_eq.find('{')?;
    let raw_json = extract_balanced_json_object(&after_eq[brace_rel..])?;
    let v: Value = serde_json::from_str(raw_json).ok()?;
    let user_obj = v.get("user").and_then(Value::as_object)?;
    let uid = user_obj
        .get("idstr")
        .or_else(|| user_obj.get("id"))
        .or_else(|| v.get("uid"))
        .and_then(|x| {
            x.as_str()
                .map(str::trim)
                .map(String::from)
                .or_else(|| x.as_i64().map(|n| n.to_string()))
        })
        .unwrap_or_default();
    if uid.is_empty() || uid == "0" || !uid.chars().all(|c| c.is_ascii_digit()) {
        return None;
    }

    let screen_name = user_obj
        .get("screen_name")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from)
        .unwrap_or_else(|| format!("uid:{uid}"));
    let avatar = user_obj
        .get("avatar_hd")
        .or_else(|| user_obj.get("avatar_large"))
        .or_else(|| user_obj.get("profile_image_url"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from);

    Some(WeiboAccountInfo {
        uid,
        screen_name,
        avatar,
    })
}

pub(crate) async fn fetch_weibo_current_user(
    state: &SipState,
    cookie: &str,
) -> Result<Option<WeiboAccountInfo>> {
    // Strategy 1 (Desktop primary): weibo.com injects `window.$CONFIG` with `uid` + `user` only for valid sessions
    if let Ok(home_resp) = state
        .http()
        .get("https://weibo.com/")
        .header("User-Agent", DESKTOP_UA)
        .header("Accept", "text/html,application/xhtml+xml")
        .header("Referer", "https://weibo.com/")
        .header("Cookie", cookie)
        .timeout(Duration::from_secs(8))
        .send()
        .await
    {
        if home_resp.status().is_success() {
            if let Ok(html) = home_resp.text().await {
                if let Some(mut info) = parse_weibo_home_config(&html) {
                    info.avatar = info.avatar.map(|s| proxy_if_needed(state, &s));
                    return Ok(Some(info));
                }
            }
        }
    }

    // Strategy 2 (Mobile fallback for m.weibo.cn-only sessions)
    let cfg_resp = apply_weibo_mobile_headers(
        state.http().get("https://m.weibo.cn/api/config"),
        Some(cookie),
        "https://m.weibo.cn/",
    )
    .timeout(Duration::from_secs(8))
    .send()
    .await;

    if let Ok(resp) = cfg_resp {
        if resp.status().is_success() {
            if let Ok(v) = resp.json::<Value>().await {
                let logged = v.pointer("/data/login").and_then(Value::as_bool).unwrap_or(false);
                let uid = v
                    .pointer("/data/uid")
                    .and_then(|x| {
                        x.as_str()
                            .map(String::from)
                            .or_else(|| x.as_i64().map(|n| n.to_string()))
                    })
                    .unwrap_or_default();
                if logged && !uid.is_empty() {
                    let mut screen_name = format!("uid:{uid}");
                    let mut avatar: Option<String> = None;
                    let info_url = format!("https://weibo.com/ajax/profile/info?uid={uid}");
                    if let Ok(ir) = apply_weibo_desktop_headers(
                        state.http().get(&info_url),
                        cookie,
                        &format!("https://weibo.com/u/{uid}"),
                    )
                    .timeout(Duration::from_secs(6))
                    .send()
                    .await
                    {
                        if ir.status().is_success() {
                            if let Ok(iv) = ir.json::<Value>().await {
                                let u = iv.pointer("/data/user").unwrap_or(&Value::Null);
                                if let Some(sn) = u
                                    .get("screen_name")
                                    .and_then(Value::as_str)
                                    .map(str::trim)
                                    .filter(|s| !s.is_empty())
                                {
                                    screen_name = sn.to_string();
                                }
                                avatar = u
                                    .get("avatar_hd")
                                    .or_else(|| u.get("avatar_large"))
                                    .or_else(|| u.get("profile_image_url"))
                                    .and_then(Value::as_str)
                                    .filter(|s| !s.is_empty())
                                    .map(|s| proxy_if_needed(state, s));
                            }
                        }
                    }
                    return Ok(Some(WeiboAccountInfo {
                        uid,
                        screen_name,
                        avatar,
                    }));
                }
            }
        }
    }

    Ok(None)
}

fn normalize_weibo_longtext_str(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    let plain = if trimmed.contains("<br")
        || trimmed.contains("<a ")
        || trimmed.contains("<span")
        || trimmed.contains("<p>")
    {
        strip_tags_keep_breaks(&recover_weibo_html_links(trimmed))
    } else {
        trimmed.to_string()
    };
    let cleaned = clean_weibo_text(&plain);
    if cleaned.is_empty() {
        None
    } else {
        Some(cleaned)
    }
}

pub(crate) fn extract_embedded_weibo_longtext(obj: &Value) -> Option<String> {
    obj.pointer("/longText/longTextContent")
        .and_then(Value::as_str)
        .and_then(normalize_weibo_longtext_str)
}

fn json_id_string(v: &Value) -> Option<String> {
    v.as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from)
        .or_else(|| v.as_i64().map(|n| n.to_string()))
}

fn weibo_obj_current_chars(obj: &Value) -> usize {
    if let Some(raw) = obj.get("text_raw").and_then(Value::as_str) {
        let cleaned = clean_weibo_text(raw);
        if !cleaned.is_empty() {
            return cleaned.chars().count();
        }
    }
    if let Some(html) = obj.get("text").and_then(Value::as_str) {
        let plain = clean_weibo_text(&strip_tags_keep_breaks(&recover_weibo_html_links(html)));
        return plain.chars().count();
    }
    0
}

pub(crate) fn weibo_obj_needs_longtext(obj: &Value) -> bool {
    if obj.get("_sip_hydrated").and_then(Value::as_bool) == Some(true)
        || extract_embedded_weibo_longtext(obj).is_some()
    {
        return false;
    }
    if let Some(v) = obj.get("isLongText") {
        if v.as_bool() == Some(true) || v.as_i64() == Some(1) {
            return true;
        }
    }
    if obj.get("continue_tag").is_some_and(|v| !v.is_null()) {
        return true;
    }
    if let Some(html) = obj.get("text").and_then(Value::as_str) {
        if html.contains("<span class=\"expand\">展开</span>")
            || html.contains(">展开<")
            || html.contains(">全文<")
            || html.contains("...展开")
            || html.contains("…展开")
            || html.contains("...全文")
            || html.contains("…全文")
        {
            return true;
        }
    }
    if let Some(raw) = obj.get("text_raw").and_then(Value::as_str) {
        let t = raw.trim();
        if t.ends_with("...展开")
            || t.ends_with("…展开")
            || t.ends_with("...全文")
            || t.ends_with("…全文")
        {
            return true;
        }
    }
    if let Some(len) = obj.get("textLength").and_then(Value::as_i64) {
        if len > 260 {
            let cur_chars = weibo_obj_current_chars(obj);
            if cur_chars > 0 && cur_chars <= 165 {
                return true;
            }
        }
    }
    false
}

pub(crate) fn parse_weibo_mobile_detail_render_data(html: &str) -> Option<String> {
    let marker = html
        .find("var $render_data")
        .or_else(|| html.find("$render_data"))?;
    let after_marker = &html[marker..];
    let eq_rel = after_marker.find('=')?;
    let after_eq = &after_marker[eq_rel + 1..];
    let brace_rel = after_eq.find('{')?;
    let raw_json = extract_balanced_json_object(&after_eq[brace_rel..])?;
    let v: Value = serde_json::from_str(raw_json).ok()?;
    v.pointer("/status/longText/longTextContent")
        .or_else(|| v.pointer("/status/text"))
        .and_then(Value::as_str)
        .and_then(normalize_weibo_longtext_str)
}

#[derive(Clone, Debug)]
enum WeiboLongtextOutcome {
    Expanded(String),
    NotLongText,
    Failed(String),
}

fn is_longer_text(txt: &str, current_chars: usize) -> bool {
    let count = txt.chars().count();
    count > current_chars || (current_chars == 0 && count > 0)
}

async fn fetch_desktop_longtext_one(
    state: &SipState,
    cookie: &str,
    id: &str,
    referer: &str,
) -> (Option<String>, bool) {
    let url = format!("https://weibo.com/ajax/statuses/longtext?id={id}");
    let Ok(resp) = apply_weibo_desktop_headers(state.http().get(&url), cookie, referer)
        .timeout(Duration::from_secs(8))
        .send()
        .await
    else {
        return (None, false);
    };
    let status = resp.status().as_u16();
    if matches!(status, 401 | 403 | 302) {
        return (None, true);
    }
    if status != 200 {
        return (None, false);
    }
    let Ok(v) = resp.json::<Value>().await else {
        return (None, true);
    };
    if v.get("ok").and_then(Value::as_i64) != Some(1) {
        return (None, true);
    }
    let txt = v
        .pointer("/data/longTextContent")
        .or_else(|| v.pointer("/data/text"))
        .and_then(Value::as_str)
        .and_then(normalize_weibo_longtext_str);
    (txt, false)
}

async fn fetch_mobile_longtext_one(
    state: &SipState,
    cookie: Option<&str>,
    mid: &str,
) -> Option<String> {
    let url = format!("https://m.weibo.cn/statuses/extend?id={mid}");
    let resp = apply_weibo_mobile_headers(
        state.http().get(&url),
        cookie,
        &format!("https://m.weibo.cn/detail/{mid}"),
    )
    .timeout(Duration::from_secs(8))
    .send()
    .await
    .ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let v: Value = resp.json().await.ok()?;
    if v.get("ok").and_then(Value::as_i64) != Some(1) {
        return None;
    }
    v.pointer("/data/longTextContent")
        .or_else(|| v.pointer("/data/text"))
        .and_then(Value::as_str)
        .and_then(normalize_weibo_longtext_str)
}

async fn fetch_mobile_detail_longtext_one(
    state: &SipState,
    cookie: Option<&str>,
    mid: &str,
) -> Option<String> {
    let url = format!("https://m.weibo.cn/detail/{mid}");
    let mut req = state
        .http()
        .get(&url)
        .header("User-Agent", MOBILE_UA)
        .header("Referer", "https://m.weibo.cn/")
        .header("Accept", "text/html,application/xhtml+xml")
        .timeout(Duration::from_secs(8));
    if let Some(c) = cookie {
        req = req.header("Cookie", c);
    }
    let resp = req.send().await.ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let html = resp.text().await.ok()?;
    parse_weibo_mobile_detail_render_data(&html)
}

async fn fetch_weibo_longtext_resilient(
    state: &SipState,
    cookie: Option<&str>,
    mblogid: Option<&str>,
    numeric_id: Option<&str>,
    referer_uid: Option<&str>,
    current_chars: usize,
) -> WeiboLongtextOutcome {
    let desktop_referer = referer_uid
        .filter(|u| !u.is_empty() && u.chars().all(|c| c.is_ascii_digit()))
        .map(|u| format!("https://weibo.com/u/{u}"))
        .unwrap_or_else(|| "https://weibo.com/".to_string());

    let mut auth_issue = cookie.is_none();
    let mut confirmed_not_long = false;
    let mut tried_ids: Vec<String> = Vec::new();
    let mut discovered_numeric = numeric_id.map(str::to_string);

    // Tier 1: Desktop ajax/statuses/longtext (try mblogid first, then numeric_id)
    if let Some(c) = cookie {
        for cand in [mblogid, numeric_id].into_iter().flatten() {
            let trimmed = cand.trim();
            if trimmed.is_empty() || tried_ids.iter().any(|x| x == trimmed) {
                continue;
            }
            tried_ids.push(trimmed.to_string());
            let (maybe_txt, auth_err) =
                fetch_desktop_longtext_one(state, c, trimmed, &desktop_referer).await;
            if auth_err {
                auth_issue = true;
            }
            if let Some(txt) = maybe_txt {
                if is_longer_text(&txt, current_chars) {
                    return WeiboLongtextOutcome::Expanded(txt);
                }
            }
        }

        // Tier 2: Desktop ajax/statuses/show (may carry embedded longText or reveal mblogid/idstr)
        for cand in [mblogid, numeric_id].into_iter().flatten() {
            let trimmed = cand.trim();
            if trimmed.is_empty() {
                continue;
            }
            let show_url = format!("https://weibo.com/ajax/statuses/show?id={trimmed}&locale=zh-CN");
            if let Ok(resp) =
                apply_weibo_desktop_headers(state.http().get(&show_url), c, &desktop_referer)
                    .timeout(Duration::from_secs(8))
                    .send()
                    .await
            {
                let st = resp.status().as_u16();
                if matches!(st, 401 | 403 | 302) {
                    auth_issue = true;
                } else if st == 200 {
                    if let Ok(v) = resp.json::<Value>().await {
                        if v.get("id").is_some() || v.get("idstr").is_some() {
                            if let Some(txt) = extract_embedded_weibo_longtext(&v) {
                                if is_longer_text(&txt, current_chars) {
                                    return WeiboLongtextOutcome::Expanded(txt);
                                }
                            }
                            if discovered_numeric.is_none() {
                                discovered_numeric = v
                                    .get("idstr")
                                    .or_else(|| v.get("id"))
                                    .and_then(json_id_string);
                            }
                            if let Some(found_bid) = v.get("mblogid").and_then(json_id_string) {
                                if !tried_ids.iter().any(|x| x == &found_bid) {
                                    tried_ids.push(found_bid.clone());
                                    let (maybe_txt, auth_err) = fetch_desktop_longtext_one(
                                        state,
                                        c,
                                        &found_bid,
                                        &desktop_referer,
                                    )
                                    .await;
                                    if auth_err {
                                        auth_issue = true;
                                    }
                                    if let Some(txt) = maybe_txt {
                                        if is_longer_text(&txt, current_chars) {
                                            return WeiboLongtextOutcome::Expanded(txt);
                                        }
                                    }
                                }
                            }
                            if v.get("isLongText").and_then(Value::as_bool) == Some(false) {
                                let show_txt = v
                                    .get("text_raw")
                                    .and_then(Value::as_str)
                                    .and_then(normalize_weibo_longtext_str)
                                    .or_else(|| {
                                        v.get("text")
                                            .and_then(Value::as_str)
                                            .and_then(normalize_weibo_longtext_str)
                                    });
                                if let Some(txt) = show_txt {
                                    if txt.chars().count() > current_chars + 4
                                        || (current_chars == 0 && !txt.is_empty())
                                    {
                                        return WeiboLongtextOutcome::Expanded(txt);
                                    }
                                    confirmed_not_long = true;
                                }
                            }
                            break;
                        } else {
                            auth_issue = true;
                        }
                    } else {
                        auth_issue = true;
                    }
                }
            }
        }
    }

    // Tier 3: Mobile m.weibo.cn/statuses/extend
    let mobile_candidates: Vec<String> = [discovered_numeric.as_deref(), numeric_id, mblogid]
        .into_iter()
        .flatten()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .fold(Vec::new(), |mut acc, s| {
            if !acc.iter().any(|x| x == s) {
                acc.push(s.to_string());
            }
            acc
        });

    for mid in &mobile_candidates {
        if let Some(txt) = fetch_mobile_longtext_one(state, cookie, mid).await {
            if is_longer_text(&txt, current_chars) {
                return WeiboLongtextOutcome::Expanded(txt);
            }
        }
    }

    // Tier 4: Mobile HTML m.weibo.cn/detail/{mid} $render_data
    for mid in &mobile_candidates {
        if let Some(txt) = fetch_mobile_detail_longtext_one(state, cookie, mid).await {
            if is_longer_text(&txt, current_chars) {
                return WeiboLongtextOutcome::Expanded(txt);
            }
        }
    }

    if confirmed_not_long {
        return WeiboLongtextOutcome::NotLongText;
    }

    if cookie.is_none() {
        WeiboLongtextOutcome::Failed("需要登录微博才能展开该条微博长文".to_string())
    } else if auth_issue {
        WeiboLongtextOutcome::Failed("微博登录态可能已过期，请重新登录微博后重试".to_string())
    } else {
        WeiboLongtextOutcome::Failed("暂未能拉取该条微博的完整正文，请稍后重试或点击查看原帖".to_string())
    }
}

#[derive(Clone, Debug)]
struct LongtextCandidate {
    key: String,
    mblogid: Option<String>,
    numeric_id: Option<String>,
    referer_uid: Option<String>,
    current_chars: usize,
}

fn build_longtext_candidate(obj: &Value, is_desktop: bool) -> Option<LongtextCandidate> {
    if !weibo_obj_needs_longtext(obj) {
        return None;
    }
    let mblogid = obj.get("mblogid").and_then(json_id_string);
    let numeric_id = obj
        .get("idstr")
        .or_else(|| obj.get("id"))
        .or_else(|| obj.get("mid"))
        .and_then(json_id_string);
    let key = if is_desktop {
        mblogid.clone().or_else(|| numeric_id.clone())?
    } else {
        numeric_id.clone().or_else(|| mblogid.clone())?
    };
    let referer_uid = obj
        .pointer("/user/idstr")
        .or_else(|| obj.pointer("/user/id"))
        .and_then(json_id_string);
    let current_chars = weibo_obj_current_chars(obj);
    Some(LongtextCandidate {
        key,
        mblogid,
        numeric_id,
        referer_uid,
        current_chars,
    })
}

async fn resolve_longtext_candidates(
    state: &SipState,
    cookie: Option<&str>,
    candidates: &[LongtextCandidate],
) -> HashMap<String, WeiboLongtextOutcome> {
    let mut resolved = HashMap::new();
    let chunks: Vec<&[LongtextCandidate]> = candidates.chunks(3).collect();
    for (idx, chunk) in chunks.iter().enumerate() {
        if idx > 0 {
            tokio::time::sleep(Duration::from_millis(80)).await;
        }
        let pairs = match chunk {
            [a, b, c] => {
                let (ra, rb, rc) = tokio::join!(
                    fetch_weibo_longtext_resilient(
                        state,
                        cookie,
                        a.mblogid.as_deref(),
                        a.numeric_id.as_deref(),
                        a.referer_uid.as_deref(),
                        a.current_chars,
                    ),
                    fetch_weibo_longtext_resilient(
                        state,
                        cookie,
                        b.mblogid.as_deref(),
                        b.numeric_id.as_deref(),
                        b.referer_uid.as_deref(),
                        b.current_chars,
                    ),
                    fetch_weibo_longtext_resilient(
                        state,
                        cookie,
                        c.mblogid.as_deref(),
                        c.numeric_id.as_deref(),
                        c.referer_uid.as_deref(),
                        c.current_chars,
                    ),
                );
                vec![(&a.key, ra), (&b.key, rb), (&c.key, rc)]
            }
            [a, b] => {
                let (ra, rb) = tokio::join!(
                    fetch_weibo_longtext_resilient(
                        state,
                        cookie,
                        a.mblogid.as_deref(),
                        a.numeric_id.as_deref(),
                        a.referer_uid.as_deref(),
                        a.current_chars,
                    ),
                    fetch_weibo_longtext_resilient(
                        state,
                        cookie,
                        b.mblogid.as_deref(),
                        b.numeric_id.as_deref(),
                        b.referer_uid.as_deref(),
                        b.current_chars,
                    ),
                );
                vec![(&a.key, ra), (&b.key, rb)]
            }
            [a] => {
                let ra = fetch_weibo_longtext_resilient(
                    state,
                    cookie,
                    a.mblogid.as_deref(),
                    a.numeric_id.as_deref(),
                    a.referer_uid.as_deref(),
                    a.current_chars,
                )
                .await;
                vec![(&a.key, ra)]
            }
            _ => Vec::new(),
        };
        for (k, outcome) in pairs {
            resolved.insert(k.clone(), outcome);
        }
    }
    resolved
}

fn apply_hydrated_outcome(
    obj: &mut Value,
    is_desktop: bool,
    resolved: &HashMap<String, WeiboLongtextOutcome>,
) {
    let key = if is_desktop {
        obj.get("mblogid")
            .or_else(|| obj.get("idstr"))
            .or_else(|| obj.get("id"))
            .and_then(json_id_string)
    } else {
        obj.get("id")
            .or_else(|| obj.get("mid"))
            .or_else(|| obj.get("mblogid"))
            .and_then(json_id_string)
    }
    .unwrap_or_default();

    let Some(outcome) = resolved.get(&key) else {
        return;
    };
    let Some(map) = obj.as_object_mut() else {
        return;
    };
    match outcome {
        WeiboLongtextOutcome::Expanded(full) => {
            if is_desktop {
                map.insert("text_raw".to_string(), Value::String(full.clone()));
            } else {
                map.insert("text".to_string(), Value::String(full.clone()));
            }
            map.insert("isLongText".to_string(), Value::Bool(false));
            map.insert("_sip_hydrated".to_string(), Value::Bool(true));
            map.remove("continue_tag");
        }
        WeiboLongtextOutcome::NotLongText => {
            map.insert("isLongText".to_string(), Value::Bool(false));
            map.insert("_sip_hydrated".to_string(), Value::Bool(true));
            map.remove("continue_tag");
        }
        WeiboLongtextOutcome::Failed(_) => {}
    }
}

pub(crate) async fn hydrate_weibo_desktop_longtext(
    state: &SipState,
    cookie: &str,
    list: &mut [Value],
) {
    let mut candidates: Vec<LongtextCandidate> = Vec::new();
    let mut seen = HashSet::new();
    let mut push_cand = |obj: &Value| {
        if candidates.len() >= 40 {
            return;
        }
        if let Some(cand) = build_longtext_candidate(obj, true) {
            if seen.insert(cand.key.clone()) {
                candidates.push(cand);
            }
        }
    };
    // Collect primary posts first, then retweeted posts so primary posts are never starved
    for item in list.iter().take(25) {
        push_cand(item);
    }
    for item in list.iter().take(25) {
        if let Some(rt) = item.get("retweeted_status") {
            push_cand(rt);
        }
    }
    if candidates.is_empty() {
        return;
    }
    let resolved = resolve_longtext_candidates(state, Some(cookie), &candidates).await;
    for item in list.iter_mut().take(25) {
        apply_hydrated_outcome(item, true, &resolved);
        if let Some(rt) = item.get_mut("retweeted_status") {
            apply_hydrated_outcome(rt, true, &resolved);
        }
    }
}

pub(crate) async fn hydrate_weibo_mobile_longtext(
    state: &SipState,
    cookie: Option<&str>,
    cards: &mut [Value],
) {
    let mut candidates: Vec<LongtextCandidate> = Vec::new();
    let mut seen = HashSet::new();
    let mut push_cand = |obj: &Value| {
        if candidates.len() >= 30 {
            return;
        }
        if let Some(cand) = build_longtext_candidate(obj, false) {
            if seen.insert(cand.key.clone()) {
                candidates.push(cand);
            }
        }
    };
    for card in cards.iter() {
        if let Some(mb) = card.get("mblog") {
            push_cand(mb);
        }
    }
    for card in cards.iter() {
        if let Some(rt) = card.pointer("/mblog/retweeted_status") {
            push_cand(rt);
        }
    }
    if candidates.is_empty() {
        return;
    }
    let resolved = resolve_longtext_candidates(state, cookie, &candidates).await;
    for card in cards.iter_mut() {
        if let Some(mb) = card.get_mut("mblog") {
            apply_hydrated_outcome(mb, false, &resolved);
            if let Some(rt) = mb.get_mut("retweeted_status") {
                apply_hydrated_outcome(rt, false, &resolved);
            }
        }
    }
}

pub(crate) fn looks_like_truncated_weibo_text(plain: &str) -> bool {
    let trimmed = plain.trim();
    let len = trimmed.chars().count();
    if len == 0 {
        return false;
    }
    if len >= 80
        && (trimmed.ends_with("...展开")
            || trimmed.ends_with("…展开")
            || trimmed.ends_with("...全文")
            || trimmed.ends_with("…全文")
            || trimmed.ends_with("...")
            || trimmed.ends_with('…'))
    {
        return true;
    }
    if (100..=175).contains(&len) {
        if let Some(last) = trimmed.chars().last() {
            let is_terminal = matches!(
                last,
                '。' | '！' | '？' | '!' | '?' | '”' | '」' | '』' | '》' | '）' | ')' | ']' | '】' | '~' | '～' | '#' | '.'
            );
            return !is_terminal;
        }
    }
    false
}

pub(crate) fn needs_weibo_longtext_hydration(article: &RssArticle) -> bool {
    if article.origin != "social" {
        return false;
    }
    let meta = article
        .social_meta_json
        .as_deref()
        .and_then(|s| serde_json::from_str::<SocialPostMeta>(s).ok());
    let is_weibo = article.id.starts_with("social:wb:")
        || meta.as_ref().is_some_and(|m| m.platform == "weibo");
    if !is_weibo {
        return false;
    }
    if let Some(ref m) = meta {
        if m.truncated || m.quoted.as_ref().is_some_and(|q| q.truncated) {
            return true;
        }
        if m.longtext_checked {
            return false;
        }
        if let Some(ref q) = m.quoted {
            if looks_like_truncated_weibo_text(&q.text) {
                return true;
            }
        }
    }
    let plain = article
        .content_html
        .as_deref()
        .map(strip_tags_keep_breaks)
        .unwrap_or_default();
    looks_like_truncated_weibo_text(&plain)
}

fn split_weibo_post_ids(article_id: Option<&str>, url: &str) -> (Option<String>, Option<String>) {
    let mut numeric_id = article_id
        .and_then(|id| id.strip_prefix("social:wb:"))
        .map(str::trim)
        .filter(|s| !s.is_empty() && s.chars().all(|c| c.is_ascii_digit()))
        .map(String::from);
    let mut mblogid = None;
    if let Some(extracted) = extract_weibo_post_id_from_url(url) {
        if extracted.chars().all(|c| c.is_ascii_digit()) {
            if numeric_id.is_none() {
                numeric_id = Some(extracted);
            }
        } else {
            mblogid = Some(extracted);
        }
    }
    (mblogid, numeric_id)
}

pub(crate) async fn hydrate_weibo_article(
    state: &SipState,
    existing: &RssArticle,
    force: bool,
) -> Result<(RssArticle, bool)> {
    let cookie = get_secret(state, KEY_WEIBO_COOKIE);
    let mut meta: SocialPostMeta = existing
        .social_meta_json
        .as_deref()
        .and_then(|s| serde_json::from_str::<SocialPostMeta>(s).ok())
        .unwrap_or_else(|| SocialPostMeta {
            platform: "weibo".to_string(),
            author: existing.source_name.clone(),
            ..Default::default()
        });

    let current_plain = existing
        .content_html
        .as_deref()
        .map(|h| clean_weibo_text(&strip_tags_keep_breaks(&recover_weibo_html_links(h))))
        .unwrap_or_default();
    let current_chars = current_plain.chars().count();

    let hydrate_main = force
        || meta.truncated
        || (!meta.longtext_checked && looks_like_truncated_weibo_text(&current_plain));
    let hydrate_quote = meta.quoted.as_ref().is_some_and(|q| {
        force || q.truncated || (!meta.longtext_checked && looks_like_truncated_weibo_text(&q.text))
    });

    if !hydrate_main && !hydrate_quote {
        return Ok((existing.clone(), false));
    }

    let referer_uid = meta
        .handle
        .strip_prefix("uid:")
        .map(str::trim)
        .filter(|s| !s.is_empty() && s.chars().all(|c| c.is_ascii_digit()))
        .map(String::from);

    let mut updated = existing.clone();
    let mut expanded_any = false;
    let mut confirmed_checked = true;
    let mut last_failure: Option<String> = None;

    if hydrate_main {
        let (mblogid, numeric_id) = split_weibo_post_ids(Some(&existing.id), &existing.link);
        if mblogid.is_some() || numeric_id.is_some() {
            match fetch_weibo_longtext_resilient(
                state,
                cookie.as_deref(),
                mblogid.as_deref(),
                numeric_id.as_deref(),
                referer_uid.as_deref(),
                current_chars,
            )
            .await
            {
                WeiboLongtextOutcome::Expanded(full) => {
                    updated.content_html = Some(plain_social_text_to_html(&full));
                    updated.summary = full.chars().take(280).collect();
                    updated.title = make_post_title(&full, &updated.source_name);
                    updated.reading_minutes = ((full.chars().count() / 350).max(1)) as i32;
                    meta.truncated = false;
                    expanded_any = true;
                }
                WeiboLongtextOutcome::NotLongText => {
                    meta.truncated = false;
                }
                WeiboLongtextOutcome::Failed(reason) => {
                    confirmed_checked = false;
                    last_failure = Some(reason);
                }
            }
        } else {
            confirmed_checked = false;
            last_failure = Some("缺少微博动态 ID，无法拉取完整正文".to_string());
        }
    }

    if hydrate_quote {
        if let Some(ref mut q) = meta.quoted {
            if let Some(ref q_url) = q.url {
                let (q_bid, q_num) = split_weibo_post_ids(None, q_url);
                if q_bid.is_some() || q_num.is_some() {
                    let q_chars = q.text.chars().count();
                    match fetch_weibo_longtext_resilient(
                        state,
                        cookie.as_deref(),
                        q_bid.as_deref(),
                        q_num.as_deref(),
                        None,
                        q_chars,
                    )
                    .await
                    {
                        WeiboLongtextOutcome::Expanded(full_rt) => {
                            q.text = full_rt;
                            q.truncated = false;
                            expanded_any = true;
                        }
                        WeiboLongtextOutcome::NotLongText => {
                            q.truncated = false;
                        }
                        WeiboLongtextOutcome::Failed(reason) => {
                            confirmed_checked = false;
                            if last_failure.is_none() {
                                last_failure = Some(reason);
                            }
                        }
                    }
                }
            }
        }
    }

    if !expanded_any && !confirmed_checked {
        if force {
            return Err(anyhow!(
                "{}",
                last_failure.unwrap_or_else(|| "未能加载完整微博内容".to_string())
            ));
        }
        return Ok((existing.clone(), false));
    }

    if confirmed_checked {
        meta.longtext_checked = true;
    }
    updated.social_meta_json = serde_json::to_string(&meta).ok();
    if !existing.source_id.starts_with("preview")
        && state.rss_read().get_article(&updated.id).ok().flatten().is_some()
    {
        state.rss_db.lock().upsert_articles(&[updated.clone()])?;
    }
    Ok((updated, expanded_any))
}

pub(crate) fn parse_weibo_following_users(
    proxy_fn: impl Fn(&str) -> String,
    items: &[Value],
) -> Vec<SocialSearchPerson> {
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    for u in items {
        let uid = u
            .get("idstr")
            .or_else(|| u.get("id"))
            .and_then(|x| x.as_str().map(String::from).or_else(|| x.as_i64().map(|n| n.to_string())))
            .unwrap_or_default();
        let name = u
            .get("screen_name")
            .and_then(Value::as_str)
            .map(str::trim)
            .unwrap_or("")
            .to_string();
        if uid.is_empty() || name.is_empty() {
            continue;
        }
        let input_url = format!("https://weibo.com/u/{uid}");
        if !seen.insert(input_url.to_ascii_lowercase()) {
            continue;
        }
        let bio = u
            .get("description")
            .and_then(Value::as_str)
            .map(str::trim)
            .unwrap_or("")
            .to_string();
        let avatar = u
            .get("avatar_hd")
            .or_else(|| u.get("avatar_large"))
            .or_else(|| u.get("profile_image_url"))
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .map(&proxy_fn);
        let followers = u
            .get("followers_count")
            .and_then(Value::as_i64)
            .filter(|&n| n > 0)
            .map(format_jike_followers)
            .or_else(|| {
                u.get("followers_count_str")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(|s| format!("{s} 关注"))
            });
        out.push(SocialSearchPerson {
            id: format!("wb:{uid}"),
            platform: "weibo".to_string(),
            name,
            handle: format!("uid:{uid}"),
            bio,
            avatar,
            followers,
            input_url,
            category: "已关注博主".to_string(),
            curated: false,
            subscribed: false,
        });
    }
    out
}

pub(crate) fn parse_weibo_subscribed_topics(
    proxy_fn: impl Fn(&str) -> String,
    items: &[Value],
) -> Vec<SocialSearchPerson> {
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    for item in items {
        let raw_id = item
            .get("oid")
            .or_else(|| item.get("containerid"))
            .or_else(|| item.get("scheme"))
            .and_then(Value::as_str)
            .unwrap_or("");
        let cid = extract_weibo_supertopic_id(raw_id)
            .or_else(|| {
                let s = raw_id.strip_prefix("1022:").unwrap_or(raw_id);
                if s.starts_with("100808") {
                    Some(s.to_string())
                } else {
                    None
                }
            })
            .unwrap_or_default();
        let title = item
            .get("topic_name")
            .or_else(|| item.get("title_sub"))
            .or_else(|| item.get("title"))
            .or_else(|| item.get("name"))
            .and_then(Value::as_str)
            .map(str::trim)
            .unwrap_or("")
            .trim_matches('#')
            .to_string();
        if cid.is_empty() || title.is_empty() {
            continue;
        }
        let input_url = format!("https://weibo.com/p/{cid}");
        if !seen.insert(input_url.to_ascii_lowercase()) {
            continue;
        }
        let bio = item
            .get("desc")
            .or_else(|| item.get("desc1"))
            .and_then(Value::as_str)
            .map(str::trim)
            .unwrap_or("微博超话")
            .to_string();
        let avatar = item
            .get("pic")
            .or_else(|| item.get("img"))
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .map(&proxy_fn);
        let followers = item
            .get("desc2")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(String::from);
        out.push(SocialSearchPerson {
            id: format!("wb:topic:{cid}"),
            platform: "weibo".to_string(),
            name: title,
            handle: format!("超话:{}", &cid[..cid.len().min(12)]),
            bio,
            avatar,
            followers,
            input_url,
            category: "已关注超话".to_string(),
            curated: false,
            subscribed: false,
        });
    }
    out
}

pub async fn list_weibo_following(
    state: &SipState,
    query: &str,
    refresh: bool,
) -> Result<Value> {
    let Some(cookie) = get_secret(state, KEY_WEIBO_COOKIE) else {
        return Ok(json!({
            "loggedIn": false,
            "authExpired": false,
            "accountName": null,
            "accountAvatar": null,
            "users": [],
            "topics": [],
            "totalUsers": 0,
            "totalTopics": 0,
            "hasMoreUsers": false,
            "hasMoreTopics": false,
        }));
    };

    let cached_valid = if !refresh {
        WEIBO_FOLLOWING_CACHE
            .lock()
            .ok()
            .and_then(|guard| guard.clone())
            .filter(|(ts, _)| ts.elapsed().as_secs() < 300)
            .map(|(_, entry)| entry)
    } else {
        None
    };

    let entry = if let Some(hit) = cached_valid {
        hit
    } else {
        let Some(acct) = fetch_weibo_current_user(state, &cookie).await? else {
            return Ok(json!({
                "loggedIn": false,
                "authExpired": true,
                "accountName": null,
                "accountAvatar": null,
                "users": [],
                "topics": [],
                "totalUsers": 0,
                "totalTopics": 0,
                "hasMoreUsers": false,
                "hasMoreTopics": false,
            }));
        };

        let (users_pair, topics_vec) = tokio::join!(
            async {
                let mut raw_users: Vec<Value> = Vec::new();
                let mut has_more = false;
                for page in 1..=5 {
                    let url = format!(
                        "https://weibo.com/ajax/friendships/friends?page={page}&uid={}",
                        acct.uid
                    );
                    let Ok(resp) = apply_weibo_desktop_headers(
                        state.http().get(&url),
                        &cookie,
                        &format!("https://weibo.com/u/{}", acct.uid),
                    )
                    .timeout(Duration::from_secs(8))
                    .send()
                    .await
                    else {
                        break;
                    };
                    if !resp.status().is_success() {
                        break;
                    }
                    let Ok(v) = resp.json::<Value>().await else {
                        break;
                    };
                    if v.get("ok").and_then(Value::as_i64) != Some(1) {
                        break;
                    }
                    let arr = v
                        .get("users")
                        .or_else(|| v.pointer("/data/users"))
                        .and_then(Value::as_array)
                        .cloned()
                        .unwrap_or_default();
                    if arr.is_empty() {
                        has_more = false;
                        break;
                    }
                    raw_users.extend(arr);
                    let next_cursor = v.get("next_cursor").and_then(Value::as_i64).unwrap_or(0);
                    has_more = next_cursor > 0 && page == 5;
                    if next_cursor <= 0 {
                        break;
                    }
                }
                if raw_users.is_empty() {
                    for page in 1..=3 {
                        let m_url = format!(
                            "https://m.weibo.cn/api/container/getIndex?containerid=231093_-_selffollowed&page={page}"
                        );
                        let Ok(resp) = apply_weibo_mobile_headers(
                            state.http().get(&m_url),
                            Some(&cookie),
                            "https://m.weibo.cn/",
                        )
                        .timeout(Duration::from_secs(8))
                        .send()
                        .await
                        else {
                            break;
                        };
                        if let Ok(v) = resp.json::<Value>().await {
                            let cards = v
                                .pointer("/data/cards")
                                .and_then(Value::as_array)
                                .cloned()
                                .unwrap_or_default();
                            let before = raw_users.len();
                            for c in cards {
                                if let Some(grp) = c.get("card_group").and_then(Value::as_array) {
                                    for item in grp {
                                        if let Some(u) = item.get("user") {
                                            raw_users.push(u.clone());
                                        }
                                    }
                                }
                            }
                            if raw_users.len() == before {
                                break;
                            }
                        }
                    }
                }
                (raw_users, has_more)
            },
            async {
                let mut raw_topics: Vec<Value> = Vec::new();
                let url = "https://weibo.com/ajax/profile/topicContent?tabid=231093_-_chaohua";
                if let Ok(resp) = apply_weibo_desktop_headers(
                    state.http().get(url),
                    &cookie,
                    &format!("https://weibo.com/u/{}", acct.uid),
                )
                .timeout(Duration::from_secs(8))
                .send()
                .await
                {
                    if let Ok(v) = resp.json::<Value>().await {
                        if let Some(arr) = v
                            .pointer("/data/list")
                            .or_else(|| v.pointer("/data/cards"))
                            .and_then(Value::as_array)
                        {
                            raw_topics.extend(arr.iter().cloned());
                        }
                    }
                }
                raw_topics
            }
        );

        let proxy = |u: &str| proxy_if_needed(state, u);
        let built = WeiboFollowingCacheEntry {
            account_name: Some(acct.screen_name),
            account_avatar: acct.avatar,
            users: parse_weibo_following_users(&proxy, &users_pair.0),
            topics: parse_weibo_subscribed_topics(&proxy, &topics_vec),
            has_more_users: users_pair.1,
            has_more_topics: false,
        };
        if let Ok(mut guard) = WEIBO_FOLLOWING_CACHE.lock() {
            *guard = Some((std::time::Instant::now(), built.clone()));
        }
        built
    };

    let subscribed_urls: HashSet<String> = state
        .rss_db
        .lock()
        .list_personal_feeds()
        .unwrap_or_default()
        .into_iter()
        .map(|f| f.url.trim().trim_end_matches('/').to_ascii_lowercase())
        .collect();

    let total_users = entry.users.len();
    let total_topics = entry.topics.len();
    let q_low = query.trim().to_lowercase();
    let terms: Vec<&str> = q_low.split_whitespace().collect();
    let filter_list = |mut list: Vec<SocialSearchPerson>| -> Vec<SocialSearchPerson> {
        for p in &mut list {
            p.subscribed = subscribed_urls.contains(&p.input_url.trim_end_matches('/').to_ascii_lowercase());
        }
        if !terms.is_empty() {
            list.retain(|p| {
                let hay = format!("{} {} {} {}", p.name, p.handle, p.bio, p.category).to_lowercase();
                terms.iter().all(|t| hay.contains(t))
            });
        }
        list
    };

    let users = filter_list(entry.users);
    let topics = filter_list(entry.topics);

    Ok(json!({
        "loggedIn": true,
        "authExpired": false,
        "accountName": entry.account_name,
        "accountAvatar": entry.account_avatar,
        "users": users,
        "topics": topics,
        "totalUsers": total_users,
        "totalTopics": total_topics,
        "hasMoreUsers": entry.has_more_users,
        "hasMoreTopics": entry.has_more_topics,
    }))
}

pub(crate) fn parse_weibo_desktop_search(
    proxy_fn: impl Fn(&str) -> String,
    payload: &Value,
) -> Vec<SocialSearchPerson> {
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    let user_arr = payload
        .pointer("/data/users")
        .or_else(|| payload.pointer("/data/user"))
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let verified_ids: HashSet<String> = user_arr
        .iter()
        .filter(|u| u.get("verified").and_then(Value::as_bool) == Some(true))
        .filter_map(|u| {
            u.get("idstr")
                .or_else(|| u.get("id"))
                .and_then(|x| x.as_str().map(String::from).or_else(|| x.as_i64().map(|n| n.to_string())))
                .map(|uid| format!("wb:{uid}"))
        })
        .collect();
    for mut p in parse_weibo_following_users(&proxy_fn, &user_arr) {
        p.category = if verified_ids.contains(&p.id) {
            "微博认证".to_string()
        } else {
            "微博搜索".to_string()
        };
        if seen.insert(p.input_url.to_ascii_lowercase()) {
            out.push(p);
        }
    }
    let topic_arr = payload
        .pointer("/data/topics")
        .or_else(|| payload.pointer("/data/supertopics"))
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    for mut p in parse_weibo_subscribed_topics(&proxy_fn, &topic_arr) {
        p.category = "微博超话".to_string();
        if seen.insert(p.input_url.to_ascii_lowercase()) {
            out.push(p);
        }
    }
    out
}

pub(crate) async fn search_weibo_live(
    state: &SipState,
    query: &str,
    max_items: usize,
) -> (Vec<SocialSearchPerson>, bool, bool) {
    let cap = max_items.clamp(6, 25);
    let cookie = get_secret(state, KEY_WEIBO_COOKIE);
    let has_cookie = cookie.is_some();
    let mut auth_expired = false;
    let mut out = Vec::new();
    let mut seen = HashSet::new();

    if let Some(ref c) = cookie {
        let url = format!(
            "https://weibo.com/ajax/side/search?q={}",
            urlencoding::encode(query)
        );
        if let Ok(resp) = apply_weibo_desktop_headers(
            state.http().get(&url),
            c,
            "https://weibo.com/",
        )
        .timeout(Duration::from_secs(7))
        .send()
        .await
        {
            let status = resp.status().as_u16();
            if status == 401 || status == 403 || status == 302 {
                auth_expired = true;
            } else if status == 200 {
                let body = resp.text().await.unwrap_or_default();
                if let Ok(v) = serde_json::from_str::<Value>(&body) {
                    if v.get("ok").and_then(Value::as_i64) == Some(1) {
                        for p in parse_weibo_desktop_search(|u| proxy_if_needed(state, u), &v) {
                            if seen.insert(p.input_url.to_ascii_lowercase()) {
                                out.push(p);
                            }
                        }
                    } else {
                        auth_expired = true;
                    }
                } else {
                    auth_expired = true;
                }
            }
        }
    }

    if out.len() < cap {
        let container = format!("100103type=3&q={query}&t=0");
        let url = format!(
            "https://m.weibo.cn/api/container/getIndex?containerid={}",
            urlencoding::encode(&container)
        );
        if let Ok(resp) = apply_weibo_mobile_headers(
            state.http().get(&url),
            cookie.as_deref(),
            "https://m.weibo.cn/search",
        )
        .timeout(Duration::from_secs(7))
        .send()
        .await
        {
            if resp.status().is_success() {
                if let Ok(v) = resp.json::<Value>().await {
                    if let Some(cards) = v.pointer("/data/cards").and_then(Value::as_array) {
                        for card in cards {
                            let group = card
                                .get("card_group")
                                .and_then(Value::as_array)
                                .map(Vec::as_slice)
                                .unwrap_or(&[]);
                            for item in group {
                                let Some(user) = item.get("user") else {
                                    continue;
                                };
                                let uid = user
                                    .get("id")
                                    .and_then(|x| {
                                        x.as_i64()
                                            .map(|n| n.to_string())
                                            .or_else(|| x.as_str().map(String::from))
                                    })
                                    .unwrap_or_default();
                                let name = user
                                    .get("screen_name")
                                    .and_then(Value::as_str)
                                    .unwrap_or("")
                                    .trim()
                                    .to_string();
                                if uid.is_empty() || name.is_empty() {
                                    continue;
                                }
                                let input_url = format!("https://weibo.com/u/{uid}");
                                if !seen.insert(input_url.to_ascii_lowercase()) {
                                    continue;
                                }
                                let bio = item
                                    .get("desc1")
                                    .and_then(Value::as_str)
                                    .or_else(|| user.get("description").and_then(Value::as_str))
                                    .unwrap_or("")
                                    .trim()
                                    .to_string();
                                let followers = item
                                    .get("desc2")
                                    .and_then(Value::as_str)
                                    .or_else(|| user.get("followers_count_str").and_then(Value::as_str))
                                    .map(String::from);
                                let avatar = user
                                    .get("profile_image_url")
                                    .and_then(Value::as_str)
                                    .map(|u| proxy_if_needed(state, u));
                                let verified = user.get("verified").and_then(Value::as_bool) == Some(true);
                                out.push(SocialSearchPerson {
                                    id: format!("wb:{uid}"),
                                    platform: "weibo".to_string(),
                                    name,
                                    handle: format!("uid:{uid}"),
                                    bio,
                                    avatar,
                                    followers,
                                    input_url,
                                    category: if verified {
                                        "微博认证".to_string()
                                    } else {
                                        "微博搜索".to_string()
                                    },
                                    curated: false,
                                    subscribed: false,
                                });
                                if out.len() >= cap {
                                    return (out, has_cookie && !auth_expired, auth_expired);
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    (out, has_cookie && !auth_expired, auth_expired)
}

pub(crate) async fn resolve_weibo_name_to_uid(state: &SipState, name: &str) -> Result<String> {
    if let Some(cookie) = get_secret(state, KEY_WEIBO_COOKIE) {
        let info_url = format!(
            "https://weibo.com/ajax/profile/info?screen_name={}",
            urlencoding::encode(name.trim())
        );
        if let Ok(resp) = apply_weibo_desktop_headers(
            state.http().get(&info_url),
            &cookie,
            "https://weibo.com/",
        )
        .timeout(Duration::from_secs(6))
        .send()
        .await
        {
            if resp.status().is_success() {
                if let Ok(v) = resp.json::<Value>().await {
                    if let Some(uid) = v
                        .pointer("/data/user/idstr")
                        .or_else(|| v.pointer("/data/user/id"))
                        .and_then(|x| {
                            x.as_str()
                                .map(String::from)
                                .or_else(|| x.as_i64().map(|n| n.to_string()))
                        })
                        .filter(|s| !s.is_empty())
                    {
                        return Ok(uid);
                    }
                }
            }
        }
    }
    let (hits, _, _) = search_weibo_live(state, name, 6).await;
    if let Some(first) = hits.into_iter().find(|h| h.input_url.contains("/u/")) {
        if let Some(uid) = first.input_url.rsplit('/').next() {
            if uid.chars().all(|c| c.is_ascii_digit()) {
                return Ok(uid.to_string());
            }
        }
    }
    Err(anyhow!("未能将微博昵称「{name}」解析为 UID，请直接搜索并选择博主"))
}

pub(crate) async fn fetch_weibo_supertopic(
    state: &SipState,
    feed_id: &str,
    container_id: &str,
) -> Result<(String, Option<String>, String, Vec<RssArticle>)> {
    let site_url = format!("https://weibo.com/p/{container_id}");
    let cookie = get_secret(state, KEY_WEIBO_COOKIE);
    let mut errs: Vec<String> = Vec::new();

    if let Some(ref c) = cookie {
        let url = format!("https://weibo.com/ajax/feed/supertopic?containerid={container_id}&page=1");
        if let Ok(resp) = apply_weibo_desktop_headers(state.http().get(&url), c, &site_url)
            .timeout(Duration::from_secs(10))
            .send()
            .await
        {
            if resp.status().is_success() {
                if let Ok(v) = resp.json::<Value>().await {
                    let mut list = v
                        .pointer("/data/statuses")
                        .or_else(|| v.pointer("/data/list"))
                        .and_then(Value::as_array)
                        .cloned()
                        .unwrap_or_default();
                    if !list.is_empty() {
                        hydrate_weibo_desktop_longtext(state, c, &mut list).await;
                        let topic_name = v
                            .pointer("/data/topic_info/topic_name")
                            .or_else(|| v.pointer("/data/page_info/page_title"))
                            .and_then(Value::as_str)
                            .map(str::trim)
                            .filter(|s| !s.is_empty())
                            .unwrap_or(container_id)
                            .trim_matches('#')
                            .to_string();
                        let avatar = v
                            .pointer("/data/topic_info/pic")
                            .and_then(Value::as_str)
                            .filter(|s| !s.is_empty())
                            .map(|u| proxy_if_needed(state, u));
                        let (_, _, articles) = parse_weibo_desktop_ajax_list(
                            |u| proxy_if_needed(state, u),
                            feed_id,
                            "",
                            &topic_name,
                            avatar.clone(),
                            &list,
                        );
                        if !articles.is_empty() {
                            return Ok((topic_name, avatar, site_url, articles));
                        }
                    }
                }
            } else {
                errs.push(format!("weibo.com HTTP {}", resp.status().as_u16()));
            }
        }
    }

    // Strategy 2: Mobile container API
    let mobile_cid = if container_id.ends_with("_-_feed") {
        container_id.to_string()
    } else {
        format!("{container_id}_-_feed")
    };
    let m_url = format!("https://m.weibo.cn/api/container/getIndex?containerid={mobile_cid}");
    if let Ok(resp) = apply_weibo_mobile_headers(state.http().get(&m_url), cookie.as_deref(), &site_url)
        .timeout(Duration::from_secs(10))
        .send()
        .await
    {
        if resp.status().is_success() {
            if let Ok(v) = resp.json::<Value>().await {
                let mut cards = v
                    .pointer("/data/cards")
                    .and_then(Value::as_array)
                    .cloned()
                    .unwrap_or_default();
                let mut flat_cards: Vec<Value> = Vec::new();
                for c in cards.drain(..) {
                    if c.get("mblog").is_some() {
                        flat_cards.push(c);
                    } else if let Some(grp) = c.get("card_group").and_then(Value::as_array) {
                        for g in grp {
                            if g.get("mblog").is_some() {
                                flat_cards.push(g.clone());
                            }
                        }
                    }
                }
                if !flat_cards.is_empty() {
                    hydrate_weibo_mobile_longtext(state, cookie.as_deref(), &mut flat_cards).await;
                    let topic_name = v
                        .pointer("/data/pageInfo/page_title")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .unwrap_or(container_id)
                        .trim_matches('#')
                        .to_string();
                    let avatar = v
                        .pointer("/data/pageInfo/portrait")
                        .and_then(Value::as_str)
                        .filter(|s| !s.is_empty())
                        .map(|u| proxy_if_needed(state, u));
                    let articles = parse_weibo_cards_json(
                        state,
                        feed_id,
                        "",
                        &topic_name,
                        avatar.clone(),
                        &flat_cards,
                    );
                    if !articles.is_empty() {
                        return Ok((topic_name, avatar, site_url, articles));
                    }
                }
            }
        } else {
            errs.push(format!("m.weibo.cn HTTP {}", resp.status().as_u16()));
        }
    }

    Err(anyhow!(
        "无法读取该微博超话（{}）。请先登录微博后重试。",
        if errs.is_empty() { "接口暂不可用".to_string() } else { errs.join("；") }
    ))
}

async fn fetch_single_weibo_article(state: &SipState, post_id: &str) -> Result<RssArticle> {
    let cookie = get_secret(state, KEY_WEIBO_COOKIE);
    let feed_id = format!("preview-clip:wb:{post_id}");

    if let Some(ref c) = cookie {
        let url = format!("https://weibo.com/ajax/statuses/show?id={post_id}&locale=zh-CN");
        if let Ok(resp) = apply_weibo_desktop_headers(state.http().get(&url), c, "https://weibo.com/")
            .timeout(Duration::from_secs(8))
            .send()
            .await
        {
            if resp.status().is_success() {
                if let Ok(item) = resp.json::<Value>().await {
                    if item.get("id").is_some() || item.get("idstr").is_some() {
                        let mut list = vec![item];
                        hydrate_weibo_desktop_longtext(state, c, &mut list).await;
                        let (_, _, mut arts) = parse_weibo_desktop_ajax_list(
                            |u| proxy_if_needed(state, u),
                            &feed_id,
                            "",
                            "微博博主",
                            None,
                            &list,
                        );
                        if let Some(art) = arts.pop() {
                            return Ok(art);
                        }
                    }
                }
            }
        }
    }

    let m_url = format!("https://m.weibo.cn/statuses/show?id={post_id}");
    if let Ok(resp) = apply_weibo_mobile_headers(
        state.http().get(&m_url),
        cookie.as_deref(),
        &format!("https://m.weibo.cn/detail/{post_id}"),
    )
    .timeout(Duration::from_secs(8))
    .send()
    .await
    {
        if resp.status().is_success() {
            if let Ok(v) = resp.json::<Value>().await {
                if let Some(mblog) = v.get("data").filter(|d| d.get("id").is_some() || d.get("mid").is_some()) {
                    let mut cards = vec![json!({ "card_type": 9, "mblog": mblog })];
                    hydrate_weibo_mobile_longtext(state, cookie.as_deref(), &mut cards).await;
                    let mut arts = parse_weibo_cards_json(
                        state,
                        &feed_id,
                        "",
                        "微博博主",
                        None,
                        &cards,
                    );
                    if let Some(art) = arts.pop() {
                        return Ok(art);
                    }
                }
            }
        }
    }

    Err(anyhow!("未能读取该条微博内容，可能需要先登录微博后重试。"))
}

pub(crate) async fn clip_weibo_single_post(
    state: &SipState,
    raw_url: &str,
    post_id: &str,
) -> Result<Value> {
    let mut article = fetch_single_weibo_article(state, post_id).await?;
    article.id = format!("clip:wb:{post_id}");
    if article.link.is_empty() {
        article.link = raw_url.to_string();
    }
    let author_name = article.source_name.clone();
    let uid = article
        .social_meta_json
        .as_deref()
        .and_then(|s| serde_json::from_str::<SocialPostMeta>(s).ok())
        .and_then(|m| m.handle.strip_prefix("uid:").map(String::from))
        .filter(|s| !s.is_empty() && s.chars().all(|c| c.is_ascii_digit()));
    let author_feed_url = uid.map(|u| format!("https://weibo.com/u/{u}"));
    state.cache_preview_article(article.clone());
    Ok(json!({
        "article": article,
        "authorFeedUrl": author_feed_url,
        "authorName": author_name,
        "platform": "weibo",
    }))
}

pub async fn resolve_weibo_video_for_post(state: &SipState, input: &str) -> Result<Value> {
    let trimmed = input.trim();
    let post_id = extract_weibo_post_id_from_url(trimmed)
        .or_else(|| {
            if !trimmed.is_empty() && trimmed.chars().all(|c| c.is_ascii_alphanumeric()) {
                Some(trimmed.to_string())
            } else {
                None
            }
        })
        .ok_or_else(|| anyhow!("无法从链接中识别微博动态 ID"))?;
    let article = fetch_single_weibo_article(state, &post_id).await?;
    let video_url = article
        .video_url
        .filter(|s| !s.trim().is_empty())
        .ok_or_else(|| anyhow!("该条微博未包含可解析的视频流"))?;
    Ok(json!({
        "url": video_url,
        "rawUrl": video_url,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extracts_weibo_post_ids_and_supertopic_containers() {
        assert_eq!(
            extract_weibo_post_id_from_url("https://weibo.com/1749127163/PcAbCdEfG"),
            Some("PcAbCdEfG".to_string())
        );
        assert_eq!(
            extract_weibo_post_id_from_url("https://m.weibo.cn/detail/5123456789012345"),
            Some("5123456789012345".to_string())
        );
        assert_eq!(
            extract_weibo_post_id_from_url("https://weibo.com/u/1749127163"),
            None
        );
        assert_eq!(
            extract_weibo_post_id_from_url("https://weibo.com/1749127163/profile"),
            None
        );
        assert_eq!(
            extract_weibo_supertopic_id("https://weibo.com/p/100808b46d02f6f05bc811e"),
            Some("100808b46d02f6f05bc811e".to_string())
        );
        assert_eq!(
            extract_weibo_supertopic_id("weibo:topic:100808abc123456"),
            Some("100808abc123456".to_string())
        );
    }

    #[test]
    fn parses_weibo_following_users_topics_and_desktop_search() {
        let raw_users = vec![json!({
            "idstr": "1749127163",
            "screen_name": "雷军",
            "description": "小米创办人",
            "avatar_hd": "https://tvax1.sinaimg.cn/a.jpg",
            "followers_count": 25_000_000
        })];
        let users = parse_weibo_following_users(|u| u.to_string(), &raw_users);
        assert_eq!(users.len(), 1);
        assert_eq!(users[0].id, "wb:1749127163");
        assert_eq!(users[0].input_url, "https://weibo.com/u/1749127163");
        assert_eq!(users[0].followers.as_deref(), Some("2500.0万 关注"));

        let raw_topics = vec![json!({
            "oid": "1022:100808abc123456",
            "topic_name": "#人工智能#",
            "desc": "AI 讨论超话",
            "pic": "https://wx1.sinaimg.cn/t.jpg"
        })];
        let topics = parse_weibo_subscribed_topics(|u| u.to_string(), &raw_topics);
        assert_eq!(topics.len(), 1);
        assert_eq!(topics[0].name, "人工智能");
        assert_eq!(topics[0].input_url, "https://weibo.com/p/100808abc123456");

        let search_payload = json!({
            "ok": 1,
            "data": {
                "users": raw_users,
                "topics": raw_topics
            }
        });
        let hits = parse_weibo_desktop_search(|u| u.to_string(), &search_payload);
        assert_eq!(hits.len(), 2);
        assert_eq!(hits[0].category, "微博搜索");
        assert_eq!(hits[1].category, "微博超话");
    }

    #[test]
    fn parses_weibo_home_window_config_and_rejects_guest_html() {
        let html = r#"<html><script>window.$CONFIG = {"uid":1620605960,"user":{"idstr":"1620605960","screen_name":"向阳乔木","avatar_hd":"https://tva1.sinaimg.cn/a.jpg?a=1;b=2"}};</script></html>"#;
        let acct = parse_weibo_home_config(html).expect("should parse logged-in $CONFIG");
        assert_eq!(acct.uid, "1620605960");
        assert_eq!(acct.screen_name, "向阳乔木");
        assert_eq!(acct.avatar.as_deref(), Some("https://tva1.sinaimg.cn/a.jpg?a=1;b=2"));

        assert!(parse_weibo_home_config("<html><title>Sina Visitor System</title></html>").is_none());
        assert!(parse_weibo_home_config(r#"<script>window.$CONFIG = {"uid":0,"user":{}};</script>"#).is_none());
    }

    #[test]
    fn detects_weibo_longtext_variants_and_parses_mobile_render_data() {
        assert!(weibo_obj_needs_longtext(&json!({ "isLongText": true, "text_raw": "abc" })));
        assert!(weibo_obj_needs_longtext(&json!({ "isLongText": 1, "text_raw": "abc" })));
        assert!(weibo_obj_needs_longtext(&json!({ "continue_tag": { "title": "全文" }, "text_raw": "abc" })));
        assert!(weibo_obj_needs_longtext(&json!({ "text": "前段内容...<a href=\"/status/1\">展开</a>" })));
        assert!(weibo_obj_needs_longtext(&json!({ "text_raw": "前段内容...全文" })));
        assert!(weibo_obj_needs_longtext(&json!({ "textLength": 420, "text_raw": "这是一段被截断的微博正文" })));

        assert!(!weibo_obj_needs_longtext(&json!({
            "_sip_hydrated": true,
            "isLongText": true,
            "text_raw": "已展开"
        })));
        assert!(!weibo_obj_needs_longtext(&json!({
            "isLongText": true,
            "longText": { "longTextContent": "内嵌完整长文内容<br/>第二段" }
        })));
        assert_eq!(
            extract_embedded_weibo_longtext(&json!({
                "longText": { "longTextContent": "第一段<br/>第二段" }
            }))
            .as_deref(),
            Some("第一段\n第二段")
        );

        let detail_html = r#"<html><script>var $render_data = [{"status":{"id":"5001","longText":{"longTextContent":"完整第一段<br />完整第二段 <a href=\"https://example.com\">网页链接</a>"}}}][0];</script></html>"#;
        let parsed = parse_weibo_mobile_detail_render_data(detail_html).expect("should parse $render_data");
        assert!(parsed.contains("完整第一段\n完整第二段"));
        assert!(parsed.contains("https://example.com"));
    }

    #[test]
    fn detects_legacy_truncated_weibo_articles_accurately() {
        let base_art = |content: &str, meta_json: Option<String>| RssArticle {
            id: "social:wb:5001".into(),
            source_id: "social:1".into(),
            source_name: "水晶苍蝇拍".into(),
            origin: "social".into(),
            title: "t".into(),
            title_zh: None,
            summary: String::new(),
            link: "https://weibo.com/123456/AbCdEf".into(),
            image: None,
            audio_url: None,
            video_url: None,
            published: None,
            published_ts: 1,
            content_html: Some(plain_social_text_to_html(content)),
            rewrite_title: None,
            rewrite_body: None,
            translation_md: None,
            is_read: false,
            is_bookmarked: false,
            has_rewrite: false,
            has_translation: false,
            local_path: None,
            labels: vec![],
            doc_note: None,
            triage_status: String::new(),
            reading_minutes: 1,
            highlight_count: 0,
            social_meta_json: meta_json,
        };

        // Screenshot 1 exact mid-sentence 140-char cutoff
        let screenshot_snippet = "有网友问，人活一辈子的意义是什么？我个人认为，就是充分的体验。这种体验包括了我们从小到大的生理变化，包括了从家庭到社会的角色变化；包括了亲情爱情友情、欢喜失望悲伤等等心灵感受；包括了你一生去过的地方，见过的风情和人间百态；包括了神奇的大自然赐予我们的一切，包括了人类智慧和审美凝结";
        assert!(needs_weibo_longtext_hydration(&base_art(screenshot_snippet, None)));

        // Explicit truncated flag
        let meta_trunc = serde_json::to_string(&SocialPostMeta {
            platform: "weibo".into(),
            truncated: true,
            ..Default::default()
        })
        .ok();
        assert!(needs_weibo_longtext_hydration(&base_art("短截断", meta_trunc)));

        // Already checked short post ending without punctuation should not loop
        let meta_checked = serde_json::to_string(&SocialPostMeta {
            platform: "weibo".into(),
            longtext_checked: true,
            ..Default::default()
        })
        .ok();
        assert!(!needs_weibo_longtext_hydration(&base_art(screenshot_snippet, meta_checked)));

        // Short complete post ending with period should not trigger unnecessary network fetch
        assert!(!needs_weibo_longtext_hydration(&base_art("今天天气不错，出门散散步。", None)));
    }
}
