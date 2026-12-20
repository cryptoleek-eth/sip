/**
 * [INPUT]: depends on crate::http_client, crate::wk_cookies, crate::state::SipState, subcast_core::{db, model, offline, transcript}, sha2, and serde_json
 * [OUTPUT]: exports TED native engine (URL/slug/topic parsing, real GraphQL viewer auth check, __NEXT_DATA__ talk/topic/search/My List fetch, HLS/MP4 proxied stream resolver, official EN+ZH-CN aligned subtitle fetch, and local audio downloader for ASR/shadowing)
 * [POS]: Native TED.com media & discovery backend in ext/sip-native, bridging TED Talks into Sip's MediaWorkspace (SubCast DB) with official bilingual transcripts and Google-capable WebKit login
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
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use subcast_core::db;
use subcast_core::model::{Episode, ORIGIN_LINK, SINGLE_SHOW_ID, Segment, Show, Transcript};

pub const TED_VIDEO_PREFIX: &str = "ted:";
pub const TED_LOGIN_URL: &str =
    "https://auth.ted.com/session/new?referrer=https%3A%2F%2Fwww.ted.com%2F";
const TED_UA: &str = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.6 Safari/605.1.15";
const TED_REFERER: &str = "https://www.ted.com/";

static RE_NEXT_DATA: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r#"(?s)<script\s+id="__NEXT_DATA__"\s+type="application/json"[^>]*>(.*?)</script>"#)
        .expect("valid __NEXT_DATA__ regex")
});
static RE_TALK_SLUG_URL: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r"(?i)^https?://(?:www\.)?ted\.com/talks/([a-z0-9][a-z0-9_-]{1,180})(?:/|\?|#|$)")
        .expect("valid ted talk url regex")
});
static RE_TOPIC_URL: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r"(?i)^https?://(?:www\.)?ted\.com/topics/([a-z0-9][a-z0-9_+-]{0,80})(?:/|\?|#|$)")
        .expect("valid ted topic url regex")
});
static RE_TALK_HREF: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r#"/talks/([a-z0-9][a-z0-9_]{3,160})"#).expect("valid ted talk href regex")
});

#[derive(Clone)]
struct AuthCache {
    fingerprint: String,
    signed_in: bool,
    user_id: Option<String>,
    checked_at: Instant,
}

#[derive(Clone)]
struct ListCache {
    value: Value,
    fetched_at: Instant,
}

static AUTH_CACHE: Lazy<Mutex<Option<AuthCache>>> = Lazy::new(|| Mutex::new(None));
static LIST_CACHE: Lazy<Mutex<HashMap<String, ListCache>>> =
    Lazy::new(|| Mutex::new(HashMap::new()));

// ============================================================================
// URL / ID Helpers
// ============================================================================

pub fn strip_ted_video_id(video_id: &str) -> Option<&str> {
    video_id
        .trim()
        .strip_prefix(TED_VIDEO_PREFIX)
        .map(str::trim)
        .filter(|s| !s.is_empty())
}

pub fn make_ted_video_id(slug: &str) -> String {
    format!("{TED_VIDEO_PREFIX}{}", slug.trim())
}

pub fn talk_web_url(slug: &str) -> String {
    format!("https://www.ted.com/talks/{}", slug.trim())
}

pub fn topic_web_url(topic: &str) -> String {
    format!("https://www.ted.com/topics/{}", topic.trim())
}

fn is_valid_slug_token(raw: &str) -> bool {
    let s = raw.trim();
    if s.len() < 3 || s.len() > 180 || s.contains(char::is_whitespace) {
        return false;
    }
    let low = s.to_ascii_lowercase();
    if matches!(
        low.as_str(),
        "rss" | "quick-list" | "browse" | "popular" | "newest" | "recommended" | "subtitles"
    ) {
        return false;
    }
    if low.starts_with("talk_") && low[5..].chars().all(|c| c.is_ascii_digit()) {
        return false;
    }
    s.chars()
        .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
}

pub fn parse_ted_slug(input: &str) -> Option<String> {
    let trimmed = input.trim();
    if trimmed.is_empty() || trimmed.contains(char::is_whitespace) {
        return None;
    }
    if let Some(rest) = strip_ted_video_id(trimmed) {
        if is_valid_slug_token(rest) {
            return Some(rest.to_string());
        }
        return None;
    }
    let caps = RE_TALK_SLUG_URL.captures(trimmed)?;
    let slug = caps.get(1)?.as_str();
    if is_valid_slug_token(slug) {
        Some(slug.to_string())
    } else {
        None
    }
}

pub fn parse_ted_topic(input: &str) -> Option<String> {
    let trimmed = input.trim();
    if trimmed.is_empty() || trimmed.contains(char::is_whitespace) {
        return None;
    }
    if let Some(rest) = trimmed.strip_prefix("ted:topic:") {
        let t = rest.trim();
        if !t.is_empty() {
            return Some(t.to_string());
        }
    }
    let caps = RE_TOPIC_URL.captures(trimmed)?;
    Some(caps.get(1)?.as_str().to_string())
}

pub const TED_LATEST_URL: &str = "https://www.ted.com/talks";

pub fn is_ted_latest_url(input: &str) -> bool {
    let trimmed = input.trim();
    if trimmed.eq_ignore_ascii_case("ted:latest") {
        return true;
    }
    let low = trimmed.to_ascii_lowercase();
    let stripped = low
        .strip_prefix("https://")
        .or_else(|| low.strip_prefix("http://"))
        .unwrap_or(&low);
    let stripped = stripped.strip_prefix("www.").unwrap_or(stripped);
    let path = stripped.split(['?', '#']).next().unwrap_or("");
    let path = path.trim_end_matches('/');
    path == "ted.com/talks"
}

pub fn is_ted_media_input(input: &str) -> bool {
    parse_ted_slug(input).is_some()
        || parse_ted_topic(input).is_some()
        || is_ted_latest_url(input)
}

fn short_hash(input: &str, len: usize) -> String {
    let digest = Sha256::digest(input.as_bytes());
    let hex: String = digest.iter().map(|b| format!("{b:02x}")).collect();
    hex.chars().take(len).collect()
}

pub fn stable_talk_episode_id(slug: &str) -> String {
    let guid = make_ted_video_id(slug);
    short_hash(&format!("{SINGLE_SHOW_ID}:{guid}"), 20)
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn parse_iso_ms(raw: Option<&str>) -> Option<i64> {
    let s = raw?.trim();
    if s.is_empty() {
        return None;
    }
    chrono::DateTime::parse_from_rfc3339(s)
        .ok()
        .map(|dt| dt.timestamp_millis())
        .or_else(|| {
            chrono::NaiveDate::parse_from_str(s, "%Y-%m-%d")
                .ok()
                .and_then(|d| d.and_hms_opt(0, 0, 0))
                .map(|dt| dt.and_utc().timestamp_millis())
        })
}

fn pick_best_cover(video: &Value) -> Option<String> {
    if let Some(arr) = video["primaryImageSet"].as_array() {
        if let Some(u) = arr
            .iter()
            .find(|img| img["aspectRatioName"].as_str() == Some("16x9"))
            .and_then(|img| img["url"].as_str())
            .filter(|s| !s.trim().is_empty())
        {
            return Some(u.trim().to_string());
        }
        if let Some(u) = arr
            .iter()
            .find_map(|img| img["url"].as_str().filter(|s| !s.trim().is_empty()))
        {
            return Some(u.trim().to_string());
        }
    }
    video["videoPlayerData"]["thumb"]
        .as_str()
        .or_else(|| video["thumb"].as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
}

fn proxy_cover(state: &SipState, raw: Option<String>) -> Option<String> {
    raw.map(|u| state.book_server.proxy_image_url(&u))
}

fn extract_next_data_json(html: &str) -> Result<Value> {
    let caps = RE_NEXT_DATA
        .captures(html)
        .ok_or_else(|| anyhow!("TED 页面未包含 __NEXT_DATA__ 数据"))?;
    let body = caps.get(1).map(|m| m.as_str()).unwrap_or("");
    serde_json::from_str::<Value>(body).context("解析 TED __NEXT_DATA__ JSON 失败")
}

async fn ted_get_text(url: &str, with_cookies: bool) -> Result<String> {
    let client = shared_http_client();
    let mut req = client
        .get(url)
        .header("User-Agent", TED_UA)
        .header("Referer", TED_REFERER)
        .header("Accept", "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8")
        .header("Accept-Language", "en-US,en;q=0.9,zh-CN;q=0.8")
        .timeout(Duration::from_secs(20));

    if with_cookies {
        if let Ok(Some(cookie)) =
            tokio::task::spawn_blocking(|| wk_cookies::extract_ted_cookie_header("www.ted.com"))
                .await
        {
            req = req.header("Cookie", cookie);
        }
    }

    let resp = req.send().await.with_context(|| format!("请求 TED 页面失败: {url}"))?;
    let status = resp.status();
    if !status.is_success() {
        return Err(anyhow!("TED 返回状态码 {}", status.as_u16()));
    }
    resp.text().await.context("读取 TED 页面响应失败")
}

async fn ted_graphql(query: &str, cookie_override: Option<String>) -> Result<Value> {
    let client = shared_http_client();
    let mut req = client
        .post("https://www.ted.com/graphql")
        .header("User-Agent", TED_UA)
        .header("Referer", TED_REFERER)
        .header("Origin", "https://www.ted.com")
        .header("Content-Type", "application/json")
        .header("client-id", "Zenith production")
        .json(&json!({ "query": query }))
        .timeout(Duration::from_secs(15));
    if let Some(cookie) = cookie_override.filter(|c| !c.trim().is_empty()) {
        req = req.header("Cookie", cookie);
    }
    let resp = req.send().await.context("请求 TED GraphQL 失败")?;
    let status = resp.status();
    if !status.is_success() {
        return Err(anyhow!("TED GraphQL 返回状态码 {}", status.as_u16()));
    }
    resp.json::<Value>().await.context("解析 TED GraphQL 响应失败")
}

// ============================================================================
// Authentication (Real GraphQL Viewer Verification + Window State)
// ============================================================================

pub async fn auth_status(force_refresh: bool) -> Result<Value> {
    let supported = crate::wk_cookies::supports_native_cookie_capture();
    let (cookie_hdr, fingerprint, window_open) = tokio::task::spawn_blocking(|| {
        (
            wk_cookies::extract_ted_cookie_header("www.ted.com"),
            wk_cookies::ted_cookie_fingerprint(),
            wk_cookies::is_native_login_window_open(),
        )
    })
    .await
    .unwrap_or((None, String::new(), false));

    if !supported || cookie_hdr.is_none() || fingerprint.is_empty() {
        *AUTH_CACHE.lock() = None;
        return Ok(json!({
            "signedIn": false,
            "supported": supported,
            "windowOpen": window_open,
            "userId": Value::Null,
            "loginUrl": TED_LOGIN_URL,
        }));
    }

    if !force_refresh {
        if let Some(cached) = AUTH_CACHE.lock().clone() {
            if cached.fingerprint == fingerprint
                && cached.checked_at.elapsed() < Duration::from_secs(45)
            {
                return Ok(json!({
                    "signedIn": cached.signed_in,
                    "supported": supported,
                    "windowOpen": window_open,
                    "userId": cached.user_id,
                }));
            }
        }
    } else if let Some(cached) = AUTH_CACHE.lock().clone() {
        // During 2s polling, skip redundant network probes when cookie jar hasn't changed within 8s.
        if cached.fingerprint == fingerprint
            && cached.checked_at.elapsed() < Duration::from_secs(8)
        {
            return Ok(json!({
                "signedIn": cached.signed_in,
                "supported": supported,
                "windowOpen": window_open,
                "userId": cached.user_id,
            }));
        }
    }

    let probe = ted_graphql("{ viewer { id } }", cookie_hdr).await;
    let user_id = probe
        .ok()
        .and_then(|v| v["data"]["viewer"]["id"].as_str().map(|s| s.trim().to_string()))
        .filter(|s| !s.is_empty());
    let signed_in = user_id.is_some();

    *AUTH_CACHE.lock() = Some(AuthCache {
        fingerprint,
        signed_in,
        user_id: user_id.clone(),
        checked_at: Instant::now(),
    });

    Ok(json!({
        "signedIn": signed_in,
        "supported": supported,
        "windowOpen": window_open,
        "userId": user_id,
        "loginUrl": TED_LOGIN_URL,
    }))
}

pub fn logout() -> Value {
    let cleared = wk_cookies::clear_platform_wk_cookies("ted");
    *AUTH_CACHE.lock() = None;
    LIST_CACHE.lock().remove("my-list");
    json!({
        "ok": true,
        "signedIn": false,
        "clearedCookies": cleared,
    })
}

// ============================================================================
// Talk Details, Video Streams & Official Bilingual Subtitles
// ============================================================================

struct ParsedTalk {
    slug: String,
    title: String,
    speaker: String,
    description: Option<String>,
    duration: Option<f64>,
    published_ms: Option<i64>,
    cover_raw: Option<String>,
    hls_url: Option<String>,
    mp4_url: Option<String>,
}

fn parse_talk_page_props(slug: &str, next_data: &Value) -> Result<ParsedTalk> {
    let vd = &next_data["props"]["pageProps"]["videoData"];
    if vd.is_null() {
        return Err(anyhow!("未在 TED 页面中找到演讲视频数据（{slug}）"));
    }
    let real_slug = vd["slug"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(slug)
        .to_string();
    let title = vd["title"]
        .as_str()
        .or_else(|| vd["videoPlayerData"]["title"].as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(&real_slug)
        .to_string();
    let speaker = vd["presenterDisplayName"]
        .as_str()
        .or_else(|| vd["videoPlayerData"]["speaker"].as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("TED")
        .to_string();
    let description = vd["description"]
        .as_str()
        .or_else(|| vd["socialDescription"].as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let duration = vd["duration"]
        .as_f64()
        .or_else(|| vd["videoPlayerData"]["duration"].as_f64())
        .filter(|d| *d > 0.0);
    let published_ms = parse_iso_ms(vd["publishedAt"].as_str())
        .or_else(|| vd["videoPlayerData"]["published"].as_i64().map(|s| s * 1000));
    let cover_raw = pick_best_cover(vd);

    let hls_url = vd["hlsUrl"]
        .as_str()
        .or_else(|| vd["videoPlayerData"]["resources"]["hls"]["stream"].as_str())
        .map(str::trim)
        .filter(|s| s.starts_with("http"))
        .map(str::to_string);

    let mp4_url = vd["videoPlayerData"]["resources"]["h264"]
        .as_array()
        .and_then(|arr| {
            arr.iter()
                .filter_map(|item| {
                    let file = item["file"].as_str()?.trim();
                    if !file.starts_with("http") {
                        return None;
                    }
                    let br = item["bitrate"].as_i64().unwrap_or(0);
                    Some((br, file.to_string()))
                })
                .max_by_key(|(br, _)| *br)
                .map(|(_, f)| f)
        });

    Ok(ParsedTalk {
        slug: real_slug,
        title,
        speaker,
        description,
        duration,
        published_ms,
        cover_raw,
        hls_url,
        mp4_url,
    })
}

async fn fetch_talk_next_data(slug: &str, lang: Option<&str>) -> Result<Value> {
    let url = match lang {
        Some(l) if !l.is_empty() => format!("https://www.ted.com/talks/{slug}?language={l}"),
        _ => talk_web_url(slug),
    };
    let html = ted_get_text(&url, true).await?;
    extract_next_data_json(&html)
}

fn build_episode(state: &SipState, talk: &ParsedTalk) -> Episode {
    let guid = make_ted_video_id(&talk.slug);
    let ep_id = stable_talk_episode_id(&talk.slug);
    Episode {
        id: ep_id,
        show_id: SINGLE_SHOW_ID.into(),
        guid,
        title: talk.title.clone(),
        published: talk.published_ms,
        duration: talk.duration,
        audio_url: None,
        video_id: Some(make_ted_video_id(&talk.slug)),
        link: Some(talk_web_url(&talk.slug)),
        cover: proxy_cover(state, talk.cover_raw.clone()),
        notes: talk.description.clone(),
        transcript_url: None,
        transcript_type: None,
        progress: 0.0,
        has_transcript: false,
        show_title: Some(talk.speaker.clone()),
        deep: false,
        watched_override: None,
        origin: ORIGIN_LINK.into(),
        platform: Some("ted".into()),
        content_hash: None,
    }
}

pub async fn fetch_single_talk(state: &SipState, slug: &str) -> Result<Episode> {
    let next_data = fetch_talk_next_data(slug, Some("en")).await?;
    let talk = parse_talk_page_props(slug, &next_data)?;
    let ep = build_episode(state, &talk);

    let mut conn = state.subcast.db.lock();
    db::upsert_episodes(&mut conn, std::slice::from_ref(&ep))?;
    let _ = db::set_blob(&conn, &ep.id, "single-author", &talk.speaker);
    Ok(db::get_episode(&conn, &ep.id)?.unwrap_or(ep))
}

#[derive(Clone, Debug)]
struct RawCue {
    start: f64,
    end: f64,
    text: String,
}

fn clean_cue_text(raw: &str) -> String {
    raw.replace('\n', " ")
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

fn parse_transcript_cues(next_data: &Value, total_duration: Option<f64>) -> Vec<RawCue> {
    let paras = match next_data["props"]["pageProps"]["transcriptData"]["translation"]["paragraphs"]
        .as_array()
    {
        Some(p) => p,
        None => return Vec::new(),
    };
    let mut raw_points: Vec<(f64, String)> = Vec::new();
    for p in paras {
        if let Some(cues) = p["cues"].as_array() {
            for cue in cues {
                let Some(ms) = cue["time"].as_f64() else {
                    continue;
                };
                let text = clean_cue_text(cue["text"].as_str().unwrap_or(""));
                if text.is_empty() {
                    continue;
                }
                raw_points.push(((ms / 1000.0).max(0.0), text));
            }
        }
    }
    if raw_points.is_empty() {
        return Vec::new();
    }
    let mut out = Vec::with_capacity(raw_points.len());
    for i in 0..raw_points.len() {
        let (start, ref text) = raw_points[i];
        let next_start = raw_points.get(i + 1).map(|(t, _)| *t);
        let fallback_end = total_duration
            .filter(|d| *d > start + 0.3)
            .unwrap_or(start + 4.0);
        let end = next_start
            .filter(|t| *t > start + 0.15)
            .unwrap_or(fallback_end)
            .max(start + 0.25);
        out.push(RawCue {
            start,
            end,
            text: text.clone(),
        });
    }
    out
}

fn join_zh_fragments(parts: &[String]) -> String {
    let mut out = String::new();
    for part in parts {
        let trimmed = part.trim();
        if trimmed.is_empty() {
            continue;
        }
        if !out.is_empty() {
            let prev_ascii = out.chars().last().is_some_and(|c| c.is_ascii_alphanumeric());
            let next_ascii = trimmed.chars().next().is_some_and(|c| c.is_ascii_alphanumeric());
            if prev_ascii && next_ascii {
                out.push(' ');
            }
        }
        out.push_str(trimmed);
    }
    out
}

/// Aligns TED official Simplified Chinese cues to English transcript segments by maximum time overlap.
/// Returns a `Vec<Option<String>>` whose length strictly equals `en_segments.len()`.
fn align_zh_cues_to_en(en_segments: &[Segment], zh_cues: &[RawCue]) -> Vec<Option<String>> {
    if en_segments.is_empty() || zh_cues.is_empty() {
        return vec![None; en_segments.len()];
    }
    let mut buckets: Vec<Vec<String>> = vec![Vec::new(); en_segments.len()];
    for z in zh_cues {
        let mut best_idx: Option<usize> = None;
        let mut best_score = 0.0_f64;
        let z_mid = (z.start + z.end) * 0.5;
        for (i, en) in en_segments.iter().enumerate() {
            let overlap = (en.end.min(z.end) - en.start.max(z.start)).max(0.0);
            if overlap > best_score {
                best_score = overlap;
                best_idx = Some(i);
            }
        }
        if best_idx.is_none() {
            // Fall back to nearest segment midpoint within 3.5s tolerance.
            let mut nearest_dist = 3.5_f64;
            for (i, en) in en_segments.iter().enumerate() {
                let en_mid = (en.start + en.end) * 0.5;
                let dist = (en_mid - z_mid).abs();
                if dist < nearest_dist {
                    nearest_dist = dist;
                    best_idx = Some(i);
                }
            }
        }
        if let Some(idx) = best_idx {
            buckets[idx].push(z.text.clone());
        }
    }
    buckets
        .into_iter()
        .map(|parts| {
            let joined = join_zh_fragments(&parts);
            if joined.is_empty() { None } else { Some(joined) }
        })
        .collect()
}

pub async fn fetch_subtitle_transcript(
    state: &SipState,
    episode_id: &str,
    video_id: &str,
) -> Result<Option<Transcript>> {
    let slug = strip_ted_video_id(video_id)
        .ok_or_else(|| anyhow!("无效的 TED 视频 ID：{video_id}"))?;

    let (en_res, zh_res) = tokio::join!(
        fetch_talk_next_data(slug, Some("en")),
        fetch_talk_next_data(slug, Some("zh-cn"))
    );
    let en_data = en_res?;
    let talk = parse_talk_page_props(slug, &en_data).ok();
    let total_dur = talk.as_ref().and_then(|t| t.duration);

    let en_cues = parse_transcript_cues(&en_data, total_dur);
    if en_cues.is_empty() {
        return Ok(None);
    }

    let segments: Vec<Segment> = en_cues
        .into_iter()
        .map(|c| Segment {
            start: c.start,
            end: c.end,
            text: c.text,
            words: None,
            speaker: None,
        })
        .collect();
    let segments = subcast_core::transcript::clean(segments);
    if segments.is_empty() {
        return Ok(None);
    }

    let zh_aligned = zh_res
        .ok()
        .and_then(|zh_data| {
            let lang_code = zh_data["props"]["pageProps"]["transcriptData"]["translation"]
                ["language"]["internalLanguageCode"]
                .as_str()
                .unwrap_or("")
                .to_ascii_lowercase();
            if !lang_code.starts_with("zh") {
                return None;
            }
            let zh_cues = parse_transcript_cues(&zh_data, total_dur);
            if zh_cues.is_empty() {
                return None;
            }
            let aligned = align_zh_cues_to_en(&segments, &zh_cues);
            if aligned.iter().any(|s| s.is_some()) {
                Some(aligned)
            } else {
                None
            }
        });

    let transcript = Transcript {
        episode_id: episode_id.to_string(),
        source: "ted".to_string(),
        language: "en".to_string(),
        segments,
    };

    // Hard ordering contract: save_transcript clears old blobs, so zh MUST be written strictly after it.
    let conn = state.subcast.db.lock();
    db::save_transcript(&conn, &transcript)?;
    if let Some(zh) = zh_aligned {
        if let Ok(zh_json) = serde_json::to_string(&zh) {
            let _ = db::set_blob(&conn, episode_id, "zh", &zh_json);
            let _ = db::set_blob(&conn, episode_id, "zh-engine", "ted");
            let _ = db::set_blob(&conn, episode_id, "zh-tier", "official");
        }
    }

    Ok(Some(transcript))
}

pub async fn resolve_video_stream(
    state: &SipState,
    video_id: &str,
    mode: Option<&str>,
) -> Result<Value> {
    let slug = strip_ted_video_id(video_id)
        .ok_or_else(|| anyhow!("无效的 TED 视频 ID：{video_id}"))?;
    let next_data = fetch_talk_next_data(slug, Some("en")).await?;
    let talk = parse_talk_page_props(slug, &next_data)?;

    let prefer_mp4 = mode == Some("mp4") || cfg!(target_os = "windows");
    if prefer_mp4 {
        if let Some(mp4) = talk.mp4_url.as_deref() {
            let proxied = state
                .book_server
                .proxy_media_url(mp4, &format!("{slug}.mp4"));
            return Ok(json!({
                "url": proxied,
                "kind": "mp4",
                "duration": talk.duration,
                "expiresAt": Value::Null,
                "source": "ted",
            }));
        }
    }

    if let Some(hls) = talk.hls_url.as_deref() {
        let proxied = state.book_server.proxy_media_url(hls, "playlist.m3u8");
        return Ok(json!({
            "url": proxied,
            "kind": "hls",
            "duration": talk.duration,
            "expiresAt": Value::Null,
            "source": "ted",
        }));
    }

    if let Some(mp4) = talk.mp4_url.as_deref() {
        let proxied = state
            .book_server
            .proxy_media_url(mp4, &format!("{slug}.mp4"));
        return Ok(json!({
            "url": proxied,
            "kind": "mp4",
            "duration": talk.duration,
            "expiresAt": Value::Null,
            "source": "ted",
        }));
    }

    Err(anyhow!("未能解析该 TED 演讲的视频流（{slug}）"))
}

pub async fn download_audio_for_asr(video_id: &str, dest: &Path) -> Result<()> {
    let slug = strip_ted_video_id(video_id)
        .ok_or_else(|| anyhow!("无效的 TED 视频 ID：{video_id}"))?;
    let next_data = fetch_talk_next_data(slug, Some("en")).await?;
    let talk = parse_talk_page_props(slug, &next_data)?;

    if let Some(parent) = dest.parent() {
        tokio::fs::create_dir_all(parent).await?;
    }

    // Prefer progressive MP4 direct download (fast, zero ffmpeg requirement when playable).
    if let Some(mp4_url) = talk.mp4_url.as_deref() {
        let resp = shared_stream_client()
            .get(mp4_url)
            .header("User-Agent", TED_UA)
            .header("Referer", TED_REFERER)
            .send()
            .await
            .context("下载 TED 视频流失败")?;
        if resp.status().is_success() {
            let bytes = resp.bytes().await.context("读取 TED 媒体字节失败")?;
            if bytes.len() > 16 * 1024 {
                let tmp = dest.with_extension("tmp.mp4");
                tokio::fs::write(&tmp, &bytes).await?;
                // Extract clean audio-only m4a when ffmpeg is available; otherwise keep mp4 as dest.
                let ff = tokio::process::Command::new("ffmpeg")
                    .args([
                        "-y",
                        "-i",
                        tmp.to_string_lossy().as_ref(),
                        "-vn",
                        "-c:a",
                        "copy",
                        dest.to_string_lossy().as_ref(),
                    ])
                    .output()
                    .await;
                if ff.as_ref().is_ok_and(|o| o.status.success())
                    && tokio::fs::metadata(dest).await.is_ok_and(|m| m.len() > 4096)
                {
                    let _ = tokio::fs::remove_file(&tmp).await;
                    return Ok(());
                }
                tokio::fs::rename(&tmp, dest).await?;
                return Ok(());
            }
        }
    }

    if let Some(hls_url) = talk.hls_url.as_deref() {
        let out = tokio::process::Command::new("ffmpeg")
            .args([
                "-y",
                "-headers",
                "Referer: https://www.ted.com/\r\n",
                "-i",
                hls_url,
                "-vn",
                "-c:a",
                "aac",
                "-b:a",
                "96k",
                dest.to_string_lossy().as_ref(),
            ])
            .output()
            .await
            .context("调用 ffmpeg 提取 TED 音频失败")?;
        if out.status.success() && tokio::fs::metadata(dest).await.is_ok_and(|m| m.len() > 4096) {
            return Ok(());
        }
    }

    Err(anyhow!("无法为 TED 演讲准备本地音频（{slug}）"))
}

pub async fn ensure_local_audio(
    state: &SipState,
    episode_id: &str,
    video_id: &str,
) -> Result<PathBuf> {
    if let Some(existing) = subcast_core::offline::find(&state.subcast.data, episode_id)
        .or_else(|| subcast_core::offline::cached(&state.subcast.data, episode_id))
    {
        return Ok(existing.path.into());
    }
    let dest = subcast_core::offline::cache_path(&state.subcast.data, episode_id, "audio.m4a");
    download_audio_for_asr(video_id, &dest).await?;
    Ok(dest)
}

// ============================================================================
// Preview, Subscribe, Search, Browse & My List
// ============================================================================

fn parse_talk_card(state: &SipState, item: &Value) -> Option<Value> {
    let slug = item["slug"].as_str()?.trim();
    if !is_valid_slug_token(slug) {
        return None;
    }
    let title = item["title"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(slug);
    let author = item["presenterDisplayName"]
        .as_str()
        .or_else(|| item["speaker"].as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("TED");
    let duration = item["duration"].as_i64().or_else(|| {
        item["duration"].as_f64().map(|d| d.round() as i64)
    });
    let views = item["viewedCount"].as_i64();
    let cover = proxy_cover(state, pick_best_cover(item));
    let published_text = item["publishedAt"]
        .as_str()
        .map(|s| s.chars().take(10).collect::<String>())
        .unwrap_or_default();

    let has_subtitles = item["hasTranslations"].as_bool();

    Some(json!({
        "kind": "video",
        "id": stable_talk_episode_id(slug),
        "videoId": make_ted_video_id(slug),
        "slug": slug,
        "title": title,
        "author": author,
        "authorUrl": Value::Null,
        "intro": item["description"].as_str().unwrap_or(""),
        "cover": cover,
        "feedUrl": talk_web_url(slug),
        "duration": duration,
        "views": views,
        "publishedText": published_text,
        "hasSubtitles": has_subtitles,
        "source": "ted",
        "subscribed": false,
    }))
}

pub async fn preview_media_input(state: &SipState, raw_input: &str) -> Result<Value> {
    if let Some(slug) = parse_ted_slug(raw_input) {
        let ep = fetch_single_talk(state, &slug).await?;
        let show_title = ep.show_title.clone().unwrap_or_else(|| "TED Talk".into());
        return Ok(json!({
            "kind": "single",
            "show": {
                "id": SINGLE_SHOW_ID,
                "kind": "ted",
                "title": show_title,
                "author": ep.show_title,
                "cover": ep.cover.clone(),
                "feedUrl": talk_web_url(&slug),
                "link": ep.link,
                "description": ep.notes,
            },
            "episodes": [ep],
            "subscribed": false,
            "episode": ep,
        }));
    }
    if let Some(topic) = parse_ted_topic(raw_input) {
        let (show, episodes) = fetch_topic_show(state, &topic).await?;
        let preview = subcast_core::ops::keep_preview(&state.subcast, show, episodes)?;
        return Ok(json!({
            "kind": "show",
            "show": preview.show,
            "episodes": preview.episodes.into_iter().take(40).collect::<Vec<_>>(),
            "subscribed": false,
        }));
    }
    if is_ted_latest_url(raw_input) {
        let (show, episodes) = fetch_latest_show(state, 10).await?;
        let preview = subcast_core::ops::keep_preview(&state.subcast, show, episodes)?;
        return Ok(json!({
            "kind": "show",
            "show": preview.show,
            "episodes": preview.episodes.into_iter().take(40).collect::<Vec<_>>(),
            "subscribed": false,
        }));
    }
    Err(anyhow!("未能识别该 TED 链接，请提供 ted.com/talks/... 或 ted.com/topics/... 链接"))
}

pub async fn subscribe_media_input(state: &SipState, raw_input: &str) -> Result<Value> {
    if let Some(slug) = parse_ted_slug(raw_input) {
        let ep = fetch_single_talk(state, &slug).await?;
        return Ok(json!({
            "show": Value::Null,
            "episode": ep,
        }));
    }
    if let Some(topic) = parse_ted_topic(raw_input) {
        let (show, episodes) = fetch_topic_show(state, &topic).await?;
        let mut conn = state.subcast.db.lock();
        db::upsert_show(&mut conn, &show)?;
        db::upsert_episodes(&mut conn, &episodes)?;
        let saved = db::get_show(&conn, &show.id)?.unwrap_or(show);
        return Ok(json!({
            "show": saved,
            "episode": Value::Null,
        }));
    }
    if is_ted_latest_url(raw_input) {
        let (show, episodes) = fetch_latest_show(state, 10).await?;
        let mut conn = state.subcast.db.lock();
        db::upsert_show(&mut conn, &show)?;
        db::upsert_episodes(&mut conn, &episodes)?;
        let saved = db::get_show(&conn, &show.id)?.unwrap_or(show);
        return Ok(json!({
            "show": saved,
            "episode": Value::Null,
        }));
    }
    Err(anyhow!("未能识别该 TED 链接，请提供 ted.com/talks/... 或 ted.com/topics/... 链接"))
}

async fn fetch_latest_show(state: &SipState, limit: usize) -> Result<(Show, Vec<Episode>)> {
    let cap = limit.clamp(5, 20);
    let show_id = short_hash(TED_LATEST_URL, 16);
    let mut raw_talks: Vec<Value> = Vec::new();

    let fetch_n = (cap * 2).min(24);
    let gql_q = format!(
        "{{ videos(first: {fetch_n}) {{ nodes {{ id slug title duration presenterDisplayName viewedCount publishedAt description hasTranslations primaryImageSet {{ url aspectRatioName }} }} }} }}"
    );
    if let Ok(resp) = ted_graphql(&gql_q, None).await {
        if let Some(nodes) = resp["data"]["videos"]["nodes"].as_array() {
            // Prefer recent talks that already have official TED transcripts ready, then fill with newest.
            let mut with_sub: Vec<Value> = Vec::new();
            let mut without_sub: Vec<Value> = Vec::new();
            for n in nodes {
                if n["hasTranslations"].as_bool() == Some(true) {
                    with_sub.push(n.clone());
                } else {
                    without_sub.push(n.clone());
                }
            }
            with_sub.extend(without_sub);
            raw_talks = with_sub.into_iter().take(cap).collect();
        }
    }
    if raw_talks.is_empty() {
        let html = ted_get_text(TED_LATEST_URL, false).await?;
        let next_data = extract_next_data_json(&html)?;
        if let Some(arr) = next_data["props"]["pageProps"]["initialNewest"].as_array() {
            raw_talks = arr.iter().take(cap).cloned().collect();
        }
    }

    let mut episodes = Vec::new();
    let mut seen = HashSet::new();
    for t in &raw_talks {
        let Some(slug) = t["slug"].as_str().filter(|s| is_valid_slug_token(s)) else {
            continue;
        };
        if !seen.insert(slug.to_string()) {
            continue;
        }
        let guid = make_ted_video_id(slug);
        episodes.push(Episode {
            id: short_hash(&format!("{show_id}:{guid}"), 20),
            show_id: show_id.clone(),
            guid,
            title: t["title"].as_str().unwrap_or(slug).trim().to_string(),
            published: parse_iso_ms(t["publishedAt"].as_str()),
            duration: t["duration"].as_f64(),
            audio_url: None,
            video_id: Some(make_ted_video_id(slug)),
            link: Some(talk_web_url(slug)),
            cover: proxy_cover(state, pick_best_cover(t)),
            notes: t["description"].as_str().map(|s| s.trim().to_string()),
            transcript_url: None,
            transcript_type: None,
            progress: 0.0,
            has_transcript: false,
            show_title: Some("TED 最新演讲".into()),
            deep: false,
            watched_override: None,
            origin: String::new(),
            platform: Some("ted".into()),
            content_hash: None,
        });
    }

    let cover = episodes.first().and_then(|e| e.cover.clone());
    let show = Show {
        id: show_id,
        kind: "ted".into(),
        title: "TED 最新演讲".into(),
        author: Some("TED".into()),
        cover,
        feed_url: TED_LATEST_URL.into(),
        link: Some(TED_LATEST_URL.into()),
        description: Some("TED 官方最新发布演讲合集，自带官方英中双语字幕".into()),
        updated_at: now_ms(),
        unplayed: 0,
        new_count: 0,
    };
    Ok((show, episodes))
}

/// Automatically subscribes "TED 最新演讲" (latest 8 talks) once after TED sign-in so users
/// immediately have fresh bilingual TED talks in their Media library without overriding manual unsubscribes.
pub async fn ensure_latest_show(state: &SipState, force: bool) -> Result<Value> {
    let show_id = short_hash(TED_LATEST_URL, 16);
    {
        let conn = state.subcast.db.lock();
        if let Ok(Some(existing)) = db::get_show(&conn, &show_id) {
            let shows = db::list_shows(&conn).unwrap_or_default();
            return Ok(json!({
                "seeded": false,
                "alreadySubscribed": true,
                "show": existing,
                "shows": shows,
            }));
        }
        if !force {
            let already_seeded = db::get_blob(&conn, "ted:meta", "latest-auto-seeded")
                .ok()
                .flatten()
                .is_some();
            if already_seeded {
                return Ok(json!({
                    "seeded": false,
                    "skipped": true,
                }));
            }
        }
    }

    let (show, episodes) = fetch_latest_show(state, 8).await?;
    let ep_count = episodes.len();
    let (saved, shows) = {
        let mut conn = state.subcast.db.lock();
        db::upsert_show(&mut conn, &show)?;
        db::upsert_episodes(&mut conn, &episodes)?;
        let _ = db::set_blob(&conn, "ted:meta", "latest-auto-seeded", "1");
        let saved = db::get_show(&conn, &show.id)?.unwrap_or(show);
        let shows = db::list_shows(&conn).unwrap_or_default();
        (saved, shows)
    };
    Ok(json!({
        "seeded": true,
        "alreadySubscribed": false,
        "episodesCount": ep_count,
        "show": saved,
        "shows": shows,
    }))
}

async fn fetch_topic_show(state: &SipState, topic: &str) -> Result<(Show, Vec<Episode>)> {
    let url = topic_web_url(topic);
    let html = ted_get_text(&url, false).await?;
    let next_data = extract_next_data_json(&html)?;
    let pp = &next_data["props"]["pageProps"];
    let topic_name = pp["name"].as_str().unwrap_or(topic).trim();
    let show_id = short_hash(&url, 16);
    let talks = pp["talks"].as_array().cloned().unwrap_or_default();

    let mut episodes = Vec::new();
    for t in &talks {
        let Some(slug) = t["slug"].as_str().filter(|s| is_valid_slug_token(s)) else {
            continue;
        };
        let guid = make_ted_video_id(slug);
        episodes.push(Episode {
            id: short_hash(&format!("{show_id}:{guid}"), 20),
            show_id: show_id.clone(),
            guid,
            title: t["title"].as_str().unwrap_or(slug).trim().to_string(),
            published: parse_iso_ms(t["publishedAt"].as_str()),
            duration: t["duration"].as_f64(),
            audio_url: None,
            video_id: Some(make_ted_video_id(slug)),
            link: Some(talk_web_url(slug)),
            cover: proxy_cover(state, pick_best_cover(t)),
            notes: t["description"].as_str().map(|s| s.trim().to_string()),
            transcript_url: None,
            transcript_type: None,
            progress: 0.0,
            has_transcript: false,
            show_title: Some(format!("TED · {topic_name}")),
            deep: false,
            watched_override: None,
            origin: String::new(),
            platform: Some("ted".into()),
            content_hash: None,
        });
    }

    let cover = episodes.first().and_then(|e| e.cover.clone());
    let show = Show {
        id: show_id,
        kind: "ted".into(),
        title: format!("TED · {topic_name}"),
        author: Some("TED".into()),
        cover,
        feed_url: url.clone(),
        link: Some(url),
        description: Some(format!("TED {topic_name} 主题演讲合集")),
        updated_at: now_ms(),
        unplayed: 0,
        new_count: 0,
    };
    Ok((show, episodes))
}

pub async fn refresh_topic_show(state: &SipState, show: &Show) -> Result<Show> {
    let (mut fresh_show, mut episodes) = if is_ted_latest_url(&show.feed_url) {
        fetch_latest_show(state, 10).await?
    } else {
        let topic = parse_ted_topic(&show.feed_url)
            .ok_or_else(|| anyhow!("无效的 TED 主题订阅地址：{}", show.feed_url))?;
        fetch_topic_show(state, &topic).await?
    };
    fresh_show.id = show.id.clone();
    for ep in &mut episodes {
        ep.show_id = show.id.clone();
    }
    let mut conn = state.subcast.db.lock();
    db::upsert_show(&mut conn, &fresh_show)?;
    db::upsert_episodes(&mut conn, &episodes)?;
    Ok(db::get_show(&conn, &show.id)?.unwrap_or(fresh_show))
}

pub async fn browse(state: &SipState, topic: &str, limit: usize) -> Result<Value> {
    let clean_topic = topic.trim().to_ascii_lowercase();
    let cap = limit.clamp(4, 30);
    let cache_key = format!("browse:{clean_topic}:{cap}");
    if let Some(hit) = LIST_CACHE.lock().get(&cache_key).cloned() {
        if hit.fetched_at.elapsed() < Duration::from_secs(600) {
            return Ok(hit.value);
        }
    }

    let mut results: Vec<Value> = Vec::new();
    if clean_topic.is_empty() || clean_topic == "newest" || clean_topic == "popular" {
        let fetch_n = (cap * 2).min(30);
        let gql_q = format!(
            "{{ videos(first: {fetch_n}) {{ nodes {{ id slug title duration presenterDisplayName viewedCount publishedAt description hasTranslations primaryImageSet {{ url aspectRatioName }} }} }} }}"
        );
        if let Ok(resp) = ted_graphql(&gql_q, None).await {
            if let Some(nodes) = resp["data"]["videos"]["nodes"].as_array() {
                let mut with_sub = Vec::new();
                let mut without_sub = Vec::new();
                for n in nodes {
                    if let Some(card) = parse_talk_card(state, n) {
                        if card["hasSubtitles"].as_bool() == Some(true) {
                            with_sub.push(card);
                        } else {
                            without_sub.push(card);
                        }
                    }
                }
                with_sub.extend(without_sub);
                results = with_sub.into_iter().take(cap).collect();
            }
        }
        if results.is_empty() {
            let url = if clean_topic == "popular" {
                "https://www.ted.com/talks?sort=popular"
            } else {
                "https://www.ted.com/talks"
            };
            let html = ted_get_text(url, false).await?;
            let next_data = extract_next_data_json(&html)?;
            if let Some(arr) = next_data["props"]["pageProps"]["initialNewest"].as_array() {
                for item in arr.iter().take(cap) {
                    if let Some(card) = parse_talk_card(state, item) {
                        results.push(card);
                    }
                }
            }
        }
    } else {
        let html = ted_get_text(&topic_web_url(&clean_topic), false).await?;
        let next_data = extract_next_data_json(&html)?;
        if let Some(arr) = next_data["props"]["pageProps"]["talks"].as_array() {
            for item in arr.iter().take(cap) {
                if let Some(card) = parse_talk_card(state, item) {
                    results.push(card);
                }
            }
        }
    }

    let val = json!({
        "topic": if clean_topic.is_empty() { "newest" } else { &clean_topic },
        "results": results,
    });
    LIST_CACHE.lock().insert(
        cache_key,
        ListCache {
            value: val.clone(),
            fetched_at: Instant::now(),
        },
    );
    Ok(val)
}

pub async fn search(state: &SipState, query: &str, limit: usize) -> Result<Value> {
    let q = query.trim();
    if q.is_empty() {
        return Ok(json!({ "results": [] }));
    }
    let cap = limit.clamp(1, 16);
    let cache_key = format!("search:{}:{cap}", q.to_ascii_lowercase());
    if let Some(hit) = LIST_CACHE.lock().get(&cache_key).cloned() {
        if hit.fetched_at.elapsed() < Duration::from_secs(600) {
            return Ok(hit.value);
        }
    }

    let url = format!(
        "https://www.ted.com/search?cat=talks&q={}",
        urlencoding::encode(q)
    );
    let html = ted_get_text(&url, true).await?;

    let mut seen = HashSet::new();
    let mut slugs = Vec::new();
    for cap_re in RE_TALK_HREF.captures_iter(&html) {
        if let Some(m) = cap_re.get(1) {
            let s = m.as_str();
            if is_valid_slug_token(s) && seen.insert(s.to_string()) {
                slugs.push(s.to_string());
                if slugs.len() >= cap.min(10) {
                    break;
                }
            }
        }
    }

    // Fetch talk metadata concurrently (bounded) so cards always have real titles, speakers, durations & covers.
    let mut tasks = Vec::new();
    for slug in slugs {
        tasks.push(tokio::spawn(async move {
            let next_data = fetch_talk_next_data(&slug, Some("en")).await.ok()?;
            parse_talk_page_props(&slug, &next_data).ok()
        }));
    }

    let mut results = Vec::new();
    for handle in tasks {
        if let Ok(Some(talk)) = handle.await {
            results.push(json!({
                "kind": "video",
                "id": stable_talk_episode_id(&talk.slug),
                "videoId": make_ted_video_id(&talk.slug),
                "slug": talk.slug,
                "title": talk.title,
                "author": talk.speaker,
                "authorUrl": Value::Null,
                "intro": talk.description.unwrap_or_default(),
                "cover": proxy_cover(state, talk.cover_raw),
                "feedUrl": talk_web_url(&talk.slug),
                "duration": talk.duration.map(|d| d.round() as i64),
                "views": Value::Null,
                "publishedText": "",
                "source": "ted",
                "subscribed": false,
            }));
        }
    }

    let val = json!({ "results": results });
    LIST_CACHE.lock().insert(
        cache_key,
        ListCache {
            value: val.clone(),
            fetched_at: Instant::now(),
        },
    );
    Ok(val)
}

pub async fn list_my_list(state: &SipState) -> Result<Value> {
    if !cfg!(target_os = "macos") {
        return Err(anyhow!("当前平台暂不支持同步 TED My List（公开搜索、浏览与精听均可正常使用）"));
    }
    let status = auth_status(false).await?;
    if !status["signedIn"].as_bool().unwrap_or(false) {
        return Err(anyhow!("请先登录 TED 账号后再导入我的片单"));
    }

    // Use offscreen WKWebView sharing defaultDataStore so SPA hydration & auth cookies work seamlessly.
    // Note: macOS SipWkPageFetcher strictly expects a JSON-encoded string with `ready` / `blocked` flags.
    let js_extract = r#"(() => {
        try {
            const href = String(location.href || '');
            if (href.includes('auth.ted.com') || href.includes('/session/new')) {
                return JSON.stringify({ ready: true, blocked: true, url: href, items: [] });
            }
            const out = [];
            const seen = new Set();
            const addItem = (slug, title, cover) => {
                if (!slug || typeof slug !== 'string') return;
                const clean = slug.trim();
                if (!/^[a-z0-9][a-z0-9_-]{2,160}$/i.test(clean)) return;
                const low = clean.toLowerCase();
                if (['rss', 'quick-list', 'browse', 'popular', 'newest', 'recommended', 'subtitles'].includes(low)) return;
                if (seen.has(clean)) return;
                seen.add(clean);
                out.push({
                    slug: clean,
                    title: (title || clean).replace(/\s+/g, ' ').trim() || clean,
                    cover: typeof cover === 'string' ? cover : ''
                });
            };
            const links = Array.from(document.querySelectorAll('a[href*="/talks/"]'));
            for (const a of links) {
                const linkHref = a.getAttribute('href') || '';
                const m = linkHref.match(/\/talks\/([a-z0-9][a-z0-9_-]{2,160})/i);
                if (!m) continue;
                const img = a.querySelector('img') || a.closest('article,li,div')?.querySelector('img');
                const title = a.getAttribute('aria-label') || a.textContent || img?.getAttribute('alt') || m[1];
                addItem(m[1], title, img ? (img.currentSrc || img.src || '') : '');
                if (out.length >= 60) break;
            }
            if (out.length === 0 && window.__NEXT_DATA__) {
                const walk = (node, depth) => {
                    if (!node || depth > 8 || out.length >= 60) return;
                    if (Array.isArray(node)) {
                        for (const el of node) walk(el, depth + 1);
                        return;
                    }
                    if (typeof node === 'object') {
                        if (typeof node.slug === 'string' && typeof node.title === 'string') {
                            const cover = node.primaryImageSet?.[0]?.url || node.image || node.thumbnail || '';
                            addItem(node.slug, node.title, cover);
                        }
                        for (const v of Object.values(node)) walk(v, depth + 1);
                    }
                };
                walk(window.__NEXT_DATA__.props, 0);
            }
            const ready = out.length > 0;
            return JSON.stringify({ ready, url: href, items: out });
        } catch (e) {
            return JSON.stringify({ ready: false, url: String(location.href || ''), items: [], error: String(e) });
        }
    })()"#;

    let fetched = tokio::task::spawn_blocking(move || {
        wk_cookies::fetch_page_via_wkwebview(
            "https://www.ted.com/dashboard/learning-hub",
            js_extract,
            15_000,
        )
    })
    .await
    .ok()
    .flatten()
    .ok_or_else(|| anyhow!("读取 TED 个人学习中心页面失败，请稍后重试"))?;

    let final_url = fetched["url"].as_str().unwrap_or("");
    if final_url.contains("auth.ted.com") {
        *AUTH_CACHE.lock() = None;
        return Err(anyhow!("TED 登录态已失效，请重新登录"));
    }

    let raw_items = fetched["items"].as_array().cloned().unwrap_or_default();
    let existing_ids: HashSet<String> = {
        let conn = state.subcast.db.lock();
        raw_items
            .iter()
            .filter_map(|it| it["slug"].as_str())
            .filter(|slug| is_valid_slug_token(slug))
            .map(stable_talk_episode_id)
            .filter(|id| db::get_episode(&conn, id).ok().flatten().is_some())
            .collect()
    };

    let mut items = Vec::new();
    for it in raw_items {
        let Some(slug) = it["slug"].as_str().filter(|s| is_valid_slug_token(s)) else {
            continue;
        };
        let ep_id = stable_talk_episode_id(slug);
        let title = it["title"]
            .as_str()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(slug);
        let cover = it["cover"]
            .as_str()
            .map(str::trim)
            .filter(|s| s.starts_with("http"))
            .map(|u| state.book_server.proxy_image_url(u));
        items.push(json!({
            "id": ep_id,
            "slug": slug,
            "title": title,
            "author": "TED",
            "cover": cover,
            "feedUrl": talk_web_url(slug),
            "source": "ted",
            "subscribed": existing_ids.contains(&stable_talk_episode_id(slug)),
        }));
    }

    Ok(json!({
        "items": items,
        "total": items.len(),
        "hasMore": false,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_ted_talk_and_topic_urls_strictly() {
        assert_eq!(
            parse_ted_slug("https://www.ted.com/talks/sir_ken_robinson_do_schools_kill_creativity?language=zh-cn#t-10"),
            Some("sir_ken_robinson_do_schools_kill_creativity".into())
        );
        assert_eq!(
            parse_ted_slug("HTTPS://TED.COM/talks/demo_talk_2026/"),
            Some("demo_talk_2026".into())
        );
        assert_eq!(parse_ted_slug("ted:demo_talk_2026"), Some("demo_talk_2026".into()));
        assert_eq!(parse_ted_slug("https://www.ted.com/talks"), None);
        assert_eq!(parse_ted_slug("https://www.ted.com/talks/"), None);
        assert_eq!(parse_ted_slug("https://www.ted.com/topics/ai"), None);
        assert_eq!(parse_ted_slug("https://www.ted.com/talks/talk_193328"), None);
        assert_eq!(parse_ted_slug("ted.com/talks/foo bar"), None);

        assert_eq!(
            parse_ted_topic("https://www.ted.com/topics/ai?page=2"),
            Some("ai".into())
        );
        assert!(is_ted_media_input("https://www.ted.com/talks/demo_talk_2026"));
        assert!(is_ted_media_input("https://www.ted.com/topics/technology"));
        assert!(is_ted_latest_url("https://www.ted.com/talks"));
        assert!(is_ted_latest_url("https://ted.com/talks/?sort=newest"));
        assert!(is_ted_latest_url("ted:latest"));
        assert!(!is_ted_latest_url("https://www.ted.com/talks/demo_talk_2026"));
        assert!(is_ted_media_input("https://www.ted.com/talks"));
        assert!(!is_ted_media_input("https://www.ted.com/search?q=ai"));
    }

    #[test]
    fn stable_episode_id_depends_only_on_slug() {
        let a = stable_talk_episode_id("sir_ken_robinson_do_schools_kill_creativity");
        let b = stable_talk_episode_id("sir_ken_robinson_do_schools_kill_creativity");
        let c = stable_talk_episode_id("other_talk");
        assert_eq!(a, b);
        assert_ne!(a, c);
        assert_eq!(a.len(), 20);
    }

    #[test]
    fn aligns_zh_cues_to_en_segments_with_exact_length() {
        let en = vec![
            Segment { start: 0.0, end: 4.0, text: "Good morning.".into(), words: None, speaker: None },
            Segment { start: 4.0, end: 9.0, text: "How are you?".into(), words: None, speaker: None },
            Segment { start: 9.0, end: 14.0, text: "Great.".into(), words: None, speaker: None },
        ];
        let zh = vec![
            RawCue { start: 0.2, end: 2.0, text: "早上好。".into() },
            RawCue { start: 2.1, end: 3.9, text: "大家好。".into() },
            RawCue { start: 4.5, end: 8.5, text: "你们好吗？".into() },
        ];
        let aligned = align_zh_cues_to_en(&en, &zh);
        assert_eq!(aligned.len(), en.len());
        assert_eq!(aligned[0].as_deref(), Some("早上好。大家好。"));
        assert_eq!(aligned[1].as_deref(), Some("你们好吗？"));
        assert_eq!(aligned[2], None);
    }

    #[test]
    fn parses_next_data_talk_and_cues() {
        let sample = json!({
            "props": {
                "pageProps": {
                    "videoData": {
                        "slug": "test_talk",
                        "title": "Test Talk",
                        "presenterDisplayName": "Jane Doe",
                        "duration": 600,
                        "hlsUrl": "https://hls.ted.com/project_masters/1/manifest.m3u8",
                        "videoPlayerData": {
                            "resources": {
                                "h264": [
                                    { "bitrate": 1200, "file": "https://py.tedcdn.com/test-1200k.mp4" }
                                ]
                            }
                        }
                    },
                    "transcriptData": {
                        "translation": {
                            "paragraphs": [{
                                "cues": [
                                    { "time": 1000, "text": "Hello\nworld" },
                                    { "time": 4500, "text": "Second line" }
                                ]
                            }]
                        }
                    }
                }
            }
        });
        let talk = parse_talk_page_props("test_talk", &sample).unwrap();
        assert_eq!(talk.title, "Test Talk");
        assert_eq!(talk.speaker, "Jane Doe");
        assert_eq!(talk.mp4_url.as_deref(), Some("https://py.tedcdn.com/test-1200k.mp4"));
        let cues = parse_transcript_cues(&sample, talk.duration);
        assert_eq!(cues.len(), 2);
        assert_eq!(cues[0].text, "Hello world");
        assert!((cues[0].start - 1.0).abs() < 0.001);
        assert!((cues[0].end - 4.5).abs() < 0.001);
    }
}
