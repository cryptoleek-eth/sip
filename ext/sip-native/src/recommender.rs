/**
 * [INPUT]: depends on state::SipState, recommend_pool, rss_db::{BehaviorEvent, RssArticle, HighlightItem}, book_db::BookItem, subcast_core::db, serde, chrono
 * [OUTPUT]: exports recommend_for_you() local privacy-first multi-media recommendation engine (TF-IDF cosine + Bayesian source affinity + media decay + MMR diversity + 15% serendipity + explainable reason tags) and record_event()
 * [POS]: Offline Rust recommendation core powering the "为你推荐" (For You) unified feed across RSS articles, SubCast episodes, and local ebooks
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use crate::recommend_pool::{collect_external_candidates, stable_hash};
use crate::state::SipState;
use anyhow::Result;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::time::Instant;
use subcast_core::db as sc_db;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecommendedItem {
    pub id: String,
    /// "article" | "media" | "book"
    pub kind: String,
    pub source_id: String,
    pub source_name: String,
    pub title: String,
    pub title_zh: Option<String>,
    pub summary: String,
    pub cover: Option<String>,
    pub published_ts: i64,
    pub duration_sec: Option<i64>,
    pub progress: f64,
    pub has_rewrite: bool,
    pub has_translation: bool,
    pub is_bookmarked: bool,
    pub score: f64,
    pub reason_tag: String,
    pub reason_detail: String,
    pub serendipity: bool,
    pub is_external: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub action_kind: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub action_url: Option<String>,
}

struct Candidate {
    item: RecommendedItem,
    tokens: HashMap<String, f64>,
    length_chars: usize,
    is_qiaomu_curated: bool,
    base_score: f64,
    seen_in_session: bool,
    ext_prior: f64,
}

const STOP_EN: &[&str] = &[
    "the", "and", "for", "with", "that", "this", "from", "are", "was", "were", "have", "has",
    "had", "not", "but", "you", "your", "our", "out", "about", "into", "more", "will", "can",
    "how", "why", "what", "when", "where", "who", "all", "new", "one", "two", "use", "using",
    "via", "its", "they", "their", "them", "been", "being", "also", "just", "than", "then",
    "over", "some", "most", "very", "here", "there", "http", "https", "www", "com", "org",
];

const STOP_ZH: &[&str] = &[
    "我们", "你们", "他们", "这个", "那个", "这些", "那些", "一个", "一种", "可以", "可能",
    "如何", "为什么", "什么", "怎么", "就是", "不是", "已经", "没有", "进行", "通过", "关于",
    "以及", "或者", "因为", "所以", "如果", "但是", "还是", "需要", "开始", "使用", "非常",
    "文章", "内容", "今天", "分享", "阅读", "精选", "更新", "更多", "查看", "全文", "原文",
];

fn is_cjk(c: char) -> bool {
    ('\u{4e00}'..='\u{9fff}').contains(&c)
}

/// Fast bilingual tokenizer: lowercase ASCII words + CJK character bigrams.
pub(crate) fn tokenize(text: &str) -> HashMap<String, f64> {
    let mut counts: HashMap<String, f64> = HashMap::new();
    let stop_en: HashSet<&str> = STOP_EN.iter().copied().collect();
    let stop_zh: HashSet<&str> = STOP_ZH.iter().copied().collect();

    let mut ascii_buf = String::new();
    let mut cjk_run: Vec<char> = Vec::new();

    let flush_ascii = |buf: &mut String, map: &mut HashMap<String, f64>| {
        if buf.len() >= 2 && !buf.chars().all(|c| c.is_ascii_digit()) && !stop_en.contains(buf.as_str()) {
            *map.entry(buf.clone()).or_insert(0.0) += 1.0;
        }
        buf.clear();
    };

    let flush_cjk = |run: &mut Vec<char>, map: &mut HashMap<String, f64>| {
        if run.len() >= 2 {
            for w in run.windows(2) {
                let gram: String = w.iter().collect();
                if !stop_zh.contains(gram.as_str()) {
                    *map.entry(gram).or_insert(0.0) += 1.0;
                }
            }
        }
        run.clear();
    };

    for ch in text.chars() {
        if ch.is_ascii_alphanumeric() {
            if !cjk_run.is_empty() {
                flush_cjk(&mut cjk_run, &mut counts);
            }
            ascii_buf.push(ch.to_ascii_lowercase());
        } else if is_cjk(ch) {
            if !ascii_buf.is_empty() {
                flush_ascii(&mut ascii_buf, &mut counts);
            }
            cjk_run.push(ch);
        } else {
            if !ascii_buf.is_empty() {
                flush_ascii(&mut ascii_buf, &mut counts);
            }
            if !cjk_run.is_empty() {
                flush_cjk(&mut cjk_run, &mut counts);
            }
        }
    }
    if !ascii_buf.is_empty() {
        flush_ascii(&mut ascii_buf, &mut counts);
    }
    if !cjk_run.is_empty() {
        flush_cjk(&mut cjk_run, &mut counts);
    }

    // Sublinear TF scaling
    for v in counts.values_mut() {
        *v = 1.0 + v.ln();
    }
    counts
}

pub(crate) fn cosine_sim(a: &HashMap<String, f64>, b: &HashMap<String, f64>) -> f64 {
    if a.is_empty() || b.is_empty() {
        return 0.0;
    }
    let (small, large) = if a.len() <= b.len() { (a, b) } else { (b, a) };
    let mut dot = 0.0;
    for (k, v) in small {
        if let Some(bv) = large.get(k) {
            dot += v * bv;
        }
    }
    if dot <= 0.0 {
        return 0.0;
    }
    let norm_a = a.values().map(|v| v * v).sum::<f64>().sqrt();
    let norm_b = b.values().map(|v| v * v).sum::<f64>().sqrt();
    if norm_a <= 1e-9 || norm_b <= 1e-9 {
        0.0
    } else {
        (dot / (norm_a * norm_b)).clamp(0.0, 1.0)
    }
}

pub(crate) fn event_strength(event_type: &str, value: f64) -> f64 {
    match event_type {
        "highlight" => 3.0,
        "bookmark" => 2.2,
        "more_like" => 2.4,
        "complete" => 2.0,
        "later" => 1.3,
        "tts" => 1.2,
        "dwell" => {
            // Smooth log curve for dwell seconds (15s..1200s)
            let secs = value.clamp(0.0, 1200.0);
            if secs < 15.0 {
                0.0
            } else {
                ((secs / 30.0).ln_1p() * 0.85).min(2.2)
            }
        }
        "open" => 0.45,
        "skip" => -0.9,
        "not_interested" => -3.5,
        _ => 0.2,
    }
}

pub fn record_event(
    state: &SipState,
    item_id: &str,
    item_kind: &str,
    source_id: &str,
    event_type: &str,
    value: f64,
    meta_text: &str,
) -> Result<Value> {
    if item_id.trim().is_empty() || event_type.trim().is_empty() {
        return Ok(json!({ "ok": false }));
    }
    state.rss_db.lock().record_behavior_event(
        item_id.trim(),
        item_kind.trim(),
        source_id.trim(),
        event_type.trim(),
        value,
        meta_text.trim(),
    )?;
    Ok(json!({ "ok": true }))
}

pub fn recommend_for_you(
    state: &SipState,
    limit: usize,
    kind_filter: Option<&str>,
    exclude_ids: &HashSet<String>,
    seed: u64,
) -> Result<Value> {
    let t0 = Instant::now();
    let now_ms = chrono::Utc::now().timestamp_millis();
    let now_sec = now_ms / 1000;
    let limit = limit.clamp(6, 40);

    // 1. Gather local data (RSS articles up to 600, highlights, behavior events, SubCast episodes up to 180, Books)
    let (articles, highlights, events, memory_markdown) = {
        let db = state.rss_db.lock();
        let arts = db.list_articles(None, None, None, None, false, false, None, 600)?;
        let hls = db.list_highlights(None, None).unwrap_or_default();
        let evs = db.list_recent_behavior_events(90, 1000).unwrap_or_default();
        let mem = db.get_sip_settings().ai_memory_markdown;
        (arts, hls, evs, mem)
    };
    let episodes = {
        let conn = state.subcast.db.lock();
        sc_db::recent_episodes(&conn, 180).unwrap_or_default()
    };
    let books = state.book_db.lock().list_books().unwrap_or_default();

    // Build lookup map of article titles/summaries for behavior event enrichment
    let mut item_text_map: HashMap<String, String> = HashMap::new();
    for a in &articles {
        let txt = format!(
            "{} {} {} {}",
            a.title,
            a.title_zh.as_deref().unwrap_or(""),
            a.rewrite_title.as_deref().unwrap_or(""),
            a.summary
        );
        item_text_map.insert(a.id.clone(), txt);
    }
    for ep in &episodes {
        let txt = format!(
            "{} {} {}",
            ep.title,
            ep.show_title.as_deref().unwrap_or(""),
            ep.notes.as_deref().unwrap_or("").chars().take(240).collect::<String>()
        );
        item_text_map.insert(ep.id.clone(), txt);
    }
    for bk in &books {
        let txt = format!("{} {} {}", bk.title, bk.author, bk.current_chapter);
        item_text_map.insert(bk.id.clone(), txt);
    }

    // 2. Build User Interest Profile (TF-weighted vector), Source Affinity, Kind Preference, Negative Guards
    let mut profile_vec: HashMap<String, f64> = HashMap::new();
    let mut source_pos: HashMap<String, f64> = HashMap::new();
    let mut source_neg: HashMap<String, f64> = HashMap::new();
    let mut source_has_hl: HashSet<String> = HashSet::new();
    let mut excluded_items: HashSet<String> = HashSet::new();
    let mut penalized_sources_hard: HashSet<String> = HashSet::new();
    let mut penalized_sources_soft: HashSet<String> = HashSet::new();
    let mut kind_counts: HashMap<&str, f64> = HashMap::from([("article", 2.0), ("media", 1.2), ("book", 1.2)]);
    let mut signal_count: usize = 0;

    // 2a. Highlights (strongest personal signal)
    for hl in &highlights {
        let age_days = ((now_ms - hl.created_at).max(0) as f64) / 86_400_000.0;
        let decay = (-0.015 * age_days).exp();
        let w = 3.0 * decay;
        let text = format!("{} {} {}", hl.source_title, hl.quote_orig, hl.note);
        for (tok, tf) in tokenize(&text) {
            *profile_vec.entry(tok).or_insert(0.0) += tf * w;
        }
        if !hl.source_id.is_empty() {
            source_has_hl.insert(hl.source_id.clone());
            *source_pos.entry(hl.source_id.clone()).or_insert(0.0) += w;
        }
        match hl.source_kind.as_str() {
            "article" => *kind_counts.entry("article").or_insert(0.0) += 1.5 * decay,
            "media" => *kind_counts.entry("media").or_insert(0.0) += 1.5 * decay,
            "book" => *kind_counts.entry("book").or_insert(0.0) += 1.5 * decay,
            _ => {}
        }
        signal_count += 1;
    }

    // 2b. Implicit & Explicit Behavior Events
    let hours_72_ms = 72_i64 * 3_600_000;
    for ev in &events {
        let age_days = ((now_ms - ev.created_at).max(0) as f64) / 86_400_000.0;
        let decay = (-0.025 * age_days).exp();
        let strength = event_strength(&ev.event_type, ev.value);
        if ev.event_type == "not_interested" {
            excluded_items.insert(ev.item_id.clone());
            if !ev.source_id.is_empty() && (now_ms - ev.created_at) <= hours_72_ms {
                penalized_sources_hard.insert(ev.source_id.clone());
            }
        } else if ev.event_type == "skip" && !ev.source_id.is_empty() && (now_ms - ev.created_at) <= hours_72_ms {
            penalized_sources_soft.insert(ev.source_id.clone());
        }

        if strength > 0.0 {
            let w = strength * decay;
            let text = if !ev.meta_text.is_empty() {
                ev.meta_text.as_str()
            } else {
                item_text_map.get(&ev.item_id).map(String::as_str).unwrap_or("")
            };
            if !text.is_empty() {
                for (tok, tf) in tokenize(text) {
                    *profile_vec.entry(tok).or_insert(0.0) += tf * w;
                }
            }
            if !ev.source_id.is_empty() {
                *source_pos.entry(ev.source_id.clone()).or_insert(0.0) += w;
            }
            match ev.item_kind.as_str() {
                "article" => *kind_counts.entry("article").or_insert(0.0) += w * 0.6,
                "media" => *kind_counts.entry("media").or_insert(0.0) += w * 0.6,
                "book" => *kind_counts.entry("book").or_insert(0.0) += w * 0.6,
                _ => {}
            }
            signal_count += 1;
        } else if strength < 0.0 {
            let w = strength.abs() * decay;
            if !ev.source_id.is_empty() {
                *source_neg.entry(ev.source_id.clone()).or_insert(0.0) += w;
            }
            signal_count += 1;
        }
    }

    // 2c. Existing Bookmarks & Actively Reading Books enrich profile immediately
    let mut reading_book_titles: Vec<(String, HashMap<String, f64>)> = Vec::new();
    for a in &articles {
        if a.is_bookmarked {
            let txt = format!("{} {}", a.title, a.summary);
            for (tok, tf) in tokenize(&txt) {
                *profile_vec.entry(tok).or_insert(0.0) += tf * 1.4;
            }
            *source_pos.entry(a.source_id.clone()).or_insert(0.0) += 1.4;
            signal_count += 1;
        }
    }
    for bk in &books {
        if bk.status == "reading" || bk.reading_seconds > 120 {
            let txt = format!("{} {} {}", bk.title, bk.author, bk.current_chapter);
            let toks = tokenize(&txt);
            for (tok, tf) in &toks {
                *profile_vec.entry(tok.clone()).or_insert(0.0) += tf * 1.5;
            }
            reading_book_titles.push((bk.title.clone(), toks));
            signal_count += 1;
        }
    }

    // 2d. User-authored Markdown Reading Memory (MEMORY.md) positive & negative topic vectors
    let (memory_pos_vec, memory_neg_vec) = parse_memory_vectors(&memory_markdown);
    if !memory_pos_vec.is_empty() {
        for (tok, tf) in &memory_pos_vec {
            *profile_vec.entry(tok.clone()).or_insert(0.0) += tf * 3.6;
        }
        signal_count += 10;
    }

    // Keep top 160 profile terms for crisp cosine similarity
    let mut prof_pairs: Vec<(String, f64)> = profile_vec.into_iter().collect();
    prof_pairs.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));
    prof_pairs.truncate(160);
    let top_topics: Vec<String> = prof_pairs
        .iter()
        .take(8)
        .map(|(k, _)| k.clone())
        .collect();
    let user_profile: HashMap<String, f64> = prof_pairs.into_iter().collect();

    let cold_start = signal_count < 18;
    let total_kind: f64 = kind_counts.values().sum::<f64>().max(1.0);

    // 3. Assemble Candidate Pool across RSS Articles, SubCast Episodes, and Books
    let mut candidates: Vec<Candidate> = Vec::new();
    let allow_article = kind_filter.is_none() || kind_filter == Some("all") || kind_filter == Some("article");
    let allow_media = kind_filter.is_none() || kind_filter == Some("all") || kind_filter == Some("media");
    let allow_book = kind_filter.is_none() || kind_filter == Some("all") || kind_filter == Some("book");

    // Track 7-day source posting volume to gently dampen ultra-noisy feeds
    let week_ago_ms = now_ms - 7_i64 * 86_400_000;
    let mut source_week_freq: HashMap<String, usize> = HashMap::new();
    for a in &articles {
        if a.published_ts >= week_ago_ms {
            *source_week_freq.entry(a.source_id.clone()).or_insert(0) += 1;
        }
    }

    if allow_article {
        for a in &articles {
            if excluded_items.contains(&a.id) {
                continue;
            }
            // Prefer unread items (but allow bookmarked or recent high-value items with lower weight)
            if a.is_read && !a.is_bookmarked {
                continue;
            }
            let text = format!(
                "{} {} {} {}",
                a.rewrite_title.as_deref().unwrap_or(&a.title),
                a.title_zh.as_deref().unwrap_or(""),
                a.source_name,
                a.summary
            );
            let len_chars = a.summary.chars().count() + a.content_html.as_deref().map(|s| s.len() / 3).unwrap_or(0);
            let pub_ms = if a.published_ts > 0 && a.published_ts < 10_000_000_000 {
                a.published_ts * 1000
            } else {
                a.published_ts
            };
            candidates.push(Candidate {
                item: RecommendedItem {
                    id: a.id.clone(),
                    kind: "article".into(),
                    source_id: a.source_id.clone(),
                    source_name: a.source_name.clone(),
                    title: a.rewrite_title.clone().unwrap_or_else(|| a.title.clone()),
                    title_zh: a.title_zh.clone(),
                    summary: a.summary.clone(),
                    cover: a.image.clone(),
                    published_ts: pub_ms,
                    duration_sec: None,
                    progress: if a.is_read { 1.0 } else { 0.0 },
                    has_rewrite: a.has_rewrite,
                    has_translation: a.has_translation,
                    is_bookmarked: a.is_bookmarked,
                    score: 0.0,
                    reason_tag: String::new(),
                    reason_detail: String::new(),
                    serendipity: false,
                    is_external: false,
                    action_kind: None,
                    action_url: None,
                },
                tokens: tokenize(&text),
                length_chars: len_chars,
                is_qiaomu_curated: a.origin == "qiaomu",
                base_score: 0.0,
                seen_in_session: exclude_ids.contains(&a.id),
                ext_prior: 0.0,
            });
        }
    }

    if allow_media {
        for ep in &episodes {
            if excluded_items.contains(&ep.id) || ep.watched_override.as_deref() == Some("done") {
                continue;
            }
            let summary = ep
                .notes
                .as_deref()
                .unwrap_or("")
                .replace('\n', " ")
                .chars()
                .take(180)
                .collect::<String>();
            let text = format!(
                "{} {} {}",
                ep.title,
                ep.show_title.as_deref().unwrap_or(""),
                summary
            );
            let pub_ms = ep.published.unwrap_or(now_sec) * 1000;
            let progress = match (ep.duration, ep.progress) {
                (Some(d), p) if d > 0.0 => (p as f64 / d).clamp(0.0, 1.0),
                _ => 0.0,
            };
            candidates.push(Candidate {
                item: RecommendedItem {
                    id: ep.id.clone(),
                    kind: "media".into(),
                    source_id: ep.show_id.clone(),
                    source_name: ep.show_title.clone().unwrap_or_else(|| "视频与播客".into()),
                    title: ep.title.clone(),
                    title_zh: None,
                    summary,
                    cover: ep.cover.clone(),
                    published_ts: pub_ms,
                    duration_sec: ep.duration.map(|d| d.round() as i64),
                    progress,
                    has_rewrite: ep.deep,
                    has_translation: ep.has_transcript,
                    is_bookmarked: false,
                    score: 0.0,
                    reason_tag: String::new(),
                    reason_detail: String::new(),
                    serendipity: false,
                    is_external: false,
                    action_kind: None,
                    action_url: None,
                },
                tokens: tokenize(&text),
                length_chars: 1800,
                is_qiaomu_curated: false,
                base_score: 0.0,
                seen_in_session: exclude_ids.contains(&ep.id),
                ext_prior: 0.0,
            });
        }
    }

    if allow_book {
        for bk in &books {
            if excluded_items.contains(&bk.id) || bk.status == "finished" {
                continue;
            }
            let summary = if !bk.current_chapter.is_empty() {
                format!("上次读到：{} · {}%", bk.current_chapter, (bk.progress_fraction * 100.0).round() as i64)
            } else {
                format!("{} · {} 格式电子书，随时沉浸精读", if bk.author.is_empty() { "书架藏书" } else { &bk.author }, bk.format.to_uppercase())
            };
            let text = format!("{} {} {}", bk.title, bk.author, bk.current_chapter);
            candidates.push(Candidate {
                item: RecommendedItem {
                    id: bk.id.clone(),
                    kind: "book".into(),
                    source_id: format!("book:{}", bk.id),
                    source_name: if bk.author.is_empty() { "书架".into() } else { bk.author.clone() },
                    title: bk.title.clone(),
                    title_zh: None,
                    summary,
                    cover: bk.cover_path.clone(),
                    published_ts: bk.last_read_at.max(bk.added_at),
                    duration_sec: None,
                    progress: bk.progress_fraction,
                    has_rewrite: false,
                    has_translation: false,
                    is_bookmarked: bk.highlight_count > 0,
                    score: 0.0,
                    reason_tag: String::new(),
                    reason_detail: String::new(),
                    serendipity: false,
                    is_external: false,
                    action_kind: None,
                    action_url: None,
                },
                tokens: tokenize(&text),
                length_chars: 3000,
                is_qiaomu_curated: false,
                base_score: 0.0,
                seen_in_session: exclude_ids.contains(&bk.id),
                ext_prior: 0.0,
            });
        }
    }

    // 3d. Enrich with External Discovery Pool (unsubscribed blogs/WeChat, 62 SubCast picks, embedded Hacker Books)
    let external_cands = collect_external_candidates(
        state,
        allow_article,
        allow_media,
        allow_book,
        seed,
        exclude_ids,
    );
    for ext in external_cands {
        if excluded_items.contains(&ext.id) {
            continue;
        }
        let seen_flag = exclude_ids.contains(&ext.id);
        candidates.push(Candidate {
            item: RecommendedItem {
                id: ext.id,
                kind: ext.kind,
                source_id: ext.source_id,
                source_name: ext.source_name,
                title: ext.title,
                title_zh: ext.title_zh,
                summary: ext.summary,
                cover: ext.cover,
                published_ts: 0,
                duration_sec: None,
                progress: 0.0,
                has_rewrite: false,
                has_translation: false,
                is_bookmarked: false,
                score: 0.0,
                reason_tag: ext.reason_tag,
                reason_detail: ext.reason_detail,
                serendipity: true,
                is_external: true,
                action_kind: Some(ext.action_kind),
                action_url: Some(ext.action_url),
            },
            tokens: tokenize(&ext.corpus_text),
            length_chars: 1400,
            is_qiaomu_curated: false,
            base_score: 0.0,
            seen_in_session: seen_flag,
            ext_prior: ext.quality_prior,
        });
    }

    let pool_size = candidates.len();
    if candidates.is_empty() {
        return Ok(json!({
            "items": [],
            "coldStart": cold_start,
            "signalCount": signal_count,
            "topTopics": top_topics,
            "computedMs": t0.elapsed().as_millis() as u64,
            "poolSize": 0,
            "cycled": false,
        }));
    }

    // 4. Compute IDF across candidate corpus and apply IDF weights
    let doc_count = candidates.len() as f64;
    let mut df: HashMap<String, f64> = HashMap::new();
    for c in &candidates {
        for k in c.tokens.keys() {
            *df.entry(k.clone()).or_insert(0.0) += 1.0;
        }
    }
    for c in &mut candidates {
        for (k, v) in c.tokens.iter_mut() {
            let idf = ((doc_count + 1.0) / (df.get(k).copied().unwrap_or(1.0) + 1.0)).ln() + 1.0;
            *v *= idf;
        }
    }

    // 5. Score every candidate
    for c in &mut candidates {
        let pos = source_pos.get(&c.item.source_id).copied().unwrap_or(0.0);
        let neg = source_neg.get(&c.item.source_id).copied().unwrap_or(0.0);
        let prior = if c.is_qiaomu_curated { 0.62 } else { 0.55 };
        // Bayesian smoothed source affinity
        let w_source = ((prior * 3.0 + pos) / (3.0 + pos + neg * 1.4)).clamp(0.08, 1.0);

        let sim_topic = if cold_start && user_profile.is_empty() {
            0.45
        } else {
            // Boost cosine slightly so meaningful overlap (0.15-0.45) maps cleanly to [0.35, 1.0]
            (cosine_sim(&c.tokens, &user_profile) * 2.4).clamp(0.0, 1.0)
        };

        // Preferred length score (sweet spot: 400..4000 chars)
        let w_length = if c.length_chars >= 260 && c.length_chars <= 5000 {
            1.0
        } else if c.length_chars > 5000 {
            0.82
        } else {
            0.68
        };

        // Media kind preference
        let w_kind = (kind_counts.get(c.item.kind.as_str()).copied().unwrap_or(1.0) / total_kind * 1.8)
            .clamp(0.45, 1.0);

        // Frequency dampening for hyper-active sources
        let week_n = source_week_freq.get(&c.item.source_id).copied().unwrap_or(1) as f64;
        let w_novelty = (1.0 / (1.0 + (week_n - 5.0).max(0.0) * 0.08)).clamp(0.58, 1.0);

        let age_hours = ((now_ms - c.item.published_ts).max(0) as f64) / 3_600_000.0;
        let decay = match c.item.kind.as_str() {
            "article" => (-0.029 * age_hours.min(240.0)).exp().max(0.18),
            "media" => (-0.014 * age_hours.min(360.0)).exp().max(0.25),
            "book" => if c.item.progress > 0.01 { 0.96 } else { 0.84 },
            _ => 0.7,
        };

        let penalty = if penalized_sources_hard.contains(&c.item.source_id) {
            0.15
        } else if penalized_sources_soft.contains(&c.item.source_id) {
            0.45
        } else {
            1.0
        };

        let quality_bonus = if c.item.has_rewrite || c.item.has_translation { 1.08 } else { 1.0 };

        let mem_pos_sim = if memory_pos_vec.is_empty() {
            0.0
        } else {
            cosine_sim(&c.tokens, &memory_pos_vec)
        };
        let mem_neg_sim = if memory_neg_vec.is_empty() {
            0.0
        } else {
            cosine_sim(&c.tokens, &memory_neg_vec)
        };
        let memory_factor = (1.0 + (mem_pos_sim * 0.55).min(0.45))
            * (1.0 - (mem_neg_sim * 0.85).min(0.75));

        let raw = if c.item.is_external {
            let ext_base = 0.52 * c.ext_prior + 0.34 * sim_topic + 0.14 * w_kind;
            ext_base * 0.88
        } else if cold_start {
            (0.45 * w_source + 0.20 * sim_topic + 0.20 * w_novelty + 0.15 * w_kind) * (0.45 + 0.55 * decay)
        } else {
            (0.32 * w_source + 0.33 * sim_topic + 0.15 * w_length + 0.10 * w_kind + 0.10 * w_novelty) * (0.35 + 0.65 * decay)
        };

        // Deterministic per-batch exploration jitter when user clicks "换一批"
        let seed_boost = if seed > 0 {
            ((stable_hash(&c.item.id, seed) % 1000) as f64 / 1000.0) * 0.18
        } else {
            0.0
        };

        c.base_score = raw * penalty * quality_bonus * memory_factor + seed_boost;
        c.item.score = (c.base_score * 100.0).round() / 100.0;

        if c.item.is_external {
            continue;
        }

        // Explainable local reason tag
        let matched_book = if c.item.kind != "book" {
            reading_book_titles
                .iter()
                .find(|(_, toks)| cosine_sim(&c.tokens, toks) >= 0.16)
                .map(|(t, _)| t.clone())
        } else {
            None
        };

        if let Some(bt) = matched_book {
            c.item.reason_tag = format!("与《{bt}》呼应");
            c.item.reason_detail = format!("和你在读的《{bt}》存在主题共鸣");
        } else if mem_pos_sim >= 0.14 {
            c.item.reason_tag = "契合阅读记忆".into();
            c.item.reason_detail = "与你在 MEMORY.md 中定义的关注方向高度契合".into();
        } else if c.item.kind == "book" && c.item.progress > 0.01 {
            c.item.reason_tag = "继续精读".into();
            c.item.reason_detail = "书架中正在阅读的好书".into();
        } else if c.item.kind == "book" {
            c.item.reason_tag = "书架好书".into();
            c.item.reason_detail = "沉淀已久的深度长读".into();
        } else if source_has_hl.contains(&c.item.source_id) {
            c.item.reason_tag = "曾有划线".into();
            c.item.reason_detail = format!("你曾在「{}」留下过金句划线", c.item.source_name);
        } else if sim_topic >= 0.42 && !cold_start {
            c.item.reason_tag = "话题高度契合".into();
            c.item.reason_detail = "与你近期深度阅读和收藏的主题一致".into();
        } else if w_source >= 0.72 && !cold_start {
            c.item.reason_tag = "你常读的来源".into();
            c.item.reason_detail = format!("你经常完整阅读「{}」", c.item.source_name);
        } else if c.item.kind == "media" && c.item.has_translation {
            c.item.reason_tag = "已备双语字幕".into();
            c.item.reason_detail = "可直接精听与对照阅读".into();
        } else if c.item.has_rewrite {
            c.item.reason_tag = "精选深读".into();
            c.item.reason_detail = "已附中文精编改写".into();
        } else {
            c.item.reason_tag = "新鲜高质".into();
            c.item.reason_detail = "近期发布且来源口碑稳定".into();
        }
    }

    // 6. Session Exclusion + MMR Diversity Reranking (max 2/source) + Balanced External Discovery Mix
    let fresh_count = candidates.iter().filter(|c| !c.seen_in_session).count();
    let cycled = !exclude_ids.is_empty() && fresh_count < limit;

    let mut remaining: Vec<usize> = if fresh_count >= limit {
        (0..candidates.len())
            .filter(|&i| !candidates[i].seen_in_session)
            .collect()
    } else {
        // Prioritize remaining unseen items first, then fill with newly shuffled seen items
        for c in &mut candidates {
            if c.seen_in_session {
                c.base_score *= 0.62;
            }
        }
        (0..candidates.len()).collect()
    };

    let local_avail = remaining
        .iter()
        .filter(|&&i| !candidates[i].item.is_external)
        .count();
    let max_external_in_batch = if local_avail >= limit {
        (limit / 3).max(4)
    } else {
        // When local items run thin (e.g. few books or feeds), let external discovery fill the rest seamlessly
        limit
    };

    remaining.sort_by(|&a, &b| {
        candidates[b]
            .base_score
            .partial_cmp(&candidates[a].base_score)
            .unwrap_or(std::cmp::Ordering::Equal)
    });

    let mut selected_indices: Vec<usize> = Vec::with_capacity(limit);
    let mut source_picked: HashMap<String, usize> = HashMap::new();
    let mut external_picked: usize = 0;
    let alpha = 0.72;

    while selected_indices.len() < limit && !remaining.is_empty() {
        let slot = selected_indices.len();
        let is_serendipity_slot = slot >= 3 && slot % 4 == 3;
        let prefer_external_slot =
            external_picked < max_external_in_batch && slot >= 2 && slot % 3 == 2;

        let mut best_pos: Option<usize> = None;
        let mut best_val = f64::NEG_INFINITY;

        for (pos, &idx) in remaining.iter().enumerate() {
            let cand = &candidates[idx];
            if source_picked.get(&cand.item.source_id).copied().unwrap_or(0) >= 2 {
                continue;
            }
            if cand.item.is_external
                && external_picked >= max_external_in_batch
                && remaining.iter().any(|&r| !candidates[r].item.is_external && source_picked.get(&candidates[r].item.source_id).copied().unwrap_or(0) < 2)
            {
                continue;
            }
            let max_sim = selected_indices
                .iter()
                .map(|&s| cosine_sim(&cand.tokens, &candidates[s].tokens))
                .fold(0.0_f64, f64::max);

            let mut mmr_val = if is_serendipity_slot {
                0.45 * cand.base_score + 0.55 * (1.0 - max_sim)
            } else {
                alpha * cand.base_score - (1.0 - alpha) * max_sim
            };
            if prefer_external_slot && cand.item.is_external {
                mmr_val += 0.28;
            }

            if mmr_val > best_val {
                best_val = mmr_val;
                best_pos = Some(pos);
            }
        }

        let Some(pos) = best_pos else {
            break;
        };
        let chosen_idx = remaining.remove(pos);
        if candidates[chosen_idx].item.is_external {
            external_picked += 1;
        } else if is_serendipity_slot {
            candidates[chosen_idx].item.serendipity = true;
            if candidates[chosen_idx].item.kind != "book" {
                candidates[chosen_idx].item.reason_tag = "换个口味看看".into();
                candidates[chosen_idx].item.reason_detail = "探索槽位 · 打破信息茧房的优质内容".into();
            }
        }
        *source_picked
            .entry(candidates[chosen_idx].item.source_id.clone())
            .or_insert(0) += 1;
        selected_indices.push(chosen_idx);
    }

    let items: Vec<RecommendedItem> = selected_indices
        .into_iter()
        .map(|i| candidates[i].item.clone())
        .collect();

    Ok(json!({
        "items": items,
        "coldStart": cold_start,
        "signalCount": signal_count,
        "topTopics": top_topics,
        "computedMs": t0.elapsed().as_millis() as u64,
        "poolSize": pool_size,
        "cycled": cycled,
    }))
}

fn is_negative_memory_heading(line: &str) -> bool {
    let lower = line.to_lowercase();
    lower.contains("不想看")
        || lower.contains("降权")
        || lower.contains("排除")
        || lower.contains("屏蔽")
        || lower.contains("避开")
        || lower.contains("avoid")
        || lower.contains("exclude")
        || lower.contains("mute")
}

/// Parses user-authored Markdown reading memory into positive interest tokens and negative dampen tokens.
pub fn parse_memory_vectors(markdown: &str) -> (HashMap<String, f64>, HashMap<String, f64>) {
    if markdown.trim().is_empty() {
        return (HashMap::new(), HashMap::new());
    }
    let mut pos_buf = String::new();
    let mut neg_buf = String::new();
    let mut in_negative = false;
    let mut in_style_only = false;

    for raw_line in markdown.lines() {
        let line = raw_line.trim();
        if line.is_empty() || line.starts_with("<!--") {
            continue;
        }
        if line.starts_with('#') {
            in_negative = is_negative_memory_heading(line);
            let lower = line.to_lowercase();
            in_style_only = !in_negative
                && (lower.contains("伴读")
                    || lower.contains("回答风格")
                    || lower.contains("翻译")
                    || lower.contains("生词"));
            continue;
        }
        if in_style_only {
            continue;
        }
        if in_negative {
            neg_buf.push(' ');
            neg_buf.push_str(line);
        } else {
            pos_buf.push(' ');
            pos_buf.push_str(line);
        }
    }

    (tokenize(&pos_buf), tokenize(&neg_buf))
}

#[cfg(test)]
mod memory_tests {
    use super::*;

    #[test]
    fn parse_memory_vectors_splits_positive_negative_and_ignores_style_sections() {
        let md = r#"
# 我的阅读记忆
## 关注领域
- AI Agent 工程实践、Rust 原生开发
## 不想看 / 降权方向
- 标题党情绪宣泄、低密度软文
## 伴读与回答风格
- 先给结论再给证据
"#;
        let (pos, neg) = parse_memory_vectors(md);
        assert!(pos.contains_key("agent"));
        assert!(pos.contains_key("rust"));
        assert!(!pos.contains_key("结论"));
        assert!(neg.contains_key("软文") || neg.contains_key("宣泄"));
        assert!(!neg.contains_key("rust"));
    }
}
