/**
 * [INPUT]: depends on state::SipState, discovery::{featured_rss, wechat_rss, media_picks, independent_blogs}, hackerbooks::top, serde_json
 * [OUTPUT]: exports ExternalCandidate and collect_external_candidates pulling unsubscribed curated RSS/WeChat/894 Independent Blogs, 62 SubCast Video/Podcast picks, and embedded Hacker Books Top rankings
 * [POS]: External discovery pool feeding recommender.rs so "为你推荐" & "换一批" always have rich, high-signal, non-repeating content beyond the user's existing subscriptions
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use crate::discovery;
use crate::state::SipState;
use serde_json::Value;
use std::collections::HashSet;

pub struct ExternalCandidate {
    pub id: String,
    /// "article" | "media" | "book"
    pub kind: String,
    pub source_id: String,
    pub source_name: String,
    pub title: String,
    pub title_zh: Option<String>,
    pub summary: String,
    pub cover: Option<String>,
    pub action_kind: String,
    pub action_url: String,
    pub reason_tag: String,
    pub reason_detail: String,
    pub corpus_text: String,
    pub quality_prior: f64,
}

fn norm_url(u: &str) -> String {
    u.trim()
        .to_lowercase()
        .trim_start_matches("https://")
        .trim_start_matches("http://")
        .trim_end_matches('/')
        .to_string()
}

pub fn stable_hash(s: &str, seed: u64) -> u64 {
    let mut h: u64 = 0xcbf29ce484222325 ^ seed.wrapping_mul(0x9e3779b97f4a7c15);
    for b in s.as_bytes() {
        h ^= *b as u64;
        h = h.wrapping_mul(0x100000001b3);
    }
    h ^ (h >> 33)
}

pub fn collect_external_candidates(
    state: &SipState,
    allow_article: bool,
    allow_media: bool,
    allow_book: bool,
    seed: u64,
    exclude_ids: &HashSet<String>,
) -> Vec<ExternalCandidate> {
    let mut out = Vec::new();

    // 1. Unsubscribed Curated RSS + WeChat + Independent Blogs
    if allow_article {
        let sub_feed_urls: HashSet<String> = state
            .rss_db
            .lock()
            .list_personal_feeds()
            .unwrap_or_default()
            .into_iter()
            .map(|f| norm_url(&f.url))
            .collect();

        let mut feeds = discovery::featured_rss();
        feeds.extend(discovery::wechat_rss());

        for f in feeds {
            if sub_feed_urls.contains(&norm_url(&f.url)) {
                continue;
            }
            let id = format!("ext:rss:{}", f.id);
            let is_wechat = f.collection == "wechat";
            out.push(ExternalCandidate {
                id,
                kind: "article".into(),
                source_id: format!("ext_rss:{}", f.id),
                source_name: f.subtitle.clone(),
                title: f.name.clone(),
                title_zh: None,
                summary: f.description.clone(),
                cover: f.cover.clone(),
                action_kind: "preview_rss".into(),
                action_url: f.url.clone(),
                reason_tag: if is_wechat {
                    "发现公众号".into()
                } else {
                    "发现精选源".into()
                },
                reason_detail: "点击即可试读最新文章或一键订阅".into(),
                corpus_text: format!("{} {} {} {}", f.name, f.subtitle, f.description, f.tags.join(" ")),
                quality_prior: 0.68,
            });
        }

        // Seeded slice of independent blogs (prioritizing unseen blogs on each refresh!)
        let blogs = discovery::independent_blogs();
        let mut blog_indices: Vec<usize> = (0..blogs.len())
            .filter(|&i| !sub_feed_urls.contains(&norm_url(&blogs[i].url)))
            .collect();
        blog_indices.sort_by_key(|&i| {
            let ext_id = format!("ext:blog:{}", blogs[i].id);
            let seen_flag = if exclude_ids.contains(&ext_id) { 1u8 } else { 0u8 };
            (seen_flag, stable_hash(&blogs[i].id, seed.wrapping_add(17)))
        });

        for &i in blog_indices.iter().take(42) {
            let b = &blogs[i];
            out.push(ExternalCandidate {
                id: format!("ext:blog:{}", b.id),
                kind: "article".into(),
                source_id: format!("ext_blog:{}", b.id),
                source_name: "中文独立博客".into(),
                title: b.name.clone(),
                title_zh: None,
                summary: if b.description.is_empty() {
                    "高质量中文独立博客，点击预览最新文章".into()
                } else {
                    format!("标签：{} · 点击预览最新文章", b.description)
                },
                cover: None,
                action_kind: "preview_rss".into(),
                action_url: b.url.clone(),
                reason_tag: "发现独立博客".into(),
                reason_detail: format!("来自 {} 个精选独立博客目录", discovery::independent_blogs().len()),
                corpus_text: format!("{} {} {}", b.name, b.description, b.tags.join(" ")),
                quality_prior: 0.56,
            });
        }
    }

    // 2. Unsubscribed 62 SubCast Flagship Video & Podcast Picks
    if allow_media {
        let sub_show_urls: HashSet<String> = {
            let conn = state.subcast.db.lock();
            subcast_core::db::list_shows(&conn)
                .unwrap_or_default()
                .into_iter()
                .flat_map(|s| [norm_url(&s.feed_url), s.title.to_lowercase()])
                .collect()
        };

        for p in discovery::media_picks() {
            if sub_show_urls.contains(&norm_url(&p.url))
                || sub_show_urls.contains(&p.name.to_lowercase())
            {
                continue;
            }
            out.push(ExternalCandidate {
                id: format!("ext:media:{}", p.id),
                kind: "media".into(),
                source_id: format!("ext_media:{}", p.id),
                source_name: if p.subtitle.is_empty() {
                    "精选频道".into()
                } else {
                    p.subtitle.clone()
                },
                title: p.name.clone(),
                title_zh: None,
                summary: p.description.clone(),
                cover: p.cover.clone(),
                action_kind: "preview_media".into(),
                action_url: p.url.clone(),
                reason_tag: if p.is_video {
                    "发现视频频道".into()
                } else {
                    "发现优质播客".into()
                },
                reason_detail: "点击即可试听节目单集或一键订阅".into(),
                corpus_text: format!("{} {} {} {}", p.name, p.subtitle, p.description, p.tags.join(" ")),
                quality_prior: if p.has_deep { 0.72 } else { 0.64 },
            });
        }
    }

    // 3. Embedded Hacker Books Top Catalog (200+ world-class books not yet on shelf)
    if allow_book {
        let local_titles: HashSet<String> = state
            .book_db
            .lock()
            .list_books()
            .unwrap_or_default()
            .into_iter()
            .map(|b| b.title.trim().to_lowercase())
            .collect();

        let hb_items = crate::hackerbooks::top();
        let mut hb_indices: Vec<usize> = (0..hb_items.len()).collect();
        hb_indices.sort_by_key(|&i| {
            let id = hb_items[i].get("id").and_then(Value::as_str).unwrap_or("");
            let ext_id = format!("ext:book:{id}");
            let seen_flag = if exclude_ids.contains(&ext_id) { 1u8 } else { 0u8 };
            (seen_flag, stable_hash(id, seed.wrapping_add(73)))
        });

        for &i in hb_indices.iter().take(48) {
            let entry = &hb_items[i];
            let Some(work_id) = entry.get("id").and_then(Value::as_str).filter(|s| !s.is_empty()) else {
                continue;
            };
            let title_en = entry.get("t").and_then(Value::as_str).unwrap_or("").trim();
            if title_en.is_empty() {
                continue;
            }
            let title_zh = entry
                .get("tz")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(String::from);
            if local_titles.contains(&title_en.to_lowercase())
                || title_zh.as_deref().is_some_and(|z| local_titles.contains(&z.to_lowercase()))
            {
                continue;
            }
            let authors: Vec<&str> = entry
                .get("a")
                .and_then(Value::as_array)
                .map(|a| a.iter().filter_map(Value::as_str).collect())
                .unwrap_or_default();
            let topics: Vec<&str> = entry
                .get("tp")
                .and_then(Value::as_array)
                .map(|a| a.iter().filter_map(Value::as_str).collect())
                .unwrap_or_default();
            let why = entry.get("w").and_then(Value::as_str).unwrap_or("").trim();
            let mentions = entry.get("u").and_then(Value::as_u64).unwrap_or(0);
            let cover_id = entry.get("c").and_then(Value::as_i64).unwrap_or(0);
            let cover = if cover_id > 0 {
                Some(format!("{}/hackerbooks/{cover_id}", state.book_server.base_url()))
            } else {
                None
            };
            let summary = if !why.is_empty() {
                why.to_string()
            } else if !topics.is_empty() {
                format!("主题：{} · Hacker News 高频推荐经典", topics.join(" / "))
            } else {
                "Hacker Books 高口碑精选图书".to_string()
            };

            out.push(ExternalCandidate {
                id: format!("ext:book:{work_id}"),
                kind: "book".into(),
                source_id: format!("ext_book:{work_id}"),
                source_name: if authors.is_empty() {
                    "Hacker Books".into()
                } else {
                    authors.join(", ")
                },
                title: title_en.to_string(),
                title_zh,
                summary,
                cover,
                action_kind: "discover_book".into(),
                action_url: work_id.to_string(),
                reason_tag: "发现好书".into(),
                reason_detail: if mentions > 0 {
                    format!("Hacker News 热议 {mentions} 次 · 点击前往发现图书")
                } else {
                    "Hacker Books 高口碑书单 · 点击前往发现图书".into()
                },
                corpus_text: format!(
                    "{} {} {} {}",
                    title_en,
                    authors.join(" "),
                    topics.join(" "),
                    why
                ),
                quality_prior: 0.66,
            });
        }
    }

    out
}
