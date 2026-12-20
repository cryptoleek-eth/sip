/**
 * [INPUT]: depends on crate::http_client, crate::wk_cookies, crate::state::SipState, subcast_core::{db, model, transcript}, and serde_json
 * [OUTPUT]: exports Bilibili native engine (WBI signing, auth/nav status, followings import, uploader/video search, uploader show & single video fetch, proxied MP4 video stream, audio download for ASR, and official/AI subtitle fetch)
 * [POS]: Native Bilibili media & discovery backend in ext/sip-native, bridging Bilibili into Sip's MediaWorkspace (SubCast DB) with zero RSSHub dependency
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use crate::http_client::{client as shared_http_client, stream_client as shared_stream_client};
use crate::state::SipState;
use crate::wk_cookies;
use anyhow::{Context, Result, anyhow};
use once_cell::sync::Lazy;
use parking_lot::Mutex;
use regex::Regex;
use serde_json::{Value, json};
use std::collections::{BTreeMap, HashSet};
use std::path::Path;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use subcast_core::db;
use subcast_core::model::{Episode, Segment, Show, Transcript};

pub const BILI_VIDEO_PREFIX: &str = "bili:";
const BILI_UA: &str = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const BILI_REFERER: &str = "https://www.bilibili.com/";
const BILI_UPOS_MIRRORS: &[&str] = &[
    "upos-sz-mirrorali.bilivideo.com",
    "upos-sz-mirrorcos.bilivideo.com",
    "upos-sz-estgcos.bilivideo.com",
];

const MIXIN_KEY_ENC_TAB: [usize; 32] = [
    46, 47, 18, 2, 53, 8, 23, 32, 15, 50, 10, 31, 58, 3, 45, 35, 27, 43, 5, 49, 33, 9, 42, 19,
    29, 28, 14, 39, 12, 38, 41, 13,
];

#[derive(Clone)]
struct CachedWbi {
    mixin_key: String,
    fetched_at: Instant,
}

#[derive(Clone)]
struct CachedBuvid {
    cookie: String,
    fetched_at: Instant,
}

static WBI_CACHE: Lazy<Mutex<Option<CachedWbi>>> = Lazy::new(|| Mutex::new(None));
static BUVID_CACHE: Lazy<Mutex<Option<CachedBuvid>>> = Lazy::new(|| Mutex::new(None));
static RE_BV: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"(?i)\b(BV[0-9A-Za-z]{10})\b").expect("valid bv regex"));
static RE_SPACE_UID: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"(?i)space\.bilibili\.com/(\d+)").expect("valid space uid regex"));
static RE_HTML_TAG: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"<[^>]+>").expect("valid html tag regex"));

pub fn strip_bili_video_id(video_id: &str) -> Option<&str> {
    video_id
        .trim()
        .strip_prefix(BILI_VIDEO_PREFIX)
        .filter(|s| !s.is_empty())
}

pub fn make_bili_video_id(bvid: &str) -> String {
    format!("{BILI_VIDEO_PREFIX}{}", bvid.trim())
}

pub fn parse_bilibili_bvid(input: &str) -> Option<String> {
    let trimmed = input.trim();
    if let Some(rest) = strip_bili_video_id(trimmed) {
        return RE_BV.captures(rest).map(|c| c[1].to_string());
    }
    RE_BV.captures(trimmed).map(|c| c[1].to_string())
}

pub fn parse_bilibili_uid(input: &str) -> Option<String> {
    let trimmed = input.trim();
    if let Some(uid) = trimmed.strip_prefix("bilibili:uid:") {
        let clean = uid.trim();
        if !clean.is_empty() && clean.chars().all(|c| c.is_ascii_digit()) {
            return Some(clean.to_string());
        }
    }
    RE_SPACE_UID.captures(trimmed).map(|c| c[1].to_string())
}

pub fn is_bilibili_media_input(input: &str) -> bool {
    let low = input.trim().to_ascii_lowercase();
    low.contains("bilibili.com")
        || low.contains("b23.tv")
        || low.starts_with("bili:")
        || low.starts_with("bilibili:uid:")
        || (low.starts_with("bv") && input.trim().len() == 12 && parse_bilibili_bvid(input).is_some())
}

pub fn uploader_feed_url(mid: &str) -> String {
    format!("https://space.bilibili.com/{}", mid.trim())
}

pub fn video_web_url(bvid: &str) -> String {
    format!("https://www.bilibili.com/video/{}", bvid.trim())
}

fn normalize_https(url: &str) -> String {
    let u = url.trim();
    if u.starts_with("//") {
        format!("https:{u}")
    } else if let Some(rest) = u.strip_prefix("http://") {
        format!("https://{rest}")
    } else {
        u.to_string()
    }
}

fn proxy_bili_image(state: &SipState, raw: &str) -> Option<String> {
    let norm = normalize_https(raw);
    if norm.is_empty() {
        return None;
    }
    Some(state.book_server.proxy_image_url(&norm))
}

fn strip_html_tags(raw: &str) -> String {
    let no_tags = RE_HTML_TAG.replace_all(raw, "");
    no_tags
        .replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .trim()
        .to_string()
}

fn parse_duration_text(raw: &str) -> Option<i64> {
    let parts: Vec<i64> = raw
        .trim()
        .split(':')
        .filter_map(|p| p.trim().parse::<i64>().ok())
        .collect();
    match parts.as_slice() {
        [m, s] => Some(m * 60 + s),
        [h, m, s] => Some(h * 3600 + m * 60 + s),
        [s] => Some(*s),
        _ => None,
    }
}

fn short_hash(input: &str, len: usize) -> String {
    use sha2::{Digest, Sha256};
    let mut h = Sha256::new();
    h.update(input.as_bytes());
    let hex_str = hex::encode(h.finalize());
    hex_str[..len.min(hex_str.len())].to_string()
}

// ============================================================================
// Pure-Rust RFC 1321 MD5 (zero extra Cargo dependency, solely for Bilibili WBI)
// ============================================================================
fn md5_hex(input: &[u8]) -> String {
    const S: [u32; 64] = [
        7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 5, 9, 14, 20, 5, 9, 14, 20,
        5, 9, 14, 20, 5, 9, 14, 20, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
        6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
    ];
    const K: [u32; 64] = [
        0xd76aa478, 0xe8c7b756, 0x242070db, 0xc1bdceee, 0xf57c0faf, 0x4787c62a, 0xa8304613,
        0xfd469501, 0x698098d8, 0x8b44f7af, 0xffff5bb1, 0x895cd7be, 0x6b901122, 0xfd987193,
        0xa679438e, 0x49b40821, 0xf61e2562, 0xc040b340, 0x265e5a51, 0xe9b6c7aa, 0xd62f105d,
        0x02441453, 0xd8a1e681, 0xe7d3fbc8, 0x21e1cde6, 0xc33707d6, 0xf4d50d87, 0x455a14ed,
        0xa9e3e905, 0xfcefa3f8, 0x676f02d9, 0x8d2a4c8a, 0xfffa3942, 0x8771f681, 0x6d9d6122,
        0xfde5380c, 0xa4beea44, 0x4bdecfa9, 0xf6bb4b60, 0xbebfbc70, 0x289b7ec6, 0xeaa127fa,
        0xd4ef3085, 0x04881d05, 0xd9d4d039, 0xe6db99e5, 0x1fa27cf8, 0xc4ac5665, 0xf4292244,
        0x432aff97, 0xab9423a7, 0xfc93a039, 0x655b59c3, 0x8f0ccc92, 0xffeff47d, 0x85845dd1,
        0x6fa87e4f, 0xfe2ce6e0, 0xa3014314, 0x4e0811a1, 0xf7537e82, 0xbd3af235, 0x2ad7d2bb,
        0xeb86d391,
    ];
    let mut msg = input.to_vec();
    let bit_len = (msg.len() as u64).wrapping_mul(8);
    msg.push(0x80);
    while (msg.len() % 64) != 56 {
        msg.push(0);
    }
    msg.extend_from_slice(&bit_len.to_le_bytes());

    let (mut a0, mut b0, mut c0, mut d0): (u32, u32, u32, u32) =
        (0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476);

    for chunk in msg.chunks_exact(64) {
        let mut m = [0u32; 16];
        for (i, w) in m.iter_mut().enumerate() {
            let off = i * 4;
            *w = u32::from_le_bytes([chunk[off], chunk[off + 1], chunk[off + 2], chunk[off + 3]]);
        }
        let (mut a, mut b, mut c, mut d) = (a0, b0, c0, d0);
        for i in 0..64 {
            let (f, g) = match i {
                0..=15 => ((b & c) | ((!b) & d), i),
                16..=31 => ((d & b) | ((!d) & c), (5 * i + 1) % 16),
                32..=47 => (b ^ c ^ d, (3 * i + 5) % 16),
                _ => (c ^ (b | (!d)), (7 * i) % 16),
            };
            let tmp = d;
            d = c;
            c = b;
            let sum = a.wrapping_add(f).wrapping_add(K[i]).wrapping_add(m[g]);
            b = b.wrapping_add(sum.rotate_left(S[i]));
            a = tmp;
        }
        a0 = a0.wrapping_add(a);
        b0 = b0.wrapping_add(b);
        c0 = c0.wrapping_add(c);
        d0 = d0.wrapping_add(d);
    }

    let mut out = [0u8; 16];
    out[0..4].copy_from_slice(&a0.to_le_bytes());
    out[4..8].copy_from_slice(&b0.to_le_bytes());
    out[8..12].copy_from_slice(&c0.to_le_bytes());
    out[12..16].copy_from_slice(&d0.to_le_bytes());
    hex::encode(out)
}

fn extract_wbi_stem(url: &str) -> String {
    let fname = url.rsplit('/').next().unwrap_or("");
    fname.split('.').next().unwrap_or("").to_string()
}

pub(crate) fn compute_mixin_key(img_url: &str, sub_url: &str) -> String {
    let raw = format!("{}{}", extract_wbi_stem(img_url), extract_wbi_stem(sub_url));
    let bytes = raw.as_bytes();
    let mut out = String::with_capacity(32);
    for &idx in &MIXIN_KEY_ENC_TAB {
        if let Some(&b) = bytes.get(idx) {
            out.push(b as char);
        }
    }
    out
}

pub(crate) fn sign_wbi_query(params: &[(&str, String)], mixin_key: &str, wts: u64) -> String {
    let mut map: BTreeMap<String, String> = BTreeMap::new();
    for (k, v) in params {
        let filtered: String = v
            .chars()
            .filter(|c| !matches!(c, '!' | '\'' | '(' | ')' | '*'))
            .collect();
        map.insert((*k).to_string(), filtered);
    }
    map.insert("wts".to_string(), wts.to_string());
    let query = map
        .iter()
        .map(|(k, v)| format!("{}={}", urlencoding::encode(k), urlencoding::encode(v)))
        .collect::<Vec<_>>()
        .join("&");
    let w_rid = md5_hex(format!("{query}{mixin_key}").as_bytes());
    format!("{query}&w_rid={w_rid}")
}

// ============================================================================
// HTTP & Cookie Session Helpers
// ============================================================================
async fn ensure_guest_buvid() -> Option<String> {
    if let Some(cached) = BUVID_CACHE.lock().clone() {
        if cached.fetched_at.elapsed() < Duration::from_secs(3600) {
            return Some(cached.cookie);
        }
    }
    let client = shared_http_client();
    let resp = client
        .get("https://api.bilibili.com/x/frontend/finger/spi")
        .header("User-Agent", BILI_UA)
        .header("Referer", BILI_REFERER)
        .timeout(Duration::from_secs(8))
        .send()
        .await
        .ok()?;
    let val: Value = resp.json().await.ok()?;
    let b3 = val["data"]["b_3"].as_str().unwrap_or("").trim();
    let b4 = val["data"]["b_4"].as_str().unwrap_or("").trim();
    if b3.is_empty() {
        return None;
    }
    let cookie = if b4.is_empty() {
        format!("buvid3={b3}")
    } else {
        format!("buvid3={b3}; buvid4={b4}")
    };
    *BUVID_CACHE.lock() = Some(CachedBuvid {
        cookie: cookie.clone(),
        fetched_at: Instant::now(),
    });
    Some(cookie)
}

async fn effective_cookie_header() -> Option<String> {
    if let Some(cookie) = wk_cookies::extract_bilibili_cookie() {
        if cookie.contains("buvid3=") {
            return Some(cookie);
        }
        if let Some(buvid) = ensure_guest_buvid().await {
            return Some(format!("{cookie}; {buvid}"));
        }
        return Some(cookie);
    }
    ensure_guest_buvid().await
}

async fn bili_get_json(url: &str) -> Result<Value> {
    let client = shared_http_client();
    let mut req = client
        .get(url)
        .header("User-Agent", BILI_UA)
        .header("Referer", BILI_REFERER)
        .header("Origin", "https://www.bilibili.com")
        .header("Accept", "application/json, text/plain, */*")
        .timeout(Duration::from_secs(15));
    if let Some(cookie) = effective_cookie_header().await {
        req = req.header("Cookie", cookie);
    }
    let resp = req.send().await.context("请求 B 站接口失败")?;
    let status = resp.status();
    let text = resp.text().await.unwrap_or_default();
    if status.as_u16() == 412 {
        // Fallback to offscreen WKWebView (real Safari TLS fingerprint + shared WebKit cookies)
        if let Some(val) = wk_cookies::fetch_page_via_wkwebview(
            url,
            "document.body ? document.body.innerText : ''",
            10_000,
        ) {
            if val.is_object() {
                return Ok(val);
            }
            if let Some(raw) = val.as_str() {
                if let Ok(parsed) = serde_json::from_str::<Value>(raw) {
                    return Ok(parsed);
                }
            }
        }
    }
    if !status.is_success() {
        return Err(anyhow!(
            "B 站接口返回 HTTP {}（{}）",
            status.as_u16(),
            if status.as_u16() == 412 {
                "触发风控校验，请先登录 B 站账号"
            } else {
                "请稍后重试"
            }
        ));
    }
    serde_json::from_str::<Value>(&text)
        .with_context(|| format!("解析 B 站响应失败（前 120 字节：{}）", &text[..text.len().min(120)]))
}

async fn ensure_wbi_mixin_key() -> Result<String> {
    if let Some(cached) = WBI_CACHE.lock().clone() {
        if cached.fetched_at.elapsed() < Duration::from_secs(1800) {
            return Ok(cached.mixin_key);
        }
    }
    let nav = bili_get_json("https://api.bilibili.com/x/web-interface/nav").await?;
    let img = nav["data"]["wbi_img"]["img_url"].as_str().unwrap_or("");
    let sub = nav["data"]["wbi_img"]["sub_url"].as_str().unwrap_or("");
    let mixin_key = compute_mixin_key(img, sub);
    if mixin_key.len() < 32 {
        return Err(anyhow!("未能获取 B 站 WBI 签名密钥"));
    }
    *WBI_CACHE.lock() = Some(CachedWbi {
        mixin_key: mixin_key.clone(),
        fetched_at: Instant::now(),
    });
    Ok(mixin_key)
}

async fn bili_wbi_get(base_url: &str, params: &[(&str, String)]) -> Result<Value> {
    let key = ensure_wbi_mixin_key().await?;
    let wts = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let qs = sign_wbi_query(params, &key, wts);
    let full = format!("{base_url}?{qs}");
    bili_get_json(&full).await
}

pub async fn resolve_short_url(input: &str) -> String {
    let trimmed = input.trim();
    if !trimmed.to_ascii_lowercase().contains("b23.tv") {
        return trimmed.to_string();
    }
    let url = if trimmed.starts_with("http://") || trimmed.starts_with("https://") {
        trimmed.to_string()
    } else {
        format!("https://{trimmed}")
    };
    let client = shared_http_client();
    match client
        .get(&url)
        .header("User-Agent", BILI_UA)
        .timeout(Duration::from_secs(10))
        .send()
        .await
    {
        Ok(resp) => resp.url().to_string(),
        Err(_) => url,
    }
}

// ============================================================================
// Auth Status & Followings Import
// ============================================================================
pub async fn auth_status(state: &SipState) -> Result<Value> {
    let has_cookie = wk_cookies::bilibili_signed_in();
    if !has_cookie {
        return Ok(json!({
            "signedIn": false,
            "mid": Value::Null,
            "uname": Value::Null,
            "face": Value::Null,
        }));
    }
    match bili_get_json("https://api.bilibili.com/x/web-interface/nav").await {
        Ok(nav) => {
            let is_login = nav["data"]["isLogin"].as_bool().unwrap_or(false);
            if !is_login {
                return Ok(json!({
                    "signedIn": false,
                    "mid": Value::Null,
                    "uname": Value::Null,
                    "face": Value::Null,
                }));
            }
            let mid = nav["data"]["mid"].as_i64().map(|n| n.to_string());
            let uname = nav["data"]["uname"].as_str().map(str::to_string);
            let face = nav["data"]["face"]
                .as_str()
                .and_then(|u| proxy_bili_image(state, u));
            Ok(json!({
                "signedIn": true,
                "mid": mid,
                "uname": uname,
                "face": face,
            }))
        }
        Err(_) => Ok(json!({
            "signedIn": true,
            "mid": Value::Null,
            "uname": Value::Null,
            "face": Value::Null,
        })),
    }
}

pub fn logout() -> Value {
    let cleared = wk_cookies::clear_platform_wk_cookies("bilibili");
    *WBI_CACHE.lock() = None;
    json!({ "ok": true, "signedIn": false, "cleared": cleared })
}

fn subscribed_bili_mids(state: &SipState) -> HashSet<String> {
    db::list_shows(&state.subcast.db.lock())
        .unwrap_or_default()
        .into_iter()
        .filter_map(|s| parse_bilibili_uid(&s.feed_url))
        .collect()
}

pub async fn list_followings(state: &SipState, page: usize, page_size: usize) -> Result<Value> {
    if !wk_cookies::bilibili_signed_in() {
        return Err(anyhow!("请先登录 B 站账号后再导入关注列表"));
    }
    let nav = bili_get_json("https://api.bilibili.com/x/web-interface/nav").await?;
    if !nav["data"]["isLogin"].as_bool().unwrap_or(false) {
        return Err(anyhow!("B 站登录态已过期，请重新登录"));
    }
    let mid = nav["data"]["mid"]
        .as_i64()
        .ok_or_else(|| anyhow!("未能读取当前 B 站用户 UID"))?;
    let pn = page.max(1);
    let ps = page_size.clamp(10, 50);
    let url = format!(
        "https://api.bilibili.com/x/relation/followings?vmid={mid}&pn={pn}&ps={ps}&order=desc"
    );
    let resp = bili_get_json(&url).await?;
    let code = resp["code"].as_i64().unwrap_or(-1);
    if code != 0 {
        let msg = resp["message"].as_str().unwrap_or("获取关注列表失败");
        return Err(anyhow!("B 站关注列表请求失败：{msg}（code {code}）"));
    }
    let subscribed = subscribed_bili_mids(state);
    let total = resp["data"]["total"].as_i64().unwrap_or(0);
    let list = resp["data"]["list"]
        .as_array()
        .cloned()
        .unwrap_or_default();
    let items: Vec<Value> = list
        .into_iter()
        .filter_map(|u| {
            let uid = u["mid"].as_i64()?.to_string();
            let uname = u["uname"].as_str().unwrap_or("").trim().to_string();
            if uname.is_empty() {
                return None;
            }
            let sign = u["sign"].as_str().unwrap_or("").trim().to_string();
            let face = u["face"]
                .as_str()
                .and_then(|f| proxy_bili_image(state, f));
            Some(json!({
                "id": uid,
                "title": uname,
                "author": format!("UID {uid}"),
                "intro": sign,
                "cover": face,
                "feedUrl": uploader_feed_url(&uid),
                "source": "bilibili",
                "subscribed": subscribed.contains(&uid),
            }))
        })
        .collect();
    let has_more = ((pn * ps) as i64) < total && !items.is_empty();
    Ok(json!({
        "items": items,
        "total": total,
        "page": pn,
        "hasMore": has_more,
    }))
}

// ============================================================================
// Live Search (Uploaders & Videos)
// ============================================================================
pub async fn search(state: &SipState, query: &str, mode: &str, limit: usize) -> Result<Value> {
    let q = query.trim();
    if q.is_empty() {
        return Ok(json!({ "results": [], "signedIn": wk_cookies::bilibili_signed_in() }));
    }
    let signed_in = wk_cookies::bilibili_signed_in();
    let max_items = limit.clamp(1, 30);
    let subscribed = subscribed_bili_mids(state);

    if mode == "video" {
        let resp = bili_wbi_get(
            "https://api.bilibili.com/x/web-interface/wbi/search/type",
            &[
                ("search_type", "video".into()),
                ("keyword", q.into()),
                ("page", "1".into()),
                ("page_size", max_items.to_string()),
            ],
        )
        .await?;
        let code = resp["code"].as_i64().unwrap_or(-1);
        if code != 0 {
            let msg = resp["message"].as_str().unwrap_or("搜索失败");
            return Err(anyhow!("B 站视频搜索失败：{msg}"));
        }
        let rows = resp["data"]["result"]
            .as_array()
            .cloned()
            .unwrap_or_default();
        let results: Vec<Value> = rows
            .into_iter()
            .take(max_items)
            .filter_map(|r| {
                let bvid = r["bvid"].as_str()?.trim().to_string();
                if bvid.is_empty() {
                    return None;
                }
                let title = strip_html_tags(r["title"].as_str().unwrap_or(""));
                let author = r["author"].as_str().unwrap_or("B 站 UP 主").trim().to_string();
                let desc = strip_html_tags(r["description"].as_str().unwrap_or(""));
                let cover = r["pic"]
                    .as_str()
                    .and_then(|u| proxy_bili_image(state, u));
                let dur_sec = r["duration"].as_str().and_then(parse_duration_text);
                let play = r["play"].as_i64();
                let pubdate = r["pubdate"].as_i64();
                let mid = r["mid"].as_i64().map(|n| n.to_string());
                Some(json!({
                    "kind": "video",
                    "videoId": make_bili_video_id(&bvid),
                    "bvid": bvid,
                    "title": title,
                    "author": author,
                    "authorUrl": mid.as_deref().map(uploader_feed_url),
                    "intro": desc,
                    "cover": cover,
                    "feedUrl": video_web_url(&bvid),
                    "duration": dur_sec,
                    "views": play,
                    "publishedAt": pubdate.map(|s| s * 1000),
                    "source": "bilibili",
                    "isVideo": true,
                    "subscribed": false,
                }))
            })
            .collect();
        return Ok(json!({
            "results": results,
            "signedIn": signed_in,
        }));
    }

    // Default: uploader (bili_user) search
    let resp = bili_wbi_get(
        "https://api.bilibili.com/x/web-interface/wbi/search/type",
        &[
            ("search_type", "bili_user".into()),
            ("keyword", q.into()),
            ("page", "1".into()),
            ("page_size", max_items.to_string()),
        ],
    )
    .await?;
    let code = resp["code"].as_i64().unwrap_or(-1);
    if code != 0 {
        let msg = resp["message"].as_str().unwrap_or("搜索失败");
        return Err(anyhow!("B 站 UP 主搜索失败：{msg}"));
    }
    let rows = resp["data"]["result"]
        .as_array()
        .cloned()
        .unwrap_or_default();
    let results: Vec<Value> = rows
        .into_iter()
        .take(max_items)
        .filter_map(|r| {
            let uid = r["mid"].as_i64()?.to_string();
            let uname = strip_html_tags(r["uname"].as_str().unwrap_or(""));
            if uname.is_empty() {
                return None;
            }
            let sign = r["usign"].as_str().unwrap_or("").trim().to_string();
            let fans = r["fans"].as_i64().unwrap_or(0);
            let videos = r["videos"].as_i64();
            let cover = r["upic"]
                .as_str()
                .and_then(|u| proxy_bili_image(state, u));
            let author_line = if fans > 0 {
                format!("{} 粉丝", format_count_zh(fans))
            } else {
                format!("UID {uid}")
            };
            Some(json!({
                "kind": "channel",
                "title": uname,
                "author": author_line,
                "intro": sign,
                "cover": cover,
                "feedUrl": uploader_feed_url(&uid),
                "episodes": videos,
                "followers": fans,
                "source": "bilibili",
                "isVideo": true,
                "subscribed": subscribed.contains(&uid),
            }))
        })
        .collect();
    Ok(json!({
        "results": results,
        "signedIn": signed_in,
    }))
}

fn format_count_zh(n: i64) -> String {
    if n >= 10_000 {
        format!("{:.1}万", n as f64 / 10_000.0)
    } else {
        n.to_string()
    }
}

// ============================================================================
// Uploader Show & Single Video Fetch (Into SubCast DB)
// ============================================================================
pub async fn fetch_uploader_show(state: &SipState, mid: &str) -> Result<(Show, Vec<Episode>)> {
    let uid = mid.trim();
    let feed_url = uploader_feed_url(uid);
    let show_id = short_hash(&feed_url, 16);

    // 1. Fetch uploader card (lightweight, rarely rate-limited)
    let card_url = format!("https://api.bilibili.com/x/web-interface/card?mid={uid}");
    let card_res = bili_get_json(&card_url).await.ok();
    let card = card_res.as_ref().and_then(|v| v.get("data")).and_then(|d| d.get("card"));
    let mut name = card
        .and_then(|c| c["name"].as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("")
        .to_string();
    let cover = card
        .and_then(|c| c["face"].as_str())
        .and_then(|u| proxy_bili_image(state, u));
    let sign = card
        .and_then(|c| c["sign"].as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);

    // 2. Fetch latest videos via WBI space/arc/search (with dm_img_* anti-412 params)
    let arc = bili_wbi_get(
        "https://api.bilibili.com/x/space/wbi/arc/search",
        &[
            ("mid", uid.to_string()),
            ("ps", "30".into()),
            ("pn", "1".into()),
            ("order", "pubdate".into()),
            ("platform", "web".into()),
            ("web_location", "1550101".into()),
            ("dm_img_list", "[]".into()),
            ("dm_img_str", "V2ViR0w".into()),
            ("dm_cover_img_str", "QU5HTEUgKEFwcGxlLCBBTkdMRSBNZXRhbCBSZW5kZXJlcjogQXBwbGUgTTMsIFVuc3BlY2lmaWVkIFZlcnNpb24pR29vZ2xlIEluYy4gKEFwcGxl".into()),
            ("dm_img_inter", r#"{"ds":[],"wh":[0,0,0],"of":[0,0,0]}"#.into()),
        ],
    )
    .await?;
    let code = arc["code"].as_i64().unwrap_or(-1);
    if code != 0 {
        let msg = arc["message"].as_str().unwrap_or("拉取投稿失败");
        return Err(anyhow!(
            "拉取 B 站 UP 主投稿失败：{msg}{}",
            if !wk_cookies::bilibili_signed_in() {
                "（建议先登录 B 站账号）"
            } else {
                ""
            }
        ));
    }

    let vlist = arc["data"]["list"]["vlist"]
        .as_array()
        .cloned()
        .unwrap_or_default();
    if name.is_empty() {
        name = vlist
            .first()
            .and_then(|v| v["author"].as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .unwrap_or_else(|| format!("B站 UP 主 {uid}"));
    }

    let now_ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0);

    let show = Show {
        id: show_id.clone(),
        kind: "bilibili".into(),
        title: name.clone(),
        author: Some(name.clone()),
        cover: cover.clone(),
        feed_url: feed_url.clone(),
        link: Some(feed_url),
        description: sign,
        updated_at: now_ms,
        unplayed: 0,
        ..Default::default()
    };

    let mut episodes = Vec::with_capacity(vlist.len());
    for item in vlist {
        let Some(bvid) = item["bvid"].as_str().map(str::trim).filter(|s| !s.is_empty()) else {
            continue;
        };
        let guid = format!("bilibili:{bvid}");
        let ep_id = short_hash(&format!("{show_id}:{guid}"), 20);
        let title = item["title"].as_str().unwrap_or(bvid).trim().to_string();
        let desc = item["description"]
            .as_str()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        let pub_ms = item["created"].as_i64().map(|s| s * 1000);
        let dur_sec = item["length"].as_str().and_then(parse_duration_text);
        let thumb = item["pic"]
            .as_str()
            .and_then(|u| proxy_bili_image(state, u));
        episodes.push(Episode {
            id: ep_id,
            show_id: show_id.clone(),
            guid,
            title,
            published: pub_ms,
            duration: dur_sec.map(|s| s as f64),
            audio_url: None,
            video_id: Some(make_bili_video_id(bvid)),
            link: Some(video_web_url(bvid)),
            cover: thumb,
            notes: desc,
            transcript_url: None,
            transcript_type: None,
            progress: 0.0,
            has_transcript: false,
            show_title: Some(name.clone()),
            deep: false,
            watched_override: None,
            origin: String::new(),
            platform: Some("bilibili".into()),
            content_hash: None,
        });
    }

    if episodes.is_empty() {
        return Err(anyhow!("该 B 站 UP 主暂无公开视频投稿"));
    }
    Ok((show, episodes))
}

pub async fn fetch_single_video(state: &SipState, bvid: &str) -> Result<Episode> {
    let clean_bv = parse_bilibili_bvid(bvid).ok_or_else(|| anyhow!("无效的 B 站视频 BV 号"))?;
    let url = format!("https://api.bilibili.com/x/web-interface/view?bvid={clean_bv}");
    let resp = bili_get_json(&url).await?;
    let code = resp["code"].as_i64().unwrap_or(-1);
    if code != 0 {
        let msg = resp["message"].as_str().unwrap_or("获取视频详情失败");
        return Err(anyhow!("无法读取 B 站视频 {clean_bv}：{msg}"));
    }
    let data = &resp["data"];
    let title = data["title"].as_str().unwrap_or(&clean_bv).trim().to_string();
    let desc = data["desc"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let pub_ms = data["pubdate"].as_i64().map(|s| s * 1000);
    let dur_sec = data["duration"].as_i64();
    let thumb = data["pic"]
        .as_str()
        .and_then(|u| proxy_bili_image(state, u));
    let owner_name = data["owner"]["name"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let owner_face = data["owner"]["face"]
        .as_str()
        .and_then(|u| proxy_bili_image(state, u));
    let owner_mid = data["owner"]["mid"].as_i64().map(|n| n.to_string());

    let guid = format!("bilibili:{clean_bv}");
    {
        let conn = state.subcast.db.lock();
        if let Ok(Some(existing)) = db::find_subscribed_episode_by_guid(&conn, &guid) {
            return Ok(existing);
        }
    }

    let ep_id = short_hash(&format!("single:{guid}"), 20);
    let ep = Episode {
        id: ep_id.clone(),
        show_id: "single".into(),
        guid,
        title,
        published: pub_ms,
        duration: dur_sec.map(|s| s as f64),
        audio_url: None,
        video_id: Some(make_bili_video_id(&clean_bv)),
        link: Some(video_web_url(&clean_bv)),
        cover: thumb.or(owner_face),
        notes: desc,
        transcript_url: None,
        transcript_type: None,
        progress: 0.0,
        has_transcript: false,
        show_title: owner_name.clone(),
        deep: false,
        watched_override: None,
        origin: "link".into(),
        platform: Some("bilibili".into()),
        content_hash: None,
    };

    let mut conn = state.subcast.db.lock();
    db::upsert_episodes(&mut conn, std::slice::from_ref(&ep))?;
    if let Some(a) = owner_name.as_deref() {
        let _ = db::set_blob(&conn, &ep.id, "single-author", a);
    }
    if let Some(mid) = owner_mid.as_deref() {
        let _ = db::set_blob(&conn, &ep.id, "single-author-url", &uploader_feed_url(mid));
    }
    Ok(db::get_episode(&conn, &ep.id)?.unwrap_or(ep))
}

pub async fn preview_media_input(state: &SipState, raw_input: &str) -> Result<Value> {
    let resolved = resolve_short_url(raw_input).await;
    if let Some(bvid) = parse_bilibili_bvid(&resolved) {
        let ep = fetch_single_video(state, &bvid).await?;
        let show_title = ep.show_title.clone().unwrap_or_else(|| "B 站视频".into());
        return Ok(json!({
            "kind": "single",
            "show": {
                "id": "single",
                "kind": "bilibili",
                "title": show_title,
                "author": ep.show_title,
                "cover": ep.cover.clone(),
                "feedUrl": video_web_url(&bvid),
                "link": ep.link,
                "description": ep.notes,
            },
            "episodes": [ep],
            "subscribed": false,
            "episode": ep,
        }));
    }
    if let Some(uid) = parse_bilibili_uid(&resolved) {
        let (show, episodes) = fetch_uploader_show(state, &uid).await?;
        let preview = subcast_core::ops::keep_preview(&state.subcast, show, episodes)?;
        let subscribed = subscribed_bili_mids(state).contains(&uid);
        return Ok(json!({
            "kind": "show",
            "show": preview.show,
            "episodes": preview.episodes.into_iter().take(40).collect::<Vec<_>>(),
            "subscribed": subscribed,
        }));
    }
    Err(anyhow!("未能识别该 B 站链接，请提供 UP 主主页链接或 BV 视频链接"))
}

pub async fn subscribe_media_input(state: &SipState, raw_input: &str) -> Result<Value> {
    let resolved = resolve_short_url(raw_input).await;
    if let Some(bvid) = parse_bilibili_bvid(&resolved) {
        let ep = fetch_single_video(state, &bvid).await?;
        return Ok(json!({
            "show": Value::Null,
            "episode": ep,
        }));
    }
    if let Some(uid) = parse_bilibili_uid(&resolved) {
        let (show, episodes) = fetch_uploader_show(state, &uid).await?;
        let mut conn = state.subcast.db.lock();
        db::upsert_show(&mut conn, &show)?;
        db::upsert_episodes(&mut conn, &episodes)?;
        let saved = db::get_show(&conn, &show.id)?.unwrap_or(show);
        return Ok(json!({
            "show": saved,
            "episode": Value::Null,
        }));
    }
    Err(anyhow!("未能识别该 B 站链接，请提供 UP 主主页链接或 BV 视频链接"))
}

pub async fn refresh_uploader_show(state: &SipState, show: &Show) -> Result<Show> {
    let uid = parse_bilibili_uid(&show.feed_url)
        .ok_or_else(|| anyhow!("无效的 B 站 UP 主订阅地址：{}", show.feed_url))?;
    let (mut fresh_show, mut episodes) = fetch_uploader_show(state, &uid).await?;
    fresh_show.id = show.id.clone();
    for ep in &mut episodes {
        ep.show_id = show.id.clone();
    }
    let mut conn = state.subcast.db.lock();
    db::upsert_show(&mut conn, &fresh_show)?;
    db::upsert_episodes(&mut conn, &episodes)?;
    Ok(db::get_show(&conn, &show.id)?.unwrap_or(fresh_show))
}

// ============================================================================
// Video Playback Stream, Official/AI Subtitles & Audio Download for ASR
// ============================================================================
async fn fetch_video_cid_and_duration(bvid: &str) -> Result<(i64, Option<f64>)> {
    let url = format!("https://api.bilibili.com/x/web-interface/view?bvid={bvid}");
    let resp = bili_get_json(&url).await?;
    let code = resp["code"].as_i64().unwrap_or(-1);
    if code != 0 {
        let msg = resp["message"].as_str().unwrap_or("获取视频信息失败");
        return Err(anyhow!("读取 B 站视频信息失败：{msg}"));
    }
    let cid = resp["data"]["cid"]
        .as_i64()
        .or_else(|| resp["data"]["pages"][0]["cid"].as_i64())
        .ok_or_else(|| anyhow!("未找到该 B 站视频的 cid"))?;
    let dur = resp["data"]["duration"].as_f64();
    Ok((cid, dur))
}

fn is_upos_cdn_host(host: &str) -> bool {
    let h = host.to_ascii_lowercase();
    h.starts_with("upos-") && (h.ends_with(".bilivideo.com") || h.ends_with(".bilivideo.cn"))
}

fn is_edge_or_pcdn_host(host: &str) -> bool {
    let h = host.to_ascii_lowercase();
    h == "mcdn.bilivideo.cn"
        || h.ends_with(".mcdn.bilivideo.cn")
        || h == "szbdyd.com"
        || h.ends_with(".szbdyd.com")
        || (h.starts_with("cn-") && (h.ends_with(".bilivideo.com") || h.ends_with(".bilivideo.cn")))
}

fn rewrite_url_host(raw: &str, new_host: &str) -> Option<String> {
    let mut parsed = reqwest::Url::parse(raw).ok()?;
    parsed.set_host(Some(new_host)).ok()?;
    Some(parsed.to_string())
}

fn collect_durl_urls(durl0: &Value) -> Vec<String> {
    let mut out = Vec::new();
    if let Some(u) = durl0["url"].as_str().filter(|s| !s.is_empty()) {
        out.push(u.to_string());
    }
    if let Some(backups) = durl0["backup_url"].as_array() {
        for item in backups {
            if let Some(u) = item.as_str().filter(|s| !s.is_empty()) {
                out.push(u.to_string());
            }
        }
    }
    out
}

fn collect_dash_urls(item: &Value) -> Vec<String> {
    let mut out = Vec::new();
    if let Some(u) = item["baseUrl"]
        .as_str()
        .or_else(|| item["base_url"].as_str())
        .filter(|s| !s.is_empty())
    {
        out.push(u.to_string());
    }
    if let Some(backups) = item["backupUrl"]
        .as_array()
        .or_else(|| item["backup_url"].as_array())
    {
        for b in backups {
            if let Some(u) = b.as_str().filter(|s| !s.is_empty()) {
                out.push(u.to_string());
            }
        }
    }
    out
}

/// Orders Bilibili CDN candidates to prefer official UPOS backbone mirrors and avoid
/// flaky provincial edge/PCDN nodes (e.g. `cn-jsnt-ct-*`, `*.mcdn.bilivideo.cn`),
/// synthesizing UPOS mirror fallbacks when Bilibili only returns an edge `upgcxcode` URL.
pub(crate) fn build_ordered_cdn_candidates(raw_urls: &[String]) -> Vec<String> {
    let mut upos = Vec::new();
    let mut synthesized_upos = Vec::new();
    let mut normal = Vec::new();
    let mut edge = Vec::new();

    for raw in raw_urls {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            continue;
        }
        let Ok(parsed) = reqwest::Url::parse(trimmed) else {
            continue;
        };
        let host = parsed.host_str().unwrap_or("").to_ascii_lowercase();
        if is_upos_cdn_host(&host) {
            upos.push(trimmed.to_string());
        } else if is_edge_or_pcdn_host(&host) {
            if parsed.path().contains("/upgcxcode/") {
                for &mirror in BILI_UPOS_MIRRORS {
                    if let Some(rewritten) = rewrite_url_host(trimmed, mirror) {
                        synthesized_upos.push(rewritten);
                    }
                }
            }
            edge.push(trimmed.to_string());
        } else {
            normal.push(trimmed.to_string());
        }
    }

    let mut seen = HashSet::new();
    let mut ordered = Vec::with_capacity(
        upos.len() + synthesized_upos.len() + normal.len() + edge.len(),
    );
    for url in upos
        .into_iter()
        .chain(synthesized_upos)
        .chain(normal)
        .chain(edge)
    {
        if seen.insert(url.clone()) {
            ordered.push(url);
        }
    }
    ordered
}

async fn probe_bili_media_url(url: &str) -> bool {
    let client = shared_stream_client();
    let resp = client
        .get(url)
        .header("User-Agent", BILI_UA)
        .header("Referer", BILI_REFERER)
        .header("Origin", "https://www.bilibili.com")
        .header("Range", "bytes=0-1")
        .timeout(Duration::from_secs(4))
        .send()
        .await;
    match resp {
        Ok(r) => r.status().is_success() || r.status().as_u16() == 206,
        Err(_) => false,
    }
}

pub async fn resolve_video_stream(state: &SipState, video_id: &str) -> Result<Value> {
    let bvid = strip_bili_video_id(video_id)
        .ok_or_else(|| anyhow!("无效的 B 站视频 ID：{video_id}"))?;
    let (cid, duration) = fetch_video_cid_and_duration(bvid).await?;

    // Try progressive HTML5 MP4 (720p/1080p) first, then standard PC durl (which also returns backup_url UPOS mirrors).
    // Probe candidates in UPOS-first order so dead provincial edge/PCDN nodes never get handed to the player.
    let mut raw_url: Option<String> = None;
    let mut first_fallback: Option<String> = None;
    for params in [
        vec![
            ("bvid", bvid.to_string()),
            ("cid", cid.to_string()),
            ("qn", "80".into()),
            ("fnval", "1".into()),
            ("platform", "html5".into()),
            ("high_quality", "1".into()),
        ],
        vec![
            ("bvid", bvid.to_string()),
            ("cid", cid.to_string()),
            ("qn", "64".into()),
            ("fnval", "1".into()),
        ],
    ] {
        if let Ok(resp) = bili_wbi_get("https://api.bilibili.com/x/player/wbi/playurl", &params).await {
            if resp["code"].as_i64() == Some(0) {
                let raw_candidates = collect_durl_urls(&resp["data"]["durl"][0]);
                let ordered = build_ordered_cdn_candidates(&raw_candidates);
                if first_fallback.is_none() {
                    first_fallback = ordered.first().cloned();
                }
                for cand in ordered.iter().take(5) {
                    if probe_bili_media_url(cand).await {
                        raw_url = Some(cand.clone());
                        break;
                    }
                }
                if raw_url.is_some() {
                    break;
                }
            }
        }
    }

    let raw = raw_url.or(first_fallback).ok_or_else(|| {
        anyhow!(
            "未能解析该 B 站视频播放流{}",
            if !wk_cookies::bilibili_signed_in() {
                "（建议先登录 B 站账号以解锁高清流）"
            } else {
                ""
            }
        )
    })?;
    let proxied = state
        .book_server
        .proxy_media_url(&raw, &format!("{bvid}.mp4"));

    Ok(json!({
        "url": proxied,
        "duration": duration,
        "hls": false,
        "mode": "mp4",
        "source": "bilibili",
    }))
}

pub async fn fetch_subtitle_transcript(
    state: &SipState,
    episode_id: &str,
    video_id: &str,
) -> Result<Option<Transcript>> {
    let bvid = strip_bili_video_id(video_id)
        .ok_or_else(|| anyhow!("无效的 B 站视频 ID：{video_id}"))?;
    let (cid, _) = fetch_video_cid_and_duration(bvid).await?;
    let resp = bili_wbi_get(
        "https://api.bilibili.com/x/player/wbi/v2",
        &[("bvid", bvid.to_string()), ("cid", cid.to_string())],
    )
    .await?;
    if resp["code"].as_i64() != Some(0) {
        return Ok(None);
    }
    let subtitles = resp["data"]["subtitle"]["subtitles"]
        .as_array()
        .cloned()
        .unwrap_or_default();
    if subtitles.is_empty() {
        return Ok(None);
    }

    // Prefer manual zh-CN -> ai-zh -> en -> first available
    let pick = subtitles
        .iter()
        .find(|s| matches!(s["lan"].as_str(), Some("zh-CN" | "zh-Hans")))
        .or_else(|| subtitles.iter().find(|s| s["lan"].as_str() == Some("ai-zh")))
        .or_else(|| {
            subtitles
                .iter()
                .find(|s| s["lan"].as_str().is_some_and(|l| l.starts_with("zh")))
        })
        .or_else(|| subtitles.first());

    let Some(track) = pick else {
        return Ok(None);
    };
    let sub_url = normalize_https(track["subtitle_url"].as_str().unwrap_or(""));
    if sub_url.is_empty() {
        return Ok(None);
    }
    let lan = track["lan"].as_str().unwrap_or("zh-CN").to_string();
    let is_ai = lan.starts_with("ai-");

    let client = shared_http_client();
    let body_json: Value = client
        .get(&sub_url)
        .header("User-Agent", BILI_UA)
        .header("Referer", BILI_REFERER)
        .timeout(Duration::from_secs(15))
        .send()
        .await?
        .json()
        .await?;

    let rows = body_json["body"].as_array().cloned().unwrap_or_default();
    let mut segments = Vec::with_capacity(rows.len());
    for row in rows {
        let start = row["from"].as_f64().unwrap_or(0.0);
        let end = row["to"].as_f64().unwrap_or(start + 1.0).max(start);
        let text = row["content"].as_str().unwrap_or("").trim().to_string();
        if text.is_empty() {
            continue;
        }
        segments.push(Segment {
            start,
            end,
            text,
            speaker: None,
            words: None,
        });
    }
    if segments.is_empty() {
        return Ok(None);
    }

    let cleaned = subcast_core::transcript::resegment(subcast_core::transcript::clean(segments));
    let transcript = Transcript {
        episode_id: episode_id.to_string(),
        source: if is_ai { "bilibili-ai" } else { "bilibili" }.into(),
        language: lan.strip_prefix("ai-").unwrap_or(&lan).to_string(),
        segments: cleaned,
    };
    {
        let conn = state.subcast.db.lock();
        db::save_transcript(&conn, &transcript)?;
    }
    Ok(Some(transcript))
}

/// Downloads Bilibili audio (DASH m4a preferred, MP4 fallback) to a local file so SubCast/Cohere ASR can transcribe it.
pub async fn download_audio_for_asr(video_id: &str, dest: &Path) -> Result<()> {
    let bvid = strip_bili_video_id(video_id)
        .ok_or_else(|| anyhow!("无效的 B 站视频 ID：{video_id}"))?;
    let (cid, _) = fetch_video_cid_and_duration(bvid).await?;

    let mut raw_candidates: Vec<String> = Vec::new();
    if let Ok(resp) = bili_wbi_get(
        "https://api.bilibili.com/x/player/wbi/playurl",
        &[
            ("bvid", bvid.to_string()),
            ("cid", cid.to_string()),
            ("qn", "64".into()),
            ("fnval", "16".into()),
        ],
    )
    .await
    {
        if resp["code"].as_i64() == Some(0) {
            if let Some(audios) = resp["data"]["dash"]["audio"].as_array() {
                // Pick smallest/fastest audio track (around 64-128kbps is ideal for ASR)
                if let Some(best) = audios
                    .iter()
                    .min_by_key(|a| a["bandwidth"].as_i64().unwrap_or(i64::MAX))
                {
                    raw_candidates.extend(collect_dash_urls(best));
                }
            }
        }
    }

    if raw_candidates.is_empty() {
        if let Ok(resp) = bili_wbi_get(
            "https://api.bilibili.com/x/player/wbi/playurl",
            &[
                ("bvid", bvid.to_string()),
                ("cid", cid.to_string()),
                ("qn", "64".into()),
                ("fnval", "1".into()),
                ("platform", "html5".into()),
            ],
        )
        .await
        {
            if resp["code"].as_i64() == Some(0) {
                raw_candidates.extend(collect_durl_urls(&resp["data"]["durl"][0]));
            }
        }
    }

    let candidates = build_ordered_cdn_candidates(&raw_candidates);
    if candidates.is_empty() {
        return Err(anyhow!("未能获取该 B 站视频的音频流用于转写"));
    }

    let client = shared_stream_client();
    let cookie = effective_cookie_header().await;
    let mut last_err: Option<anyhow::Error> = None;

    for url in candidates.iter().take(6) {
        let mut req = client
            .get(url)
            .header("User-Agent", BILI_UA)
            .header("Referer", BILI_REFERER)
            .header("Origin", "https://www.bilibili.com")
            .timeout(Duration::from_secs(300));
        if let Some(ref c) = cookie {
            req = req.header("Cookie", c.as_str());
        }
        match req.send().await {
            Ok(resp) if resp.status().is_success() => match resp.bytes().await {
                Ok(bytes) if !bytes.is_empty() => {
                    if let Some(parent) = dest.parent() {
                        std::fs::create_dir_all(parent)?;
                    }
                    std::fs::write(dest, &bytes)?;
                    return Ok(());
                }
                Ok(_) => {
                    last_err = Some(anyhow!("下载 B 站音频流返回空内容"));
                }
                Err(e) => {
                    last_err = Some(anyhow!("读取 B 站音频流失败：{e}"));
                }
            },
            Ok(resp) => {
                last_err = Some(anyhow!("下载 B 站音频流返回 HTTP {}", resp.status().as_u16()));
            }
            Err(e) => {
                last_err = Some(anyhow!("下载 B 站音频流失败：{e}"));
            }
        }
    }

    Err(last_err.unwrap_or_else(|| anyhow!("下载 B 站音频流失败")))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn md5_matches_rfc1321_vectors() {
        assert_eq!(md5_hex(b""), "d41d8cd98f00b204e9800998ecf8427e");
        assert_eq!(md5_hex(b"abc"), "900150983cd24fb0d6963f7d28e17f72");
        assert_eq!(
            md5_hex(b"message digest"),
            "f96b697d7cb7938d525a2f31aaf161d0"
        );
    }

    #[test]
    fn wbi_mixin_and_sign_work() {
        let img = "https://i0.hdslb.com/bfs/wbi/7cd084941338484aae1ad9425b84077c.png";
        let sub = "https://i0.hdslb.com/bfs/wbi/4932caff0ff746eab6f01bf08b70ac45.png";
        let key = compute_mixin_key(img, sub);
        assert_eq!(key, "ea1db124af3c7062474693fa704f4ff8");
        let qs = sign_wbi_query(&[("foo", "114".into()), ("bar", "514".into())], &key, 1702204169);
        assert!(qs.contains("bar=514&foo=114&wts=1702204169&w_rid="));
    }

    #[test]
    fn parses_bvid_and_uid() {
        assert_eq!(
            parse_bilibili_bvid("https://www.bilibili.com/video/BV1xx411c7mD/?spm_id_from=333"),
            Some("BV1xx411c7mD".into())
        );
        assert_eq!(
            parse_bilibili_bvid("bili:BV1xx411c7mD"),
            Some("BV1xx411c7mD".into())
        );
        assert_eq!(
            parse_bilibili_uid("https://space.bilibili.com/946974/video"),
            Some("946974".into())
        );
        assert!(is_bilibili_media_input("BV1xx411c7mD"));
        assert!(is_bilibili_media_input("https://b23.tv/abc123"));
        assert_eq!(parse_duration_text("12:34"), Some(754));
        assert_eq!(parse_duration_text("1:02:03"), Some(3723));
    }

    #[test]
    fn orders_upos_mirrors_before_edge_and_synthesizes_upos_for_edge_only() {
        let edge = "https://cn-jsnt-ct-01-07.bilivideo.com/upgcxcode/70/49/44500124970/44500124970-1-160.mp4?e=abc".to_string();
        let upos = "https://upos-sz-estgcos.bilivideo.com/upgcxcode/70/49/44500124970/44500124970-1-160.mp4?e=abc".to_string();

        let with_backup = build_ordered_cdn_candidates(&[edge.clone(), upos.clone()]);
        assert_eq!(with_backup[0], upos);
        assert!(with_backup.iter().any(|u| u.contains("upos-sz-mirrorali.bilivideo.com")));
        assert_eq!(with_backup.last().unwrap(), &edge);

        let edge_only = build_ordered_cdn_candidates(&[edge.clone()]);
        assert!(edge_only[0].starts_with("https://upos-sz-mirrorali.bilivideo.com/upgcxcode/"));
        assert_eq!(edge_only.last().unwrap(), &edge);
    }
}
