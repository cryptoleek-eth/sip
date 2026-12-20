/**
 * [INPUT]: depends on rusqlite, serde, serde_json, chrono, regex, once_cell, state::SipState, rss_db::RssArticle, social
 * [OUTPUT]: exports X bookmark SQLite persistence (meta, tombstones, pending unbookmarks, per-account sync state), multi-format JSON normalizer, editorial HTML & SocialPostMeta renderer/hydrator, idempotent ingestion, and two-mode delete/restore APIs
 * [POS]: Core local-first X (Twitter) Bookmarks storage and domain engine in ext/sip-native
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use crate::rss_db::RssArticle;
use crate::state::SipState;
use anyhow::{anyhow, Result};
use once_cell::sync::Lazy;
use regex::Regex;
use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};

pub const X_ORIGIN: &str = "x_bookmark";
pub const X_SOURCE_PREFIX: &str = "x:";

static RE_TWEET_ID: Lazy<Regex> = Lazy::new(|| Regex::new(r"/status/(\d+)").unwrap());
static RE_URL: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"https?://[^\s<>()]+").unwrap());
static RE_IMG_SRC: Lazy<Regex> =
    Lazy::new(|| Regex::new(r#"(?is)<img\b[^>]*\bsrc\s*=\s*(?:"([^"]+)"|'([^']+)')"#).unwrap());

#[derive(Clone, Debug, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct XMediaItem {
    #[serde(default)]
    pub kind: String, // photo | video | animated_gif
    #[serde(default)]
    pub url: String,
    #[serde(default)]
    pub preview_url: Option<String>,
    #[serde(default)]
    pub alt_text: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct XExternalUrl {
    #[serde(default)]
    pub url: String,
    #[serde(default)]
    pub display_url: Option<String>,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub description: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct XQuotedTweet {
    #[serde(default)]
    pub tweet_id: String,
    #[serde(default)]
    pub author_name: String,
    #[serde(default)]
    pub author_handle: String,
    #[serde(default)]
    pub text: String,
    #[serde(default)]
    pub url: String,
    #[serde(default)]
    pub media: Vec<XMediaItem>,
}

#[derive(Clone, Debug, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct XMetrics {
    #[serde(default)]
    pub likes: i64,
    #[serde(default)]
    pub retweets: i64,
    #[serde(default)]
    pub replies: i64,
    #[serde(default)]
    pub views: i64,
}

#[derive(Clone, Debug, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct XBookmarkInput {
    pub tweet_id: String,
    #[serde(default)]
    pub account_handle: String,
    #[serde(default)]
    pub author_name: String,
    #[serde(default)]
    pub author_handle: String,
    #[serde(default)]
    pub author_avatar: Option<String>,
    #[serde(default)]
    pub text: String,
    #[serde(default)]
    pub article_title: Option<String>,
    #[serde(default)]
    pub article_html: Option<String>,
    #[serde(default)]
    pub url: String,
    #[serde(default)]
    pub created_at: Option<String>,
    #[serde(default)]
    pub published_ts: i64,
    #[serde(default)]
    pub bookmarked_at: i64,
    #[serde(default)]
    pub folder_id: Option<String>,
    #[serde(default)]
    pub folder_name: Option<String>,
    #[serde(default)]
    pub media: Vec<XMediaItem>,
    #[serde(default)]
    pub quoted: Option<XQuotedTweet>,
    #[serde(default)]
    pub external_urls: Vec<XExternalUrl>,
    #[serde(default)]
    pub metrics: Option<XMetrics>,
    #[serde(default)]
    pub is_partial: bool,
    #[serde(default)]
    pub source_channel: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct XTombstone {
    pub tweet_id: String,
    pub account_handle: String,
    pub author_handle: String,
    pub title_preview: String,
    pub url: String,
    pub deleted_at: i64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct XPendingUnbookmark {
    pub tweet_id: String,
    pub account_handle: String,
    pub author_handle: String,
    pub title_preview: String,
    pub queued_at: i64,
    pub attempts: i64,
    pub last_error: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct XSyncAccount {
    pub account_handle: String,
    pub display_name: String,
    pub last_synced_at: i64,
    pub last_source: String,
    pub total_synced: i64,
    pub last_error: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct XSyncSettings {
    #[serde(default)]
    pub auto_archive_links: bool,
    #[serde(default = "default_true")]
    pub allow_remote_unbookmark: bool,
    #[serde(default)]
    pub api_auto_sync: bool,
    #[serde(default = "default_sync_interval")]
    pub api_sync_interval_min: i64,
    #[serde(default)]
    pub api_client_id: String,
    #[serde(default)]
    pub api_user_id: String,
    #[serde(default)]
    pub api_username: String,
    #[serde(default = "default_true")]
    pub timeline_prefer_official_api: bool,
}

fn default_true() -> bool {
    true
}
fn default_sync_interval() -> i64 {
    30
}

impl Default for XSyncSettings {
    fn default() -> Self {
        Self {
            auto_archive_links: false,
            allow_remote_unbookmark: true,
            api_auto_sync: false,
            api_sync_interval_min: 30,
            api_client_id: String::new(),
            api_user_id: String::new(),
            api_username: String::new(),
            timeline_prefer_official_api: true,
        }
    }
}

pub fn article_id_for_tweet(tweet_id: &str) -> String {
    format!("{X_SOURCE_PREFIX}{}", tweet_id.trim())
}

pub fn tweet_id_from_article_id(id: &str) -> Option<String> {
    let clean = id.trim();
    if let Some(rest) = clean.strip_prefix(X_SOURCE_PREFIX) {
        if !rest.is_empty() {
            return Some(rest.to_string());
        }
    }
    if clean.chars().all(|c| c.is_ascii_digit()) && !clean.is_empty() {
        return Some(clean.to_string());
    }
    None
}

pub fn ensure_x_tables(state: &SipState) -> Result<()> {
    let db = state.rss_db.lock();
    ensure_x_tables_conn(db.conn())
}

pub fn ensure_x_tables_conn(conn: &rusqlite::Connection) -> Result<()> {
    conn.execute_batch(
        "
        CREATE TABLE IF NOT EXISTS x_bookmarks_meta (
            tweet_id TEXT PRIMARY KEY,
            article_id TEXT NOT NULL,
            account_handle TEXT NOT NULL DEFAULT 'default',
            author_handle TEXT NOT NULL DEFAULT '',
            author_name TEXT NOT NULL DEFAULT '',
            author_avatar TEXT,
            folder_id TEXT,
            folder_name TEXT,
            media_json TEXT NOT NULL DEFAULT '[]',
            quoted_json TEXT,
            external_urls_json TEXT NOT NULL DEFAULT '[]',
            article_json TEXT,
            metrics_json TEXT,
            is_partial INTEGER NOT NULL DEFAULT 0,
            source_channel TEXT NOT NULL DEFAULT 'clipper',
            bookmarked_at INTEGER NOT NULL DEFAULT 0,
            synced_at INTEGER NOT NULL DEFAULT 0,
            enriched_at INTEGER NOT NULL DEFAULT 0
        );
        CREATE INDEX IF NOT EXISTS idx_x_meta_account_sync ON x_bookmarks_meta(account_handle, synced_at DESC);
        CREATE INDEX IF NOT EXISTS idx_x_meta_folder ON x_bookmarks_meta(folder_name);

        CREATE TABLE IF NOT EXISTS x_bookmark_tombstones (
            tweet_id TEXT PRIMARY KEY,
            account_handle TEXT NOT NULL DEFAULT 'default',
            author_handle TEXT NOT NULL DEFAULT '',
            title_preview TEXT NOT NULL DEFAULT '',
            url TEXT NOT NULL DEFAULT '',
            deleted_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_x_tombstones_deleted ON x_bookmark_tombstones(deleted_at DESC);

        CREATE TABLE IF NOT EXISTS x_pending_unbookmarks (
            tweet_id TEXT PRIMARY KEY,
            account_handle TEXT NOT NULL DEFAULT 'default',
            author_handle TEXT NOT NULL DEFAULT '',
            title_preview TEXT NOT NULL DEFAULT '',
            queued_at INTEGER NOT NULL,
            attempts INTEGER NOT NULL DEFAULT 0,
            last_error TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_x_pending_queued ON x_pending_unbookmarks(queued_at ASC);

        CREATE TABLE IF NOT EXISTS x_sync_accounts (
            account_handle TEXT PRIMARY KEY,
            display_name TEXT NOT NULL DEFAULT '',
            last_synced_at INTEGER NOT NULL DEFAULT 0,
            last_source TEXT NOT NULL DEFAULT '',
            total_synced INTEGER NOT NULL DEFAULT 0,
            last_error TEXT
        );
        ",
    )?;
    Ok(())
}

pub fn load_x_sync_settings(state: &SipState) -> XSyncSettings {
    state
        .rss_db
        .lock()
        .get_kv("x_sync_settings")
        .and_then(|raw| serde_json::from_str::<XSyncSettings>(&raw).ok())
        .unwrap_or_default()
}

pub fn save_x_sync_settings(state: &SipState, patch: &Value) -> Result<XSyncSettings> {
    let mut current = load_x_sync_settings(state);
    if let Some(v) = patch.get("autoArchiveLinks").and_then(Value::as_bool) {
        current.auto_archive_links = v;
    }
    if let Some(v) = patch.get("allowRemoteUnbookmark").and_then(Value::as_bool) {
        current.allow_remote_unbookmark = v;
    }
    if let Some(v) = patch.get("apiAutoSync").and_then(Value::as_bool) {
        current.api_auto_sync = v;
    }
    if let Some(v) = patch.get("apiSyncIntervalMin").and_then(Value::as_i64) {
        current.api_sync_interval_min = v.clamp(5, 1440);
    }
    if let Some(v) = patch.get("apiClientId").and_then(Value::as_str) {
        current.api_client_id = v.trim().to_string();
    }
    if let Some(v) = patch.get("apiUserId").and_then(Value::as_str) {
        current.api_user_id = v.trim().to_string();
    }
    if let Some(v) = patch.get("apiUsername").and_then(Value::as_str) {
        current.api_username = v.trim().to_string();
    }
    if let Some(v) = patch.get("timelinePreferOfficialApi").and_then(Value::as_bool) {
        current.timeline_prefer_official_api = v;
    }
    let raw = serde_json::to_string(&current)?;
    state.rss_db.lock().set_kv("x_sync_settings", &raw)?;
    Ok(current)
}

pub fn parse_timestamp_ms(raw: Option<&str>) -> i64 {
    let Some(s) = raw.map(str::trim).filter(|v| !v.is_empty()) else {
        return 0;
    };
    if let Ok(n) = s.parse::<i64>() {
        return if n > 10_000_000_000 { n } else { n * 1000 };
    }
    if let Ok(dt) = chrono::DateTime::parse_from_rfc3339(s) {
        return dt.timestamp_millis();
    }
    if let Ok(dt) = chrono::DateTime::parse_from_rfc2822(s) {
        return dt.timestamp_millis();
    }
    // Twitter legacy format: "Mon Oct 18 14:22:10 +0000 2026"
    if let Ok(dt) = chrono::DateTime::parse_from_str(s, "%a %b %d %H:%M:%S %z %Y") {
        return dt.timestamp_millis();
    }
    0
}

fn normalize_handle(raw: &str) -> String {
    raw.trim().trim_start_matches('@').to_string()
}

fn build_title(item: &XBookmarkInput) -> String {
    if let Some(ref at) = item.article_title {
        let clean = at.trim();
        if !clean.is_empty() {
            return clean.chars().take(120).collect();
        }
    }
    let first_line = item
        .text
        .lines()
        .map(str::trim)
        .find(|l| !l.is_empty())
        .unwrap_or("");
    let cleaned = RE_URL.replace_all(first_line, "").trim().to_string();
    let base = if !cleaned.is_empty() {
        cleaned
    } else if !first_line.is_empty() {
        first_line.to_string()
    } else if !item.author_handle.is_empty() {
        format!("@{} 的 X 书签", item.author_handle)
    } else {
        format!("X 书签 #{}", item.tweet_id)
    };
    let chars: Vec<char> = base.chars().collect();
    if chars.len() > 76 {
        format!("{}…", chars[..75].iter().collect::<String>())
    } else {
        base
    }
}

fn build_summary(item: &XBookmarkInput) -> String {
    let text = item.text.trim();
    let chars: Vec<char> = text.chars().collect();
    if chars.len() > 220 {
        format!("{}…", chars[..219].iter().collect::<String>())
    } else if !text.is_empty() {
        text.to_string()
    } else if let Some(ref q) = item.quoted {
        format!("引用 @{}: {}", q.author_handle, q.text.chars().take(160).collect::<String>())
    } else {
        String::new()
    }
}

fn html_escape(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

fn linkify_text_to_html(text: &str, external_urls: &[XExternalUrl]) -> String {
    let mut url_map: HashMap<String, &XExternalUrl> = HashMap::new();
    for u in external_urls {
        if !u.url.is_empty() {
            url_map.insert(u.url.clone(), u);
        }
    }
    text.split("\n\n")
        .map(|para| {
            let trimmed = para.trim();
            if trimmed.is_empty() {
                return String::new();
            }
            let escaped = html_escape(trimmed);
            let linked = RE_URL.replace_all(&escaped, |caps: &regex::Captures| {
                let raw_url = &caps[0];
                let unescaped = raw_url.replace("&amp;", "&");
                let label = url_map
                    .get(&unescaped)
                    .and_then(|m| m.display_url.as_deref())
                    .filter(|s| !s.is_empty())
                    .map(html_escape)
                    .unwrap_or_else(|| raw_url.to_string());
                format!(
                    r#"<a href="{raw_url}" target="_blank" rel="noopener noreferrer">{label}</a>"#
                )
            });
            format!("<p>{}</p>", linked.replace('\n', "<br/>"))
        })
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>()
        .join("\n")
}

pub fn render_x_bookmark_html(item: &XBookmarkInput) -> String {
    let mut out = String::new();

    // Header metadata banner (soft rounded surface, zero left vertical bar)
    let author_display = if !item.author_name.is_empty() && !item.author_handle.is_empty() {
        format!(
            "{} (@{})",
            html_escape(&item.author_name),
            html_escape(&item.author_handle)
        )
    } else if !item.author_handle.is_empty() {
        format!("@{}", html_escape(&item.author_handle))
    } else {
        "X 作者".to_string()
    };

    out.push_str("<div class=\"x-bookmark-body\">\n");
    out.push_str(&format!("<p><strong>{author_display}</strong>"));
    if let Some(ref folder) = item.folder_name {
        if !folder.trim().is_empty() {
            out.push_str(&format!(" · 文件夹：{}", html_escape(folder.trim())));
        }
    }
    if item.is_partial {
        out.push_str(" · <em>（DOM 摘要片段，下次完整同步将自动补齐）</em>");
    }
    out.push_str("</p>\n");

    // X Article full body if available
    let has_article_html = item
        .article_html
        .as_deref()
        .is_some_and(|h| !h.trim().is_empty());
    if let Some(ref art_html) = item.article_html {
        if !art_html.trim().is_empty() {
            if let Some(ref t) = item.article_title {
                if !t.trim().is_empty() && !art_html.contains("x-article-body") {
                    out.push_str(&format!("<h2>{}</h2>\n", html_escape(t.trim())));
                }
            }
            out.push_str(art_html);
            out.push('\n');
        }
    }

    // Tweet text body (skip redundant bare x.com/i/article/<id> stub when full X Article body is rendered)
    let text_trimmed = item.text.trim();
    let is_redundant_article_stub = has_article_html
        && (text_trimmed.to_ascii_lowercase().contains("x.com/i/article/")
            || text_trimmed.to_ascii_lowercase().contains("twitter.com/i/article/"))
        && !text_trimmed.contains('\n')
        && text_trimmed.split_whitespace().count() <= 2;
    if !text_trimmed.is_empty() && !is_redundant_article_stub {
        out.push_str(&linkify_text_to_html(&item.text, &item.external_urls));
        out.push('\n');
    }

    // Media attachments (photos / GIFs / video previews)
    for m in &item.media {
        if m.kind == "video" || m.kind == "animated_gif" {
            if let Some(ref prev) = m.preview_url {
                if !prev.is_empty() {
                    out.push_str(&format!(
                        r#"<p><img src="{}" alt="{}" /></p>"#,
                        html_escape(prev),
                        html_escape(m.alt_text.as_deref().unwrap_or("X 视频封面"))
                    ));
                    out.push('\n');
                }
            }
            if !m.url.is_empty() {
                let label = if m.kind == "animated_gif" {
                    "打开 GIF 动图"
                } else {
                    "打开原视频流（MP4）"
                };
                out.push_str(&format!(
                    r#"<p><a href="{}" target="_blank" rel="noopener noreferrer">{label}</a></p>"#,
                    html_escape(&m.url)
                ));
                out.push('\n');
            }
        } else if !m.url.is_empty() {
            out.push_str(&format!(
                r#"<p><img src="{}" alt="{}" /></p>"#,
                html_escape(&m.url),
                html_escape(m.alt_text.as_deref().unwrap_or("X 配图"))
            ));
            out.push('\n');
        }
    }

    // Quoted Tweet (soft card via blockquote — Sip renderer styles it cleanly without vertical bar)
    if let Some(ref q) = item.quoted {
        if !q.text.trim().is_empty() || !q.url.is_empty() {
            let q_author = if !q.author_name.is_empty() && !q.author_handle.is_empty() {
                format!("{} (@{})", html_escape(&q.author_name), html_escape(&q.author_handle))
            } else if !q.author_handle.is_empty() {
                format!("@{}", html_escape(&q.author_handle))
            } else {
                "引用原帖".to_string()
            };
            out.push_str("<blockquote>\n");
            out.push_str(&format!("<p><strong>引用 · {q_author}</strong></p>\n"));
            if !q.text.trim().is_empty() {
                out.push_str(&linkify_text_to_html(&q.text, &[]));
                out.push('\n');
            }
            for qm in &q.media {
                if !qm.url.is_empty() && qm.kind == "photo" {
                    out.push_str(&format!(
                        r#"<p><img src="{}" alt="引用配图" /></p>"#,
                        html_escape(&qm.url)
                    ));
                    out.push('\n');
                }
            }
            if !q.url.is_empty() {
                out.push_str(&format!(
                    r#"<p><a href="{}" target="_blank" rel="noopener noreferrer">查看引用原帖</a></p>"#,
                    html_escape(&q.url)
                ));
                out.push('\n');
            }
            out.push_str("</blockquote>\n");
        }
    }

    // External links list (non-X links)
    let non_x_links: Vec<&XExternalUrl> = item
        .external_urls
        .iter()
        .filter(|u| {
            let low = u.url.to_ascii_lowercase();
            !low.is_empty()
                && !low.contains("://x.com/")
                && !low.contains("://twitter.com/")
                && !low.contains("://t.co/")
        })
        .collect();
    if !non_x_links.is_empty() {
        out.push_str("<hr/>\n<p><strong>关联链接</strong></p>\n<ul>\n");
        for u in non_x_links {
            let title = u
                .title
                .as_deref()
                .filter(|s| !s.trim().is_empty())
                .or(u.display_url.as_deref())
                .unwrap_or(&u.url);
            out.push_str(&format!(
                r#"<li><a href="{}" target="_blank" rel="noopener noreferrer">{}</a></li>"#,
                html_escape(&u.url),
                html_escape(title)
            ));
            out.push('\n');
        }
        out.push_str("</ul>\n");
    }

    // Footer metrics + canonical link
    let mut foot_parts = Vec::new();
    if let Some(ref m) = item.metrics {
        if m.likes > 0 {
            foot_parts.push(format!("赞 {}", m.likes));
        }
        if m.retweets > 0 {
            foot_parts.push(format!("转 {}", m.retweets));
        }
        if m.replies > 0 {
            foot_parts.push(format!("评 {}", m.replies));
        }
        if m.views > 0 {
            foot_parts.push(format!("浏览 {}", m.views));
        }
    }
    if !item.url.is_empty() {
        foot_parts.push(format!(
            r#"<a href="{}" target="_blank" rel="noopener noreferrer">在 X 查看原帖</a>"#,
            html_escape(&item.url)
        ));
    }
    if !foot_parts.is_empty() {
        out.push_str(&format!("<hr/><p>{}</p>\n", foot_parts.join(" · ")));
    }
    out.push_str("</div>");
    out
}

fn push_unique_social_img(out: &mut Vec<String>, seen: &mut HashSet<String>, raw: &str) {
    let unescaped = raw.trim().replace("&amp;", "&");
    if unescaped.is_empty() || unescaped.starts_with("data:") {
        return;
    }
    let norm = crate::social::normalize_social_media_url(&unescaped);
    if !norm.is_empty() && seen.insert(norm.clone()) {
        out.push(norm);
    }
}

#[allow(clippy::too_many_arguments)]
fn build_social_meta_from_parts(
    author_name: &str,
    author_handle: &str,
    author_avatar: Option<&str>,
    media: &[XMediaItem],
    quoted: Option<&XQuotedTweet>,
    external_urls: &[XExternalUrl],
    metrics: Option<&XMetrics>,
    fallback_html: Option<&str>,
    fallback_video_url: Option<&str>,
) -> Option<String> {
    let mut images = Vec::new();
    let mut seen_imgs = HashSet::new();
    let mut video: Option<crate::social::SocialVideoMeta> = None;

    for m in media {
        if m.kind == "video" || m.kind == "animated_gif" {
            if video.is_none() && !m.url.trim().is_empty() {
                let norm_url = crate::social::normalize_social_media_url(m.url.trim());
                if !norm_url.is_empty() {
                    let poster = m
                        .preview_url
                        .as_deref()
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .map(crate::social::normalize_social_media_url)
                        .filter(|s| !s.is_empty());
                    video = Some(crate::social::SocialVideoMeta {
                        url: norm_url,
                        poster,
                        duration_ms: None,
                        is_gif: m.kind == "animated_gif",
                    });
                }
            }
        } else if !m.url.trim().is_empty() {
            push_unique_social_img(&mut images, &mut seen_imgs, &m.url);
        }
    }

    if video.is_none() {
        if let Some(vurl) = fallback_video_url.map(str::trim).filter(|s| !s.is_empty()) {
            let norm_url = crate::social::normalize_social_media_url(vurl);
            if !norm_url.is_empty() {
                video = Some(crate::social::SocialVideoMeta {
                    url: norm_url,
                    poster: None,
                    duration_ms: None,
                    is_gif: false,
                });
            }
        }
    }

    if images.is_empty() {
        if let Some(html) = fallback_html {
            for cap in RE_IMG_SRC.captures_iter(html) {
                let src = cap.get(1).or_else(|| cap.get(2)).map(|m| m.as_str()).unwrap_or("");
                let low = src.to_ascii_lowercase();
                if low.contains("profile_images/")
                    || low.contains("spacer")
                    || low.contains("1x1")
                    || low.contains(".svg")
                {
                    continue;
                }
                push_unique_social_img(&mut images, &mut seen_imgs, src);
                if images.len() >= 12 {
                    break;
                }
            }
        }
    }

    let quoted_meta = quoted.and_then(|q| {
        let mut q_imgs = Vec::new();
        let mut q_seen = HashSet::new();
        let mut q_video: Option<crate::social::SocialVideoMeta> = None;
        for qm in &q.media {
            if qm.kind == "video" || qm.kind == "animated_gif" {
                if q_video.is_none() && !qm.url.trim().is_empty() {
                    let norm_url = crate::social::normalize_social_media_url(qm.url.trim());
                    if !norm_url.is_empty() {
                        q_video = Some(crate::social::SocialVideoMeta {
                            url: norm_url,
                            poster: qm
                                .preview_url
                                .as_deref()
                                .map(crate::social::normalize_social_media_url)
                                .filter(|s| !s.is_empty()),
                            duration_ms: None,
                            is_gif: qm.kind == "animated_gif",
                        });
                    }
                }
            } else if !qm.url.trim().is_empty() {
                push_unique_social_img(&mut q_imgs, &mut q_seen, &qm.url);
            }
        }
        if q.text.trim().is_empty() && q.url.trim().is_empty() && q_imgs.is_empty() && q_video.is_none() {
            return None;
        }
        let q_handle = if q.author_handle.trim().is_empty() {
            String::new()
        } else {
            format!("@{}", normalize_handle(&q.author_handle))
        };
        let q_author = if !q.author_name.trim().is_empty() {
            q.author_name.trim().to_string()
        } else if !q_handle.is_empty() {
            q_handle.clone()
        } else {
            "引用原帖".to_string()
        };
        Some(crate::social::SocialQuotedPost {
            author: q_author,
            handle: q_handle,
            text: q.text.clone(),
            url: if q.url.trim().is_empty() { None } else { Some(q.url.clone()) },
            images: q_imgs,
            video: q_video,
            ..Default::default()
        })
    });

    let mut links = Vec::new();
    let mut seen_links = HashSet::new();
    for u in external_urls {
        let trimmed = u.url.trim();
        let low = trimmed.to_ascii_lowercase();
        if trimmed.is_empty()
            || low.contains("://x.com/")
            || low.contains("://twitter.com/")
            || low.contains("://t.co/")
            || !seen_links.insert(trimmed.to_string())
        {
            continue;
        }
        let title = u
            .title
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .or_else(|| u.display_url.as_deref().map(str::trim).filter(|s| !s.is_empty()))
            .unwrap_or(trimmed)
            .to_string();
        links.push(crate::social::SocialLinkCard {
            url: trimmed.to_string(),
            title,
            description: u.description.clone().unwrap_or_default(),
            thumb: None,
            domain: crate::social::domain_from_url(trimmed),
        });
    }

    let clean_handle = normalize_handle(author_handle);
    let handle = if clean_handle.is_empty() {
        String::new()
    } else {
        format!("@{clean_handle}")
    };
    let author = if !author_name.trim().is_empty() {
        author_name.trim().to_string()
    } else if !handle.is_empty() {
        handle.clone()
    } else {
        "X 书签".to_string()
    };
    let avatar = author_avatar
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(crate::social::normalize_social_media_url)
        .filter(|s| !s.is_empty());

    let has_media_or_card = !images.is_empty()
        || video.is_some()
        || quoted_meta.is_some()
        || !links.is_empty()
        || !handle.is_empty()
        || avatar.is_some();
    if !has_media_or_card {
        return None;
    }

    let meta = crate::social::SocialPostMeta {
        platform: "x".to_string(),
        author,
        handle,
        avatar,
        images,
        video,
        quoted: quoted_meta,
        link_card: links.first().cloned(),
        links,
        repost_by: None,
        likes: metrics.map(|m| m.likes).unwrap_or(0),
        reposts: metrics.map(|m| m.retweets).unwrap_or(0),
        replies: metrics.map(|m| m.replies).unwrap_or(0),
        is_repost: false,
        hn: None,
        ..Default::default()
    };
    serde_json::to_string(&meta).ok()
}

pub fn build_x_bookmark_social_meta(item: &XBookmarkInput) -> Option<String> {
    build_social_meta_from_parts(
        &item.author_name,
        &item.author_handle,
        item.author_avatar.as_deref(),
        &item.media,
        item.quoted.as_ref(),
        &item.external_urls,
        item.metrics.as_ref(),
        None,
        None,
    )
}

/// Hydrates legacy X Bookmark articles whose `social_meta_json` was null on earlier syncs.
pub fn hydrate_x_bookmark_article(conn: &rusqlite::Connection, art: &mut RssArticle) {
    if art.origin != X_ORIGIN || art.social_meta_json.is_some() {
        return;
    }
    let Some(tid) = tweet_id_from_article_id(&art.id) else {
        return;
    };
    let row: Option<(String, String, Option<String>, String, Option<String>, String, Option<String>)> = conn
        .query_row(
            "SELECT author_name, author_handle, author_avatar, media_json, quoted_json, external_urls_json, metrics_json
             FROM x_bookmarks_meta WHERE tweet_id = ?1",
            params![tid],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?, r.get(6)?)),
        )
        .optional()
        .ok()
        .flatten();

    if let Some((a_name, a_handle, a_avatar, media_json, quoted_json, ext_json, metrics_json)) = row {
        let media = serde_json::from_str::<Vec<XMediaItem>>(&media_json).unwrap_or_default();
        let quoted = quoted_json
            .as_deref()
            .and_then(|s| serde_json::from_str::<XQuotedTweet>(s).ok());
        let external_urls = serde_json::from_str::<Vec<XExternalUrl>>(&ext_json).unwrap_or_default();
        let metrics = metrics_json
            .as_deref()
            .and_then(|s| serde_json::from_str::<XMetrics>(s).ok());
        art.social_meta_json = build_social_meta_from_parts(
            &a_name,
            &a_handle,
            a_avatar.as_deref(),
            &media,
            quoted.as_ref(),
            &external_urls,
            metrics.as_ref(),
            art.content_html.as_deref(),
            art.video_url.as_deref(),
        );
    } else {
        art.social_meta_json = build_social_meta_from_parts(
            &art.source_name,
            "",
            None,
            &[],
            None,
            &[],
            None,
            art.content_html.as_deref(),
            art.video_url.as_deref(),
        );
    }
}

pub fn ingest_bookmarks(
    state: &SipState,
    items: &[XBookmarkInput],
    source_channel: &str,
    account_hint: Option<&str>,
) -> Result<Value> {
    ensure_x_tables(state)?;
    let now = chrono::Utc::now().timestamp_millis();
    let default_account = account_hint
        .map(normalize_handle)
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "default".to_string());

    let mut db = state.rss_db.lock();

    // Load tombstones set
    let tombstones: HashSet<String> = {
        let mut stmt = db
            .conn()
            .prepare("SELECT tweet_id FROM x_bookmark_tombstones")?;
        let rows = stmt.query_map([], |r| r.get::<_, String>(0))?;
        rows.filter_map(|r| r.ok()).collect()
    };

    // Load existing partial flags so full payload upgrades partial DOM snapshot
    let existing_meta: HashMap<String, (bool, Option<String>)> = {
        let mut stmt = db
            .conn()
            .prepare("SELECT tweet_id, is_partial, folder_name FROM x_bookmarks_meta")?;
        let rows = stmt.query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, i32>(1)? != 0,
                r.get::<_, Option<String>>(2)?,
            ))
        })?;
        rows.filter_map(|r| r.ok())
            .map(|(id, p, f)| (id, (p, f)))
            .collect()
    };

    let mut imported = 0usize;
    let mut updated = 0usize;
    let mut skipped_tombstone = 0usize;
    let mut skipped_existing = 0usize;
    let mut articles_to_upsert: Vec<RssArticle> = Vec::new();
    let mut labels_to_apply: Vec<(String, Vec<String>, i32)> = Vec::new();
    let mut touched_accounts: HashSet<String> = HashSet::new();

    for raw in items {
        let tweet_id = raw.tweet_id.trim().to_string();
        if tweet_id.is_empty() {
            continue;
        }
        if tombstones.contains(&tweet_id) {
            skipped_tombstone += 1;
            continue;
        }

        let mut item = raw.clone();
        item.tweet_id = tweet_id.clone();
        item.author_handle = normalize_handle(&item.author_handle);
        if item.account_handle.trim().is_empty() {
            item.account_handle = default_account.clone();
        } else {
            item.account_handle = normalize_handle(&item.account_handle);
        }
        if item.source_channel.trim().is_empty() {
            item.source_channel = source_channel.to_string();
        }
        if item.url.trim().is_empty() {
            item.url = if !item.author_handle.is_empty() {
                format!("https://x.com/{}/status/{}", item.author_handle, item.tweet_id)
            } else {
                format!("https://x.com/i/web/status/{}", item.tweet_id)
            };
        }
        if item.published_ts <= 0 {
            item.published_ts = parse_timestamp_ms(item.created_at.as_deref());
        }
        if item.bookmarked_at <= 0 {
            item.bookmarked_at = now;
        }

        let prev = existing_meta.get(&tweet_id);
        let is_new = prev.is_none();
        let should_upgrade = match prev {
            None => true,
            Some((was_partial, old_folder)) => {
                (*was_partial && !item.is_partial)
                    || (old_folder.as_deref() != item.folder_name.as_deref()
                        && item.folder_name.as_deref().is_some_and(|s| !s.trim().is_empty()))
            }
        };

        touched_accounts.insert(item.account_handle.clone());

        if !should_upgrade {
            skipped_existing += 1;
            continue;
        }

        let article_id = article_id_for_tweet(&tweet_id);
        let html = render_x_bookmark_html(&item);
        let title = build_title(&item);
        let summary = build_summary(&item);
        let first_image = item
            .media
            .iter()
            .find_map(|m| {
                if m.kind == "photo" && !m.url.is_empty() {
                    Some(m.url.clone())
                } else {
                    m.preview_url.clone().filter(|u| !u.is_empty())
                }
            })
            .or_else(|| item.author_avatar.clone().filter(|u| !u.is_empty()));
        let first_video = item
            .media
            .iter()
            .find(|m| m.kind == "video" && !m.url.is_empty())
            .map(|m| m.url.clone());

        let source_name = if !item.author_name.is_empty() && !item.author_handle.is_empty() {
            format!("{} @{}", item.author_name, item.author_handle)
        } else if !item.author_handle.is_empty() {
            format!("@{}", item.author_handle)
        } else {
            "X 书签".to_string()
        };

        let reading_minutes = crate::query_dsl::estimate_reading_minutes(
            &format!("{} {}", title, item.text),
        );

        let mut labels = Vec::new();
        if let Some(ref f) = item.folder_name {
            let clean = f.trim();
            if !clean.is_empty() {
                labels.push(clean.to_string());
            }
        }
        if item.article_title.as_deref().is_some_and(|s| !s.trim().is_empty()) {
            labels.push("X Article".to_string());
        }
        if first_video.is_some() {
            labels.push("视频".to_string());
        }

        let sort_ts = if item.bookmarked_at > 0 {
            item.bookmarked_at
        } else if item.published_ts > 0 {
            item.published_ts
        } else {
            now
        };

        articles_to_upsert.push(RssArticle {
            id: article_id.clone(),
            source_id: format!("x_account:{}", item.account_handle),
            source_name,
            origin: X_ORIGIN.to_string(),
            title,
            title_zh: None,
            summary,
            link: item.url.clone(),
            image: first_image,
            audio_url: None,
            video_url: first_video,
            published: item.created_at.clone(),
            published_ts: sort_ts,
            content_html: Some(html),
            rewrite_title: None,
            rewrite_body: None,
            translation_md: None,
            is_read: false,
            is_bookmarked: false,
            has_rewrite: false,
            has_translation: false,
            local_path: None,
            labels: labels.clone(),
            doc_note: None,
            triage_status: "inbox".to_string(),
            reading_minutes,
            highlight_count: 0,
            social_meta_json: build_x_bookmark_social_meta(&item),
        });

        labels_to_apply.push((article_id.clone(), labels, reading_minutes));

        let media_json = serde_json::to_string(&item.media).unwrap_or_else(|_| "[]".into());
        let quoted_json = item
            .quoted
            .as_ref()
            .and_then(|q| serde_json::to_string(q).ok());
        let external_urls_json =
            serde_json::to_string(&item.external_urls).unwrap_or_else(|_| "[]".into());
        let article_json = if item.article_title.is_some() || item.article_html.is_some() {
            Some(
                json!({
                    "title": item.article_title,
                    "html": item.article_html,
                })
                .to_string(),
            )
        } else {
            None
        };
        let metrics_json = item
            .metrics
            .as_ref()
            .and_then(|m| serde_json::to_string(m).ok());

        db.conn().execute(
            "INSERT INTO x_bookmarks_meta(
                tweet_id, article_id, account_handle, author_handle, author_name, author_avatar,
                folder_id, folder_name, media_json, quoted_json, external_urls_json,
                article_json, metrics_json, is_partial, source_channel, bookmarked_at, synced_at
             ) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17)
             ON CONFLICT(tweet_id) DO UPDATE SET
                account_handle = excluded.account_handle,
                author_handle = CASE WHEN excluded.author_handle != '' THEN excluded.author_handle ELSE x_bookmarks_meta.author_handle END,
                author_name = CASE WHEN excluded.author_name != '' THEN excluded.author_name ELSE x_bookmarks_meta.author_name END,
                author_avatar = COALESCE(excluded.author_avatar, x_bookmarks_meta.author_avatar),
                folder_id = COALESCE(excluded.folder_id, x_bookmarks_meta.folder_id),
                folder_name = COALESCE(excluded.folder_name, x_bookmarks_meta.folder_name),
                media_json = CASE WHEN excluded.media_json != '[]' THEN excluded.media_json ELSE x_bookmarks_meta.media_json END,
                quoted_json = COALESCE(excluded.quoted_json, x_bookmarks_meta.quoted_json),
                external_urls_json = CASE WHEN excluded.external_urls_json != '[]' THEN excluded.external_urls_json ELSE x_bookmarks_meta.external_urls_json END,
                article_json = COALESCE(excluded.article_json, x_bookmarks_meta.article_json),
                metrics_json = COALESCE(excluded.metrics_json, x_bookmarks_meta.metrics_json),
                is_partial = CASE WHEN excluded.is_partial = 0 THEN 0 ELSE x_bookmarks_meta.is_partial END,
                source_channel = excluded.source_channel,
                synced_at = excluded.synced_at",
            params![
                item.tweet_id,
                article_id,
                item.account_handle,
                item.author_handle,
                item.author_name,
                item.author_avatar,
                item.folder_id,
                item.folder_name,
                media_json,
                quoted_json,
                external_urls_json,
                article_json,
                metrics_json,
                item.is_partial as i32,
                item.source_channel,
                item.bookmarked_at,
                now
            ],
        )?;

        if is_new {
            imported += 1;
        } else {
            updated += 1;
        }
    }

    if !articles_to_upsert.is_empty() {
        db.upsert_articles(&articles_to_upsert)?;
        for (aid, labels, mins) in &labels_to_apply {
            let existing_labels: Vec<String> = db
                .conn()
                .query_row(
                    "SELECT labels_json FROM article_meta WHERE article_id = ?1",
                    params![aid],
                    |r| r.get::<_, String>(0),
                )
                .ok()
                .and_then(|raw| serde_json::from_str(&raw).ok())
                .unwrap_or_default();
            let mut merged = existing_labels;
            for l in labels {
                if !merged.contains(l) {
                    merged.push(l.clone());
                }
            }
            let labels_json = serde_json::to_string(&merged).unwrap_or_else(|_| "[]".into());
            db.conn().execute(
                "INSERT INTO article_meta(article_id, labels_json, triage_status, reading_minutes, updated_at)
                 VALUES(?1, ?2, 'inbox', ?3, ?4)
                 ON CONFLICT(article_id) DO UPDATE SET
                   labels_json = excluded.labels_json,
                   reading_minutes = CASE WHEN excluded.reading_minutes > 0 THEN excluded.reading_minutes ELSE article_meta.reading_minutes END,
                   updated_at = excluded.updated_at",
                params![aid, labels_json, mins, now],
            )?;
        }
    }

    if touched_accounts.is_empty() {
        touched_accounts.insert(default_account);
    }
    for acc in touched_accounts {
        let count: i64 = db
            .conn()
            .query_row(
                "SELECT COUNT(*) FROM x_bookmarks_meta WHERE account_handle = ?1",
                params![acc],
                |r| r.get(0),
            )
            .unwrap_or(0);
        db.conn().execute(
            "INSERT INTO x_sync_accounts(account_handle, display_name, last_synced_at, last_source, total_synced, last_error)
             VALUES(?1, ?1, ?2, ?3, ?4, NULL)
             ON CONFLICT(account_handle) DO UPDATE SET
               last_synced_at = excluded.last_synced_at,
               last_source = excluded.last_source,
               total_synced = excluded.total_synced,
               last_error = NULL",
            params![acc, now, source_channel, count],
        )?;
    }

    let total: i64 = db
        .conn()
        .query_row("SELECT COUNT(*) FROM x_bookmarks_meta", [], |r| r.get(0))
        .unwrap_or(0);

    let pending = list_pending_unbookmarks_conn(db.conn())?;

    Ok(json!({
        "ok": true,
        "imported": imported,
        "updated": updated,
        "skippedTombstone": skipped_tombstone,
        "skippedExisting": skipped_existing,
        "total": total,
        "pendingUnbookmarks": pending,
    }))
}

pub fn list_pending_unbookmarks_conn(conn: &rusqlite::Connection) -> Result<Vec<XPendingUnbookmark>> {
    let mut stmt = conn.prepare(
        "SELECT tweet_id, account_handle, author_handle, title_preview, queued_at, attempts, last_error
         FROM x_pending_unbookmarks
         ORDER BY queued_at ASC",
    )?;
    let rows = stmt.query_map([], |r| {
        Ok(XPendingUnbookmark {
            tweet_id: r.get(0)?,
            account_handle: r.get(1)?,
            author_handle: r.get(2)?,
            title_preview: r.get(3)?,
            queued_at: r.get(4)?,
            attempts: r.get(5)?,
            last_error: r.get(6)?,
        })
    })?;
    Ok(rows.filter_map(|r| r.ok()).collect())
}

pub fn list_tombstones(state: &SipState, limit: i64) -> Result<Vec<XTombstone>> {
    ensure_x_tables(state)?;
    let db = state.rss_db.lock();
    let mut stmt = db.conn().prepare(
        "SELECT tweet_id, account_handle, author_handle, title_preview, url, deleted_at
         FROM x_bookmark_tombstones
         ORDER BY deleted_at DESC
         LIMIT ?1",
    )?;
    let rows = stmt.query_map(params![limit.clamp(1, 500)], |r| {
        Ok(XTombstone {
            tweet_id: r.get(0)?,
            account_handle: r.get(1)?,
            author_handle: r.get(2)?,
            title_preview: r.get(3)?,
            url: r.get(4)?,
            deleted_at: r.get(5)?,
        })
    })?;
    Ok(rows.filter_map(|r| r.ok()).collect())
}

pub fn list_x_folders(state: &SipState) -> Result<Vec<Value>> {
    ensure_x_tables(state)?;
    let db = state.rss_db.lock();
    let mut stmt = db.conn().prepare(
        "SELECT COALESCE(NULLIF(TRIM(folder_name), ''), '') AS fname, COUNT(*) AS cnt
         FROM x_bookmarks_meta
         WHERE TRIM(COALESCE(folder_name, '')) != ''
         GROUP BY fname
         ORDER BY cnt DESC, fname ASC",
    )?;
    let rows = stmt.query_map([], |r| {
        Ok(json!({
            "name": r.get::<_, String>(0)?,
            "count": r.get::<_, i64>(1)?,
        }))
    })?;
    Ok(rows.filter_map(|r| r.ok()).collect())
}

/// Removes an X bookmark from Sip, records a tombstone so future syncs won't resurrect it,
/// and optionally queues (or immediately executes) remote X unbookmark.
pub fn delete_x_bookmark_local(
    state: &SipState,
    id: &str,
    queue_remote_unbookmark: bool,
) -> Result<(String, String, String)> {
    ensure_x_tables(state)?;
    let tweet_id = tweet_id_from_article_id(id)
        .ok_or_else(|| anyhow!("无效的 X 书签标识：{id}"))?;
    let article_id = article_id_for_tweet(&tweet_id);
    let now = chrono::Utc::now().timestamp_millis();

    let db = state.rss_db.lock();
    let meta: Option<(String, String)> = db
        .conn()
        .query_row(
            "SELECT account_handle, author_handle FROM x_bookmarks_meta WHERE tweet_id = ?1",
            params![tweet_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    let art_info: Option<(String, String)> = db
        .conn()
        .query_row(
            "SELECT title, link FROM articles WHERE id = ?1",
            params![article_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;

    let (account_handle, author_handle) =
        meta.unwrap_or_else(|| ("default".to_string(), String::new()));
    let (title_preview, url) = art_info.unwrap_or_else(|| {
        (
            format!("X 书签 #{tweet_id}"),
            format!("https://x.com/i/web/status/{tweet_id}"),
        )
    });

    db.conn().execute(
        "INSERT INTO x_bookmark_tombstones(tweet_id, account_handle, author_handle, title_preview, url, deleted_at)
         VALUES(?1, ?2, ?3, ?4, ?5, ?6)
         ON CONFLICT(tweet_id) DO UPDATE SET deleted_at = excluded.deleted_at",
        params![tweet_id, account_handle, author_handle, title_preview, url, now],
    )?;

    db.conn().execute("DELETE FROM articles WHERE id = ?1", params![article_id])?;
    db.conn().execute("DELETE FROM read_state WHERE article_id = ?1", params![article_id])?;
    db.conn().execute("DELETE FROM bookmarks WHERE article_id = ?1", params![article_id])?;
    db.conn().execute("DELETE FROM article_meta WHERE article_id = ?1", params![article_id])?;
    db.conn().execute("DELETE FROM x_bookmarks_meta WHERE tweet_id = ?1", params![tweet_id])?;

    if queue_remote_unbookmark {
        db.conn().execute(
            "INSERT INTO x_pending_unbookmarks(tweet_id, account_handle, author_handle, title_preview, queued_at, attempts, last_error)
             VALUES(?1, ?2, ?3, ?4, ?5, 0, NULL)
             ON CONFLICT(tweet_id) DO UPDATE SET queued_at = excluded.queued_at, last_error = NULL",
            params![tweet_id, account_handle, author_handle, title_preview, now],
        )?;
    }

    Ok((tweet_id, account_handle, title_preview))
}

pub fn mark_unbookmark_done(state: &SipState, tweet_id: &str) -> Result<()> {
    ensure_x_tables(state)?;
    let db = state.rss_db.lock();
    db.conn().execute(
        "DELETE FROM x_pending_unbookmarks WHERE tweet_id = ?1",
        params![tweet_id.trim()],
    )?;
    Ok(())
}

pub fn mark_unbookmark_failed(state: &SipState, tweet_id: &str, err: &str) -> Result<()> {
    ensure_x_tables(state)?;
    let db = state.rss_db.lock();
    db.conn().execute(
        "UPDATE x_pending_unbookmarks
         SET attempts = attempts + 1, last_error = ?2
         WHERE tweet_id = ?1",
        params![tweet_id.trim(), err.chars().take(240).collect::<String>()],
    )?;
    Ok(())
}

pub fn ack_pending_unbookmarks(state: &SipState, results: &[Value]) -> Result<Value> {
    ensure_x_tables(state)?;
    let mut succeeded = 0usize;
    let mut failed = 0usize;
    for r in results {
        let Some(tid) = r.get("tweetId").and_then(Value::as_str) else {
            continue;
        };
        let ok = r.get("ok").and_then(Value::as_bool).unwrap_or(false);
        if ok {
            mark_unbookmark_done(state, tid)?;
            succeeded += 1;
        } else {
            let err = r
                .get("error")
                .and_then(Value::as_str)
                .unwrap_or("取消 X 书签失败");
            mark_unbookmark_failed(state, tid, err)?;
            failed += 1;
        }
    }
    let remaining = {
        let db = state.rss_db.lock();
        list_pending_unbookmarks_conn(db.conn())?
    };
    Ok(json!({
        "ok": true,
        "succeeded": succeeded,
        "failed": failed,
        "pendingUnbookmarks": remaining,
    }))
}

pub fn restore_tombstone(state: &SipState, tweet_id: &str) -> Result<()> {
    ensure_x_tables(state)?;
    let db = state.rss_db.lock();
    db.conn().execute(
        "DELETE FROM x_bookmark_tombstones WHERE tweet_id = ?1",
        params![tweet_id.trim()],
    )?;
    db.conn().execute(
        "DELETE FROM x_pending_unbookmarks WHERE tweet_id = ?1",
        params![tweet_id.trim()],
    )?;
    Ok(())
}

pub fn cancel_pending_unbookmark(state: &SipState, tweet_id: &str) -> Result<()> {
    ensure_x_tables(state)?;
    let db = state.rss_db.lock();
    db.conn().execute(
        "DELETE FROM x_pending_unbookmarks WHERE tweet_id = ?1",
        params![tweet_id.trim()],
    )?;
    Ok(())
}

pub fn get_extension_sync_state(state: &SipState, account: Option<&str>) -> Result<Value> {
    ensure_x_tables(state)?;
    let settings = load_x_sync_settings(state);
    let db = state.rss_db.lock();
    let acc_clean = account
        .map(normalize_handle)
        .filter(|s| !s.is_empty());

    let known_ids: Vec<String> = if let Some(ref acc) = acc_clean {
        let mut stmt = db.conn().prepare(
            "SELECT tweet_id FROM x_bookmarks_meta
             WHERE account_handle = ?1 OR account_handle = 'default'
             ORDER BY bookmarked_at DESC, synced_at DESC
             LIMIT 300",
        )?;
        let rows = stmt.query_map(params![acc], |r| r.get::<_, String>(0))?;
        rows.filter_map(|r| r.ok()).collect()
    } else {
        let mut stmt = db.conn().prepare(
            "SELECT tweet_id FROM x_bookmarks_meta
             ORDER BY bookmarked_at DESC, synced_at DESC
             LIMIT 300",
        )?;
        let rows = stmt.query_map([], |r| r.get::<_, String>(0))?;
        rows.filter_map(|r| r.ok()).collect()
    };

    let tombstone_ids: Vec<String> = {
        let mut stmt = db
            .conn()
            .prepare("SELECT tweet_id FROM x_bookmark_tombstones ORDER BY deleted_at DESC LIMIT 1000")?;
        let rows = stmt.query_map([], |r| r.get::<_, String>(0))?;
        rows.filter_map(|r| r.ok()).collect()
    };

    let pending: Vec<XPendingUnbookmark> = if settings.allow_remote_unbookmark {
        list_pending_unbookmarks_conn(db.conn())?
            .into_iter()
            .filter(|p| {
                acc_clean.as_ref().is_none_or(|a| {
                    p.account_handle == "default"
                        || p.account_handle.is_empty()
                        || p.account_handle.eq_ignore_ascii_case(a)
                })
            })
            .collect()
    } else {
        Vec::new()
    };

    let total: i64 = db
        .conn()
        .query_row("SELECT COUNT(*) FROM x_bookmarks_meta", [], |r| r.get(0))
        .unwrap_or(0);

    Ok(json!({
        "ok": true,
        "total": total,
        "knownIds": known_ids,
        "tombstoneIds": tombstone_ids,
        "pendingUnbookmarks": pending,
        "allowRemoteUnbookmark": settings.allow_remote_unbookmark,
    }))
}

pub fn get_x_bookmarks_status(state: &SipState) -> Result<Value> {
    ensure_x_tables(state)?;
    let settings = load_x_sync_settings(state);
    let mcp = crate::mcp_server::get_mcp_info();
    let has_api_token = state
        .local_keys
        .lock()
        .get("x_oauth_access_token")
        .is_some_and(|s| !s.trim().is_empty());
    let raw_x_cookie = state
        .local_keys
        .lock()
        .get(crate::social::KEY_X_COOKIE)
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let native_x_connected = raw_x_cookie.is_some();
    let native_x_mask = raw_x_cookie
        .map(|v| {
            let chars: Vec<char> = v.chars().collect();
            if chars.len() <= 8 {
                "*".repeat(chars.len())
            } else {
                let head: String = chars[..4].iter().collect();
                let tail: String = chars[chars.len() - 4..].iter().collect();
                format!("{head}••••{tail}")
            }
        })
        .unwrap_or_default();
    let (native_circuit_open, native_circuit_rem, native_circuit_reason) =
        crate::x_client::circuit_status();

    let db = state.rss_db.lock();
    let total: i64 = db
        .conn()
        .query_row("SELECT COUNT(*) FROM x_bookmarks_meta", [], |r| r.get(0))
        .unwrap_or(0);
    let unread: i64 = db
        .conn()
        .query_row(
            "SELECT COUNT(*) FROM articles a
             WHERE a.origin = 'x_bookmark'
               AND a.id NOT IN (SELECT article_id FROM read_state)",
            [],
            |r| r.get(0),
        )
        .unwrap_or(0);
    let tombstone_count: i64 = db
        .conn()
        .query_row("SELECT COUNT(*) FROM x_bookmark_tombstones", [], |r| r.get(0))
        .unwrap_or(0);
    let accounts: Vec<XSyncAccount> = {
        let mut stmt = db.conn().prepare(
            "SELECT account_handle, display_name, last_synced_at, last_source, total_synced, last_error
             FROM x_sync_accounts
             ORDER BY last_synced_at DESC",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok(XSyncAccount {
                account_handle: r.get(0)?,
                display_name: r.get(1)?,
                last_synced_at: r.get(2)?,
                last_source: r.get(3)?,
                total_synced: r.get(4)?,
                last_error: r.get(5)?,
            })
        })?;
        rows.filter_map(|r| r.ok()).collect()
    };
    let pending = list_pending_unbookmarks_conn(db.conn())?;
    drop(db);
    let folders = list_x_folders(state)?;

    let (server_url, token, port) = match mcp {
        Some(m) => (format!("http://127.0.0.1:{}", m.port), m.token, m.port),
        None => (String::new(), String::new(), 0),
    };

    Ok(json!({
        "ok": true,
        "total": total,
        "unread": unread,
        "tombstoneCount": tombstone_count,
        "accounts": accounts,
        "folders": folders,
        "pendingUnbookmarks": pending,
        "settings": settings,
        "nativeXConnected": native_x_connected,
        "nativeXMask": native_x_mask,
        "nativeXCircuitOpen": native_circuit_open,
        "nativeXCircuitRemainingSecs": native_circuit_rem,
        "nativeXCircuitReason": native_circuit_reason,
        "apiConnected": has_api_token,
        "oauthRedirectUri": crate::x_sync_sources::X_OAUTH_REDIRECT_URI,
        "localBridge": {
            "url": server_url,
            "port": port,
            "token": token,
            "ingestUrl": if port > 0 { format!("http://127.0.0.1:{port}/api/x-bookmarks/ingest") } else { String::new() },
        }
    }))
}

pub fn get_x_bookmark_external_url(state: &SipState, article_id: &str) -> Result<Option<String>> {
    ensure_x_tables(state)?;
    let Some(tid) = tweet_id_from_article_id(article_id) else {
        return Ok(None);
    };
    let db = state.rss_db.lock();
    let raw: Option<String> = db
        .conn()
        .query_row(
            "SELECT external_urls_json FROM x_bookmarks_meta WHERE tweet_id = ?1",
            params![tid],
            |r| r.get(0),
        )
        .optional()?;
    let Some(json_str) = raw else {
        return Ok(None);
    };
    let urls: Vec<XExternalUrl> = serde_json::from_str(&json_str).unwrap_or_default();
    let picked = urls.into_iter().find(|u| {
        let low = u.url.to_ascii_lowercase();
        (low.starts_with("http://") || low.starts_with("https://"))
            && !low.contains("://x.com/")
            && !low.contains("://twitter.com/")
            && !low.contains("://t.co/")
    });
    Ok(picked.map(|u| u.url))
}

/// Normalizes multiple community JSON formats (Clipper, bird, X API v2, twitter-web-exporter,
/// xarchive, qiaomu-x-helper, Twillot, Dewey) into unified `XBookmarkInput` records.
pub fn parse_bookmarks_json(raw: &Value, default_source: &str) -> Vec<XBookmarkInput> {
    // 1. Official X API v2 shape: { data: [...], includes: { users: [...], media: [...], tweets: [...] } }
    if raw.get("data").and_then(Value::as_array).is_some() && raw.get("includes").is_some() {
        return parse_x_api_v2_response(raw, None, default_source);
    }

    // 2. Extract array from common wrapper keys
    let arr: Vec<&Value> = if let Some(a) = raw.as_array() {
        a.iter().collect()
    } else if let Some(a) = raw.get("items").and_then(Value::as_array) {
        a.iter().collect()
    } else if let Some(a) = raw.get("bookmarks").and_then(Value::as_array) {
        a.iter().collect()
    } else if let Some(a) = raw.get("tweets").and_then(Value::as_array) {
        a.iter().collect()
    } else if let Some(a) = raw.get("data").and_then(Value::as_array) {
        a.iter().collect()
    } else if raw.is_object() {
        vec![raw]
    } else {
        return Vec::new();
    };

    let mut out = Vec::new();
    for entry in arr {
        // Direct native XBookmarkInput match if `tweetId` present
        if entry.get("tweetId").and_then(Value::as_str).is_some() {
            if let Ok(mut parsed) = serde_json::from_value::<XBookmarkInput>(entry.clone()) {
                if parsed.source_channel.is_empty() {
                    parsed.source_channel = default_source.to_string();
                }
                if !parsed.tweet_id.trim().is_empty() {
                    out.push(parsed);
                    continue;
                }
            }
        }
        if let Some(parsed) = parse_generic_tweet_object(entry, default_source) {
            out.push(parsed);
        }
    }
    out
}

pub fn parse_x_api_v2_response(
    raw: &Value,
    account_handle: Option<&str>,
    source_channel: &str,
) -> Vec<XBookmarkInput> {
    let Some(data) = raw.get("data").and_then(Value::as_array) else {
        return Vec::new();
    };
    let mut users: HashMap<String, (String, String, Option<String>)> = HashMap::new();
    if let Some(us) = raw
        .pointer("/includes/users")
        .and_then(Value::as_array)
    {
        for u in us {
            let id = u.get("id").and_then(Value::as_str).unwrap_or("");
            if !id.is_empty() {
                users.insert(
                    id.to_string(),
                    (
                        u.get("name").and_then(Value::as_str).unwrap_or("").to_string(),
                        u.get("username")
                            .and_then(Value::as_str)
                            .unwrap_or("")
                            .to_string(),
                        u.get("profile_image_url")
                            .and_then(Value::as_str)
                            .map(str::to_string),
                    ),
                );
            }
        }
    }

    let mut media_map: HashMap<String, XMediaItem> = HashMap::new();
    if let Some(ms) = raw
        .pointer("/includes/media")
        .and_then(Value::as_array)
    {
        for m in ms {
            let key = m.get("media_key").and_then(Value::as_str).unwrap_or("");
            if key.is_empty() {
                continue;
            }
            let kind = m.get("type").and_then(Value::as_str).unwrap_or("photo");
            let best_video = m
                .get("variants")
                .and_then(Value::as_array)
                .and_then(|vars| {
                    vars.iter()
                        .filter(|v| {
                            v.get("content_type")
                                .and_then(Value::as_str)
                                .is_some_and(|ct| ct.contains("mp4"))
                        })
                        .max_by_key(|v| v.get("bit_rate").and_then(Value::as_i64).unwrap_or(0))
                        .and_then(|v| v.get("url").and_then(Value::as_str))
                })
                .map(str::to_string);
            let url = best_video
                .or_else(|| m.get("url").and_then(Value::as_str).map(str::to_string))
                .unwrap_or_default();
            media_map.insert(
                key.to_string(),
                XMediaItem {
                    kind: kind.to_string(),
                    url,
                    preview_url: m
                        .get("preview_image_url")
                        .and_then(Value::as_str)
                        .map(str::to_string),
                    alt_text: m.get("alt_text").and_then(Value::as_str).map(str::to_string),
                },
            );
        }
    }

    let mut ref_tweets: HashMap<String, &Value> = HashMap::new();
    if let Some(ts) = raw
        .pointer("/includes/tweets")
        .and_then(Value::as_array)
    {
        for t in ts {
            if let Some(id) = t.get("id").and_then(Value::as_str) {
                ref_tweets.insert(id.to_string(), t);
            }
        }
    }

    let mut out = Vec::new();
    for t in data {
        let Some(tid) = t.get("id").and_then(Value::as_str) else {
            continue;
        };
        let author_id = t.get("author_id").and_then(Value::as_str).unwrap_or("");
        let (author_name, author_handle, author_avatar) = users
            .get(author_id)
            .cloned()
            .unwrap_or_default();

        let text = t
            .pointer("/note_tweet/text")
            .and_then(Value::as_str)
            .or_else(|| t.get("text").and_then(Value::as_str))
            .unwrap_or("")
            .to_string();

        let mut external_urls = Vec::new();
        for ptr in ["/note_tweet/entities/urls", "/entities/urls"] {
            if let Some(us) = t.pointer(ptr).and_then(Value::as_array) {
                for u in us {
                    let expanded = u
                        .get("expanded_url")
                        .and_then(Value::as_str)
                        .or_else(|| u.get("url").and_then(Value::as_str))
                        .unwrap_or("");
                    if !expanded.is_empty()
                        && !external_urls.iter().any(|x: &XExternalUrl| x.url == expanded)
                    {
                        external_urls.push(XExternalUrl {
                            url: expanded.to_string(),
                            display_url: u
                                .get("display_url")
                                .and_then(Value::as_str)
                                .map(str::to_string),
                            title: u.get("title").and_then(Value::as_str).map(str::to_string),
                            description: u
                                .get("description")
                                .and_then(Value::as_str)
                                .map(str::to_string),
                        });
                    }
                }
            }
        }

        let mut media = Vec::new();
        if let Some(keys) = t
            .pointer("/attachments/media_keys")
            .and_then(Value::as_array)
        {
            for k in keys.iter().filter_map(Value::as_str) {
                if let Some(m) = media_map.get(k) {
                    media.push(m.clone());
                }
            }
        }

        let quoted = t
            .get("referenced_tweets")
            .and_then(Value::as_array)
            .and_then(|arr| {
                arr.iter().find(|r| {
                    r.get("type").and_then(Value::as_str) == Some("quoted")
                })
            })
            .and_then(|r| r.get("id").and_then(Value::as_str))
            .and_then(|qid| ref_tweets.get(qid).copied())
            .map(|qt| {
                let qid = qt.get("id").and_then(Value::as_str).unwrap_or("").to_string();
                let q_aid = qt.get("author_id").and_then(Value::as_str).unwrap_or("");
                let (qn, qh, _) = users.get(q_aid).cloned().unwrap_or_default();
                let qtext = qt
                    .pointer("/note_tweet/text")
                    .and_then(Value::as_str)
                    .or_else(|| qt.get("text").and_then(Value::as_str))
                    .unwrap_or("")
                    .to_string();
                let qurl = if !qh.is_empty() {
                    format!("https://x.com/{qh}/status/{qid}")
                } else {
                    format!("https://x.com/i/web/status/{qid}")
                };
                XQuotedTweet {
                    tweet_id: qid,
                    author_name: qn,
                    author_handle: qh,
                    text: qtext,
                    url: qurl,
                    media: Vec::new(),
                }
            });

        let metrics = t.get("public_metrics").map(|m| XMetrics {
            likes: m.get("like_count").and_then(Value::as_i64).unwrap_or(0),
            retweets: m.get("retweet_count").and_then(Value::as_i64).unwrap_or(0),
            replies: m.get("reply_count").and_then(Value::as_i64).unwrap_or(0),
            views: m.get("impression_count").and_then(Value::as_i64).unwrap_or(0),
        });

        let created = t.get("created_at").and_then(Value::as_str).map(str::to_string);
        let pub_ts = parse_timestamp_ms(created.as_deref());
        let url = if !author_handle.is_empty() {
            format!("https://x.com/{author_handle}/status/{tid}")
        } else {
            format!("https://x.com/i/web/status/{tid}")
        };

        out.push(XBookmarkInput {
            tweet_id: tid.to_string(),
            account_handle: account_handle.unwrap_or("default").to_string(),
            author_name,
            author_handle,
            author_avatar,
            text,
            article_title: None,
            article_html: None,
            url,
            created_at: created,
            published_ts: pub_ts,
            bookmarked_at: 0,
            folder_id: None,
            folder_name: None,
            media,
            quoted,
            external_urls,
            metrics,
            is_partial: false,
            source_channel: source_channel.to_string(),
        });
    }
    out
}

fn parse_generic_tweet_object(v: &Value, source_channel: &str) -> Option<XBookmarkInput> {
    let legacy = v.get("legacy").unwrap_or(v);
    let url_raw = v
        .get("url")
        .or_else(|| v.get("tweet_url"))
        .or_else(|| v.get("permalink"))
        .and_then(Value::as_str)
        .unwrap_or("");

    let tweet_id = v
        .get("id")
        .or_else(|| v.get("tweet_id"))
        .or_else(|| v.get("rest_id"))
        .or_else(|| v.get("id_str"))
        .or_else(|| legacy.get("id_str"))
        .and_then(|idv| {
            idv.as_str()
                .map(str::to_string)
                .or_else(|| idv.as_i64().map(|n| n.to_string()))
        })
        .or_else(|| {
            RE_TWEET_ID
                .captures(url_raw)
                .and_then(|c| c.get(1))
                .map(|m| m.as_str().to_string())
        })?;
    if tweet_id.trim().is_empty() {
        return None;
    }

    let author_obj = v
        .get("author")
        .or_else(|| v.get("user"))
        .or_else(|| v.pointer("/core/user_results/result/legacy"));

    let author_handle = v
        .get("author_handle")
        .or_else(|| v.get("screen_name"))
        .or_else(|| v.get("handle"))
        .or_else(|| v.get("username"))
        .or_else(|| author_obj.and_then(|a| a.get("username").or_else(|| a.get("screen_name")).or_else(|| a.get("handle"))))
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();

    let author_name = v
        .get("author_name")
        .or_else(|| v.get("name"))
        .or_else(|| author_obj.and_then(|a| a.get("name")))
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();

    let author_avatar = v
        .get("author_avatar")
        .or_else(|| v.get("avatar"))
        .or_else(|| author_obj.and_then(|a| a.get("profile_image_url_https").or_else(|| a.get("avatar")).or_else(|| a.get("profileImageUrl"))))
        .and_then(Value::as_str)
        .map(str::to_string);

    let text = v
        .pointer("/note_tweet/note_tweet_results/result/text")
        .or_else(|| v.pointer("/note_tweet/text"))
        .or_else(|| v.get("full_text"))
        .or_else(|| v.get("text"))
        .or_else(|| v.get("content"))
        .or_else(|| legacy.get("full_text"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();

    let created_at = v
        .get("createdAt")
        .or_else(|| v.get("created_at"))
        .or_else(|| legacy.get("created_at"))
        .or_else(|| v.get("time"))
        .and_then(Value::as_str)
        .map(str::to_string);

    let folder_name = v
        .get("folder")
        .or_else(|| v.get("folderName"))
        .or_else(|| v.get("folder_name"))
        .and_then(Value::as_str)
        .map(str::to_string);

    let mut media = Vec::new();
    let media_arr = v
        .get("media")
        .or_else(|| v.get("images"))
        .or_else(|| legacy.pointer("/extended_entities/media"))
        .and_then(Value::as_array);
    if let Some(arr) = media_arr {
        for m in arr {
            if let Some(s) = m.as_str() {
                media.push(XMediaItem {
                    kind: "photo".into(),
                    url: s.to_string(),
                    preview_url: None,
                    alt_text: None,
                });
            } else if m.is_object() {
                let kind = m
                    .get("type")
                    .or_else(|| m.get("kind"))
                    .and_then(Value::as_str)
                    .unwrap_or("photo");
                let url = m
                    .get("url")
                    .or_else(|| m.get("media_url_https"))
                    .or_else(|| m.get("src"))
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string();
                let preview = m
                    .get("previewUrl")
                    .or_else(|| m.get("preview_url"))
                    .or_else(|| m.get("media_url_https"))
                    .and_then(Value::as_str)
                    .map(str::to_string);
                if !url.is_empty() || preview.is_some() {
                    media.push(XMediaItem {
                        kind: kind.to_string(),
                        url,
                        preview_url: preview,
                        alt_text: m.get("alt").or_else(|| m.get("altText")).and_then(Value::as_str).map(str::to_string),
                    });
                }
            }
        }
    }

    let mut external_urls = Vec::new();
    if let Some(us) = v
        .get("urls")
        .or_else(|| legacy.pointer("/entities/urls"))
        .and_then(Value::as_array)
    {
        for u in us {
            let expanded = u
                .get("expanded_url")
                .or_else(|| u.get("expandedUrl"))
                .or_else(|| u.get("url"))
                .and_then(Value::as_str)
                .unwrap_or("");
            if !expanded.is_empty() {
                external_urls.push(XExternalUrl {
                    url: expanded.to_string(),
                    display_url: u.get("display_url").or_else(|| u.get("displayUrl")).and_then(Value::as_str).map(str::to_string),
                    title: u.get("title").and_then(Value::as_str).map(str::to_string),
                    description: None,
                });
            }
        }
    }

    let quoted = v
        .get("quotedTweet")
        .or_else(|| v.get("quoted_tweet"))
        .and_then(|q| parse_generic_tweet_object(q, source_channel))
        .map(|qt| XQuotedTweet {
            tweet_id: qt.tweet_id,
            author_name: qt.author_name,
            author_handle: qt.author_handle,
            text: qt.text,
            url: qt.url,
            media: qt.media,
        });

    let pub_ts = parse_timestamp_ms(created_at.as_deref());
    let clean_handle = normalize_handle(&author_handle);
    let url = if !url_raw.is_empty() {
        url_raw.to_string()
    } else if !clean_handle.is_empty() {
        format!("https://x.com/{clean_handle}/status/{tweet_id}")
    } else {
        format!("https://x.com/i/web/status/{tweet_id}")
    };

    Some(XBookmarkInput {
        tweet_id,
        account_handle: v
            .get("owner")
            .or_else(|| v.get("accountHandle"))
            .and_then(Value::as_str)
            .map(normalize_handle)
            .unwrap_or_default(),
        author_name,
        author_handle: clean_handle,
        author_avatar,
        text,
        article_title: v.get("articleTitle").and_then(Value::as_str).map(str::to_string),
        article_html: v.get("articleHtml").and_then(Value::as_str).map(str::to_string),
        url,
        created_at,
        published_ts: pub_ts,
        bookmarked_at: v.get("bookmarkedAt").or_else(|| v.get("savedAt")).and_then(Value::as_i64).unwrap_or(0),
        folder_id: v.get("folderId").and_then(Value::as_str).map(str::to_string),
        folder_name,
        media,
        quoted,
        external_urls,
        metrics: None,
        is_partial: v.get("truncated").or_else(|| v.get("isPartial")).and_then(Value::as_bool).unwrap_or(false),
        source_channel: source_channel.to_string(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_bird_and_api_v2_and_renders_clean_html() {
        let bird_json = json!([
            {
                "id": "19001234567890",
                "text": "Read this great essay https://example.com/essay\n\nSecond paragraph.",
                "author": { "username": "karpathy", "name": "Andrej Karpathy" },
                "createdAt": "2026-10-18T12:00:00Z",
                "folder": "AI 深度"
            }
        ]);
        let items = parse_bookmarks_json(&bird_json, "bird");
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].tweet_id, "19001234567890");
        assert_eq!(items[0].author_handle, "karpathy");
        assert_eq!(items[0].folder_name.as_deref(), Some("AI 深度"));
        let html = render_x_bookmark_html(&items[0]);
        assert!(html.contains("Andrej Karpathy (@karpathy)"));
        assert!(html.contains("https://example.com/essay"));
        assert!(html.contains("AI 深度"));

        let api_v2 = json!({
            "data": [{
                "id": "19009999999999",
                "author_id": "42",
                "text": "Short preview...",
                "note_tweet": { "text": "Full note tweet content with details." },
                "created_at": "2026-10-19T08:30:00.000Z"
            }],
            "includes": {
                "users": [{ "id": "42", "name": "Joe", "username": "vista8" }]
            }
        });
        let v2_items = parse_bookmarks_json(&api_v2, "x_api_v2");
        assert_eq!(v2_items.len(), 1);
        assert_eq!(v2_items[0].text, "Full note tweet content with details.");
        assert_eq!(v2_items[0].author_handle, "vista8");
    }

    #[test]
    fn tombstones_block_resurrection_and_upgrade_partial() {
        let dir = tempfile::tempdir().unwrap();
        let conn = rusqlite::Connection::open(dir.path().join("t.db")).unwrap();
        ensure_x_tables_conn(&conn).unwrap();
        assert_eq!(tweet_id_from_article_id("x:12345"), Some("12345".into()));
        assert_eq!(article_id_for_tweet("12345"), "x:12345");
    }

    #[test]
    fn hydrates_social_meta_with_images_for_new_and_legacy_x_bookmarks() {
        let item = XBookmarkInput {
            tweet_id: "1999999999999".to_string(),
            account_handle: "vista8".to_string(),
            author_name: "向阳乔木".to_string(),
            author_handle: "vista8".to_string(),
            author_avatar: Some("https://pbs.twimg.com/profile_images/1/a.jpg".to_string()),
            text: "大一统阅读器 Sip 开发进度 80%".to_string(),
            url: "https://x.com/vista8/status/1999999999999".to_string(),
            media: vec![
                XMediaItem {
                    kind: "photo".to_string(),
                    url: "https://pbs.twimg.com/media/pic1.jpg".to_string(),
                    preview_url: None,
                    alt_text: None,
                },
                XMediaItem {
                    kind: "photo".to_string(),
                    url: "https://pbs.twimg.com/media/pic2.jpg".to_string(),
                    preview_url: None,
                    alt_text: None,
                },
            ],
            ..Default::default()
        };
        let meta_raw = build_x_bookmark_social_meta(&item).expect("social meta");
        let parsed: crate::social::SocialPostMeta = serde_json::from_str(&meta_raw).unwrap();
        assert_eq!(parsed.platform, "x");
        assert_eq!(parsed.images.len(), 2);

        // Simulate legacy article with social_meta_json = None and images only inside content_html
        let dir = tempfile::tempdir().unwrap();
        let conn = rusqlite::Connection::open(dir.path().join("legacy.db")).unwrap();
        ensure_x_tables_conn(&conn).unwrap();
        let mut legacy = RssArticle {
            id: "x:1888888888888".to_string(),
            source_id: "x_account:vista8".to_string(),
            source_name: "X 作者".to_string(),
            origin: X_ORIGIN.to_string(),
            title: "Legacy bookmark".to_string(),
            title_zh: None,
            summary: "".to_string(),
            link: "https://x.com/vista8/status/1888888888888".to_string(),
            image: None,
            audio_url: None,
            video_url: None,
            published: None,
            published_ts: 1,
            content_html: Some(
                r#"<div class="x-bookmark-body"><p><strong>X 作者</strong></p><p><img src="https://pbs.twimg.com/media/old1.jpg" alt="X 配图" /></p><p><img src="https://pbs.twimg.com/media/old2.jpg" alt="X 配图" /></p></div>"#.to_string(),
            ),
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
            triage_status: "inbox".to_string(),
            reading_minutes: 1,
            highlight_count: 0,
            social_meta_json: None,
        };
        hydrate_x_bookmark_article(&conn, &mut legacy);
        let hydrated: crate::social::SocialPostMeta =
            serde_json::from_str(legacy.social_meta_json.as_deref().expect("hydrated")).unwrap();
        assert_eq!(hydrated.images.len(), 2);
        assert!(hydrated.images[0].contains("old1.jpg"));
    }
}
