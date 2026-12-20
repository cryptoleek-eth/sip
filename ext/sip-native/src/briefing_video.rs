/**
 * [INPUT]: depends on state::SipState, daily_briefing::DailyBriefingPayload, video_assets helpers, video_gen::{start_video_job, get_video_job_status}, video_prompt::VideoDirectorPlan, book_server::allowed_proxy_referer, http_client::client, sha2, chrono, serde_json, tokio
 * [OUTPUT]: exports prewarm_briefing_assets() (L1 silent local image cache with Referer-aware fetch & body image extraction), get_briefing_video_state() (variant hydration + stale fingerprint + live activeJob), start_briefing_video() (fresh creation & reuse dispatch), export_briefing_cover(), record_completed_variant(), and record_job_stopped()
 * [POS]: Dedicated orchestrator linking "今日细品" (Daily Briefing) with Sip's native video engine, SQLite KV per-date persistence, and L1/L2/L3 pre-generation
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use crate::daily_briefing::DailyBriefingPayload;
use crate::state::SipState;
use crate::video_gen::assets::{
    ext_from_content_type_or_url, extract_img_urls_from_html, probe_image_dimensions,
    unwrap_proxy_image_url,
};
use crate::video_gen::{VideoJobResult, get_video_job_status, start_video_job};
use crate::video_prompt::{VideoAssetMeta, VideoDirectorPlan};
use anyhow::{Context, Result, anyhow};
use chrono::Local;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, OnceLock};
use std::time::Duration;

static INFLIGHT_PREWARM: OnceLock<tokio::sync::Mutex<HashMap<String, Arc<tokio::sync::Notify>>>> =
    OnceLock::new();

struct PrewarmGuard {
    key: String,
    notify: Arc<tokio::sync::Notify>,
}

impl Drop for PrewarmGuard {
    fn drop(&mut self) {
        let key = self.key.clone();
        let notify = self.notify.clone();
        if let Ok(mut map) = INFLIGHT_PREWARM.get_or_init(Default::default).try_lock() {
            map.remove(&key);
            notify.notify_waiters();
        } else {
            tokio::spawn(async move {
                let mut map = INFLIGHT_PREWARM.get_or_init(Default::default).lock().await;
                map.remove(&key);
                notify.notify_waiters();
            });
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PrewarmedAsset {
    pub url: String,
    pub local_path: String,
    pub local_url: String,
    pub width: u32,
    pub height: u32,
    pub orientation: String,
    pub caption: String,
    pub source_name: String,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PrewarmManifest {
    date: String,
    issue_number: i64,
    items: HashMap<String, Vec<PrewarmedAsset>>,
    updated_at: i64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PersistedVariant {
    key: String,
    job_id: String,
    format: String,
    aspect_ratio: String,
    title: String,
    mp4_path: String,
    mp4_url: String,
    poster_path: String,
    poster_url: String,
    kit_path: String,
    duration_sec: f64,
    width: u32,
    height: u32,
    fps: u32,
    has_audio: bool,
    bilingual: bool,
    production_mode: String,
    created_at: i64,
    briefing_fingerprint: String,
    #[serde(default)]
    single_item_id: Option<String>,
    #[serde(default)]
    selected_item_ids: Vec<String>,
    #[serde(default)]
    warning: Option<String>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PersistedBriefingVideoRecord {
    date: String,
    active_job_id: Option<String>,
    variants: Vec<PersistedVariant>,
}

fn cache_dir_for_date(state: &SipState, date: &str) -> PathBuf {
    let safe_date: String = date
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-')
        .collect();
    state
        .data_dir
        .join("briefing-video-cache")
        .join(if safe_date.is_empty() {
            "today".to_string()
        } else {
            safe_date
        })
}

fn kv_video_key(date: &str) -> String {
    format!("daily_briefing_video:{date}")
}

fn load_briefing(state: &SipState, target_date: Option<&str>) -> Result<DailyBriefingPayload> {
    let today = Local::now().format("%Y-%m-%d").to_string();
    let req_date = target_date
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(&today);
    let db = state.rss_read();
    for prefix in ["daily_briefing_v5:", "daily_briefing_v4:", "daily_briefing_v3:"] {
        let key = format!("{prefix}{req_date}");
        if let Some(raw) = db.get_kv(&key) {
            if let Ok(parsed) = serde_json::from_str::<DailyBriefingPayload>(&raw) {
                return Ok(parsed);
            }
        }
    }
    Err(anyhow!("未找到 {req_date} 的今日细品简报"))
}

pub fn compute_briefing_fingerprint(b: &DailyBriefingPayload) -> String {
    let mut hasher = Sha256::new();
    hasher.update(b.date.as_bytes());
    hasher.update(b"|");
    hasher.update(b.headline.as_bytes());
    for d in &b.deep_reads {
        hasher.update(b"|d:");
        hasher.update(d.id.as_bytes());
    }
    for q in &b.briefs {
        hasher.update(b"|b:");
        hasher.update(q.id.as_bytes());
    }
    hex::encode(hasher.finalize())[..16].to_string()
}

fn url_hash(url: &str) -> String {
    hex::encode(Sha256::digest(url.as_bytes()))[..16].to_string()
}

fn load_manifest(dir: &Path) -> Option<PrewarmManifest> {
    let raw = std::fs::read_to_string(dir.join("manifest.json")).ok()?;
    serde_json::from_str(&raw).ok()
}

fn save_manifest(dir: &Path, manifest: &PrewarmManifest) {
    let _ = std::fs::create_dir_all(dir);
    if let Ok(bytes) = serde_json::to_vec_pretty(manifest) {
        let _ = std::fs::write(dir.join("manifest.json"), bytes);
    }
}

fn strip_html_plain(html: &str, max_chars: usize) -> String {
    let doc = dom_query::Document::from(html);
    doc.select("head, script, style, noscript, svg, iframe, form, button")
        .remove();
    let text = doc.formatted_text();
    text.split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .take(max_chars)
        .collect()
}

fn build_item_image_candidates(
    state: &SipState,
    briefing: &DailyBriefingPayload,
) -> Vec<(String, String, Vec<(String, String)>)> {
    let db = state.rss_read();
    let mut out = Vec::new();
    for d in &briefing.deep_reads {
        let mut urls: Vec<(String, String)> = Vec::new();
        let mut seen = HashSet::new();
        if let Some(ref img) = d.image {
            let clean = unwrap_proxy_image_url(img);
            if (clean.starts_with("http://") || clean.starts_with("https://"))
                && seen.insert(clean.clone())
            {
                urls.push((clean, d.title.clone()));
            }
        }
        if let Ok(Some(article)) = db.get_article(&d.id) {
            if let Some(ref img) = article.image {
                let clean = unwrap_proxy_image_url(img);
                if (clean.starts_with("http://") || clean.starts_with("https://"))
                    && seen.insert(clean.clone())
                {
                    urls.push((clean, d.title.clone()));
                }
            }
            if let Some(ref html) = article.content_html {
                for (u, alt) in extract_img_urls_from_html(html) {
                    let clean = unwrap_proxy_image_url(&u);
                    if seen.insert(clean.clone()) {
                        urls.push((
                            clean,
                            if alt.trim().is_empty() {
                                d.title.clone()
                            } else {
                                alt
                            },
                        ));
                    }
                    if urls.len() >= 3 {
                        break;
                    }
                }
            }
        }
        urls.truncate(3);
        out.push((d.id.clone(), d.source_name.clone(), urls));
    }

    for b in &briefing.briefs {
        let mut urls: Vec<(String, String)> = Vec::new();
        let mut seen = HashSet::new();
        let source_name = b
            .sources
            .first()
            .cloned()
            .unwrap_or_else(|| "今日速览".to_string());
        if let Some(ref img) = b.image {
            let clean = unwrap_proxy_image_url(img);
            if (clean.starts_with("http://") || clean.starts_with("https://"))
                && seen.insert(clean.clone())
            {
                urls.push((clean, b.headline.clone()));
            }
        }
        if urls.is_empty() {
            if let Some(first_aid) = b.article_ids.first() {
                if let Ok(Some(article)) = db.get_article(first_aid) {
                    if let Some(ref img) = article.image {
                        let clean = unwrap_proxy_image_url(img);
                        if (clean.starts_with("http://") || clean.starts_with("https://"))
                            && seen.insert(clean.clone())
                        {
                            urls.push((clean, b.headline.clone()));
                        }
                    } else if let Some(ref html) = article.content_html {
                        if let Some((u, alt)) = extract_img_urls_from_html(html).into_iter().next() {
                            let clean = unwrap_proxy_image_url(&u);
                            urls.push((
                                clean,
                                if alt.trim().is_empty() {
                                    b.headline.clone()
                                } else {
                                    alt
                                },
                            ));
                        }
                    }
                }
            }
        }
        urls.truncate(1);
        out.push((b.id.clone(), source_name, urls));
    }
    out
}

pub async fn prewarm_briefing_assets(
    state: &SipState,
    target_date: Option<&str>,
    force: bool,
) -> Result<Value> {
    let briefing = load_briefing(state, target_date)?;
    let dir = cache_dir_for_date(state, &briefing.date);

    // Single-flight deduplication per date
    let _guard = {
        let existing = {
            let map = INFLIGHT_PREWARM.get_or_init(Default::default).lock().await;
            map.get(&briefing.date).cloned()
        };
        if let Some(notify) = existing {
            let _ = tokio::time::timeout(Duration::from_secs(20), notify.notified()).await;
            if let Some(m) = load_manifest(&dir) {
                let cached_count: usize = m.items.values().map(Vec::len).sum();
                return Ok(json!({
                    "date": m.date,
                    "issueNumber": m.issue_number,
                    "items": m.items,
                    "cachedCount": cached_count,
                }));
            }
        }
        let mut map = INFLIGHT_PREWARM.get_or_init(Default::default).lock().await;
        let n = Arc::new(tokio::sync::Notify::new());
        map.insert(briefing.date.clone(), n.clone());
        PrewarmGuard {
            key: briefing.date.clone(),
            notify: n,
        }
    };

    if !force {
        if let Some(mut existing) = load_manifest(&dir) {
            // Verify files still exist on disk
            for list in existing.items.values_mut() {
                list.retain(|a| Path::new(&a.local_path).is_file());
            }
            let age_sec = chrono::Utc::now().timestamp() - existing.updated_at;
            let cached_count: usize = existing.items.values().map(Vec::len).sum();
            if age_sec < 6 * 3600 && cached_count > 0 {
                return Ok(json!({
                    "date": existing.date,
                    "issueNumber": existing.issue_number,
                    "items": existing.items,
                    "cachedCount": cached_count,
                }));
            }
        }
    }

    std::fs::create_dir_all(&dir).context("无法创建今日细品图片缓存目录")?;
    let candidates = build_item_image_candidates(state, &briefing);
    let client = crate::http_client::client();
    let sem = Arc::new(tokio::sync::Semaphore::new(6));
    let mut join_set = tokio::task::JoinSet::new();

    for (item_id, source_name, urls) in candidates {
        for (order_idx, (url, caption)) in urls.into_iter().enumerate() {
            let client = client.clone();
            let sem = Arc::clone(&sem);
            let dir = dir.clone();
            let item_id = item_id.clone();
            let source_name = source_name.clone();
            join_set.spawn(async move {
                let _permit = sem.acquire_owned().await.ok()?;
                let hash = url_hash(&url);
                // Reuse existing cached file if present on disk
                for ext in ["jpg", "png", "webp"] {
                    let cand = dir.join(format!("{hash}.{ext}"));
                    if cand.is_file() {
                        if let Ok(bytes) = std::fs::read(&cand) {
                            if let Some((w, h)) = probe_image_dimensions(&bytes) {
                                if w >= 320 && h >= 240 {
                                    let orientation = if w as f64 > h as f64 * 1.15 {
                                        "landscape"
                                    } else if h as f64 > w as f64 * 1.15 {
                                        "portrait"
                                    } else {
                                        "square"
                                    };
                                    let local_path = cand.to_string_lossy().into_owned();
                                    return Some((
                                        item_id,
                                        order_idx,
                                        PrewarmedAsset {
                                            url,
                                            local_url: format!("file://{local_path}"),
                                            local_path,
                                            width: w,
                                            height: h,
                                            orientation: orientation.into(),
                                            caption,
                                            source_name,
                                        },
                                    ));
                                }
                            }
                        }
                    }
                }

                let parsed = reqwest::Url::parse(&url).ok()?;
                if !matches!(parsed.scheme(), "http" | "https") {
                    return None;
                }
                let mut req = client
                    .get(&url)
                    .header(
                        reqwest::header::USER_AGENT,
                        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
                    )
                    .timeout(Duration::from_secs(7));
                if let Some(referer) = crate::book_server::allowed_proxy_referer(&url) {
                    req = req.header(reqwest::header::REFERER, referer);
                }
                let mut resp = req.send().await.ok()?.error_for_status().ok()?;
                const MAX_BYTES: usize = 12 * 1024 * 1024;
                if resp.content_length().is_some_and(|n| n > MAX_BYTES as u64) {
                    return None;
                }
                let mut bytes = Vec::new();
                while let Some(chunk) = resp.chunk().await.ok()? {
                    if bytes.len() + chunk.len() > MAX_BYTES {
                        return None;
                    }
                    bytes.extend_from_slice(&chunk);
                }
                if bytes.len() < 4096 {
                    return None;
                }
                let (w, h) = probe_image_dimensions(&bytes)?;
                if w < 320 || h < 240 || u64::from(w) * u64::from(h) > 50_000_000 {
                    return None;
                }
                let ct = resp
                    .headers()
                    .get(reqwest::header::CONTENT_TYPE)
                    .and_then(|v| v.to_str().ok())
                    .unwrap_or("");
                let ext = ext_from_content_type_or_url(ct, &url);
                let dest = dir.join(format!("{hash}.{ext}"));
                std::fs::write(&dest, &bytes).ok()?;
                let orientation = if w as f64 > h as f64 * 1.15 {
                    "landscape"
                } else if h as f64 > w as f64 * 1.15 {
                    "portrait"
                } else {
                    "square"
                };
                let local_path = dest.to_string_lossy().into_owned();
                Some((
                    item_id,
                    order_idx,
                    PrewarmedAsset {
                        url,
                        local_url: format!("file://{local_path}"),
                        local_path,
                        width: w,
                        height: h,
                        orientation: orientation.into(),
                        caption,
                        source_name,
                    },
                ))
            });
        }
    }

    let mut grouped: HashMap<String, Vec<(usize, PrewarmedAsset)>> = HashMap::new();
    while let Some(res) = join_set.join_next().await {
        if let Ok(Some((item_id, order_idx, asset))) = res {
            grouped.entry(item_id).or_default().push((order_idx, asset));
        }
    }
    let mut items: HashMap<String, Vec<PrewarmedAsset>> = HashMap::new();
    let mut cached_count = 0usize;
    for (item_id, mut list) in grouped {
        list.sort_by_key(|(idx, _)| *idx);
        let assets: Vec<PrewarmedAsset> = list.into_iter().map(|(_, a)| a).collect();
        cached_count += assets.len();
        items.insert(item_id, assets);
    }

    let manifest = PrewarmManifest {
        date: briefing.date.clone(),
        issue_number: briefing.issue_number,
        items,
        updated_at: chrono::Utc::now().timestamp(),
    };
    save_manifest(&dir, &manifest);

    Ok(json!({
        "date": manifest.date,
        "issueNumber": manifest.issue_number,
        "items": manifest.items,
        "cachedCount": cached_count,
    }))
}

fn load_record(state: &SipState, date: &str) -> PersistedBriefingVideoRecord {
    let key = kv_video_key(date);
    state
        .rss_read()
        .get_kv(&key)
        .and_then(|raw| serde_json::from_str::<PersistedBriefingVideoRecord>(&raw).ok())
        .unwrap_or(PersistedBriefingVideoRecord {
            date: date.to_string(),
            active_job_id: None,
            variants: Vec::new(),
        })
}

fn save_record(state: &SipState, rec: &PersistedBriefingVideoRecord) -> Result<()> {
    let key = kv_video_key(&rec.date);
    let raw = serde_json::to_string(rec)?;
    state.rss_db.lock().set_kv(&key, &raw)?;
    Ok(())
}

fn enrich_variant(v: &PersistedVariant) -> Value {
    let work_dir = Path::new(&v.mp4_path)
        .parent()
        .map(Path::to_path_buf)
        .unwrap_or_default();
    let plan: Option<VideoDirectorPlan> = std::fs::read(work_dir.join("director_plan.json"))
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok());
    let assets: Vec<VideoAssetMeta> = std::fs::read(work_dir.join("assets.json"))
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default();

    let mut asset_url_map: HashMap<String, String> = HashMap::new();
    for a in &assets {
        let rel = a.rel_path.trim_start_matches("./");
        let full = work_dir.join(rel);
        if full.is_file() {
            asset_url_map.insert(a.id.clone(), format!("file://{}", full.to_string_lossy()));
        }
    }

    let scenes_json: Vec<Value> = plan
        .as_ref()
        .map(|p| {
            p.scenes
                .iter()
                .map(|s| {
                    let thumb_url = s
                        .image_refs
                        .iter()
                        .find_map(|id| asset_url_map.get(id).cloned())
                        .unwrap_or_default();
                    json!({
                        "id": s.id,
                        "headline": s.headline,
                        "narration": s.narration,
                        "subtitlePrimary": s.subtitle_primary,
                        "subtitleSecondary": s.subtitle_secondary,
                        "shot": s.shot,
                        "startSec": (s.start_sec * 100.0).round() / 100.0,
                        "endSec": (s.end_sec * 100.0).round() / 100.0,
                        "itemId": s.item_id,
                        "sourceCredit": s.source_credit,
                        "chapterLabel": s.chapter_label,
                        "imageRefs": s.image_refs,
                        "thumbUrl": thumb_url,
                    })
                })
                .collect()
        })
        .unwrap_or_default();

    let social = plan
        .as_ref()
        .map(|p| p.social.clone())
        .unwrap_or_else(|| json!({}));

    let reference_list = std::fs::read_to_string(Path::new(&v.kit_path).join("reference_list.md"))
        .or_else(|_| std::fs::read_to_string(work_dir.join("reference_list.md")))
        .unwrap_or_default();

    json!({
        "key": v.key,
        "jobId": v.job_id,
        "format": v.format,
        "aspectRatio": v.aspect_ratio,
        "title": v.title,
        "mp4Path": v.mp4_path,
        "mp4Url": v.mp4_url,
        "posterPath": v.poster_path,
        "posterUrl": v.poster_url,
        "kitPath": v.kit_path,
        "durationSec": v.duration_sec,
        "width": v.width,
        "height": v.height,
        "fps": v.fps,
        "hasAudio": v.has_audio,
        "bilingual": v.bilingual,
        "productionMode": v.production_mode,
        "createdAt": v.created_at,
        "briefingFingerprint": v.briefing_fingerprint,
        "singleItemId": v.single_item_id,
        "selectedItemIds": v.selected_item_ids,
        "warning": v.warning,
        "scenes": scenes_json,
        "social": social,
        "referenceList": reference_list,
    })
}

pub fn get_briefing_video_state(state: &SipState, target_date: Option<&str>) -> Result<Value> {
    let today = Local::now().format("%Y-%m-%d").to_string();
    let date_str = target_date
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(&today);

    let briefing_opt = load_briefing(state, Some(date_str)).ok();
    let fingerprint = briefing_opt
        .as_ref()
        .map(compute_briefing_fingerprint)
        .unwrap_or_default();

    let mut rec = load_record(state, date_str);
    let mut dirty = false;
    let before = rec.variants.len();
    rec.variants.retain(|v| Path::new(&v.mp4_path).is_file());
    if rec.variants.len() != before {
        dirty = true;
    }

    let mut active_job: Value = Value::Null;
    if let Some(ref aid) = rec.active_job_id {
        match get_video_job_status(aid) {
            Ok(status) => {
                if status["status"] == "running" {
                    active_job = status;
                } else {
                    rec.active_job_id = None;
                    dirty = true;
                }
            }
            Err(_) => {
                rec.active_job_id = None;
                dirty = true;
            }
        }
    }
    if dirty {
        let _ = save_record(state, &rec);
    }

    let is_stale = !fingerprint.is_empty()
        && !rec.variants.is_empty()
        && rec
            .variants
            .iter()
            .filter(|v| v.single_item_id.is_none())
            .any(|v| v.briefing_fingerprint != fingerprint);

    let enriched: Vec<Value> = rec.variants.iter().map(enrich_variant).collect();

    Ok(json!({
        "date": date_str,
        "briefingFingerprint": fingerprint,
        "isStale": is_stale,
        "activeJob": active_job,
        "variants": enriched,
    }))
}

pub fn build_reference_list_md(
    briefing: &DailyBriefingPayload,
    selected_ids: &[String],
) -> String {
    let selected: HashSet<&str> = selected_ids.iter().map(String::as_str).collect();
    let mut lines = vec![
        format!(
            "# 今日细品 · 第 {} 期（{}）提及文章清单",
            briefing.issue_number, briefing.date
        ),
        String::new(),
    ];
    let mut seq = 0usize;
    for d in &briefing.deep_reads {
        if !selected.is_empty() && !selected.contains(d.id.as_str()) {
            continue;
        }
        seq += 1;
        let orig = d
            .title_orig
            .as_deref()
            .filter(|s| !s.trim().is_empty() && *s != d.title)
            .map(|s| format!(" ({s})"))
            .unwrap_or_default();
        lines.push(format!("{seq}. 《{}》{orig} — {}", d.title, d.source_name));
        if !d.hook.trim().is_empty() {
            lines.push(format!("   {}", d.hook.trim()));
        }
    }
    for b in &briefing.briefs {
        if !selected.is_empty() && !selected.contains(b.id.as_str()) {
            continue;
        }
        seq += 1;
        let src = b.sources.join(" / ");
        lines.push(format!("{seq}. {} — {}", b.headline, src));
        if !b.summary.trim().is_empty() {
            lines.push(format!("   {}", b.summary.trim()));
        }
    }
    lines.push(String::new());
    lines.push("整理自 Sip 细品 · 每日个人简报".to_string());
    lines.join("\n")
}

fn visual_style_prompt(style: &str) -> &'static str {
    match style {
        "editorial_paper" => {
            "Monocle & Kinfolk Editorial Magazine: warm ivory paper grain (#F6F3EC), deep ink typography (#1A1D24), subtle vermilion accent (#C84B31), refined framed spreads and full-bleed photography with gentle Ken Burns push, bespoke AI editorial illustrations for missing-image topics, clean typographic quote/compare/process plates, NO stick figures or wireframe clip art, calm authoritative pacing, generous negative space, finish=paper, font=wenkai"
        }
        "editorial_ink" => {
            "Obsidian Nocturne Magazine: rich charcoal slate (#111319), crisp warm ivory headlines (#F5F2EB), muted amber highlight (#E09F3E), high-contrast full-bleed news photos and framed dark spreads, bespoke AI editorial illustrations, clean typographic/compare plates, NO stick figures or wireframe clip art, subtle 35mm film grain, poised analytical rhythm, finish=film35, font=serif"
        }
        "modern_news" => {
            "Crisp Modern Briefing (Vox / Bloomberg Quicktake): high-clarity daylight studio ground (#F4F6FA), navy ink (#0F172A), electric teal accent (#0D9488), kinetic metric arcs, rounded compare/process cards, crisp framed screenshots and full-bleed photography, NO stick figures or PPT bullet slides, brisk micro-cut pacing, finish=flat, font=sans"
        }
        _ => {
            "auto"
        }
    }
}

pub fn start_briefing_video(state: &Arc<SipState>, payload: Value) -> Result<Value> {
    let today = Local::now().format("%Y-%m-%d").to_string();
    let date_str = payload["date"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(&today)
        .to_string();

    // 1. Reuse mode path (reshoot / reframe / restyle / refine)
    if let Some(reuse_mode) = payload["reuseAction"]["mode"].as_str() {
        let source_job_id = payload["reuseAction"]["sourceJobId"]
            .as_str()
            .unwrap_or("")
            .trim();
        let aspect_ratio = payload["reuseAction"]["aspectRatio"]
            .as_str()
            .or_else(|| payload["aspectRatio"].as_str())
            .unwrap_or("9:16");
        let variant_format = payload["format"]
            .as_str()
            .unwrap_or(if aspect_ratio == "16:9" {
                "fast_landscape"
            } else {
                "fast_vertical"
            });
        let briefing_fp = load_briefing(state, Some(&date_str))
            .map(|b| compute_briefing_fingerprint(&b))
            .unwrap_or_default();
        let mut job_payload = json!({
            "contentKind": "daily_briefing",
            "mode": reuse_mode,
            "sourceJobId": source_job_id,
            "aspectRatio": aspect_ratio,
            "quality": "1080p",
            "briefingMeta": {
                "date": date_str,
                "format": variant_format,
                "briefingFingerprint": briefing_fp,
                "singleItemId": payload["singleItemId"],
                "selectedItemIds": payload["selectedItemIds"],
            }
        });
        if let Some(idx) = payload["reuseAction"]["sceneIndex"].as_u64() {
            job_payload["sceneIndex"] = json!(idx);
        }
        if let Some(inst) = payload["reuseAction"]["refineInstruction"].as_str() {
            job_payload["refineInstruction"] = json!(inst);
        }
        let started = start_video_job(state, job_payload)?;
        if let Some(job_id) = started["jobId"].as_str() {
            let mut rec = load_record(state, &date_str);
            rec.active_job_id = Some(job_id.to_string());
            let _ = save_record(state, &rec);
        }
        return Ok(json!({ "jobId": started["jobId"], "date": date_str }));
    }

    // 2. Fresh creation path
    let briefing = load_briefing(state, Some(&date_str))?;
    let fingerprint = compute_briefing_fingerprint(&briefing);
    let dir = cache_dir_for_date(state, &briefing.date);
    let manifest = load_manifest(&dir).unwrap_or_default();

    let single_item_id = payload["singleItemId"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from);

    let format_str = payload["format"].as_str().unwrap_or("fast_vertical");
    let default_ratio = if format_str == "fast_landscape" {
        "16:9"
    } else {
        "9:16"
    };
    let aspect_ratio = payload["aspectRatio"]
        .as_str()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or(default_ratio);

    let ai_override_items: HashSet<String> = payload["aiOverrideItemIds"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|v| v.as_str().map(String::from))
        .collect();

    let use_source_images = payload["useSourceImages"].as_bool().unwrap_or(true);
    let enable_key_art = payload["enableKeyArt"].as_bool().unwrap_or(true);
    let show_source_badge = payload["showSourceBadge"].as_bool().unwrap_or(true);
    let show_subtitles = payload["showSubtitles"].as_bool().unwrap_or(true);
    let bilingual_subtitles = payload["bilingualSubtitles"].as_bool().unwrap_or(false);
    let visual_style = payload["visualStyle"].as_str().unwrap_or("editorial_paper");
    let tts_voice = payload["ttsVoice"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty());

    let requested_ids: Vec<String> = payload["selectedItemIds"]
        .as_array()
        .map(|arr| {
            arr.iter()
                .filter_map(|v| v.as_str().map(String::from))
                .collect()
        })
        .unwrap_or_default();

    let selected_ids: Vec<String> = if let Some(ref sid) = single_item_id {
        vec![sid.clone()]
    } else if !requested_ids.is_empty() {
        requested_ids
    } else {
        let mut ids: Vec<String> = briefing.deep_reads.iter().map(|d| d.id.clone()).collect();
        let brief_take = if format_str == "full_edition" {
            briefing.briefs.len()
        } else {
            3
        };
        ids.extend(briefing.briefs.iter().take(brief_take).map(|b| b.id.clone()));
        ids
    };
    let selected_set: HashSet<&str> = selected_ids.iter().map(String::as_str).collect();

    let db = state.rss_read();
    let mut deep_context_parts = Vec::new();
    let mut brief_context_parts = Vec::new();
    let mut bound_images: Vec<Value> = Vec::new();

    for (idx, d) in briefing.deep_reads.iter().enumerate() {
        if !selected_set.contains(d.id.as_str()) {
            continue;
        }
        let body_excerpt = db
            .get_article(&d.id)
            .ok()
            .flatten()
            .and_then(|a| a.content_html.or(a.translation_md).or(a.rewrite_body))
            .map(|h| strip_html_plain(&h, 750))
            .unwrap_or_default();

        let is_ai_override = ai_override_items.contains(&d.id);
        let mut asset_note = "无实拍图（请设计统一风格概念视觉/信息板）".to_string();
        if use_source_images && !is_ai_override {
            let mut item_imgs = Vec::new();
            if let Some(cached) = manifest.items.get(&d.id) {
                for a in cached.iter().filter(|a| Path::new(&a.local_path).is_file()) {
                    item_imgs.push(json!({
                        "url": a.url,
                        "localPath": a.local_path,
                        "caption": a.caption,
                        "itemId": d.id,
                        "sourceName": d.source_name,
                    }));
                }
            }
            if item_imgs.is_empty() {
                if let Some(ref img) = d.image {
                    let clean = unwrap_proxy_image_url(img);
                    if clean.starts_with("http://") || clean.starts_with("https://") {
                        item_imgs.push(json!({
                            "url": clean,
                            "caption": d.title,
                            "itemId": d.id,
                            "sourceName": d.source_name,
                        }));
                    }
                }
            }
            if !item_imgs.is_empty() {
                asset_note = format!(
                    "已备 {} 张原图（itemId={}，图源={}）",
                    item_imgs.len(),
                    d.id,
                    d.source_name
                );
                bound_images.extend(item_imgs);
            }
        } else if is_ai_override {
            asset_note = "用户指定改用 AI 原创概念插画，请留空 imageRefs 并提供英文 visualPrompt".to_string();
        }

        deep_context_parts.push(format!(
            "【必精读 0{}】itemId={} | 来源：{}\n标题：{}\n核心钩子：{}\n为何值得读：{}\n素材状态：{}\n正文节选：{}\n",
            idx + 1,
            d.id,
            d.source_name,
            d.title,
            d.hook,
            d.why,
            asset_note,
            body_excerpt
        ));
    }

    for (idx, b) in briefing.briefs.iter().enumerate() {
        if !selected_set.contains(b.id.as_str()) {
            continue;
        }
        let src = b.sources.join(" / ");
        let is_ai_override = ai_override_items.contains(&b.id);
        let mut asset_note = "无实拍图（用动态数据/标题卡或统一 AI 概念图）".to_string();
        if use_source_images && !is_ai_override {
            let mut item_imgs = Vec::new();
            if let Some(cached) = manifest.items.get(&b.id) {
                if let Some(a) = cached.iter().find(|a| Path::new(&a.local_path).is_file()) {
                    item_imgs.push(json!({
                        "url": a.url,
                        "localPath": a.local_path,
                        "caption": b.headline,
                        "itemId": b.id,
                        "sourceName": b.sources.first().cloned().unwrap_or_else(|| "今日速览".into()),
                    }));
                }
            }
            if item_imgs.is_empty() {
                if let Some(ref img) = b.image {
                    let clean = unwrap_proxy_image_url(img);
                    if clean.starts_with("http://") || clean.starts_with("https://") {
                        item_imgs.push(json!({
                            "url": clean,
                            "caption": b.headline,
                            "itemId": b.id,
                            "sourceName": b.sources.first().cloned().unwrap_or_else(|| "今日速览".into()),
                        }));
                    }
                }
            }
            if !item_imgs.is_empty() {
                asset_note = format!("已备 1 张原图（itemId={}，图源={}）", b.id, src);
                bound_images.extend(item_imgs);
            }
        }
        brief_context_parts.push(format!(
            "【行业速览 {}】itemId={} | 分类：{} | 来源：{}\n标题：{}\n摘要：{}\n素材状态：{}\n",
            idx + 1,
            b.id,
            b.group,
            src,
            b.headline,
            b.summary,
            asset_note
        ));
    }

    let issue_tag = format!("今日细品 · 第 {} 期", briefing.issue_number);
    let reference_list = build_reference_list_md(&briefing, &selected_ids);
    let header_block = format!(
        "期刊：{issue_tag}（{} {}）\n本期总标题：{}\n本期副标题：{}\n\n",
        briefing.date, briefing.weekday, briefing.headline, briefing.subhead
    );
    let combined_source_text = format!(
        "{header_block}{}\n{}",
        deep_context_parts.join("\n"),
        brief_context_parts.join("\n")
    );

    let (duration_sec, title, user_prompt) = if let Some(ref sid) = single_item_id {
        let deep = briefing.deep_reads.iter().find(|d| &d.id == sid);
        let t = deep
            .map(|d| d.title.clone())
            .unwrap_or_else(|| briefing.headline.clone());
        let p = format!(
            "请把《{t}》单独制作成一条极具传播力的精品解读短视频，延续今日细品的编辑洞见角度。"
        );
        (55u64, t, p)
    } else if format_str == "full_edition" {
        (
            180u64,
            format!("{} · 第{}期", briefing.headline, briefing.issue_number),
            format!(
                "请将本期「{issue_tag}」完整制作成一档高质量杂志感资讯导读视频，保留主线叙事与平滑转场。"
            ),
        )
    } else if format_str == "fast_landscape" {
        (
            90u64,
            format!("{} · 第{}期", briefing.headline, briefing.issue_number),
            format!(
                "请将本期「{issue_tag}」浓缩成 90 秒横屏精品早报，围绕总标题展开，兼顾信息密度与高级杂志节奏。"
            ),
        )
    } else {
        (
            75u64,
            format!("{} · 第{}期", briefing.headline, briefing.issue_number),
            format!(
                "请将本期「{issue_tag}」制作成 75 秒竖屏高完播早报，前 3 秒抛出总主题冲突钩子，随后串联精选内容并利落收束。"
            ),
        )
    };

    let sections = if single_item_id.is_none()
        && format_str == "full_edition"
        && !deep_context_parts.is_empty()
        && !brief_context_parts.is_empty()
    {
        json!([
            {
                "label": "开场与必精读",
                "durationSec": 100,
                "sourceText": format!("{header_block}{}", deep_context_parts.join("\n"))
            },
            {
                "label": "行业速览与全期收束",
                "durationSec": 80,
                "sourceText": format!("{header_block}{}", brief_context_parts.join("\n"))
            }
        ])
    } else {
        Value::Null
    };

    let brand_outro = if payload["brandOutro"].is_object() {
        payload["brandOutro"].clone()
    } else {
        json!({ "enabled": false })
    };

    let mut job_payload = json!({
        "contentKind": "daily_briefing",
        "productionMode": "studio",
        "exploration": "auto",
        "title": title,
        "prompt": user_prompt,
        "sourceText": combined_source_text,
        "sourceUrl": "",
        "images": bound_images,
        "useSourceImages": use_source_images,
        "enableKeyArt": enable_key_art,
        "enableVlmCritique": true,
        "aspectRatio": aspect_ratio,
        "quality": "1080p",
        "durationSec": duration_sec,
        "enableTts": true,
        "showSubtitles": show_subtitles,
        "bilingualSubtitles": bilingual_subtitles,
        "creativeHint": visual_style_prompt(visual_style),
        "primaryLang": "zh",
        "briefingMeta": {
            "date": briefing.date,
            "issueNumber": briefing.issue_number,
            "issueTag": issue_tag,
            "format": format_str,
            "briefingFingerprint": fingerprint,
            "singleItemId": single_item_id,
            "selectedItemIds": selected_ids,
            "aiOverrideItemIds": payload["aiOverrideItemIds"],
            "showSourceBadge": show_source_badge,
            "brandOutro": brand_outro,
            "referenceList": reference_list,
            "sections": sections,
        }
    });
    if let Some(voice) = tts_voice {
        job_payload["ttsVoice"] = json!(voice);
    }

    let started = start_video_job(state, job_payload)?;
    if let Some(job_id) = started["jobId"].as_str() {
        let mut rec = load_record(state, &briefing.date);
        rec.active_job_id = Some(job_id.to_string());
        let _ = save_record(state, &rec);
    }
    Ok(json!({ "jobId": started["jobId"], "date": briefing.date }))
}

pub fn record_completed_variant(
    state: &SipState,
    payload: &Value,
    result: &VideoJobResult,
) -> Result<()> {
    let bm = &payload["briefingMeta"];
    let Some(date) = bm["date"].as_str().filter(|s| !s.trim().is_empty()) else {
        return Ok(());
    };
    let format_str = bm["format"].as_str().unwrap_or("fast_vertical").to_string();
    let single_item_id = bm["singleItemId"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from);
    let selected_item_ids: Vec<String> = bm["selectedItemIds"]
        .as_array()
        .map(|arr| {
            arr.iter()
                .filter_map(|v| v.as_str().map(String::from))
                .collect()
        })
        .unwrap_or_default();
    let fingerprint = bm["briefingFingerprint"]
        .as_str()
        .unwrap_or("")
        .to_string();

    let key = if let Some(ref sid) = single_item_id {
        format!("single:{sid}:{}", result.aspect_ratio)
    } else {
        format!("{format_str}:{}", result.aspect_ratio)
    };

    let variant = PersistedVariant {
        key: key.clone(),
        job_id: result.id.clone(),
        format: format_str,
        aspect_ratio: result.aspect_ratio.clone(),
        title: result.title.clone(),
        mp4_path: result.mp4_path.clone(),
        mp4_url: result.mp4_url.clone(),
        poster_path: result.poster_path.clone(),
        poster_url: result.poster_url.clone(),
        kit_path: result.kit_path.clone(),
        duration_sec: result.duration_sec,
        width: result.width,
        height: result.height,
        fps: result.fps,
        has_audio: result.has_audio,
        bilingual: result.bilingual,
        production_mode: result.production_mode.clone(),
        created_at: chrono::Utc::now().timestamp(),
        briefing_fingerprint: fingerprint,
        single_item_id,
        selected_item_ids,
        warning: result.warning.clone(),
    };

    let mut rec = load_record(state, date);
    if rec.active_job_id.as_deref() == Some(result.id.as_str()) {
        rec.active_job_id = None;
    }
    rec.variants.retain(|v| v.key != key);
    rec.variants.insert(0, variant);
    rec.variants.truncate(12);
    save_record(state, &rec)?;
    Ok(())
}

pub fn record_job_stopped(state: &SipState, payload: &Value, job_id: &str) -> Result<()> {
    let Some(date) = payload["briefingMeta"]["date"]
        .as_str()
        .filter(|s| !s.trim().is_empty())
    else {
        return Ok(());
    };
    let mut rec = load_record(state, date);
    if rec.active_job_id.as_deref() == Some(job_id) {
        rec.active_job_id = None;
        save_record(state, &rec)?;
    }
    Ok(())
}

pub fn export_briefing_cover(payload: &Value) -> Result<Value> {
    let raw_path = payload["path"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| anyhow!("缺少封面文件路径"))?;
    let clean_src = raw_path.strip_prefix("file://").unwrap_or(raw_path);
    let src = Path::new(clean_src);
    if !src.is_file() {
        return Err(anyhow!("封面文件不存在：{clean_src}"));
    }
    let title = payload["title"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("今日细品-封面");
    let safe_base: String = title
        .chars()
        .map(|c| match c {
            '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|' => ' ',
            _ if c.is_control() => ' ',
            _ => c,
        })
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .take(64)
        .collect();
    let base = if safe_base.is_empty() {
        "今日细品-封面".to_string()
    } else {
        format!("{safe_base}-封面")
    };
    let downloads = dirs::download_dir()
        .or_else(|| dirs::home_dir().map(|h| h.join("Downloads")))
        .ok_or_else(|| anyhow!("找不到下载文件夹"))?;
    let mut dest = downloads.join(format!("{base}.jpg"));
    if dest.exists() {
        for n in 2..1000 {
            let cand = downloads.join(format!("{base} ({n}).jpg"));
            if !cand.exists() {
                dest = cand;
                break;
            }
        }
    }
    std::fs::copy(src, &dest).context("保存封面图到下载文件夹失败")?;
    Ok(json!({ "path": dest.to_string_lossy() }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::daily_briefing::{BriefingDeepItem, BriefingQuickItem};

    fn sample_briefing() -> DailyBriefingPayload {
        DailyBriefingPayload {
            date: "2026-12-18".into(),
            weekday: "周五".into(),
            issue_number: 3,
            headline: "一个人用得顺，为什么一群人用不起来".into(),
            subhead: "从协作难题读到建筑网站设计".into(),
            scanned_count: 48,
            newsletter_count: 16,
            generated_by_ai: true,
            model_name: None,
            ai_error: None,
            profile_summary: "AI 产品".into(),
            deep_reads: vec![BriefingDeepItem {
                id: "d1".into(),
                title: "办公室是多人游戏".into(),
                title_orig: Some("The Organizational AI Gap".into()),
                source_id: "s1".into(),
                source_name: "One Useful Thing".into(),
                tag: "组织".into(),
                slot_note: "头条".into(),
                minutes: 8,
                hook: "落差藏在交接里".into(),
                why: "直击协作盲区".into(),
                image: Some("https://example.com/a.jpg".into()),
                is_read: false,
                is_external: false,
                published_ts: 1700000000,
            }],
            briefs: vec![BriefingQuickItem {
                id: "b1".into(),
                article_ids: vec!["a1".into()],
                group: "AI 动态".into(),
                headline: "新工具上线".into(),
                headline_orig: None,
                summary: "更快更稳".into(),
                image: None,
                sources: vec!["极客公园".into()],
                merged_count: 2,
                is_read: false,
                is_external: false,
                published_ts: 1700000100,
            }],
            hot_news: vec![],
            available_dates: vec![],
        }
    }

    #[test]
    fn fingerprint_changes_when_content_changes() {
        let b1 = sample_briefing();
        let fp1 = compute_briefing_fingerprint(&b1);
        let mut b2 = b1.clone();
        b2.deep_reads[0].id = "d99".into();
        let fp2 = compute_briefing_fingerprint(&b2);
        assert_ne!(fp1, fp2);
        assert_eq!(fp1.len(), 16);
    }

    #[test]
    fn unwraps_local_img_proxy_url() {
        let proxied = "http://127.0.0.1:43210/img-proxy?url=https%3A%2F%2Fmmbiz.qpic.cn%2Fabc.jpg&token=secret";
        assert_eq!(
            unwrap_proxy_image_url(proxied),
            "https://mmbiz.qpic.cn/abc.jpg"
        );
        assert_eq!(
            crate::book_server::allowed_proxy_referer("https://mmbiz.qpic.cn/abc.jpg"),
            Some("https://mp.weixin.qq.com/")
        );
    }

    #[test]
    fn builds_reference_list_respecting_selection() {
        let b = sample_briefing();
        let md = build_reference_list_md(&b, &["d1".into()]);
        assert!(md.contains("第 3 期"));
        assert!(md.contains("办公室是多人游戏"));
        assert!(md.contains("One Useful Thing"));
        assert!(!md.contains("新工具上线"));
    }

    #[test]
    fn brand_outro_injection_is_deterministic_and_idempotent() {
        let mut plan = VideoDirectorPlan {
            title: "Test".into(),
            scenes: vec![crate::video_prompt::VideoScene {
                id: "s1".into(),
                headline: "开场".into(),
                narration: "你好".into(),
                ..Default::default()
            }],
            ..Default::default()
        };
        let bm = json!({
            "issueTag": "今日细品 · 第 3 期",
            "showSourceBadge": true,
            "brandOutro": {
                "enabled": true,
                "hostName": "乔木",
                "slogan": "每天五分钟读懂世界",
                "showSipColophon": true
            }
        });
        crate::video_gen::apply_test_briefing_rules(&mut plan, &[], Some(&bm));
        crate::video_gen::apply_test_briefing_rules(&mut plan, &[], Some(&bm));
        assert_eq!(plan.scenes.len(), 2);
        assert_eq!(plan.scenes[1].id, "brand_outro_scene");
        assert!(plan.scenes[1].narration.contains("乔木"));
        assert!(plan.scenes[1].narration.contains("Sip 细品"));
    }
}
