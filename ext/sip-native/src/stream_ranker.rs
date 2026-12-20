/**
 * [INPUT]: depends on state::{SipState, StreamRankEntry, StreamRankSession}, rss_db::RssArticle, recommender::{tokenize, cosine_sim, event_strength, parse_memory_vectors}, recommend_pool::stable_hash, chrono, serde, serde_json
 * [OUTPUT]: exports RankedArticleView, rank_article_stream() (gravity decay + Thompson Sampling source exploration + cross-source consensus boost + impression decay + MMR diversity + sliding-window source scatter + session snapshot paging) and record_impressions()
 * [POS]: Local-first Toutiao-style personalized stream ranker powering "最新 | 推荐" sorting across 乔木精选, 全部订阅, 个人 RSS, and 分组文章流
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use crate::recommend_pool::stable_hash;
use crate::recommender::{cosine_sim, event_strength, parse_memory_vectors, tokenize};
use crate::rss_db::RssArticle;
use crate::state::{SipState, StreamRankEntry, StreamRankSession};
use anyhow::Result;
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::sync::Arc;

const MAX_RANK_SESSIONS: usize = 12;
const MAX_RANK_CANDIDATES: i64 = 450;
const MMR_REORDER_CAP: usize = 200;
const PROFILE_CACHE_TTL_MS: i64 = 60_000;

/// Compact zero-latency bilingual concept bridge aligning Chinese reading memory/highlights
/// with English feeds (and vice versa) without requiring an external embedding API.
const BILINGUAL_CONCEPTS: &[(&str, &[&str])] = &[
    ("concept:agent", &["agent", "agentic", "agents", "multiagent", "智能体", "代理", "工作流", "workflow", "mcp", "tooluse"]),
    ("concept:llm", &["llm", "llms", "gpt", "claude", "gemini", "deepseek", "qwen", "llama", "transformer", "大模型", "语言模型", "模型"]),
    ("concept:inference", &["inference", "quantization", "vllm", "mlx", "tensorrt", "latency", "throughput", "推理", "量化", "加速", "蒸馏"]),
    ("concept:rag", &["rag", "retrieval", "embedding", "embeddings", "vector", "rerank", "检索", "向量", "召回", "知识库"]),
    ("concept:coding", &["coding", "codegen", "copilot", "cursor", "claude code", "ide", "programming", "编程", "代码", "开发", "研发"]),
    ("concept:rust", &["rust", "cargo", "tokio", "wasm", "native", "原生", "内存安全"]),
    ("concept:systems", &["architecture", "distributed", "database", "sqlite", "postgres", "compiler", "kernel", "架构", "分布式", "数据库", "系统", "内核"]),
    ("concept:product", &["product", "pm", "growth", "retention", "onboarding", "saas", "indie", "产品", "增长", "留存", "独立开发", "独立产品"]),
    ("concept:design", &["design", "ui", "ux", "typography", "interface", "figma", "layout", "设计", "界面", "交互", "排版", "审美"]),
    ("concept:startup", &["startup", "founder", "vc", "fundraising", "bootstrapped", "business", "创业", "创始人", "融资", "商业", "变现"]),
    ("concept:chip", &["gpu", "cuda", "nvidia", "apple silicon", "npu", "semiconductor", "chip", "芯片", "算力", "显卡", "硬件"]),
    ("concept:eval", &["benchmark", "eval", "evals", "evaluation", "rlhf", "alignment", "评测", "基准", "对齐", "微调", "finetune"]),
    ("concept:open_source", &["opensource", "github", "oss", "apache", "mit", "开源", "社区"]),
    ("concept:media", &["podcast", "video", "audio", "tts", "asr", "whisper", "subtitle", "播客", "视频", "音频", "语音", "字幕", "转写"]),
    ("concept:writing", &["writing", "essay", "newsletter", "blog", "content", "creator", "写作", "专栏", "博客", "创作", "选题"]),
    ("concept:learning", &["learning", "reading", "book", "books", "memory", "notes", "obsidian", "学习", "阅读", "读书", "笔记", "知识"]),
    ("concept:finance", &["investing", "investment", "market", "economy", "macro", "stock", "crypto", "投资", "市场", "经济", "宏观", "金融"]),
    ("concept:security", &["security", "privacy", "encryption", "auth", "local-first", "offline", "安全", "隐私", "本地优先", "离线"]),
    ("concept:web", &["frontend", "react", "typescript", "javascript", "css", "browser", "cloudflare", "前端", "浏览器", "网页"]),
    ("concept:science", &["science", "physics", "biology", "neuroscience", "psychology", "math", "科学", "物理", "生物", "心理", "数学"]),
];

/// Tokenizes text with bilingual tokenizer and enriches with canonical cross-lingual concept tokens.
pub(crate) fn tokenize_with_concepts(text: &str) -> HashMap<String, f64> {
    let mut tokens = tokenize(text);
    if text.is_empty() {
        return tokens;
    }
    let lower = text.to_lowercase();
    for &(concept_id, triggers) in BILINGUAL_CONCEPTS {
        let mut hits = 0usize;
        for &kw in triggers {
            if kw.is_ascii() {
                if tokens.contains_key(kw) || (kw.contains(' ') && lower.contains(kw)) {
                    hits += 1;
                }
            } else if text.contains(kw) {
                hits += 1;
            }
        }
        if hits > 0 {
            let weight = (0.75 + (hits.min(4) as f64 - 1.0) * 0.25).min(1.5);
            *tokens.entry(concept_id.to_string()).or_insert(0.0) += weight;
        }
    }
    tokens
}

/// Computes Okapi BM25 scores for each candidate against the weighted query/profile terms.
fn compute_bm25_scores(
    candidates: &[StreamCandidate],
    query_profile: &HashMap<String, f64>,
    df: &HashMap<String, f64>,
) -> Vec<f64> {
    let n = candidates.len() as f64;
    if n <= 0.0 || query_profile.is_empty() {
        return vec![0.0; candidates.len()];
    }
    let avg_dl = (candidates
        .iter()
        .map(|c| c.raw_tokens.len() as f64)
        .sum::<f64>()
        / n)
        .max(1.0);
    let k1 = 1.2_f64;
    let b = 0.75_f64;
    let max_qw = query_profile
        .values()
        .copied()
        .fold(0.0_f64, f64::max)
        .max(1e-6);

    candidates
        .iter()
        .map(|c| {
            let dl = c.raw_tokens.len() as f64;
            let norm = 1.0 - b + b * (dl / avg_dl);
            let mut sum = 0.0;
            for (term, &qw) in query_profile {
                if let Some(&tf) = c.raw_tokens.get(term) {
                    let doc_freq = df.get(term).copied().unwrap_or(0.0);
                    let idf = ((n - doc_freq + 0.5) / (doc_freq + 0.5) + 1.0).ln().max(0.1);
                    let tf_part = (tf * (k1 + 1.0)) / (tf + k1 * norm);
                    sum += (qw / max_qw) * idf * tf_part;
                }
            }
            sum
        })
        .collect()
}

/// Fuses BM25 and Cosine rankings via Reciprocal Rank Fusion (RRF), normalized to [0.0, 1.0].
fn rrf_fuse_relevance(bm25_scores: &[f64], cos_scores: &[f64]) -> Vec<f64> {
    let n = bm25_scores.len();
    if n == 0 {
        return Vec::new();
    }
    let mut bm25_order: Vec<usize> = (0..n).collect();
    bm25_order.sort_by(|&a, &b| {
        bm25_scores[b]
            .partial_cmp(&bm25_scores[a])
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    let mut cos_order: Vec<usize> = (0..n).collect();
    cos_order.sort_by(|&a, &b| {
        cos_scores[b]
            .partial_cmp(&cos_scores[a])
            .unwrap_or(std::cmp::Ordering::Equal)
    });

    let k_rrf = 24.0_f64;
    let mut fused = vec![0.0_f64; n];
    for (rank, &idx) in bm25_order.iter().enumerate() {
        if bm25_scores[idx] > 1e-6 {
            fused[idx] += 1.15 / (k_rrf + rank as f64 + 1.0);
        }
    }
    for (rank, &idx) in cos_order.iter().enumerate() {
        if cos_scores[idx] > 1e-6 {
            fused[idx] += 1.0 / (k_rrf + rank as f64 + 1.0);
        }
    }
    let max_rrf = (1.15 + 1.0) / (k_rrf + 1.0);
    for (i, v) in fused.iter_mut().enumerate() {
        let rrf_norm = (*v / max_rrf).clamp(0.0, 1.0);
        // Preserve absolute magnitude signal so zero-match pools don't get artificially inflated
        let mag_guard = (cos_scores[i] * 2.2 + (bm25_scores[i] / 6.0).min(0.6)).clamp(0.0, 1.0);
        *v = (0.55 * rrf_norm + 0.45 * mag_guard).clamp(0.0, 1.0);
    }
    fused
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RankedArticleView {
    #[serde(flatten)]
    pub article: RssArticle,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub recommend_reason: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub recommend_score: Option<f64>,
}

pub struct StreamProfile {
    pub user_profile: HashMap<String, f64>,
    pub source_pos: HashMap<String, f64>,
    pub source_neg: HashMap<String, f64>,
    pub source_has_hl: HashSet<String>,
    pub excluded_items: HashSet<String>,
    pub penalized_sources_hard: HashSet<String>,
    pub penalized_sources_soft: HashSet<String>,
    pub memory_pos_vec: HashMap<String, f64>,
    pub memory_neg_vec: HashMap<String, f64>,
    pub reading_book_titles: Vec<(String, HashMap<String, f64>)>,
    pub item_impressions: HashMap<String, i64>,
    pub source_impressions: HashMap<String, i64>,
    pub cold_start: bool,
}

struct StreamCandidate {
    article: RssArticle,
    raw_tokens: HashMap<String, f64>,
    tokens: HashMap<String, f64>,
    base_score: f64,
    reason: String,
    seen_count: i64,
}

fn normalize_ts_ms(ts: i64) -> i64 {
    if ts > 0 && ts < 10_000_000_000 {
        ts * 1000
    } else {
        ts
    }
}

/// Deterministic Box-Muller standard normal sample from (key, seed), zero external RNG deps.
fn deterministic_normal(key: &str, seed: u64) -> f64 {
    let h1 = stable_hash(key, seed.wrapping_add(0x517c_c1b7_2722_0a95));
    let h2 = stable_hash(key, seed.wrapping_add(0x94d0_49bb_1331_11eb));
    let u1 = ((h1 % 1_000_000) as f64 + 1.0) / 1_000_001.0;
    let u2 = ((h2 % 1_000_000) as f64 + 1.0) / 1_000_001.0;
    (-2.0 * u1.ln()).sqrt() * (2.0 * std::f64::consts::PI * u2).cos()
}

/// Beta-Bernoulli Thompson Sampling approximation for source affinity & exploration.
/// Sources with few observations have higher variance and naturally get explored;
/// repeatedly impressed-but-unclicked sources decay smoothly.
pub(crate) fn thompson_source_score(
    source_id: &str,
    pos: f64,
    neg: f64,
    impressions: i64,
    is_curated: bool,
    seed: u64,
) -> f64 {
    let alpha0 = if is_curated { 2.4 } else { 1.9 };
    let beta0 = 1.6;
    let unclicked_penalty = ((impressions as f64 - pos * 2.0).max(0.0) * 0.12).min(6.0);
    let alpha = alpha0 + pos.max(0.0);
    let beta = beta0 + neg.max(0.0) * 1.4 + unclicked_penalty;
    let total = alpha + beta;
    let mean = alpha / total;
    if seed == 0 {
        return mean.clamp(0.08, 1.0);
    }
    let variance = (alpha * beta) / (total * total * (total + 1.0));
    let std_dev = variance.sqrt();
    let z = deterministic_normal(source_id, seed).clamp(-2.2, 2.2);
    (mean + z * std_dev * 0.85).clamp(0.08, 1.0)
}

/// Gravity time decay (HN / feed-style): keeps fresh 0-24h stories crisp while letting
/// genuinely strong 2-5 day articles surface over mediocre fresh posts.
pub(crate) fn gravity_time_decay(age_hours: f64) -> f64 {
    let h = age_hours.clamp(0.0, 336.0);
    // Normalized so age=0 => 1.0, age=12h => ~0.35, age=48h => ~0.16
    let raw = 2.0_f64.powf(1.18) / (h + 2.0).powf(1.18);
    raw.clamp(0.12, 1.0)
}

/// Computes cross-source consensus boost for articles published within 48h.
/// Returns a map: article_index -> (boost_factor in [0.0, 0.24], max_distinct_sources).
fn compute_consensus_boosts(
    candidates: &[StreamCandidate],
    now_ms: i64,
) -> HashMap<usize, (f64, usize)> {
    let recent_cutoff = now_ms - 48_i64 * 3_600_000;
    let mut term_sources: HashMap<&str, HashSet<&str>> = HashMap::new();
    let mut recent_count = 0usize;

    for c in candidates {
        let pub_ms = normalize_ts_ms(c.article.published_ts);
        if pub_ms < recent_cutoff {
            continue;
        }
        recent_count += 1;
        for tok in c.tokens.keys() {
            if tok.chars().count() >= 2 {
                term_sources
                    .entry(tok.as_str())
                    .or_default()
                    .insert(c.article.source_id.as_str());
            }
        }
    }

    if recent_count < 4 {
        return HashMap::new();
    }

    // Resonant terms appear in >= 2 distinct sources, but aren't generic stop-like words.
    let max_generic_sources = (recent_count / 3).clamp(6, 16);
    let mut out = HashMap::new();

    for (idx, c) in candidates.iter().enumerate() {
        let pub_ms = normalize_ts_ms(c.article.published_ts);
        if pub_ms < recent_cutoff {
            continue;
        }
        let mut resonant_terms = 0usize;
        let mut max_sources = 0usize;
        for tok in c.tokens.keys() {
            if let Some(srcs) = term_sources.get(tok.as_str()) {
                let n = srcs.len();
                if n >= 2 && n <= max_generic_sources {
                    resonant_terms += 1;
                    if n > max_sources {
                        max_sources = n;
                    }
                }
            }
        }
        if resonant_terms >= 2 && max_sources >= 2 {
            let boost = (((max_sources - 1) as f64 * 0.06) + (resonant_terms.min(6) as f64 * 0.02))
                .min(0.24);
            out.insert(idx, (boost, max_sources));
        }
    }
    out
}

fn build_stream_profile(state: &SipState, now_ms: i64) -> StreamProfile {
    let (highlights, events, memory_markdown, item_impressions, source_impressions) = {
        let db = state.rss_read();
        let hls = db.list_highlights(None, None).unwrap_or_default();
        let evs = db.list_recent_behavior_events(90, 1000).unwrap_or_default();
        let mem = db.get_sip_settings().ai_memory_markdown;
        let (item_imp, src_imp) = db.list_recent_impressions(7).unwrap_or_default();
        (hls, evs, mem, item_imp, src_imp)
    };
    let books = state.book_db.lock().list_books().unwrap_or_default();

    let mut profile_vec: HashMap<String, f64> = HashMap::new();
    let mut source_pos: HashMap<String, f64> = HashMap::new();
    let mut source_neg: HashMap<String, f64> = HashMap::new();
    let mut source_has_hl: HashSet<String> = HashSet::new();
    let mut excluded_items: HashSet<String> = HashSet::new();
    let mut penalized_sources_hard: HashSet<String> = HashSet::new();
    let mut penalized_sources_soft: HashSet<String> = HashSet::new();
    let mut signal_count: usize = 0;

    for hl in &highlights {
        let age_days = ((now_ms - hl.created_at).max(0) as f64) / 86_400_000.0;
        let decay = (-0.015 * age_days).exp();
        let w = 3.0 * decay;
        let text = format!("{} {} {}", hl.source_title, hl.quote_orig, hl.note);
        for (tok, tf) in tokenize_with_concepts(&text) {
            *profile_vec.entry(tok).or_insert(0.0) += tf * w;
        }
        if !hl.source_id.is_empty() {
            source_has_hl.insert(hl.source_id.clone());
            *source_pos.entry(hl.source_id.clone()).or_insert(0.0) += w;
        }
        signal_count += 1;
    }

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
        } else if ev.event_type == "skip"
            && !ev.source_id.is_empty()
            && (now_ms - ev.created_at) <= hours_72_ms
        {
            penalized_sources_soft.insert(ev.source_id.clone());
        }

        if strength > 0.0 {
            let w = strength * decay;
            if !ev.meta_text.is_empty() {
                for (tok, tf) in tokenize_with_concepts(&ev.meta_text) {
                    *profile_vec.entry(tok).or_insert(0.0) += tf * w;
                }
            }
            if !ev.source_id.is_empty() {
                *source_pos.entry(ev.source_id.clone()).or_insert(0.0) += w;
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

    let mut reading_book_titles: Vec<(String, HashMap<String, f64>)> = Vec::new();
    for bk in &books {
        if bk.status == "reading" || bk.reading_seconds > 120 {
            let txt = format!("{} {} {}", bk.title, bk.author, bk.current_chapter);
            let toks = tokenize_with_concepts(&txt);
            for (tok, tf) in &toks {
                *profile_vec.entry(tok.clone()).or_insert(0.0) += tf * 1.5;
            }
            reading_book_titles.push((bk.title.clone(), toks));
            signal_count += 1;
        }
    }

    let (raw_pos_vec, raw_neg_vec) = parse_memory_vectors(&memory_markdown);
    let mut memory_pos_vec = raw_pos_vec;
    let mut memory_neg_vec = raw_neg_vec;
    // Also enrich memory vectors with cross-lingual concept tokens
    for &(concept_id, triggers) in BILINGUAL_CONCEPTS {
        let pos_hit = triggers.iter().any(|&kw| {
            if kw.is_ascii() {
                memory_pos_vec.contains_key(kw)
            } else {
                memory_markdown.contains(kw) && !memory_neg_vec.contains_key(kw)
            }
        });
        if pos_hit {
            *memory_pos_vec.entry(concept_id.to_string()).or_insert(0.0) += 0.85;
        }
        let neg_hit = triggers.iter().any(|&kw| memory_neg_vec.contains_key(kw));
        if neg_hit {
            *memory_neg_vec.entry(concept_id.to_string()).or_insert(0.0) += 0.85;
        }
    }
    if !memory_pos_vec.is_empty() {
        for (tok, tf) in &memory_pos_vec {
            *profile_vec.entry(tok.clone()).or_insert(0.0) += tf * 3.6;
        }
        signal_count += 10;
    }

    let mut prof_pairs: Vec<(String, f64)> = profile_vec.into_iter().collect();
    prof_pairs.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));
    prof_pairs.truncate(160);
    let user_profile: HashMap<String, f64> = prof_pairs.into_iter().collect();

    StreamProfile {
        user_profile,
        source_pos,
        source_neg,
        source_has_hl,
        excluded_items,
        penalized_sources_hard,
        penalized_sources_soft,
        memory_pos_vec,
        memory_neg_vec,
        reading_book_titles,
        item_impressions,
        source_impressions,
        cold_start: signal_count < 14,
    }
}

/// Core pure ranking function (unit-testable without SipState).
pub(crate) fn rank_candidates_with_profile(
    articles: Vec<RssArticle>,
    profile: &StreamProfile,
    now_ms: i64,
    seed: u64,
) -> Vec<(RssArticle, String, f64)> {
    let mut candidates: Vec<StreamCandidate> = Vec::with_capacity(articles.len());
    let week_ago_ms = now_ms - 7_i64 * 86_400_000;
    let mut source_week_freq: HashMap<String, usize> = HashMap::new();

    for a in &articles {
        if normalize_ts_ms(a.published_ts) >= week_ago_ms {
            *source_week_freq.entry(a.source_id.clone()).or_insert(0) += 1;
        }
    }

    for a in articles {
        if profile.excluded_items.contains(&a.id) {
            continue;
        }
        let text = format!(
            "{} {} {} {}",
            a.rewrite_title.as_deref().unwrap_or(&a.title),
            a.title_zh.as_deref().unwrap_or(""),
            a.source_name,
            a.summary
        );
        let seen_count = profile.item_impressions.get(&a.id).copied().unwrap_or(0);
        let raw_tokens = tokenize_with_concepts(&text);
        candidates.push(StreamCandidate {
            article: a,
            tokens: raw_tokens.clone(),
            raw_tokens,
            base_score: 0.0,
            reason: String::new(),
            seen_count,
        });
    }

    if candidates.is_empty() {
        return Vec::new();
    }

    // 1. Apply IDF across candidate pool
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

    // 2. Cross-source consensus within 48h + dual-path BM25 & Cosine RRF topic relevance
    let consensus_map = compute_consensus_boosts(&candidates, now_ms);
    let bm25_scores = compute_bm25_scores(&candidates, &profile.user_profile, &df);
    let cos_scores: Vec<f64> = candidates
        .iter()
        .map(|c| cosine_sim(&c.tokens, &profile.user_profile))
        .collect();
    let rrf_topic_scores = rrf_fuse_relevance(&bm25_scores, &cos_scores);

    // 3. Score every candidate
    for (idx, c) in candidates.iter_mut().enumerate() {
        let a = &c.article;
        let pos = profile.source_pos.get(&a.source_id).copied().unwrap_or(0.0);
        let neg = profile.source_neg.get(&a.source_id).copied().unwrap_or(0.0);
        let src_imp = profile
            .source_impressions
            .get(&a.source_id)
            .copied()
            .unwrap_or(0);

        let w_source = thompson_source_score(
            &a.source_id,
            pos,
            neg,
            src_imp,
            a.origin == "qiaomu",
            seed,
        );

        let sim_topic = if profile.cold_start && profile.user_profile.is_empty() {
            0.45
        } else {
            rrf_topic_scores.get(idx).copied().unwrap_or(0.0)
        };

        let week_n = source_week_freq.get(&a.source_id).copied().unwrap_or(1) as f64;
        let w_novelty = (1.0 / (1.0 + (week_n - 5.0).max(0.0) * 0.08)).clamp(0.55, 1.0);

        let len_chars = a.summary.chars().count()
            + a.content_html
                .as_deref()
                .map(|s| s.len() / 3)
                .unwrap_or(0);
        let w_length = if (260..=6000).contains(&len_chars) {
            1.0
        } else if len_chars > 6000 {
            0.88
        } else {
            0.76
        };

        let (consensus_boost, consensus_sources) =
            consensus_map.get(&idx).copied().unwrap_or((0.0, 0));
        let quality_bonus = (if a.has_rewrite || a.has_translation {
            1.08
        } else {
            1.0
        }) * (1.0 + consensus_boost);

        let pub_ms = normalize_ts_ms(a.published_ts);
        let age_hours = ((now_ms - pub_ms).max(0) as f64) / 3_600_000.0;
        let gravity = gravity_time_decay(age_hours);

        let penalty = if profile.penalized_sources_hard.contains(&a.source_id) {
            0.18
        } else if profile.penalized_sources_soft.contains(&a.source_id) {
            0.48
        } else {
            1.0
        };

        let mem_pos_sim = if profile.memory_pos_vec.is_empty() {
            0.0
        } else {
            cosine_sim(&c.tokens, &profile.memory_pos_vec)
        };
        let mem_neg_sim = if profile.memory_neg_vec.is_empty() {
            0.0
        } else {
            cosine_sim(&c.tokens, &profile.memory_neg_vec)
        };
        let memory_factor = (1.0 + (mem_pos_sim * 0.55).min(0.45))
            * (1.0 - (mem_neg_sim * 0.85).min(0.75));

        let read_factor = if a.is_read {
            if a.is_bookmarked {
                0.48
            } else {
                0.22
            }
        } else {
            1.0
        };

        // Toutiao-style impression decay: seen-but-unclicked articles sink smoothly on refresh
        let impression_decay = if c.seen_count > 0 && !a.is_read {
            0.68_f64.powi(c.seen_count.min(6) as i32)
        } else {
            1.0
        };

        let relevance = if profile.cold_start {
            0.42 * w_source + 0.22 * sim_topic + 0.20 * w_novelty + 0.16 * w_length
        } else {
            0.34 * w_source + 0.36 * sim_topic + 0.15 * w_novelty + 0.15 * w_length
        };

        c.base_score = relevance
            * (0.28 + 0.72 * gravity)
            * penalty
            * quality_bonus
            * memory_factor
            * read_factor
            * impression_decay;

        // Explainable micro-tag
        let matched_book = profile
            .reading_book_titles
            .iter()
            .find(|(_, toks)| cosine_sim(&c.tokens, toks) >= 0.16)
            .map(|(t, _)| t.clone());

        if let Some(bt) = matched_book {
            c.reason = format!("呼应《{bt}》");
        } else if mem_pos_sim >= 0.14 {
            c.reason = "契合记忆".into();
        } else if consensus_sources >= 3 {
            c.reason = "多源热议".into();
        } else if profile.source_has_hl.contains(&a.source_id) {
            c.reason = "曾有划线".into();
        } else if sim_topic >= 0.40 && !profile.cold_start {
            c.reason = "话题契合".into();
        } else if w_source >= 0.72 && !profile.cold_start {
            c.reason = "你常读".into();
        } else if a.has_rewrite {
            c.reason = "精选深读".into();
        } else if age_hours <= 12.0 {
            c.reason = "新鲜速递".into();
        }
    }

    // 4. Sort by base_score and run MMR + sliding-window source scatter on top N
    let mut order: Vec<usize> = (0..candidates.len()).collect();
    order.sort_by(|&a, &b| {
        candidates[b]
            .base_score
            .partial_cmp(&candidates[a].base_score)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| candidates[b].article.published_ts.cmp(&candidates[a].article.published_ts))
    });

    let reorder_count = order.len().min(MMR_REORDER_CAP);
    let mut remaining: Vec<usize> = order[..reorder_count].to_vec();
    let tail: Vec<usize> = order[reorder_count..].to_vec();

    let mut selected: Vec<usize> = Vec::with_capacity(order.len());
    let mut recent_sources: Vec<String> = Vec::new();
    let alpha = 0.74;

    while !remaining.is_empty() {
        let slot = selected.len();
        let is_serendipity_slot = slot >= 4 && slot % 6 == 5;
        // Check if any candidate avoids repeating the last 3 sources
        let has_non_recent = remaining.iter().any(|&idx| {
            let sid = &candidates[idx].article.source_id;
            !recent_sources.iter().rev().take(3).any(|r| r == sid)
        });

        let mut best_pos: Option<usize> = None;
        let mut best_val = f64::NEG_INFINITY;

        // Only inspect top 48 remaining candidates per slot to keep O(N) fast (<2ms)
        let scan_limit = remaining.len().min(48);
        for (pos, &idx) in remaining.iter().take(scan_limit).enumerate() {
            let cand = &candidates[idx];
            if has_non_recent
                && recent_sources
                    .iter()
                    .rev()
                    .take(3)
                    .any(|r| r == &cand.article.source_id)
            {
                continue;
            }
            let max_sim = selected
                .iter()
                .rev()
                .take(8)
                .map(|&s| cosine_sim(&cand.tokens, &candidates[s].tokens))
                .fold(0.0_f64, f64::max);

            let mmr_val = if is_serendipity_slot {
                let unseen_bonus = if cand.seen_count == 0 && !cand.article.is_read {
                    0.15
                } else {
                    0.0
                };
                0.45 * cand.base_score + 0.45 * (1.0 - max_sim) + unseen_bonus
            } else {
                alpha * cand.base_score - (1.0 - alpha) * max_sim
            };

            if mmr_val > best_val {
                best_val = mmr_val;
                best_pos = Some(pos);
            }
        }

        let pos = best_pos.unwrap_or(0);
        let chosen = remaining.remove(pos);
        if is_serendipity_slot && !candidates[chosen].article.is_read {
            candidates[chosen].reason = "换个口味".into();
        }
        recent_sources.push(candidates[chosen].article.source_id.clone());
        selected.push(chosen);
    }

    selected.extend(tail);

    let mut slots: Vec<Option<StreamCandidate>> = candidates.into_iter().map(Some).collect();
    let mut ranked = Vec::with_capacity(selected.len());
    for idx in selected {
        if let Some(c) = slots[idx].take() {
            let score = (c.base_score * 100.0).round() / 100.0;
            ranked.push((c.article, c.reason, score));
        }
    }
    ranked
}

fn get_or_build_stream_profile(state: &SipState, now_ms: i64) -> Arc<StreamProfile> {
    {
        let guard = state.stream_profile_cache.lock();
        if let Some((built_at, ref prof)) = *guard {
            if now_ms - built_at <= PROFILE_CACHE_TTL_MS {
                return Arc::clone(prof);
            }
        }
    }
    let fresh = Arc::new(build_stream_profile(state, now_ms));
    *state.stream_profile_cache.lock() = Some((now_ms, Arc::clone(&fresh)));
    fresh
}

fn store_rank_session(state: &SipState, session_id: String, entries: Vec<StreamRankEntry>) {
    let mut sessions = state.stream_rank_sessions.lock();
    let mut order = state.stream_rank_order.lock();
    let now_ms = chrono::Utc::now().timestamp_millis();
    sessions.insert(
        session_id.clone(),
        StreamRankSession {
            items: entries,
            created_at: now_ms,
        },
    );
    order.retain(|k| k != &session_id);
    order.push_back(session_id);
    while sessions.len() > MAX_RANK_SESSIONS {
        if let Some(oldest) = order.pop_front() {
            sessions.remove(&oldest);
        } else {
            break;
        }
    }
}

#[allow(clippy::too_many_arguments)]
pub fn rank_article_stream(
    state: &SipState,
    origin: Option<&str>,
    source_id: Option<&str>,
    divider: Option<&str>,
    group_name: Option<&str>,
    only_bookmarked: bool,
    only_unread: bool,
    query: Option<&str>,
    limit: usize,
    offset: usize,
    session_id: Option<&str>,
    refresh_seed: u64,
) -> Result<Value> {
    let limit = limit.clamp(1, 200);

    // 1. If paginating an existing session snapshot (offset > 0), slice directly for zero drift
    if offset > 0 {
        if let Some(sid) = session_id.map(str::trim).filter(|s| !s.is_empty()) {
            let now_ms = chrono::Utc::now().timestamp_millis();
            let cached_slice: Option<(Vec<StreamRankEntry>, bool)> = {
                let sessions = state.stream_rank_sessions.lock();
                sessions
                    .get(sid)
                    .filter(|sess| now_ms - sess.created_at <= 600_000)
                    .map(|sess| {
                        let end = (offset + limit).min(sess.items.len());
                        let slice = if offset < sess.items.len() {
                            sess.items[offset..end].to_vec()
                        } else {
                            Vec::new()
                        };
                        let has_more = end < sess.items.len();
                        (slice, has_more)
                    })
            };
            if let Some((entries, has_more)) = cached_slice {
                let db = state.rss_read();
                let mut views = Vec::with_capacity(entries.len());
                for entry in entries {
                    if let Ok(Some(art)) = db.get_article(&entry.id) {
                        views.push(RankedArticleView {
                            article: art,
                            recommend_reason: entry.reason,
                            recommend_score: Some(entry.score),
                        });
                    }
                }
                return Ok(json!({
                    "articles": views,
                    "hasMore": has_more,
                    "sessionId": sid,
                }));
            }
        }
    }

    // 2. Fresh ranking pass: recall candidate pool from SQLite
    let candidates = state.rss_read().list_articles_paged(
        origin,
        source_id,
        divider,
        group_name,
        only_bookmarked,
        only_unread,
        query,
        MAX_RANK_CANDIDATES,
        0,
    )?;

    let now_ms = chrono::Utc::now().timestamp_millis();
    let effective_seed = if refresh_seed > 0 {
        refresh_seed
    } else {
        (now_ms / 60_000) as u64
    };
    let profile = get_or_build_stream_profile(state, now_ms);
    let ranked = rank_candidates_with_profile(candidates, &profile, now_ms, effective_seed);

    let new_session_id = format!("rk-{}-{}", now_ms, effective_seed);
    let session_entries: Vec<StreamRankEntry> = ranked
        .iter()
        .map(|(art, reason, score)| StreamRankEntry {
            id: art.id.clone(),
            reason: if reason.is_empty() {
                None
            } else {
                Some(reason.clone())
            },
            score: *score,
        })
        .collect();
    let total = ranked.len();
    store_rank_session(state, new_session_id.clone(), session_entries);

    let end = (offset + limit).min(total);
    let has_more = end < total;
    let views: Vec<RankedArticleView> = ranked
        .into_iter()
        .skip(offset)
        .take(limit)
        .map(|(article, reason, score)| RankedArticleView {
            article,
            recommend_reason: if reason.is_empty() {
                None
            } else {
                Some(reason)
            },
            recommend_score: Some(score),
        })
        .collect();

    Ok(json!({
        "articles": views,
        "hasMore": has_more,
        "sessionId": new_session_id,
    }))
}

pub fn record_impressions(state: &SipState, items: &[(String, String)]) -> Result<Value> {
    let count = state.rss_db.lock().record_impressions(items)?;
    if count > 0 {
        state.invalidate_stream_profile_cache();
    }
    Ok(json!({ "ok": true, "count": count }))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn make_article(id: &str, source_id: &str, title: &str, ts_ms: i64, is_read: bool) -> RssArticle {
        RssArticle {
            id: id.into(),
            source_id: source_id.into(),
            source_name: format!("Source {source_id}"),
            origin: "qiaomu".into(),
            title: title.into(),
            summary: format!("深度解析 {title} 的工程实践与系统架构，内容详实。").repeat(8),
            published_ts: ts_ms,
            is_read,
            ..Default::default()
        }
    }

    fn empty_profile() -> StreamProfile {
        StreamProfile {
            user_profile: HashMap::new(),
            source_pos: HashMap::new(),
            source_neg: HashMap::new(),
            source_has_hl: HashSet::new(),
            excluded_items: HashSet::new(),
            penalized_sources_hard: HashSet::new(),
            penalized_sources_soft: HashSet::new(),
            memory_pos_vec: HashMap::new(),
            memory_neg_vec: HashMap::new(),
            reading_book_titles: Vec::new(),
            item_impressions: HashMap::new(),
            source_impressions: HashMap::new(),
            cold_start: false,
        }
    }

    #[test]
    fn impression_decay_sinks_repeatedly_seen_unclicked_articles() {
        let now = 1_750_000_000_000_i64;
        let mut profile = empty_profile();
        profile.item_impressions.insert("seen".into(), 4);

        let articles = vec![
            make_article("seen", "s1", "Rust Async Architecture", now - 3_600_000, false),
            make_article("fresh", "s2", "Rust Async Architecture", now - 3_600_000, false),
        ];
        let ranked = rank_candidates_with_profile(articles, &profile, now, 0);
        assert_eq!(ranked[0].0.id, "fresh");
        assert!(ranked[0].2 > ranked[1].2);
    }

    #[test]
    fn sliding_window_scatters_same_source_articles() {
        let now = 1_750_000_000_000_i64;
        let mut profile = empty_profile();
        profile.source_pos.insert("s1".into(), 25.0);

        let articles = vec![
            make_article("a1", "s1", "Agentic Workflow Design", now - 1_000_000, false),
            make_article("a2", "s1", "Agentic Memory Systems", now - 1_100_000, false),
            make_article("a3", "s1", "Agentic Tool Calling", now - 1_200_000, false),
            make_article("b1", "s2", "SQLite Performance Tuning", now - 1_300_000, false),
            make_article("c1", "s3", "Compiler Optimization Guide", now - 1_400_000, false),
        ];
        let ranked = rank_candidates_with_profile(articles, &profile, now, 0);
        // s1 should not dominate slots 0, 1, 2 consecutively
        assert_eq!(ranked[0].0.source_id, "s1");
        assert_ne!(ranked[1].0.source_id, "s1");
    }

    #[test]
    fn cross_source_consensus_boosts_multi_source_topics() {
        let now = 1_750_000_000_000_i64;
        let profile = empty_profile();
        let articles = vec![
            make_article("c1", "s1", "DeepSeek R2 Inference Architecture", now - 2_000_000, false),
            make_article("c2", "s2", "DeepSeek R2 Inference Benchmark", now - 2_100_000, false),
            make_article("c3", "s3", "DeepSeek R2 Inference Cost Analysis", now - 2_200_000, false),
            make_article("solo", "s4", "Unrelated Vintage Recipe Notes", now - 2_000_000, false),
        ];
        let ranked = rank_candidates_with_profile(articles, &profile, now, 0);
        assert_ne!(ranked[0].0.id, "solo");
        assert_eq!(ranked[0].1, "多源热议");
    }

    #[test]
    fn bilingual_concept_bridge_matches_chinese_memory_to_english_articles() {
        let now = 1_750_000_000_000_i64;
        let mut profile = empty_profile();
        // User wrote Chinese interests only
        for (tok, tf) in tokenize_with_concepts("智能体 工作流 系统架构 独立产品") {
            *profile.user_profile.entry(tok.clone()).or_insert(0.0) += tf * 3.0;
            *profile.memory_pos_vec.entry(tok).or_insert(0.0) += tf;
        }
        let articles = vec![
            make_article(
                "en-match",
                "s1",
                "Building Production Agentic Workflows and Distributed Architecture",
                now - 3_600_000,
                false,
            ),
            make_article(
                "en-other",
                "s2",
                "Classic French Pastry Techniques for Beginners",
                now - 3_600_000,
                false,
            ),
        ];
        let ranked = rank_candidates_with_profile(articles, &profile, now, 0);
        assert_eq!(ranked[0].0.id, "en-match");
        assert!(ranked[0].2 > ranked[1].2);
    }

    #[test]
    fn bm25_rrf_prevents_verbose_offtopic_summary_from_beating_crisp_match() {
        let now = 1_750_000_000_000_i64;
        let mut profile = empty_profile();
        for (tok, tf) in tokenize_with_concepts("rust sqlite compiler") {
            profile.user_profile.insert(tok, tf * 4.0);
        }
        let crisp = make_article("crisp", "s1", "Rust SQLite Compiler Internals", now - 3_600_000, false);
        let mut bloated = make_article("bloated", "s2", "Weekly Random Digest", now - 3_600_000, false);
        bloated.summary = "Lifestyle travel cooking sports music cinema ".repeat(40) + "rust";
        let ranked = rank_candidates_with_profile(vec![bloated, crisp], &profile, now, 0);
        assert_eq!(ranked[0].0.id, "crisp");
    }
}
