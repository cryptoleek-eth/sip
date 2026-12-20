/**
 * [INPUT]: depends on crate::state::SipState, crate::wk_cookies, subcast_core::{asr, db, hlsproxy, model, net}, once_cell, parking_lot, serde_json, tokio, url
 * [OUTPUT]: exports generic yt-dlp strategy for 1,800+ non-YouTube/non-Bilibili media URLs with SSRF/injection guards, scoped ephemeral cookie jar, 3-tier playback routing (Progressive MP4/audio -> HLS dynamic proxy -> 720p cached download), and audio extraction for ASR
 * [POS]: Generic video/audio ingestion & streaming engine in ext/sip-native, keeping YouTube/Bilibili strategies decoupled from long-tail platforms
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use crate::state::SipState;
use anyhow::{Context, Result, anyhow};
use once_cell::sync::Lazy;
use parking_lot::Mutex;
use serde_json::{Value, json};
use std::collections::HashMap;
use std::net::{IpAddr, ToSocketAddrs};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};
use subcast_core::db;
use subcast_core::model::{Episode, ORIGIN_LINK, SINGLE_SHOW_ID, now_ms, short_hash};
use reqwest::Url;

pub const GENERIC_VIDEO_PREFIX: &str = "ytdlp:";
const PROBE_TIMEOUT_SECS: u64 = 25;
const DOWNLOAD_TIMEOUT_SECS: u64 = 600;
const MAX_JSON_BYTES: usize = 16 * 1024 * 1024;
const PROBE_CACHE_TTL: Duration = Duration::from_secs(900);

#[derive(Clone, Debug)]
struct CachedStream {
    resolved: Value,
    fetched_at: Instant,
}

static STREAM_CACHE: Lazy<Mutex<HashMap<String, CachedStream>>> =
    Lazy::new(|| Mutex::new(HashMap::new()));

pub fn strip_generic_video_id(video_id: &str) -> Option<&str> {
    video_id
        .trim()
        .strip_prefix(GENERIC_VIDEO_PREFIX)
        .filter(|s| !s.is_empty())
}

pub fn make_generic_video_id(ep_id: &str) -> String {
    format!("{GENERIC_VIDEO_PREFIX}{}", ep_id.trim())
}

fn is_private_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => {
            v4.is_loopback()
                || v4.is_private()
                || v4.is_link_local()
                || v4.is_unspecified()
                || v4.is_broadcast()
                || v4.is_multicast()
                || (v4.octets()[0] == 100 && (v4.octets()[1] & 0b1100_0000) == 64)
        }
        IpAddr::V6(v6) => {
            v6.is_loopback()
                || v6.is_unspecified()
                || v6.is_multicast()
                || (v6.segments()[0] & 0xfe00) == 0xfc00
                || (v6.segments()[0] & 0xffc0) == 0xfe80
        }
    }
}

/// Validates that `raw` is a safe public HTTP/HTTPS URL (no CLI flags, no file://, no SSRF targets).
pub fn validate_safe_public_url(raw: &str) -> Result<Url> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.starts_with('-') {
        return Err(anyhow!("无效的链接地址"));
    }
    let parsed = Url::parse(trimmed).map_err(|_| anyhow!("链接格式无效"))?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err(anyhow!("仅支持 http/https 链接"));
    }
    let host = parsed.host_str().ok_or_else(|| anyhow!("链接缺少域名"))?;
    if !subcast_core::hlsproxy::is_safe_public_host(host) {
        return Err(anyhow!("拒绝访问本地或私有网络地址：{host}"));
    }
    let port = parsed.port_or_known_default().unwrap_or(443);
    if let Ok(addrs) = (host, port).to_socket_addrs() {
        for addr in addrs {
            if is_private_ip(addr.ip()) {
                return Err(anyhow!("拒绝访问解析到内网 IP 的地址：{host}"));
            }
        }
    }
    Ok(parsed)
}

/// RAII wrapper for a scoped 0600 Netscape cookie file that is always removed on drop.
struct EphemeralCookieJar {
    path: PathBuf,
}

impl Drop for EphemeralCookieJar {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.path);
    }
}

fn build_scoped_cookie_jar(data_dir: &Path, url: &Url) -> Option<EphemeralCookieJar> {
    let host = url.host_str()?.to_ascii_lowercase();
    let (platform, cookie_domain) = if host == "x.com" || host.ends_with(".x.com") || host == "twitter.com" || host.ends_with(".twitter.com") {
        ("x", ".x.com")
    } else if host.ends_with("weibo.com") || host.ends_with("weibo.cn") {
        ("weibo", ".weibo.com")
    } else if host.ends_with("xiaohongshu.com") || host == "xhslink.com" {
        ("xiaohongshu", ".xiaohongshu.com")
    } else if host.ends_with("zhihu.com") {
        ("zhihu", ".zhihu.com")
    } else {
        return None;
    };

    let all_cookies = crate::wk_cookies::read_all_wk_cookies();
    let raw_cookie = crate::wk_cookies::extract_platform_cookie(platform, &all_cookies)?;
    if raw_cookie.trim().is_empty() {
        return None;
    }

    let tmp_dir = data_dir.join("tmp");
    let _ = std::fs::create_dir_all(&tmp_dir);
    let path = tmp_dir.join(format!("jar-{}-{}.txt", platform, now_ms()));
    let mut lines = String::from("# Netscape HTTP Cookie File\n");
    for part in raw_cookie.split(';') {
        if let Some((k, v)) = part.trim().split_once('=') {
            let name = k.trim();
            let val = v.trim();
            if !name.is_empty() {
                lines.push_str(&format!("{cookie_domain}\tTRUE\t/\tTRUE\t0\t{name}\t{val}\n"));
            }
        }
    }
    if std::fs::write(&path, lines).is_err() {
        return None;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600));
    }
    Some(EphemeralCookieJar { path })
}

fn normalize_platform(extractor_key: Option<&str>, url: &Url) -> String {
    let key = extractor_key.unwrap_or("").trim().to_ascii_lowercase();
    if key.contains("twitter") || key == "x" {
        return "twitter".into();
    }
    if key.contains("vimeo") {
        return "vimeo".into();
    }
    if key.contains("ted") {
        return "ted".into();
    }
    if key.contains("twitch") {
        return "twitch".into();
    }
    if key.contains("soundcloud") {
        return "soundcloud".into();
    }
    if key.contains("tiktok") {
        return "tiktok".into();
    }
    if key.contains("douyin") {
        return "douyin".into();
    }
    if key.contains("xiaohongshu") {
        return "xiaohongshu".into();
    }
    if key.contains("weibo") {
        return "weibo".into();
    }
    if key.contains("reddit") {
        return "reddit".into();
    }
    if key.contains("loom") {
        return "loom".into();
    }
    if !key.is_empty() && key != "generic" {
        return key;
    }
    url.host_str()
        .map(|h| h.trim_start_matches("www.").split('.').next().unwrap_or("generic").to_ascii_lowercase())
        .unwrap_or_else(|| "generic".into())
}

fn base_ytdlp_cmd(ytdlp: &Path, jar: Option<&EphemeralCookieJar>) -> tokio::process::Command {
    let mut cmd = tokio::process::Command::new(ytdlp);
    cmd.args([
        "--ignore-config",
        "--no-playlist",
        "--playlist-items",
        "1",
        "--no-warnings",
        "--encoding",
        "utf-8",
    ]);
    let proxy = subcast_core::net::effective_proxy();
    if !proxy.trim().is_empty() {
        cmd.env("HTTPS_PROXY", &proxy).env("HTTP_PROXY", &proxy);
    }
    if let Some(j) = jar {
        cmd.arg("--cookies").arg(&j.path);
    }
    #[cfg(windows)]
    {
        cmd.arg("--windows-filenames");
        cmd.creation_flags(0x08000000);
    }
    cmd.kill_on_drop(true);
    cmd
}

/// Runs `yt-dlp -J` safely on a validated public URL with bounded timeout & stdout size.
async fn probe_json(state: &SipState, url: &Url) -> Result<Value> {
    let ytdlp = subcast_core::asr::ytdlp(&state.subcast.data).await?;
    let jar = build_scoped_cookie_jar(&state.subcast.data, url);
    let mut cmd = base_ytdlp_cmd(&ytdlp, jar.as_ref());
    cmd.arg("-J").arg("--").arg(url.as_str());

    let output = tokio::time::timeout(Duration::from_secs(PROBE_TIMEOUT_SECS), cmd.output())
        .await
        .map_err(|_| anyhow!("解析链接超时（>{PROBE_TIMEOUT_SECS}秒），请稍后重试或检查网络"))?
        .context("无法启动 yt-dlp")?;

    if !output.status.success() {
        let err = String::from_utf8_lossy(&output.stderr);
        let first_err = err
            .lines()
            .rev()
            .find(|l| l.contains("ERROR:"))
            .unwrap_or("该链接暂不支持或需要登录后访问");
        return Err(anyhow!("{}", first_err.trim()));
    }
    if output.stdout.len() > MAX_JSON_BYTES {
        return Err(anyhow!("目标页面返回的媒体元数据过大，已中止解析"));
    }

    let info: Value = serde_json::from_slice(&output.stdout).context("解析媒体元数据失败")?;
    let live_status = info["live_status"].as_str().unwrap_or("");
    if matches!(live_status, "is_live" | "is_upcoming") || info["is_live"].as_bool() == Some(true) {
        return Err(anyhow!("暂不支持正在进行或尚未开始的直播流"));
    }
    if info["_type"].as_str() == Some("playlist") {
        return Err(anyhow!("检测到播放列表，请直接粘贴单条视频或音频链接"));
    }
    Ok(info)
}

fn extract_headers(fmt: &Value, root: &Value) -> Vec<(String, String)> {
    let src = fmt
        .get("http_headers")
        .and_then(Value::as_object)
        .or_else(|| root.get("http_headers").and_then(Value::as_object));
    let mut out = Vec::new();
    if let Some(map) = src {
        for (k, v) in map {
            if let Some(s) = v.as_str() {
                if !s.is_empty() {
                    out.push((k.clone(), s.to_string()));
                }
            }
        }
    }
    out
}

/// Selects the best instant-play stream from `yt-dlp -J` formats:
/// Tier 1: Single progressive MP4 (<= 720p preferred) or direct audio.
/// Tier 2: Standard HLS `.m3u8` manifest.
/// Tier 3: Returns None -> caller falls back to 720p cached download.
async fn pick_instant_stream(info: &Value) -> Result<Option<Value>> {
    let formats = info["formats"].as_array().cloned().unwrap_or_default();

    // Tier 1a: Progressive video+audio (MP4 / WebM), prefer height <= 720 for fast start.
    let mut best_prog: Option<(&Value, i64)> = None;
    for f in &formats {
        let proto = f["protocol"].as_str().unwrap_or("");
        if !matches!(proto, "https" | "http" | "") {
            continue;
        }
        let vcodec = f["vcodec"].as_str().unwrap_or("none");
        let acodec = f["acodec"].as_str().unwrap_or("none");
        let ext = f["ext"].as_str().unwrap_or("");
        let Some(u) = f["url"].as_str().filter(|s| s.starts_with("http")) else {
            continue;
        };
        if vcodec == "none" || acodec == "none" || !matches!(ext, "mp4" | "m4v" | "webm") {
            continue;
        }
        let h = f["height"].as_i64().unwrap_or(480);
        let score = if h <= 720 { h * 10 + 10_000 } else { 10_000 - (h - 720) };
        if best_prog.is_none_or(|(_, best_s)| score > best_s) && subcast_core::hlsproxy::register_allowed_host(u).is_ok() {
            best_prog = Some((f, score));
        }
    }
    if let Some((f, _)) = best_prog {
        let raw_url = f["url"].as_str().unwrap();
        let headers = extract_headers(f, info);
        let proxied = subcast_core::hlsproxy::proxied_with_headers(raw_url, &headers).await?;
        return Ok(Some(json!({
            "url": proxied,
            "kind": "mp4",
            "strategy": "progressive",
        })));
    }

    // Tier 1b: Audio-only direct stream (e.g. SoundCloud / X Spaces / podcasts).
    let has_any_video = formats
        .iter()
        .any(|f| f["vcodec"].as_str().is_some_and(|v| v != "none"));
    if !has_any_video {
        let mut best_audio: Option<(&Value, i64)> = None;
        for f in &formats {
            let proto = f["protocol"].as_str().unwrap_or("");
            if !matches!(proto, "https" | "http" | "") {
                continue;
            }
            let Some(u) = f["url"].as_str().filter(|s| s.starts_with("http")) else {
                continue;
            };
            let abr = f["abr"].as_f64().unwrap_or(128.0) as i64;
            if best_audio.is_none_or(|(_, s)| abr > s) && subcast_core::hlsproxy::register_allowed_host(u).is_ok() {
                best_audio = Some((f, abr));
            }
        }
        if let Some((f, _)) = best_audio {
            let raw_url = f["url"].as_str().unwrap();
            let headers = extract_headers(f, info);
            let proxied = subcast_core::hlsproxy::proxied_with_headers(raw_url, &headers).await?;
            return Ok(Some(json!({
                "url": proxied,
                "kind": "mp4",
                "strategy": "progressive-audio",
            })));
        }
    }

    // Tier 2: Standard HLS (.m3u8) manifest.
    let mut best_hls: Option<(&Value, i64)> = None;
    for f in &formats {
        let proto = f["protocol"].as_str().unwrap_or("");
        let Some(u) = f["url"].as_str().filter(|s| s.starts_with("http")) else {
            continue;
        };
        if !matches!(proto, "m3u8" | "m3u8_native") && !u.contains(".m3u8") {
            continue;
        }
        let h = f["height"].as_i64().unwrap_or(720);
        let score = if h <= 1080 { h * 10 + 10_000 } else { 10_000 - (h - 1080) };
        if best_hls.is_none_or(|(_, s)| score > s) && subcast_core::hlsproxy::register_allowed_host(u).is_ok() {
            best_hls = Some((f, score));
        }
    }
    if let Some((f, _)) = best_hls {
        let raw_url = f["url"].as_str().unwrap();
        let headers = extract_headers(f, info);
        let proxied = subcast_core::hlsproxy::proxied_with_headers(raw_url, &headers).await?;
        return Ok(Some(json!({
            "url": proxied,
            "kind": "hls",
            "strategy": "hls",
        })));
    }

    Ok(None)
}

/// Imports any yt-dlp-supported public URL into Sip's standalone `link` collection.
pub async fn import_generic_link(state: &SipState, raw_url: &str) -> Result<Episode> {
    let url = validate_safe_public_url(raw_url)?;
    let info = probe_json(state, &url).await?;

    let canonical = info["webpage_url"]
        .as_str()
        .filter(|s| s.starts_with("http"))
        .unwrap_or(url.as_str())
        .to_string();
    let platform = normalize_platform(info["extractor_key"].as_str(), &url);
    let title = info["title"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(canonical.as_str())
        .to_string();
    let author = info["uploader"]
        .as_str()
        .or_else(|| info["channel"].as_str())
        .or_else(|| info["creator"].as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let duration = info["duration"].as_f64().filter(|d| *d > 0.0);
    let cover = info["thumbnail"]
        .as_str()
        .filter(|s| s.starts_with("http"))
        .map(str::to_string);
    let notes = info["description"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);

    let guid = format!("ytdlp:{canonical}");
    let ep_id = short_hash(&format!("single:{guid}"), 20);
    let video_id = make_generic_video_id(&ep_id);

    // Pre-cache instant stream so opening the player immediately after import skips a second yt-dlp run.
    if let Ok(Some(stream)) = pick_instant_stream(&info).await {
        STREAM_CACHE.lock().insert(
            video_id.clone(),
            CachedStream {
                resolved: stream,
                fetched_at: Instant::now(),
            },
        );
    }

    let ep = Episode {
        id: ep_id.clone(),
        show_id: SINGLE_SHOW_ID.into(),
        guid,
        title,
        published: Some(now_ms()),
        duration,
        audio_url: None,
        video_id: Some(video_id),
        link: Some(canonical),
        cover,
        notes,
        transcript_url: None,
        transcript_type: None,
        progress: 0.0,
        has_transcript: false,
        show_title: author.clone().or_else(|| Some(platform.clone())),
        deep: false,
        watched_override: None,
        origin: ORIGIN_LINK.into(),
        platform: Some(platform),
        content_hash: None,
    };

    let mut conn = state.subcast.db.lock();
    db::upsert_episodes(&mut conn, std::slice::from_ref(&ep))?;
    if let Some(a) = author.as_deref() {
        let _ = db::set_blob(&conn, &ep.id, "single-author", a);
    }
    Ok(ep)
}

/// 3-tier stream resolver for `video_id = "ytdlp:<ep_id>"`.
pub async fn resolve_generic_stream(state: &SipState, video_id: &str, fresh: bool) -> Result<Value> {
    let ep_id = strip_generic_video_id(video_id).ok_or_else(|| anyhow!("无效的通用视频 ID"))?;

    // Check cached local download first (Tier 3 cache hit).
    let cache_dir = state.subcast.data.join("generic-cache");
    let cached_mp4 = cache_dir.join(format!("{ep_id}.mp4"));
    if !fresh && cached_mp4.is_file() {
        let url = subcast_core::hlsproxy::local_file(&cached_mp4).await?;
        return Ok(json!({ "url": url, "kind": "mp4", "local": true, "strategy": "cached" }));
    }

    if !fresh {
        let hit = STREAM_CACHE.lock().get(video_id).cloned();
        if let Some(c) = hit {
            if Instant::now().duration_since(c.fetched_at) < PROBE_CACHE_TTL {
                return Ok(c.resolved);
            }
        }
    }

    let raw_link = {
        let conn = state.subcast.db.lock();
        let ep = db::get_episode_resolved(&conn, ep_id)?
            .ok_or_else(|| anyhow!("找不到该链接导入条目"))?;
        ep.link.ok_or_else(|| anyhow!("该条目缺少原始链接"))?
    };
    let url = validate_safe_public_url(&raw_link)?;
    let info = probe_json(state, &url).await?;

    // Tier 1 & Tier 2: Progressive MP4/audio or standard HLS instant playback.
    if let Some(stream) = pick_instant_stream(&info).await? {
        STREAM_CACHE.lock().insert(
            video_id.to_string(),
            CachedStream {
                resolved: stream.clone(),
                fetched_at: Instant::now(),
            },
        );
        return Ok(stream);
    }

    // Tier 3: Fallback to bounded 720p cached download + Range loopback playback.
    std::fs::create_dir_all(&cache_dir)?;
    let ytdlp = subcast_core::asr::ytdlp(&state.subcast.data).await?;
    let jar = build_scoped_cookie_jar(&state.subcast.data, &url);
    let template = cache_dir.join(format!("{ep_id}.%(ext)s"));
    let mut cmd = base_ytdlp_cmd(&ytdlp, jar.as_ref());
    cmd.args([
        "-f",
        "bestvideo[height<=720][ext=mp4]+bestaudio[ext=m4a]/best[height<=720][ext=mp4]/best[height<=720]/best",
        "--merge-output-format",
        "mp4",
        "-o",
    ])
    .arg(&template)
    .arg("--")
    .arg(url.as_str());

    let out = tokio::time::timeout(Duration::from_secs(DOWNLOAD_TIMEOUT_SECS), cmd.output())
        .await
        .map_err(|_| anyhow!("缓存下载超时"))?
        .context("无法启动 yt-dlp 下载")?;
    if !out.status.success() || !cached_mp4.is_file() {
        return Err(anyhow!("无法获取该链接的可播放视频流"));
    }

    let local_url = subcast_core::hlsproxy::local_file(&cached_mp4).await?;
    Ok(json!({ "url": local_url, "kind": "mp4", "local": true, "strategy": "downloaded" }))
}

/// Downloads audio-only track for a generic yt-dlp episode so ASR transcription works seamlessly.
pub async fn download_generic_audio(state: &SipState, ep_id: &str, dest: &Path) -> Result<PathBuf> {
    let raw_link = {
        let conn = state.subcast.db.lock();
        let ep = db::get_episode_resolved(&conn, ep_id)?
            .ok_or_else(|| anyhow!("找不到该链接导入条目"))?;
        ep.link.ok_or_else(|| anyhow!("该条目缺少原始链接"))?
    };
    let url = validate_safe_public_url(&raw_link)?;
    if let Some(parent) = dest.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let ytdlp = subcast_core::asr::ytdlp(&state.subcast.data).await?;
    let jar = build_scoped_cookie_jar(&state.subcast.data, &url);
    let mut cmd = base_ytdlp_cmd(&ytdlp, jar.as_ref());
    cmd.args([
        "-f",
        "bestaudio[ext=m4a]/bestaudio/best",
        "-o",
    ])
    .arg(dest)
    .arg("--")
    .arg(url.as_str());

    let out = tokio::time::timeout(Duration::from_secs(DOWNLOAD_TIMEOUT_SECS), cmd.output())
        .await
        .map_err(|_| anyhow!("音频下载超时"))?
        .context("无法启动 yt-dlp 下载音频")?;
    if !out.status.success() || !dest.is_file() {
        return Err(anyhow!("下载通用链接音频失败"));
    }
    Ok(dest.to_path_buf())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_ssrf_and_flag_injection() {
        assert!(validate_safe_public_url("--exec=whoami").is_err());
        assert!(validate_safe_public_url("file:///etc/passwd").is_err());
        assert!(validate_safe_public_url("http://127.0.0.1:8080/a").is_err());
        assert!(validate_safe_public_url("http://169.254.169.254/latest/meta-data").is_err());
        assert!(validate_safe_public_url("http://localhost/test").is_err());
        assert!(validate_safe_public_url("https://vimeo.com/123456").is_ok());
    }
}
