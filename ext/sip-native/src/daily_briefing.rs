/**
 * [INPUT]: depends on state::SipState, rss_db::RssArticle, rss_api::parse_feed_xml, http_client::client, book_server::allowed_proxy_referer, subcast_core::{llm, ops, settings}, chrono, regex, serde, serde_json, tokio
 * [OUTPUT]: 合并两路结果后统一补译标题。exports get_daily_briefing() (Consensus-first 3 Deep Reads + 10 Briefings combining built-in overseas Newsletter public pool + local high-signal Newsletters + 20% Chinese editorial sources, strict noise filtering, cross-newsletter consensus clustering, bilingual Chinese+Original titles, smart editorial thumbnail extraction with OG-image fallback & dynamic hotlink proxy, and per-day SQLite KV cache), replace_briefing_deep_item(), and mark_briefing_items_read()
 * [POS]: Backend engine for the "今日细品" (Daily Briefing) magazine experience inside ForYouView
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use crate::rss_db::RssArticle;
use crate::state::SipState;
use anyhow::Result;
use chrono::Local;
use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::sync::{Arc, OnceLock};
use subcast_core::{llm, ops, settings};

/// Single-flight guard preventing duplicate concurrent AI briefing runs for the same day
/// (e.g. startup prewarm colliding with user opening "今日细品").
static INFLIGHT_AI: OnceLock<tokio::sync::Mutex<HashMap<String, Arc<tokio::sync::Notify>>>> =
    OnceLock::new();

struct InflightGuard {
    key: String,
    notify: Arc<tokio::sync::Notify>,
}

impl Drop for InflightGuard {
    fn drop(&mut self) {
        let key = self.key.clone();
        let notify = self.notify.clone();
        if let Ok(mut map) = INFLIGHT_AI.get_or_init(Default::default).try_lock() {
            map.remove(&key);
            notify.notify_waiters();
        } else {
            tokio::spawn(async move {
                let mut map = INFLIGHT_AI.get_or_init(Default::default).lock().await;
                map.remove(&key);
                notify.notify_waiters();
            });
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BriefingDeepItem {
    pub id: String,
    pub title: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title_orig: Option<String>,
    pub source_id: String,
    pub source_name: String,
    pub tag: String,
    pub slot_note: String,
    pub minutes: i64,
    pub hook: String,
    pub why: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub image: Option<String>,
    pub is_read: bool,
    #[serde(default)]
    pub is_external: bool,
    pub published_ts: i64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BriefingQuickItem {
    pub id: String,
    pub article_ids: Vec<String>,
    pub group: String,
    pub headline: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub headline_orig: Option<String>,
    pub summary: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub image: Option<String>,
    pub sources: Vec<String>,
    pub merged_count: usize,
    pub is_read: bool,
    #[serde(default)]
    pub is_external: bool,
    pub published_ts: i64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BriefingHotItem {
    pub id: String,
    pub headline: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub headline_orig: Option<String>,
    pub source_name: String,
    pub published_ts: i64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DailyBriefingPayload {
    pub date: String,
    pub weekday: String,
    pub issue_number: i64,
    pub headline: String,
    pub subhead: String,
    pub scanned_count: usize,
    pub newsletter_count: usize,
    pub generated_by_ai: bool,
    pub model_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ai_error: Option<String>,
    pub profile_summary: String,
    pub deep_reads: Vec<BriefingDeepItem>,
    pub briefs: Vec<BriefingQuickItem>,
    #[serde(default)]
    pub hot_news: Vec<BriefingHotItem>,
    #[serde(default)]
    pub available_dates: Vec<String>,
}

/// Curated high-signal public sources (no subscription required), tagged by domain so the
/// engine dynamically routes the best-matching core + serendipity sources per user profile & day.
struct PublicSource {
    id: &'static str,
    name: &'static str,
    url: &'static str,
    tags: &'static str,
}

const PUBLIC_NEWSLETTERS: &[PublicSource] = &[
    // ── 1. AI Frontier & Models (8) ────────────────────────────────────────
    PublicSource { id: "nl:ainews", name: "AINews (smol.ai)", url: "https://news.smol.ai/rss.xml", tags: "ai llm model agent benchmark research paper" },
    PublicSource { id: "nl:ahead-of-ai", name: "Ahead of AI", url: "https://magazine.sebastianraschka.com/feed", tags: "ai llm architecture training deep learning python" },
    PublicSource { id: "nl:interconnects", name: "Interconnects", url: "https://www.interconnects.ai/feed", tags: "ai llm rlhf post-training open weights openai anthropic" },
    PublicSource { id: "nl:latent-space", name: "Latent Space", url: "https://www.latent.space/feed", tags: "ai engineer agent coding llm devtools" },
    PublicSource { id: "nl:one-useful-thing", name: "One Useful Thing", url: "https://www.oneusefulthing.org/feed", tags: "ai productivity work education strategy human" },
    PublicSource { id: "nl:import-ai", name: "Import AI", url: "https://importai.substack.com/feed", tags: "ai policy safety compute research" },
    PublicSource { id: "nl:the-batch", name: "The Batch", url: "https://www.deeplearning.ai/the-batch/feed/", tags: "ai deep learning industry weekly" },
    PublicSource { id: "nl:lilian-weng", name: "Lil'Log", url: "https://lilianweng.github.io/index.xml", tags: "ai llm agent diffusion math research deep dive" },
    // ── 2. Product, Business, Wealth & Startup Strategy (8) ────────────────
    PublicSource { id: "nl:lenny", name: "Lenny's Newsletter", url: "https://www.lennysnewsletter.com/feed", tags: "product growth startup pm design strategy" },
    PublicSource { id: "nl:stratechery", name: "Stratechery", url: "https://stratechery.com/feed/", tags: "strategy business tech platform apple google meta" },
    PublicSource { id: "nl:every", name: "Every", url: "https://every.to/feeds.xml", tags: "ai product writing startup indie creator" },
    PublicSource { id: "nl:paul-graham", name: "Paul Graham", url: "http://www.aaronsw.com/2002/feeds/pgessays.rss", tags: "startup founder essay thinking indie wealth" },
    PublicSource { id: "nl:not-boring", name: "Not Boring", url: "https://www.notboring.co/feed", tags: "startup venture business tech strategy optimism" },
    PublicSource { id: "nl:ben-evans", name: "Benedict Evans", url: "https://www.ben-evans.com/benedictevans?format=rss", tags: "tech macro mobile ai strategy" },
    PublicSource { id: "nl:collab-fund", name: "Collaborative Fund", url: "https://collabfund.com/blog/feed/", tags: "wealth psychology investing human behavior money history morgan housel" },
    PublicSource { id: "nl:a16z", name: "a16z", url: "https://a16z.com/feed/", tags: "venture startup ai consumer enterprise future" },
    // ── 3. Software Engineering & Craft (7) ────────────────────────────────
    PublicSource { id: "nl:pragmatic", name: "The Pragmatic Engineer", url: "https://newsletter.pragmaticengineer.com/feed", tags: "engineering software architecture career team" },
    PublicSource { id: "nl:bytebytego", name: "ByteByteGo", url: "https://blog.bytebytego.com/feed", tags: "system design architecture distributed engineering" },
    PublicSource { id: "nl:martin-fowler", name: "Martin Fowler", url: "https://martinfowler.com/feed.atom", tags: "architecture refactoring software engineering" },
    PublicSource { id: "nl:overreacted", name: "Overreacted", url: "https://overreacted.io/rss.xml", tags: "frontend react javascript web craft" },
    PublicSource { id: "nl:jvns", name: "Julia Evans", url: "https://jvns.ca/atom.xml", tags: "systems linux networking debugging coding" },
    PublicSource { id: "nl:mitchellh", name: "Mitchell Hashimoto", url: "https://mitchellh.com/feed.xml", tags: "systems rust zig ghostty craft indie developer" },
    PublicSource { id: "nl:antirez", name: "antirez", url: "http://antirez.com/rss", tags: "systems c redis programming craft essay" },
    // ── 4. Design, Aesthetics & Visual Craft (5) ───────────────────────────
    PublicSource { id: "nl:itsnicethat", name: "It's Nice That", url: "https://www.itsnicethat.com/rss", tags: "design art photography illustration visual aesthetics creative" },
    PublicSource { id: "nl:colossal", name: "Colossal", url: "https://www.thisiscolossal.com/feed/", tags: "art photography craft visual wonder design nature" },
    PublicSource { id: "nl:ux-collective", name: "UX Collective", url: "https://uxdesign.cc/feed", tags: "ux ui product design typography interface craft" },
    PublicSource { id: "nl:smashing", name: "Smashing Magazine", url: "https://www.smashingmagazine.com/feed/", tags: "design css frontend typography web ux" },
    PublicSource { id: "nl:abduzeedo", name: "Abduzeedo", url: "https://abduzeedo.com/rss.xml", tags: "design branding visual typography editorial art" },
    // ── 5. Human Nature, Philosophy, History & Psychology (7) ──────────────
    PublicSource { id: "nl:fs-blog", name: "Farnam Street", url: "https://fs.blog/feed/", tags: "thinking mental models decision philosophy reading wisdom" },
    PublicSource { id: "nl:works-in-progress", name: "Works in Progress", url: "https://worksinprogress.co/feed/", tags: "science history progress economics technology society" },
    PublicSource { id: "nl:exp-history", name: "Experimental History", url: "https://www.experimental-history.com/feed", tags: "psychology science culture human nature essay wit" },
    PublicSource { id: "nl:construction-physics", name: "Construction Physics", url: "https://www.construction-physics.com/feed", tags: "engineering hardware manufacturing industry science" },
    PublicSource { id: "nl:aeon", name: "Aeon Essays", url: "https://aeon.co/feed.rss", tags: "philosophy culture psychology science human story essay" },
    PublicSource { id: "nl:marginalian", name: "The Marginalian", url: "https://www.themarginalian.org/feed/", tags: "literature art philosophy science beauty human emotion books" },
    PublicSource { id: "nl:waitbutwhy", name: "Wait But Why", url: "https://waitbutwhy.com/feed", tags: "essay curiosity humanity future humor storytelling" },
    // ── 6. Science, Discovery & Wonder (4) ─────────────────────────────────
    PublicSource { id: "nl:quanta", name: "Quanta Magazine", url: "https://api.quantamagazine.org/feed/", tags: "science physics math biology cs discovery wonder" },
    PublicSource { id: "nl:nautilus", name: "Nautilus", url: "https://nautil.us/feed/", tags: "science culture philosophy storytelling human wonder" },
    PublicSource { id: "nl:acx", name: "Astral Codex Ten", url: "https://www.astralcodexten.com/feed", tags: "rationality science medicine society book review essay" },
    PublicSource { id: "nl:arstechnica", name: "Ars Technica", url: "https://feeds.arstechnica.com/arstechnica/index", tags: "tech science space hardware gaming culture" },
    // ── 7. Culture, Food, Cinema & Human Curated Serendipity (4) ───────────
    PublicSource { id: "nl:kottke", name: "Kottke.org", url: "https://feeds.kottke.org/main", tags: "culture film music design science curiosity human surprise" },
    PublicSource { id: "nl:eater", name: "Eater", url: "https://www.eater.com/rss/index.xml", tags: "food restaurant cooking culture travel lifestyle" },
    PublicSource { id: "nl:pitchfork", name: "Pitchfork", url: "https://pitchfork.com/feed/feed-news/rss", tags: "music rock indie album review culture" },
    PublicSource { id: "nl:rogerebert", name: "Roger Ebert", url: "https://www.rogerebert.com/feed", tags: "film cinema movie review storytelling culture" },
    // ── 8. High-Signal Chinese Editorial Sources (5) ───────────────────────
    PublicSource { id: "nl:ruanyifeng", name: "阮一峰的网络日志", url: "https://www.ruanyifeng.com/blog/atom.xml", tags: "编程 前端 开源 技术 独立开发 科技" },
    PublicSource { id: "nl:sspai", name: "少数派", url: "https://sspai.com/feed", tags: "效率 工具 产品 设计 macos app 生活方式 审美" },
    PublicSource { id: "nl:baoyu", name: "宝玉的分享", url: "https://baoyu.io/feed.xml", tags: "ai 大模型 翻译 工程 产品 prompt" },
    PublicSource { id: "nl:yystv", name: "游研社", url: "https://www.yystv.cn/rss/feed", tags: "游戏 格斗 电影 流行文化 故事 怀旧 动漫" },
    PublicSource { id: "nl:geekpark", name: "极客公园", url: "https://www.geekpark.net/rss", tags: "科技 产品 商业 创业 ai 人物 深度" },
];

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

fn has_cjk(s: &str) -> bool {
    s.chars().any(is_cjk)
}

fn tokenize(text: &str) -> HashMap<String, f64> {
    let mut counts: HashMap<String, f64> = HashMap::new();
    let stop_en: HashSet<&str> = STOP_EN.iter().copied().collect();
    let stop_zh: HashSet<&str> = STOP_ZH.iter().copied().collect();

    let mut ascii_buf = String::new();
    let mut cjk_run: Vec<char> = Vec::new();

    let flush_ascii = |buf: &mut String, map: &mut HashMap<String, f64>| {
        if buf.len() >= 2
            && !buf.chars().all(|c| c.is_ascii_digit())
            && !stop_en.contains(buf.as_str())
        {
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
    counts
}

fn cosine(a: &HashMap<String, f64>, b: &HashMap<String, f64>) -> f64 {
    if a.is_empty() || b.is_empty() {
        return 0.0;
    }
    let mut dot = 0.0;
    let mut na = 0.0;
    let mut nb = 0.0;
    for (k, v) in a {
        na += v * v;
        if let Some(bv) = b.get(k) {
            dot += v * bv;
        }
    }
    for v in b.values() {
        nb += v * v;
    }
    if na <= 0.0 || nb <= 0.0 {
        0.0
    } else {
        dot / (na.sqrt() * nb.sqrt())
    }
}

fn strip_html_compact(raw: &str, max_chars: usize) -> String {
    let mut out = String::with_capacity(max_chars.min(raw.len()));
    let mut in_tag = false;
    let mut last_space = true;
    for ch in raw.chars() {
        if ch == '<' {
            in_tag = true;
            continue;
        }
        if ch == '>' {
            in_tag = false;
            if !last_space {
                out.push(' ');
                last_space = true;
            }
            continue;
        }
        if in_tag {
            continue;
        }
        if ch.is_whitespace() {
            if !last_space {
                out.push(' ');
                last_space = true;
            }
        } else {
            out.push(ch);
            last_space = false;
            if out.chars().count() >= max_chars {
                break;
            }
        }
    }
    out.trim().to_string()
}

fn display_title(a: &RssArticle) -> String {
    for cand in [a.rewrite_title.as_deref(), a.title_zh.as_deref(), Some(a.title.as_str())] {
        if let Some(t) = cand {
            let trimmed = t.trim().replace('\n', " ");
            if !trimmed.is_empty() {
                return trimmed;
            }
        }
    }
    "无标题".to_string()
}

/// Returns the non-Chinese original title if the article's original title is English/foreign.
fn original_foreign_title(a: &RssArticle) -> Option<String> {
    let raw = a.title.trim().replace('\n', " ");
    if !raw.is_empty() && !has_cjk(&raw) {
        Some(raw)
    } else {
        None
    }
}

fn best_snippet(a: &RssArticle, max_chars: usize) -> String {
    if let Some(rw) = a.rewrite_body.as_deref().filter(|s| !s.trim().is_empty()) {
        return strip_html_compact(rw, max_chars);
    }
    if let Some(tr) = a.translation_md.as_deref().filter(|s| !s.trim().is_empty()) {
        return strip_html_compact(tr, max_chars);
    }
    if !a.summary.trim().is_empty() {
        return strip_html_compact(&a.summary, max_chars);
    }
    if let Some(html) = a.content_html.as_deref().filter(|s| !s.trim().is_empty()) {
        return strip_html_compact(html, max_chars);
    }
    String::new()
}

fn effective_body_len(a: &RssArticle) -> usize {
    let rw = a.rewrite_body.as_deref().map(|s| s.chars().count()).unwrap_or(0);
    let tr = a.translation_md.as_deref().map(|s| s.chars().count()).unwrap_or(0);
    let html = a
        .content_html
        .as_deref()
        .map(|s| strip_html_compact(s, 6000).chars().count())
        .unwrap_or(0);
    let sum = a.summary.chars().count();
    rw.max(tr).max(html).max(sum)
}

fn estimate_minutes(a: &RssArticle) -> i64 {
    let len = effective_body_len(a);
    let mins = ((len as f64) / 380.0).ceil() as i64;
    mins.clamp(4, 18)
}

/// Hard-block noisy release notes, raw arXiv dumps, and one-liner tweets.
fn is_blocked_noise(a: &RssArticle) -> bool {
    let title = display_title(a);
    let title_lower = title.to_lowercase();
    let src_lower = a.source_name.to_lowercase();

    if title.chars().count() < 4
        || title_lower.starts_with("release:")
        || title_lower.starts_with("ask hn:")
        || title_lower.contains("0.1a")
        || title_lower.contains("1.0a")
        || title_lower.contains("0.3a")
        || src_lower.contains("short linkblog")
        || src_lower.contains("product hunt")
        || src_lower.contains("hugging face papers")
        || src_lower.contains("github trending")
    {
        return true;
    }

    // Drop short social posts / one-liner tweets
    if a.id.starts_with("social:") || a.source_id.starts_with("social:") {
        if effective_body_len(a) < 100 {
            return true;
        }
    }

    // Simon Willison's Weblog is mostly short linkblog/release notes; drop unless substantial essay
    if src_lower.contains("simon willison") && effective_body_len(a) < 1800 && !a.has_rewrite {
        return true;
    }

    false
}

fn is_hn_firehose(a: &RssArticle) -> bool {
    let s = a.source_name.to_lowercase();
    s.contains("首页精选") || s.contains("热议讨论") || s.contains("产品作品")
}

/// Recognizes curated Newsletter sources (both public pool & Sip's built-in Qiaomu newsletter sources).
fn is_newsletter_source(a: &RssArticle) -> bool {
    if a.source_id.starts_with("nl:") {
        return true;
    }
    let s = a.source_name.to_lowercase();
    const NEWSLETTER_KEYWORDS: &[&str] = &[
        "tldr",
        "ben's bites",
        "superhuman",
        "import ai",
        "nlp newsletter",
        "interconnects",
        "latent space",
        "one useful thing",
        "construction physics",
        "dwarkesh",
        "tyler folkman",
        "james clear",
        "readwise",
        "brain food",
        "dan koe",
        "ai breakfast",
        "chinai",
        "ainews",
        "ahead of ai",
        "every",
        "lenny",
        "pragmatic engineer",
        "stratechery",
        "the batch",
        "experimental history",
        "paul graham",
        "wait but why",
        "geoffrey litt",
    ];
    NEWSLETTER_KEYWORDS.iter().any(|k| s.contains(k))
}

fn is_digest_newsletter(a: &RssArticle) -> bool {
    let s = a.source_name.to_lowercase();
    s.contains("tldr")
        || s.contains("ainews")
        || s.contains("ben's bites")
        || s.contains("superhuman")
        || s.contains("ai breakfast")
        || s.contains("the batch")
        || s.contains("nlp newsletter")
        || s.contains("readwise wise")
}

fn is_deep_read_eligible(a: &RssArticle) -> bool {
    if is_blocked_noise(a) || is_digest_newsletter(a) || is_hn_firehose(a) {
        return false;
    }
    if a.id.starts_with("social:") || a.source_id.starts_with("social:") {
        return false;
    }
    let body_len = effective_body_len(a);
    a.has_rewrite || a.has_translation || is_newsletter_source(a) || body_len >= 260
}

fn weekday_zh(dt: &chrono::DateTime<Local>) -> String {
    use chrono::Datelike;
    match dt.weekday() {
        chrono::Weekday::Mon => "周一",
        chrono::Weekday::Tue => "周二",
        chrono::Weekday::Wed => "周三",
        chrono::Weekday::Thu => "周四",
        chrono::Weekday::Fri => "周五",
        chrono::Weekday::Sat => "周六",
        chrono::Weekday::Sun => "周日",
    }
    .to_string()
}

fn next_issue_number(state: &SipState, today: &str) -> i64 {
    let db = state.rss_db.lock();
    let raw = db
        .get_kv("daily_briefing_issues_v1")
        .unwrap_or_else(|| "{}".to_string());
    let mut map: HashMap<String, i64> = serde_json::from_str(&raw).unwrap_or_default();
    if let Some(&num) = map.get(today) {
        return num;
    }
    let next = map.values().copied().max().unwrap_or(0) + 1;
    map.insert(today.to_string(), next);
    if let Ok(serialized) = serde_json::to_string(&map) {
        let _ = db.set_kv("daily_briefing_issues_v1", &serialized);
    }
    next
}

#[derive(Serialize, Deserialize)]
struct CachedPublicPool {
    fetched_at_ms: i64,
    articles: Vec<RssArticle>,
}

fn resolve_briefing_provider(state: &SipState) -> Option<settings::ResolvedProvider> {
    crate::media::resolve_scenario_provider(
        &state.subcast,
        "briefingProvider",
        "briefingModel",
        None,
        None,
    )
    .ok()
    .filter(settings::provider_ready)
    .or_else(|| {
        settings::resolve_chat_provider(&state.subcast, None, None)
            .ok()
            .filter(settings::provider_ready)
    })
    .or_else(|| {
        settings::resolve_guide_provider(&state.subcast, None, None)
            .ok()
            .filter(settings::provider_ready)
    })
}

/// Selects 9 profile-matched core sources (80% exploit) + 3 daily-rotated cross-domain
/// exploration sources (20% explore) from the 48-source curated pool, penalizing ignored sources.
fn select_profile_public_sources(
    long_vec: &HashMap<String, f64>,
    short_vec: &HashMap<String, f64>,
    neg_vec: &HashMap<String, f64>,
    ignored_sources: &HashMap<String, usize>,
    today: &str,
) -> Vec<&'static PublicSource> {
    let day_seed: usize = today
        .bytes()
        .fold(0usize, |acc, b| acc.wrapping_mul(31).wrapping_add(b as usize));

    let mut scored: Vec<(f64, usize, &'static PublicSource)> = PUBLIC_NEWSLETTERS
        .iter()
        .enumerate()
        .map(|(i, src)| {
            let tag_vec = tokenize(&format!("{} {}", src.name, src.tags));
            let short_sim = cosine(&tag_vec, short_vec);
            let long_sim = cosine(&tag_vec, long_vec);
            let neg_sim = cosine(&tag_vec, neg_vec);
            let ignored = ignored_sources.get(src.name).copied().unwrap_or(0);
            let ignore_pen = if ignored >= 2 {
                ((ignored as f64) * 0.08).min(0.28)
            } else {
                0.0
            };
            let jitter = (((i.wrapping_mul(11).wrapping_add(day_seed)) % 13) as f64) * 0.012;
            let total = short_sim * 0.58 + long_sim * 0.42 - neg_sim * 0.45 - ignore_pen + jitter;
            (total, i, src)
        })
        .collect();

    scored.sort_by(|a, b| b.0.partial_cmp(&a.0).unwrap_or(std::cmp::Ordering::Equal));

    // 80% Exploit: top 9 sources matching user's live short-term + long-term taste
    let mut chosen: Vec<&'static PublicSource> = scored.iter().take(9).map(|(_, _, s)| *s).collect();
    // 20% Explore: 3 daily-rotated cross-domain sources from the rest to spark delight & serendipity
    let rest: Vec<&'static PublicSource> = scored.iter().skip(9).map(|(_, _, s)| *s).collect();
    if !rest.is_empty() {
        for k in 0..3.min(rest.len()) {
            let idx = (day_seed + k * 7) % rest.len();
            let cand = rest[idx];
            if !chosen.iter().any(|c| c.id == cand.id) {
                chosen.push(cand);
            }
        }
    }
    chosen
}

/// Fetches the profile-routed public Newsletter RSS pool concurrently (2h SQLite KV cache; <= 3.5s per feed).
async fn load_public_newsletter_pool(
    state: &SipState,
    allow_network: bool,
    long_vec: Option<&HashMap<String, f64>>,
    short_vec: Option<&HashMap<String, f64>>,
    neg_vec: Option<&HashMap<String, f64>>,
    ignored_sources: Option<&HashMap<String, usize>>,
    today: &str,
) -> Vec<RssArticle> {
    let now_ms = chrono::Utc::now().timestamp_millis();
    let cache_key = format!("briefing_nl_pool_v3:{today}");

    let cached_raw = state.rss_read().get_kv(&cache_key);
    if let Some(raw) = cached_raw {
        if let Ok(pool) = serde_json::from_str::<CachedPublicPool>(&raw) {
            if !allow_network || (now_ms - pool.fetched_at_ms) < 2 * 3_600_000 {
                state.cache_preview_articles(&pool.articles);
                return pool.articles;
            }
        }
    }

    if !allow_network {
        return Vec::new();
    }

    let empty = HashMap::new();
    let empty_ign = HashMap::new();
    let selected = select_profile_public_sources(
        long_vec.unwrap_or(&empty),
        short_vec.unwrap_or(&empty),
        neg_vec.unwrap_or(&empty),
        ignored_sources.unwrap_or(&empty_ign),
        today,
    );

    let http = crate::http_client::client();
    let mut handles = Vec::with_capacity(selected.len());

    for src in selected {
        let feed_id = src.id;
        let feed_name = src.name;
        let feed_url = src.url;
        let client = http.clone();
        handles.push(tokio::spawn(async move {
            tokio::time::timeout(std::time::Duration::from_millis(3500), async move {
                let resp = tokio::time::timeout(
                    std::time::Duration::from_millis(2400),
                    client
                        .get(feed_url)
                        .header("User-Agent", "SipReader/1.0 (+https://sip.qiaomu.ai)")
                        .send(),
                )
                .await
                .ok()?
                .ok()?;

                if !resp.status().is_success() {
                    return None;
                }
                let xml = tokio::time::timeout(std::time::Duration::from_millis(1400), resp.text())
                    .await
                    .ok()?
                    .ok()?;

                let (_title, _site, mut items) =
                    crate::rss_api::parse_feed_xml(feed_id, feed_url, feed_name, &xml).ok()?;
                for it in &mut items {
                    it.source_id = feed_id.to_string();
                    it.source_name = feed_name.to_string();
                    it.origin = "newsletter_pool".to_string();
                }
                // Keep up to 4 newest posts per public newsletter
                items.truncate(4);
                Some(items)
            })
            .await
            .ok()
            .flatten()
        }));
    }

    let mut collected: Vec<RssArticle> = Vec::new();
    for h in handles {
        if let Ok(Some(mut batch)) = h.await {
            collected.append(&mut batch);
        }
    }

    if !collected.is_empty() {
        state.cache_preview_articles(&collected);
        let payload = CachedPublicPool {
            fetched_at_ms: now_ms,
            articles: collected.clone(),
        };
        if let Ok(serialized) = serde_json::to_string(&payload) {
            let _ = state.rss_db.lock().set_kv(&cache_key, &serialized);
        }
    }

    collected
}

/// Collects article IDs, title vectors, and ignored-impression counts per source from past 7 issues
/// so consecutive issues never repeat stories and repeatedly-ignored sources naturally decay.
fn collect_recently_published(
    state: &SipState,
    today: &str,
) -> (HashSet<String>, Vec<HashMap<String, f64>>, HashMap<String, usize>) {
    let mut seen_ids: HashSet<String> = HashSet::new();
    let mut seen_titles: Vec<HashMap<String, f64>> = Vec::new();
    let mut ignored_sources: HashMap<String, usize> = HashMap::new();
    let db = state.rss_read();

    let mut past_dates: Vec<String> = collect_available_briefing_dates(state, today)
        .into_iter()
        .filter(|d| d != today)
        .collect();
    if past_dates.len() > 7 {
        past_dates = past_dates.split_off(past_dates.len() - 7);
    }

    for date in past_dates {
        let mut found: Option<DailyBriefingPayload> = None;
        for prefix in ["daily_briefing_v5:", "daily_briefing_v4:", "daily_briefing_v3:"] {
            if let Some(raw) = db.get_kv(&format!("{prefix}{date}")) {
                if let Ok(p) = serde_json::from_str::<DailyBriefingPayload>(&raw) {
                    found = Some(p);
                    break;
                }
            }
        }
        if let Some(p) = found {
            for d in p.deep_reads {
                if !d.is_read {
                    *ignored_sources.entry(d.source_name.clone()).or_insert(0) += 1;
                }
                seen_ids.insert(d.id);
                let tv = tokenize(&format!("{} {}", d.title, d.title_orig.unwrap_or_default()));
                if !tv.is_empty() {
                    seen_titles.push(tv);
                }
            }
            for b in p.briefs {
                if !b.is_read {
                    if let Some(src) = b.sources.first() {
                        *ignored_sources.entry(src.clone()).or_insert(0) += 1;
                    }
                }
                seen_ids.insert(b.id);
                for aid in b.article_ids {
                    seen_ids.insert(aid);
                }
                let tv = tokenize(&format!("{} {}", b.headline, b.headline_orig.unwrap_or_default()));
                if !tv.is_empty() {
                    seen_titles.push(tv);
                }
            }
            for h in p.hot_news {
                seen_ids.insert(h.id);
                let tv = tokenize(&format!("{} {}", h.headline, h.headline_orig.unwrap_or_default()));
                if !tv.is_empty() {
                    seen_titles.push(tv);
                }
            }
        }
    }
    (seen_ids, seen_titles, ignored_sources)
}

/// 6-tier TikTok/Toutiao-inspired implicit & explicit reading behavior strength.
fn briefing_behavior_strength(event_type: &str, value: f64) -> f64 {
    match event_type {
        "highlight" => 4.5,
        "more_like" => 3.5,
        "bookmark" => 3.2,
        "complete" => 3.0,
        "dwell" => {
            let secs = value.clamp(0.0, 1200.0);
            if secs < 15.0 {
                0.0
            } else {
                ((secs / 25.0).ln_1p() * 1.15).min(3.4)
            }
        }
        "later" => 1.8,
        "tts" => 1.6,
        "open" => 0.7,
        "skip" => -1.3,
        "not_interested" => -4.2,
        _ => 0.0,
    }
}

fn decode_basic_html_url(raw: &str) -> String {
    raw.trim()
        .replace("&amp;", "&")
        .replace("&#38;", "&")
        .replace("&#x26;", "&")
}

/// Filters out tracking pixels, avatars, favicons, badges, and vector icons
/// so only genuine editorial imagery enters the magazine layout.
fn is_valid_editorial_image_url(raw: &str) -> bool {
    let url = raw.trim();
    if url.len() < 12 || url.len() > 2048 {
        return false;
    }
    if !(url.starts_with("https://") || url.starts_with("http://")) {
        return false;
    }
    let lower = url.to_lowercase();
    let path_only = lower.split('?').next().unwrap_or(&lower);
    if path_only.ends_with(".svg")
        || path_only.ends_with(".ico")
        || path_only.ends_with(".cur")
    {
        return false;
    }
    const NOISE_PATTERNS: &[&str] = &[
        "1x1",
        "/pixel",
        "pixel.gif",
        "pixel.png",
        "spacer.gif",
        "blank.gif",
        "transparent.gif",
        "doubleclick.net",
        "feedburner.com",
        "google-analytics.com",
        "analytics.",
        "gravatar.com/avatar",
        "/favicon",
        "favicon.",
        "twemoji",
        "/emoji/",
        "shields.io",
        "img.shields.io",
        "badgen.net",
        "list-manage.com/track",
        "/track/open",
        "/beacon",
        "subscribe-button",
        "substackcdn.com/image/fetch/w_32,",
        "substackcdn.com/image/fetch/w_48,",
        "substackcdn.com/image/fetch/w_64,",
        "substackcdn.com/image/fetch/h_32,",
        "substackcdn.com/image/fetch/h_48,",
    ];
    if NOISE_PATTERNS.iter().any(|p| lower.contains(p)) {
        return false;
    }
    true
}

fn is_tiny_img_tag(tag_lower: &str) -> bool {
    for attr in ["width=\"1\"", "width='1'", "height=\"1\"", "height='1'", "width=\"0\"", "height=\"0\""] {
        if tag_lower.contains(attr) {
            return true;
        }
    }
    static CLASS_NOISE_RE: OnceLock<Regex> = OnceLock::new();
    let re = CLASS_NOISE_RE.get_or_init(|| {
        Regex::new(r#"\bclass\s*=\s*["'][^"']*\b(?:[a-z0-9_-]*(?:avatar|emoji|favicon|tracking|pixel|badge)|icon)\b[^"']*["']"#).unwrap()
    });
    re.is_match(tag_lower)
}

fn extract_best_image_from_html(html: &str) -> Option<String> {
    static IMG_TAG_RE: OnceLock<Regex> = OnceLock::new();
    static SRC_ATTR_RE: OnceLock<Regex> = OnceLock::new();
    let tag_re = IMG_TAG_RE.get_or_init(|| Regex::new(r#"(?is)<img\b[^>]*>"#).unwrap());
    let src_re = SRC_ATTR_RE
        .get_or_init(|| Regex::new(r#"(?i)\b(?:data-src|src)\s*=\s*["'](https?://[^"'\s>]+)["']"#).unwrap());

    for m in tag_re.find_iter(html).take(24) {
        let tag = m.as_str();
        let tag_lower = tag.to_lowercase();
        if is_tiny_img_tag(&tag_lower) {
            continue;
        }
        for cap in src_re.captures_iter(tag) {
            if let Some(raw) = cap.get(1) {
                let candidate = decode_basic_html_url(raw.as_str());
                if is_valid_editorial_image_url(&candidate) {
                    return Some(candidate);
                }
            }
        }
    }
    None
}

fn extract_best_image_from_markdown(md: &str) -> Option<String> {
    static MD_IMG_RE: OnceLock<Regex> = OnceLock::new();
    let re = MD_IMG_RE.get_or_init(|| Regex::new(r#"!\[[^\]]*\]\((https?://[^)\s]+)\)"#).unwrap());
    for cap in re.captures_iter(md).take(12) {
        if let Some(raw) = cap.get(1) {
            let candidate = decode_basic_html_url(raw.as_str());
            if is_valid_editorial_image_url(&candidate) {
                return Some(candidate);
            }
        }
    }
    extract_best_image_from_html(md)
}

fn extract_editorial_image(a: &RssArticle) -> Option<String> {
    if let Some(img) = a.image.as_deref() {
        let clean = decode_basic_html_url(img);
        if is_valid_editorial_image_url(&clean) {
            return Some(clean);
        }
    }
    if let Some(html) = a.content_html.as_deref() {
        if let Some(img) = extract_best_image_from_html(html) {
            return Some(img);
        }
    }
    if let Some(rw) = a.rewrite_body.as_deref() {
        if let Some(img) = extract_best_image_from_markdown(rw) {
            return Some(img);
        }
    }
    if let Some(tr) = a.translation_md.as_deref() {
        if let Some(img) = extract_best_image_from_markdown(tr) {
            return Some(img);
        }
    }
    if !a.summary.is_empty() {
        if let Some(img) = extract_best_image_from_html(&a.summary) {
            return Some(img);
        }
    }
    if let Some(meta_raw) = a.social_meta_json.as_deref() {
        if let Ok(v) = serde_json::from_str::<Value>(meta_raw) {
            if let Some(arr) = v.get("images").and_then(Value::as_array) {
                for item in arr {
                    if let Some(s) = item.as_str() {
                        let clean = decode_basic_html_url(s);
                        if is_valid_editorial_image_url(&clean) {
                            return Some(clean);
                        }
                    }
                }
            }
        }
    }
    None
}

fn resolve_relative_url(base_url: &str, candidate: &str) -> String {
    let trimmed = decode_basic_html_url(candidate);
    if trimmed.starts_with("http://") || trimmed.starts_with("https://") {
        return trimmed;
    }
    if trimmed.starts_with("//") {
        return format!("https:{trimmed}");
    }
    if trimmed.starts_with('/') {
        if let Some(scheme_end) = base_url.find("://") {
            let rest = &base_url[scheme_end + 3..];
            let host_end = rest.find('/').unwrap_or(rest.len());
            let origin = &base_url[..scheme_end + 3 + host_end];
            return format!("{origin}{trimmed}");
        }
    }
    trimmed
}

fn parse_og_image_from_html(head_html: &str, page_url: &str) -> Option<String> {
    static META_TAG_RE: OnceLock<Regex> = OnceLock::new();
    static CONTENT_ATTR_RE: OnceLock<Regex> = OnceLock::new();
    let meta_re = META_TAG_RE.get_or_init(|| Regex::new(r#"(?is)<meta\b[^>]*>"#).unwrap());
    let content_re = CONTENT_ATTR_RE
        .get_or_init(|| Regex::new(r#"(?i)\bcontent\s*=\s*["']([^"']+)["']"#).unwrap());

    for m in meta_re.find_iter(head_html) {
        let tag = m.as_str();
        let lower = tag.to_lowercase();
        let is_og = lower.contains("og:image")
            || lower.contains("twitter:image")
            || lower.contains("twitter:image:src");
        if !is_og || lower.contains("og:image:width") || lower.contains("og:image:height") || lower.contains("og:image:alt") {
            continue;
        }
        if let Some(cap) = content_re.captures(tag).and_then(|c| c.get(1)) {
            let resolved = resolve_relative_url(page_url, cap.as_str());
            if is_valid_editorial_image_url(&resolved) {
                return Some(resolved);
            }
        }
    }
    None
}

/// Lightweight, strictly-bounded (<2.2s, <=64KB) OpenGraph / Twitter Card image lookup
/// for selected editorial items that did not carry an inline image in their RSS feed.
async fn fetch_og_image(client: &reqwest::Client, page_url: &str) -> Option<String> {
    if !(page_url.starts_with("https://") || page_url.starts_with("http://")) {
        return None;
    }
    let mut resp = tokio::time::timeout(
        std::time::Duration::from_millis(1600),
        client
            .get(page_url)
            .header("User-Agent", "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36")
            .header("Accept", "text/html,application/xhtml+xml;q=0.9,*/*;q=0.8")
            .send(),
    )
    .await
    .ok()?
    .ok()?;

    if !resp.status().is_success() {
        return None;
    }
    let mut buf: Vec<u8> = Vec::with_capacity(16_384);
    let deadline = tokio::time::Instant::now() + std::time::Duration::from_millis(1000);
    while buf.len() < 65_536 {
        let remain = deadline.saturating_duration_since(tokio::time::Instant::now());
        if remain.is_zero() {
            break;
        }
        match tokio::time::timeout(remain, resp.chunk()).await {
            Ok(Ok(Some(chunk))) => {
                let take = (65_536 - buf.len()).min(chunk.len());
                buf.extend_from_slice(&chunk[..take]);
                if buf.windows(7).any(|w| w.eq_ignore_ascii_case(b"</head>")) {
                    break;
                }
            }
            _ => break,
        }
    }
    let html = String::from_utf8_lossy(&buf);
    parse_og_image_from_html(&html, page_url)
}

fn proxy_editorial_image(state: &SipState, raw: Option<String>) -> Option<String> {
    let url = raw?;
    if url.starts_with("http://127.0.0.1:") {
        return Some(url);
    }
    if crate::book_server::allowed_proxy_referer(&url).is_some() {
        Some(state.book_server.proxy_image_url(&url))
    } else {
        Some(url)
    }
}

/// Fast-translates any foreign-language titles, hooks, headlines, and summaries in the briefing
/// using Sip's built-in multi-engine free translator (Edge/Google, ~0.4-0.9s batch, 2.6s hard cap),
/// ensuring even offline-fallback slots never leak raw English summaries.
async fn fast_translate_offline_titles(state: &SipState, payload: &mut DailyBriefingPayload) {
    #[derive(Clone, Copy)]
    enum Field {
        DeepTitle(usize),
        DeepHook(usize),
        BriefHeadline(usize),
        BriefSummary(usize),
        HotHeadline(usize),
    }

    let mut slots: Vec<(Field, String)> = Vec::new();
    for (i, d) in payload.deep_reads.iter().enumerate() {
        if !has_cjk(&d.title) && !d.title.trim().is_empty() {
            slots.push((Field::DeepTitle(i), d.title.clone()));
        }
        if !has_cjk(&d.hook) && !d.hook.trim().is_empty() {
            slots.push((Field::DeepHook(i), d.hook.clone()));
        }
    }
    for (i, b) in payload.briefs.iter().enumerate() {
        if !has_cjk(&b.headline) && !b.headline.trim().is_empty() {
            slots.push((Field::BriefHeadline(i), b.headline.clone()));
        }
        if !has_cjk(&b.summary) && !b.summary.trim().is_empty() {
            slots.push((Field::BriefSummary(i), b.summary.clone()));
        }
    }
    for (i, h) in payload.hot_news.iter().enumerate() {
        if !has_cjk(&h.headline) && !h.headline.trim().is_empty() {
            slots.push((Field::HotHeadline(i), h.headline.clone()));
        }
    }
    if slots.is_empty() {
        return;
    }
    let texts: Vec<String> = slots.iter().map(|(_, t)| t.clone()).collect();
    let translated = match tokio::time::timeout(
        std::time::Duration::from_millis(2600),
        ops::translate_texts(&state.subcast, &texts, Some("zh-CN")),
    )
    .await
    {
        Ok(Ok(v)) => v,
        _ => return,
    };
    for ((field, orig), zh) in slots.into_iter().zip(translated.into_iter()) {
        let clean = zh.trim().to_string();
        if clean.is_empty() || clean == orig {
            continue;
        }
        match field {
            Field::DeepTitle(idx) => {
                if let Some(d) = payload.deep_reads.get_mut(idx) {
                    if d.title_orig.is_none() {
                        d.title_orig = Some(orig);
                    }
                    d.title = clean;
                }
            }
            Field::DeepHook(idx) => {
                if let Some(d) = payload.deep_reads.get_mut(idx) {
                    d.hook = clean;
                }
            }
            Field::BriefHeadline(idx) => {
                if let Some(b) = payload.briefs.get_mut(idx) {
                    if b.headline_orig.is_none() {
                        b.headline_orig = Some(orig);
                    }
                    b.headline = clean;
                }
            }
            Field::BriefSummary(idx) => {
                if let Some(b) = payload.briefs.get_mut(idx) {
                    b.summary = clean;
                }
            }
            Field::HotHeadline(idx) => {
                if let Some(h) = payload.hot_news.get_mut(idx) {
                    if h.headline_orig.is_none() {
                        h.headline_orig = Some(orig);
                    }
                    h.headline = clean;
                }
            }
        }
    }
}

/// Fills missing editorial thumbnails from full local article HTML and prefetched OG map first,
/// then concurrently fetches any remaining missing OpenGraph covers when network is allowed.
async fn enrich_payload_images(
    state: &SipState,
    payload: &mut DailyBriefingPayload,
    link_map: &HashMap<String, String>,
    prefetched_og: &HashMap<String, String>,
    allow_network: bool,
) {
    // 1. Apply prefetched OG images & hydrate from local DB full article content
    {
        let db = state.rss_read();
        for d in &mut payload.deep_reads {
            if d.image.is_none() {
                if let Some(img) = prefetched_og.get(&d.id) {
                    d.image = Some(img.clone());
                } else if let Ok(Some(full)) = db.get_article(&d.id) {
                    d.image = extract_editorial_image(&full);
                }
            }
        }
        for b in &mut payload.briefs {
            if b.image.is_none() {
                if let Some(img) = b
                    .article_ids
                    .iter()
                    .find_map(|aid| prefetched_og.get(aid))
                    .or_else(|| prefetched_og.get(&b.id))
                {
                    b.image = Some(img.clone());
                } else {
                    for aid in &b.article_ids {
                        if let Ok(Some(full)) = db.get_article(aid) {
                            if let Some(img) = extract_editorial_image(&full) {
                                b.image = Some(img);
                                break;
                            }
                        }
                    }
                }
            }
        }
    }

    if !allow_network {
        return;
    }

    // 2. Concurrent lightweight OG-image fetch for missing deep reads (all 3) + up to 4 missing briefs
    let http = crate::http_client::client();
    let mut deep_jobs: Vec<(usize, tokio::task::JoinHandle<Option<String>>)> = Vec::new();
    for (idx, d) in payload.deep_reads.iter().enumerate() {
        if d.image.is_none() {
            if let Some(link) = link_map.get(&d.id).cloned() {
                let c = http.clone();
                deep_jobs.push((idx, tokio::spawn(async move { fetch_og_image(&c, &link).await })));
            }
        }
    }

    let mut brief_jobs: Vec<(usize, tokio::task::JoinHandle<Option<String>>)> = Vec::new();
    for (idx, b) in payload.briefs.iter().enumerate() {
        if b.image.is_none() && brief_jobs.len() < 4 {
            let link = b
                .article_ids
                .iter()
                .find_map(|aid| link_map.get(aid))
                .or_else(|| link_map.get(&b.id))
                .cloned();
            if let Some(url) = link {
                let c = http.clone();
                brief_jobs.push((idx, tokio::spawn(async move { fetch_og_image(&c, &url).await })));
            }
        }
    }

    for (idx, handle) in deep_jobs {
        if let Ok(Some(img)) = handle.await {
            payload.deep_reads[idx].image = Some(img);
        }
    }
    for (idx, handle) in brief_jobs {
        if let Ok(Some(img)) = handle.await {
            payload.briefs[idx].image = Some(img);
        }
    }
}

fn collect_available_briefing_dates(state: &SipState, today: &str) -> Vec<String> {
    let db = state.rss_read();
    let mut set: HashSet<String> = HashSet::new();
    set.insert(today.to_string());
    for prefix in ["daily_briefing_v5:", "daily_briefing_v4:", "daily_briefing_v3:"] {
        for key in db.list_kv_keys_with_prefix(prefix) {
            if let Some(date) = key.strip_prefix(prefix) {
                if date.len() == 10 && date.chars().nth(4) == Some('-') && date.chars().nth(7) == Some('-') {
                    set.insert(date.to_string());
                }
            }
        }
    }
    let mut list: Vec<String> = set.into_iter().collect();
    list.sort();
    list
}

fn overlay_live_read_state(state: &SipState, mut payload: DailyBriefingPayload) -> DailyBriefingPayload {
    let today = Local::now().format("%Y-%m-%d").to_string();
    payload.available_dates = collect_available_briefing_dates(state, &today);
    let read_ids: HashSet<String> = {
        let db = state.rss_read();
        db.list_articles(None, None, None, None, false, false, None, 1000)
            .unwrap_or_default()
            .into_iter()
            .filter(|a| a.is_read)
            .map(|a| a.id)
            .collect()
    };

    for d in &mut payload.deep_reads {
        d.is_read = read_ids.contains(&d.id);
        d.image = proxy_editorial_image(state, d.image.take());
    }
    for b in &mut payload.briefs {
        if b.article_ids.is_empty() {
            b.is_read = read_ids.contains(&b.id);
        } else {
            b.is_read = b.article_ids.iter().all(|id| read_ids.contains(id));
        }
        b.image = proxy_editorial_image(state, b.image.take());
    }
    payload
}

struct ScoredCandidate<'a> {
    article: &'a RssArticle,
    tokens: HashMap<String, f64>,
    score: f64,
    affinity: f64,
    is_newsletter: bool,
    is_external: bool,
    deep_eligible: bool,
    consensus_peers: Vec<String>,
}

fn classify_group(a: &RssArticle) -> &'static str {
    let text = format!("{} {} {}", display_title(a), a.source_name, best_snippet(a, 180)).to_lowercase();
    if text.contains("github")
        || text.contains("rust")
        || text.contains("webgpu")
        || text.contains("开源")
        || text.contains("论文")
        || text.contains("paper")
        || text.contains("copilot")
        || text.contains("sdk")
        || text.contains("agent")
        || text.contains("eval")
        || text.contains("bench")
    {
        "工程与评测"
    } else if text.contains("gpt")
        || text.contains("deepseek")
        || text.contains("gemini")
        || text.contains("claude")
        || text.contains("kimi")
        || text.contains("openai")
        || text.contains("anthropic")
        || text.contains("算力")
        || text.contains("token")
        || text.contains("模型")
        || text.contains("skydive")
    {
        "模型与算力"
    } else {
        "产品与思考"
    }
}

fn infer_tag(a: &RssArticle) -> String {
    let text = format!("{} {}", display_title(a), best_snippet(a, 160)).to_lowercase();
    if text.contains("bench") || text.contains("评测") || text.contains("eval") {
        "评测真相".to_string()
    } else if text.contains("算力") || text.contains("本地") || text.contains("gpu") || text.contains("硬件") {
        "算力实测".to_string()
    } else if text.contains("agent") || text.contains("coding") || text.contains("工程") {
        "Agent 工程".to_string()
    } else if text.contains("产品") || text.contains("创业") || text.contains("growth") || text.contains("strategy") {
        "产品战略".to_string()
    } else if text.contains("写作") || text.contains("复盘") || text.contains("思考") {
        "思维方式".to_string()
    } else {
        "深度精读".to_string()
    }
}

fn strip_json_fence(raw: &str) -> &str {
    let s = raw.trim();
    if let Some(rest) = s.strip_prefix("```json") {
        return rest.trim().trim_end_matches("```").trim();
    }
    if let Some(rest) = s.strip_prefix("```") {
        return rest.trim().trim_end_matches("```").trim();
    }
    if let (Some(start), Some(end)) = (s.find('{'), s.rfind('}')) {
        if end > start {
            return &s[start..=end];
        }
    }
    s
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct LlmDeepPick {
    id: String,
    #[serde(default)]
    title: String,
    #[serde(default)]
    tag: String,
    #[serde(default)]
    slot_note: String,
    #[serde(default)]
    hook: String,
    #[serde(default)]
    why: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct LlmBriefPick {
    #[serde(default)]
    article_ids: Vec<String>,
    #[serde(default)]
    group: String,
    #[serde(default)]
    headline: String,
    #[serde(default)]
    summary: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct LlmDeepResponse {
    #[serde(default)]
    headline: String,
    #[serde(default)]
    subhead: String,
    #[serde(default)]
    deep_reads: Vec<LlmDeepPick>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct LlmBriefsResponse {
    #[serde(default)]
    briefs: Vec<LlmBriefPick>,
}

fn build_offline_briefing(
    date: String,
    weekday: String,
    issue_number: i64,
    scanned_count: usize,
    newsletter_count: usize,
    profile_summary: String,
    scored: &[ScoredCandidate<'_>],
    top_read_sources: &[String],
) -> DailyBriefingPayload {
    let mut deep_reads: Vec<BriefingDeepItem> = Vec::new();
    let mut used_ids: HashSet<String> = HashSet::new();
    let mut used_sources: HashSet<String> = HashSet::new();

    let deep_pool: Vec<&ScoredCandidate<'_>> =
        scored.iter().filter(|c| c.deep_eligible).collect();

    for c in &deep_pool {
        if deep_reads.len() >= 2 {
            break;
        }
        if used_sources.contains(&c.article.source_name) {
            continue;
        }
        let slot_note = if deep_reads.is_empty() { "今日头条" } else { "核心深度" };
        let snippet = best_snippet(c.article, 150);
        let hook = if snippet.is_empty() {
            format!("来自 {} 的深度长文，建议留出 {} 分钟细品。", c.article.source_name, estimate_minutes(c.article))
        } else {
            snippet
        };
        let why = if !c.consensus_peers.is_empty() {
            format!("与 {} 等多份通讯交叉印证的热点深度解读。", c.consensus_peers.join("、"))
        } else if !top_read_sources.is_empty() {
            format!("与你近期高频阅读的 {} 等主题高度契合。", top_read_sources.iter().take(2).cloned().collect::<Vec<_>>().join("、"))
        } else {
            "精选高信噪比 Newsletter 深度长文。".to_string()
        };
        let primary_title = display_title(c.article);
        let title_orig = original_foreign_title(c.article).filter(|o| o != &primary_title);
        deep_reads.push(BriefingDeepItem {
            id: c.article.id.clone(),
            title: primary_title,
            title_orig,
            source_id: c.article.source_id.clone(),
            source_name: c.article.source_name.clone(),
            tag: infer_tag(c.article),
            slot_note: slot_note.to_string(),
            minutes: estimate_minutes(c.article),
            hook,
            why,
            image: extract_editorial_image(c.article),
            is_read: c.article.is_read,
            is_external: c.is_external,
            published_ts: c.article.published_ts,
        });
        used_ids.insert(c.article.id.clone());
        used_sources.insert(c.article.source_name.clone());
    }

    if deep_reads.len() < 3 {
        let serendipity = deep_pool
            .iter()
            .filter(|c| !used_ids.contains(&c.article.id) && !used_sources.contains(&c.article.source_name))
            .max_by(|a, b| {
                let sa = effective_body_len(a.article) as f64 * (1.15 - a.affinity.min(0.8));
                let sb = effective_body_len(b.article) as f64 * (1.15 - b.affinity.min(0.8));
                sa.partial_cmp(&sb).unwrap_or(std::cmp::Ordering::Equal)
            })
            .or_else(|| deep_pool.iter().find(|c| !used_ids.contains(&c.article.id)));

        if let Some(c) = serendipity {
            let snippet = best_snippet(c.article, 150);
            let primary_title = display_title(c.article);
            let title_orig = original_foreign_title(c.article).filter(|o| o != &primary_title);
            deep_reads.push(BriefingDeepItem {
                id: c.article.id.clone(),
                title: primary_title,
                title_orig,
                source_id: c.article.source_id.clone(),
                source_name: c.article.source_name.clone(),
                tag: infer_tag(c.article),
                slot_note: "跨界惊喜".to_string(),
                minutes: estimate_minutes(c.article),
                hook: if snippet.is_empty() {
                    format!("来自 {} 的跨界长文，适合换个视角阅读。", c.article.source_name)
                } else {
                    snippet
                },
                why: "为你预留的跨界惊喜位，在熟悉主题之外补充一个新视角。".to_string(),
                image: extract_editorial_image(c.article),
                is_read: c.article.is_read,
                is_external: c.is_external,
                published_ts: c.article.published_ts,
            });
            used_ids.insert(c.article.id.clone());
        }
    }

    let mut briefs: Vec<BriefingQuickItem> = Vec::new();
    let mut brief_vecs: Vec<HashMap<String, f64>> = Vec::new();

    for c in scored {
        if used_ids.contains(&c.article.id) {
            continue;
        }
        let mut merged_idx: Option<usize> = None;
        for (idx, bvec) in brief_vecs.iter().enumerate() {
            if cosine(&c.tokens, bvec) >= 0.36 {
                merged_idx = Some(idx);
                break;
            }
        }
        if let Some(idx) = merged_idx {
            let b = &mut briefs[idx];
            if !b.article_ids.contains(&c.article.id) {
                b.article_ids.push(c.article.id.clone());
                b.merged_count = b.article_ids.len();
                if b.image.is_none() {
                    b.image = extract_editorial_image(c.article);
                }
                if !b.sources.contains(&c.article.source_name) {
                    b.sources.push(c.article.source_name.clone());
                }
            }
            used_ids.insert(c.article.id.clone());
            continue;
        }

        if briefs.len() >= 10 {
            continue;
        }
        let primary_title = display_title(c.article);
        let headline_orig = original_foreign_title(c.article).filter(|o| o != &primary_title);
        let snippet = best_snippet(c.article, 180);
        let summary = if snippet.is_empty() {
            format!("来自 {} 的最新动态，点击展开可查看原文。", c.article.source_name)
        } else {
            snippet
        };
        briefs.push(BriefingQuickItem {
            id: c.article.id.clone(),
            article_ids: vec![c.article.id.clone()],
            group: classify_group(c.article).to_string(),
            headline: primary_title,
            headline_orig,
            summary,
            image: extract_editorial_image(c.article),
            sources: vec![c.article.source_name.clone()],
            merged_count: 1,
            is_read: c.article.is_read,
            is_external: c.is_external,
            published_ts: c.article.published_ts,
        });
        brief_vecs.push(c.tokens.clone());
        used_ids.insert(c.article.id.clone());
    }

    let tags: Vec<String> = deep_reads.iter().map(|d| d.tag.clone()).collect();
    let headline = if !tags.is_empty() {
        format!("多源通讯交叉聚焦：{}", tags.join("、"))
    } else {
        "今日海外通讯与深度脉络".to_string()
    };

    DailyBriefingPayload {
        date,
        weekday,
        issue_number,
        headline,
        subhead: format!(
            "交叉汇总 {} 份精选通讯与高信源，筛出 {} 篇深度长文与 {} 条核心动态。",
            newsletter_count.max(1),
            deep_reads.len(),
            briefs.len()
        ),
        scanned_count,
        newsletter_count,
        generated_by_ai: false,
        model_name: None,
        ai_error: None,
        profile_summary,
        deep_reads,
        briefs,
        hot_news: Vec::new(),
        available_dates: Vec::new(),
    }
}

pub async fn get_daily_briefing(
    state: &SipState,
    force: bool,
    use_ai: bool,
    target_date: Option<&str>,
) -> Result<Value> {
    let now_local = Local::now();
    let today = now_local.format("%Y-%m-%d").to_string();
    let weekday = weekday_zh(&now_local);

    // Past-issue archive fast path: read directly from SQLite KV (supports v5/v4/v3 caches)
    if let Some(req_date) = target_date.filter(|d| !d.is_empty() && *d != today) {
        let db = state.rss_read();
        for prefix in ["daily_briefing_v5:", "daily_briefing_v4:", "daily_briefing_v3:"] {
            let key = format!("{prefix}{req_date}");
            if let Some(raw) = db.get_kv(&key) {
                if let Ok(cached) = serde_json::from_str::<DailyBriefingPayload>(&raw) {
                    let live = overlay_live_read_state(state, cached);
                    return Ok(serde_json::to_value(live)?);
                }
            }
        }
        return Err(anyhow::anyhow!("未找到 {req_date} 的往期简报"));
    }

    let cache_key = format!("daily_briefing_v5:{today}");

    // Helper closure to return cached briefing if ready
    let try_cached = |require_ai: bool| -> Option<DailyBriefingPayload> {
        let cached_raw = state.rss_read().get_kv(&cache_key)?;
        let cached = serde_json::from_str::<DailyBriefingPayload>(&cached_raw).ok()?;
        if !require_ai || cached.generated_by_ai {
            Some(cached)
        } else {
            None
        }
    };

    if !force {
        if let Some(cached) = try_cached(use_ai) {
            let has_external = cached.deep_reads.iter().any(|d| d.is_external)
                || cached.briefs.iter().any(|b| b.is_external);
            if has_external {
                let _ = load_public_newsletter_pool(state, false, None, None, None, None, &today).await;
            }
            let live = overlay_live_read_state(state, cached);
            return Ok(serde_json::to_value(live)?);
        }
    }

    // Single-flight deduplication for AI runs: if another task is already generating today's AI briefing,
    // wait for it to finish and reuse its cached output instead of running duplicate LLM calls.
    let _inflight_guard = if use_ai && !force {
        let existing_notify = {
            let mut map = INFLIGHT_AI.get_or_init(Default::default).lock().await;
            if let Some(n) = map.get(&cache_key) {
                Some(n.clone())
            } else {
                let n = Arc::new(tokio::sync::Notify::new());
                map.insert(cache_key.clone(), n.clone());
                None
            }
        };
        if let Some(notify) = existing_notify {
            let _ = tokio::time::timeout(std::time::Duration::from_secs(36), notify.notified()).await;
            if let Some(cached) = try_cached(true) {
                let live = overlay_live_read_state(state, cached);
                return Ok(serde_json::to_value(live)?);
            }
            // Re-acquire slot if the prior run failed to produce AI output
            let mut map = INFLIGHT_AI.get_or_init(Default::default).lock().await;
            let n = Arc::new(tokio::sync::Notify::new());
            map.insert(cache_key.clone(), n.clone());
            Some(InflightGuard {
                key: cache_key.clone(),
                notify: n,
            })
        } else {
            let map = INFLIGHT_AI.get_or_init(Default::default).lock().await;
            map.get(&cache_key).cloned().map(|n| InflightGuard {
                key: cache_key.clone(),
                notify: n,
            })
        }
    } else {
        None
    };

    let issue_number = next_issue_number(state, &today);
    let now_ms = chrono::Utc::now().timestamp_millis();

    // 1. Gather local data via read-only pool + public overseas Newsletter consensus pool
    let (mut local_articles, highlights, events, feed_count, memory_md) = {
        let db = state.rss_read();
        let arts = db.list_articles(None, None, None, None, false, false, None, 450)?;
        let hls = db.list_highlights_limit(150).unwrap_or_default();
        let evs = db.list_recent_behavior_events(60, 500).unwrap_or_default();
        let feeds = db.list_personal_feeds().map(|v| v.len()).unwrap_or(0);
        let mem = db.get_sip_settings().ai_memory_markdown;
        (arts, hls, evs, feeds, mem)
    };

    // Hydrate body length for top local unread non-noise candidates
    {
        let db = state.rss_read();
        let mut hydrated = 0usize;
        for a in &mut local_articles {
            if hydrated >= 24 {
                break;
            }
            if !a.is_read && !is_blocked_noise(a) {
                if let Ok(Some(full)) = db.get_article(&a.id) {
                    a.content_html = full.content_html;
                    a.rewrite_body = full.rewrite_body;
                    a.translation_md = full.translation_md;
                    hydrated += 1;
                }
            }
        }
    }

    let read_articles: Vec<&RssArticle> = local_articles.iter().filter(|a| a.is_read).collect();
    let read_count = read_articles.len();
    let hl_count = highlights.len();

    // 2. Build TikTok/Toutiao-grade Dual-Decay Interest Profile:
    //    - long_vec  (45-day half-life): MEMORY.md + highlights + ebook shelf + historical reads
    //    - short_vec (4-day half-life):  6-tier implicit/explicit reading behaviors (highlight/dwell/bookmark/complete/more_like)
    //    - neg_vec:                      explicit not_interested + quick-bounce skips
    let mut long_vec: HashMap<String, f64> = HashMap::new();
    let mut short_vec: HashMap<String, f64> = HashMap::new();
    let mut neg_vec: HashMap<String, f64> = HashMap::new();
    let mut source_pos: HashMap<String, f64> = HashMap::new();
    let mut penalized_sources: HashSet<String> = HashSet::new();
    let mut dismissed_items: HashSet<String> = HashSet::new();

    // Ebook shelf long-term taste (titles & authors reflect genuine deep reading interests)
    if let Ok(shelf_books) = state.book_db.lock().list_books() {
        for bk in shelf_books.iter().take(40) {
            let text = format!("{} {} {}", bk.title, bk.author, bk.tags);
            let boost = if bk.progress_fraction > 0.05 { 1.8 } else { 0.9 };
            for (tok, tf) in tokenize(&text) {
                *long_vec.entry(tok).or_insert(0.0) += tf * boost;
            }
        }
    }

    for hl in &highlights {
        let age_days = ((now_ms - hl.created_at).max(0) as f64) / 86_400_000.0;
        let long_decay = (-age_days / 45.0).exp().max(0.25);
        let short_decay = (-age_days / 4.0).exp();
        let text = format!("{} {} {}", hl.source_title, hl.quote_orig, hl.note);
        for (tok, tf) in tokenize(&text) {
            *long_vec.entry(tok.clone()).or_insert(0.0) += tf * 2.6 * long_decay;
            if age_days <= 14.0 {
                *short_vec.entry(tok).or_insert(0.0) += tf * 3.0 * short_decay;
            }
        }
    }
    for a in read_articles.iter().take(80) {
        let text = format!("{} {}", display_title(a), a.summary);
        for (tok, tf) in tokenize(&text) {
            *long_vec.entry(tok).or_insert(0.0) += tf * 1.2;
        }
        *source_pos.entry(a.source_name.clone()).or_insert(0.0) += 1.0;
    }
    if !memory_md.trim().is_empty() {
        for (tok, tf) in tokenize(&memory_md) {
            *long_vec.entry(tok.clone()).or_insert(0.0) += tf * 2.8;
            *short_vec.entry(tok).or_insert(0.0) += tf * 1.2;
        }
    }
    for ev in &events {
        let age_days = ((now_ms - ev.created_at).max(0) as f64) / 86_400_000.0;
        let strength = briefing_behavior_strength(&ev.event_type, ev.value);
        if ev.event_type == "not_interested" {
            dismissed_items.insert(ev.item_id.clone());
            if age_days <= 5.0 && !ev.source_id.is_empty() {
                penalized_sources.insert(ev.source_id.clone());
            }
        }
        if strength < 0.0 {
            let decay = (-age_days / 10.0).exp().max(0.2);
            for (tok, tf) in tokenize(&ev.meta_text) {
                *neg_vec.entry(tok).or_insert(0.0) += tf * strength.abs() * decay;
            }
        } else if strength > 0.0 {
            let short_decay = (-age_days / 4.0).exp();
            let long_decay = (-age_days / 45.0).exp().max(0.2);
            for (tok, tf) in tokenize(&ev.meta_text) {
                *short_vec.entry(tok.clone()).or_insert(0.0) += tf * strength * short_decay;
                *long_vec.entry(tok).or_insert(0.0) += tf * (strength * 0.5) * long_decay;
            }
            if !ev.source_id.is_empty() && strength >= 2.0 {
                *source_pos.entry(ev.source_id.clone()).or_insert(0.0) += strength * short_decay;
            }
        }
    }

    // Collect past 7 issues for hard cross-issue dedup + ignored-impression decay
    let (past_ids, past_title_vecs, ignored_sources) = collect_recently_published(state, &today);

    // Load 48-source profile-routed public pool (9 exploit + 3 daily-rotated explore)
    let public_nl_articles = load_public_newsletter_pool(
        state,
        use_ai,
        Some(&long_vec),
        Some(&short_vec),
        Some(&neg_vec),
        Some(&ignored_sources),
        &today,
    )
    .await;

    let mut top_sources_vec: Vec<(String, f64)> = source_pos.iter().map(|(k, v)| (k.clone(), *v)).collect();
    top_sources_vec.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));
    let top_read_sources: Vec<String> = top_sources_vec.into_iter().take(6).map(|(k, _)| k).collect();

    // 3. Merge high-signal local unread + profile-routed public sources, strictly deduplicating
    // against articles already published in the last 7 past issues so every issue feels genuinely new.
    let is_already_published = |a: &RssArticle| -> bool {
        if past_ids.contains(&a.id) {
            return true;
        }
        if !past_title_vecs.is_empty() {
            let tv = tokenize(&format!("{} {}", display_title(a), a.title));
            if past_title_vecs.iter().any(|pv| cosine(&tv, pv) >= 0.62) {
                return true;
            }
        }
        false
    };

    let mut combined: Vec<(RssArticle, bool)> = Vec::new();
    let mut deferred_repeats: Vec<(RssArticle, bool)> = Vec::new();
    let mut seen_links: HashSet<String> = HashSet::new();

    for a in public_nl_articles {
        if !dismissed_items.contains(&a.id) && !is_blocked_noise(&a) {
            if !a.link.is_empty() {
                seen_links.insert(a.link.clone());
            }
            if is_already_published(&a) {
                deferred_repeats.push((a, true));
            } else {
                combined.push((a, true));
            }
        }
    }

    let max_ts = local_articles.iter().map(|a| a.published_ts).max().unwrap_or(0);
    let ts_unit_day = if max_ts > 10_000_000_000 { 86_400_000 } else { 86_400 };
    let cutoff_7d = max_ts.saturating_sub(7 * ts_unit_day);

    for a in &local_articles {
        if a.is_read || dismissed_items.contains(&a.id) || is_blocked_noise(a) {
            continue;
        }
        if a.published_ts < cutoff_7d && combined.len() >= 25 {
            continue;
        }
        if !a.link.is_empty() && seen_links.contains(&a.link) {
            continue;
        }
        if !a.link.is_empty() {
            seen_links.insert(a.link.clone());
        }
        if is_already_published(a) {
            deferred_repeats.push((a.clone(), false));
        } else {
            combined.push((a.clone(), false));
        }
    }

    // Graceful floor: only backfill from deferred past items if fresh pool has < 10 articles
    if combined.len() < 10 {
        for item in deferred_repeats {
            if combined.len() >= 14 {
                break;
            }
            combined.push(item);
        }
    }

    let scanned_count = combined.len();
    let newsletter_sources: HashSet<String> = combined
        .iter()
        .filter(|(a, is_ext)| *is_ext || is_newsletter_source(a))
        .map(|(a, _)| a.source_name.clone())
        .collect();
    let newsletter_count = newsletter_sources.len();

    let profile_summary = format!(
        "多源通讯交叉验证 · {} 份精选通讯 + {} 个个人订阅 · {} 篇已读 · {} 条划线",
        newsletter_count, feed_count, read_count, hl_count
    );

    // 4. Tokenize & compute cross-source consensus peers + final score
    let raw_tokens: Vec<HashMap<String, f64>> = combined
        .iter()
        .map(|(a, _)| tokenize(&format!("{} {}", display_title(a), best_snippet(a, 200))))
        .collect();

    let mut scored: Vec<ScoredCandidate<'_>> = combined
        .iter()
        .enumerate()
        .map(|(idx, (a, is_ext))| {
            let tokens = raw_tokens[idx].clone();
            let mut consensus_peers: Vec<String> = Vec::new();
            for (j, (other, _)) in combined.iter().enumerate() {
                if j == idx || other.source_name == a.source_name {
                    continue;
                }
                if cosine(&tokens, &raw_tokens[j]) >= 0.34 {
                    if !consensus_peers.contains(&other.source_name) {
                        consensus_peers.push(other.source_name.clone());
                    }
                }
            }

            let is_nl = *is_ext || is_newsletter_source(a);
            let is_hn = is_hn_firehose(a);
            let short_aff = cosine(&tokens, &short_vec);
            let long_aff = cosine(&tokens, &long_vec);
            let neg_aff = cosine(&tokens, &neg_vec);
            let affinity = (short_aff * 0.55 + long_aff * 0.45 - neg_aff * 0.50).max(-0.4);
            let src_boost = (source_pos.get(&a.source_name).copied().unwrap_or(0.0) / 15.0).min(0.25);
            let nl_boost = if is_nl { 0.38 } else if is_hn { -0.22 } else { 0.08 };
            let consensus_boost = (consensus_peers.len() as f64 * 0.22).min(0.66);
            let age_days = ((max_ts.max(a.published_ts) - a.published_ts).max(0) as f64)
                / (ts_unit_day as f64);
            let freshness = (-0.18 * age_days).exp();
            let deep_eligible = is_deep_read_eligible(a);
            let explicit_penalty = if penalized_sources.contains(&a.source_id) { -0.6 } else { 0.0 };
            let ignored_cnt = ignored_sources.get(&a.source_name).copied().unwrap_or(0);
            let impression_penalty = if ignored_cnt >= 2 {
                -((ignored_cnt as f64) * 0.12).min(0.42)
            } else {
                0.0
            };
            let score = nl_boost
                + consensus_boost
                + affinity * 0.58
                + src_boost * 0.20
                + freshness * 0.18
                + explicit_penalty
                + impression_penalty;

            ScoredCandidate {
                article: a,
                tokens,
                score,
                affinity,
                is_newsletter: is_nl,
                is_external: *is_ext,
                deep_eligible,
                consensus_peers,
            }
        })
        .collect();

    scored.sort_by(|a, b| b.score.partial_cmp(&a.score).unwrap_or(std::cmp::Ordering::Equal));

    let mut offline_payload = build_offline_briefing(
        today.clone(),
        weekday.clone(),
        issue_number,
        scanned_count,
        newsletter_count,
        profile_summary.clone(),
        &scored,
        &top_read_sources,
    );

    // 5. AI Cross-Newsletter Editorial Synthesis + Bilingual Chinese Translation
    // Uses dedicated `briefingProvider`/`briefingModel` scenario config (falls back to chat/guide provider)
    let resolved_provider = if use_ai {
        resolve_briefing_provider(state)
    } else {
        None
    };

    let mut prefetched_og: HashMap<String, String> = HashMap::new();

    let final_payload = if let (Some(resolved), true) = (resolved_provider, !scored.is_empty()) {
        // Keep prompts ultra-compact and split into 2 parallel LLM lanes (Deep 3 + Briefs 10)
        // plus concurrent OG-image prefetching (Lane C) so total latency drops by ~2-3x.
        let deep_cands: Vec<&ScoredCandidate<'_>> =
            scored.iter().filter(|c| c.deep_eligible).take(10).collect();
        let deep_cand_ids: HashSet<&str> = deep_cands.iter().map(|c| c.article.id.as_str()).collect();
        let brief_cands: Vec<&ScoredCandidate<'_>> = scored
            .iter()
            .filter(|c| !deep_cand_ids.contains(c.article.id.as_str()))
            .take(20)
            .collect();

        let recent_reads_str: String = read_articles
            .iter()
            .take(6)
            .map(|a| format!("[{}] {}", a.source_name, display_title(a)))
            .collect::<Vec<_>>()
            .join("\n");

        let deep_list_str: String = deep_cands
            .iter()
            .map(|c| {
                let peers = if c.consensus_peers.is_empty() {
                    String::new()
                } else {
                    format!(" | 交叉:{}", c.consensus_peers.join(","))
                };
                format!(
                    "- id:{} | src:{} | nl:{} | mins:{}{} | title:{} | snip:{}",
                    c.article.id,
                    c.article.source_name,
                    if c.is_newsletter { "1" } else { "0" },
                    estimate_minutes(c.article),
                    peers,
                    display_title(c.article),
                    best_snippet(c.article, 120)
                )
            })
            .collect::<Vec<_>>()
            .join("\n");

        let brief_list_str: String = brief_cands
            .iter()
            .map(|c| {
                let peers = if c.consensus_peers.is_empty() {
                    String::new()
                } else {
                    format!(" | 交叉:{}", c.consensus_peers.join(","))
                };
                format!(
                    "- id:{} | src:{}{} | title:{} | snip:{}",
                    c.article.id,
                    c.article.source_name,
                    peers,
                    display_title(c.article),
                    best_snippet(c.article, 100)
                )
            })
            .collect::<Vec<_>>()
            .join("\n");

        let deep_system = "你是 Sip（细品）私人晨报主编——你懂技术与产品，更懂人性、审美与好故事。请从【必精读候选池】挑 3 篇不同源、真正让读者忍不住点开细读的深度长文，并拟定头版主题。\n\
编辑品味与要求：\n\
1. 只能用给定 id，绝不编造；title 必须精编为有画面感、自然克制的中文好标题（拒绝翻译腔与公关稿味，英文原题系统自动保留）。\n\
2. 遵循「熟悉 + 意外 = 惊喜」：前 2 篇贴合用户近期深度兴趣与高共识（slotNote 用「今日头条」「核心深度」或「一手实测」），优先挑有真实人物、反常识洞察或硬核实测的好文；第 3 篇为「跨界惊喜」位，打破信息茧房，带来耳目一新的视野或审美愉悦。\n\
3. 每篇含 2-4 字 tag、2 句内直击好奇心的中文 hook、1 句真诚克制且贴合用户画像的 why。\n\
4. headline 为 14-22 字杂志感头版主题，subhead 为 1 句有温度的编辑导语。\n\
5. 只输出合法 JSON：{\"headline\":\"\",\"subhead\":\"\",\"deepReads\":[{\"id\":\"\",\"title\":\"\",\"tag\":\"\",\"slotNote\":\"\",\"hook\":\"\",\"why\":\"\"}]}";

        let deep_prompt = format!(
            "【阅读记忆】{}\n【高频源】{}\n【近期已读】\n{}\n\n【必精读候选池】\n{}",
            memory_md.chars().take(180).collect::<String>(),
            top_read_sources.join("、"),
            recent_reads_str,
            deep_list_str
        );

        let briefs_system = "你是 Sip（细品）私人晨报编辑。从【速览候选池】挑最多 10 条高价值行业动态并合并同类事件。\n\
要求：\n\
1. 只能用给定 id，绝不编造；同一事件合并为 1 条并将所有相关 id 放入 articleIds。\n\
2. group 严格归入「模型与算力」「工程与评测」「产品与思考」3 组之一。\n\
3. headline 为一句直给核心事实的中文标题，summary 为 2 句高密度中文摘要。\n\
4. 只输出合法 JSON：{\"briefs\":[{\"articleIds\":[\"\"],\"group\":\"\",\"headline\":\"\",\"summary\":\"\"}]}";

        let briefs_prompt = format!("【速览候选池】\n{}", brief_list_str);

        // Lane C candidates: prefetch OG covers concurrently with the 2 LLM lanes
        let og_targets: Vec<(String, String)> = deep_cands
            .iter()
            .filter(|c| extract_editorial_image(c.article).is_none() && !c.article.link.trim().is_empty())
            .take(5)
            .map(|c| (c.article.id.clone(), c.article.link.clone()))
            .collect();

        let sink_a = state.stream_sink(None);
        let sink_b = state.stream_sink(None);
        let now_ts = chrono::Utc::now().timestamp_millis();
        let req_a = format!("daily-briefing-deep:{now_ts}");
        let req_b = format!("daily-briefing-quick:{now_ts}");

        let lane_a = async {
            match tokio::time::timeout(
                std::time::Duration::from_secs(32),
                ops::llm_chat(
                    &state.subcast,
                    &req_a,
                    &resolved.provider,
                    deep_system,
                    &[llm::Message {
                        role: "user".to_string(),
                        content: deep_prompt,
                    }],
                    Some(1100),
                    None,
                    None,
                    &sink_a,
                ),
            )
            .await
            {
                Ok(inner) => inner,
                Err(_) => Err(anyhow::anyhow!("精读编排超时")),
            }
        };

        let lane_b = async {
            match tokio::time::timeout(
                std::time::Duration::from_secs(32),
                ops::llm_chat(
                    &state.subcast,
                    &req_b,
                    &resolved.provider,
                    briefs_system,
                    &[llm::Message {
                        role: "user".to_string(),
                        content: briefs_prompt,
                    }],
                    Some(1400),
                    None,
                    None,
                    &sink_b,
                ),
            )
            .await
            {
                Ok(inner) => inner,
                Err(_) => Err(anyhow::anyhow!("速览编排超时")),
            }
        };

        let lane_c = async {
            let http = crate::http_client::client();
            let mut handles = Vec::with_capacity(og_targets.len());
            for (id, url) in og_targets {
                let c = http.clone();
                handles.push(tokio::spawn(async move {
                    let img = fetch_og_image(&c, &url).await;
                    (id, img)
                }));
            }
            let mut map = HashMap::new();
            for h in handles {
                if let Ok((id, Some(img))) = h.await {
                    map.insert(id, img);
                }
            }
            map
        };

        let (res_a, res_b, og_map) = tokio::join!(lane_a, lane_b, lane_c);
        prefetched_og = og_map;

        let parsed_deep = res_a
            .as_ref()
            .ok()
            .and_then(|raw| serde_json::from_str::<LlmDeepResponse>(strip_json_fence(raw)).ok());
        let parsed_briefs = res_b
            .as_ref()
            .ok()
            .and_then(|raw| serde_json::from_str::<LlmBriefsResponse>(strip_json_fence(raw)).ok());

        if parsed_deep.is_some() || parsed_briefs.is_some() {
            let cand_map: HashMap<&str, (&RssArticle, bool)> = scored
                .iter()
                .map(|c| (c.article.id.as_str(), (c.article, c.is_external)))
                .collect();

            let mut deep_reads: Vec<BriefingDeepItem> = Vec::new();
            let mut used_ids: HashSet<String> = HashSet::new();

            let mut headline = offline_payload.headline.clone();
            let mut subhead = offline_payload.subhead.clone();

            if let Some(pd) = parsed_deep {
                if !pd.headline.trim().is_empty() {
                    headline = pd.headline.trim().to_string();
                }
                if !pd.subhead.trim().is_empty() {
                    subhead = pd.subhead.trim().to_string();
                }
                for pick in pd.deep_reads {
                    if deep_reads.len() >= 3 || used_ids.contains(&pick.id) {
                        continue;
                    }
                    if let Some((a, is_ext)) = cand_map.get(pick.id.as_str()) {
                        let zh_title = if pick.title.trim().is_empty() {
                            display_title(a)
                        } else {
                            pick.title.trim().to_string()
                        };
                        let title_orig = original_foreign_title(a).filter(|o| o != &zh_title);
                        deep_reads.push(BriefingDeepItem {
                            id: a.id.clone(),
                            title: zh_title,
                            title_orig,
                            source_id: a.source_id.clone(),
                            source_name: a.source_name.clone(),
                            tag: if pick.tag.trim().is_empty() {
                                infer_tag(a)
                            } else {
                                pick.tag.trim().to_string()
                            },
                            slot_note: if pick.slot_note.trim().is_empty() {
                                if deep_reads.is_empty() { "今日头条".to_string() } else { "核心深度".to_string() }
                            } else {
                                pick.slot_note.trim().to_string()
                            },
                            minutes: estimate_minutes(a),
                            hook: if pick.hook.trim().is_empty() {
                                best_snippet(a, 150)
                            } else {
                                pick.hook.trim().to_string()
                            },
                            why: if pick.why.trim().is_empty() {
                                "基于多源通讯交叉验证与你的阅读画像为你挑出。".to_string()
                            } else {
                                pick.why.trim().to_string()
                            },
                            image: extract_editorial_image(a),
                            is_read: a.is_read,
                            is_external: *is_ext,
                            published_ts: a.published_ts,
                        });
                        used_ids.insert(a.id.clone());
                    }
                }
            }

            for fb in &offline_payload.deep_reads {
                if deep_reads.len() >= 3 {
                    break;
                }
                if !used_ids.contains(&fb.id) {
                    deep_reads.push(fb.clone());
                    used_ids.insert(fb.id.clone());
                }
            }

            let mut briefs: Vec<BriefingQuickItem> = Vec::new();
            if let Some(pb) = parsed_briefs {
                for pick in pb.briefs {
                    if briefs.len() >= 10 {
                        break;
                    }
                    let mut valid_ids: Vec<String> = Vec::new();
                    let mut sources: Vec<String> = Vec::new();
                    let mut primary: Option<(&RssArticle, bool)> = None;
                    let mut cluster_image: Option<String> = None;

                    for aid in pick.article_ids {
                        if used_ids.contains(&aid) {
                            continue;
                        }
                        if let Some(&(a, is_ext)) = cand_map.get(aid.as_str()) {
                            if primary.is_none() {
                                primary = Some((a, is_ext));
                            }
                            if cluster_image.is_none() {
                                cluster_image = extract_editorial_image(a);
                            }
                            valid_ids.push(a.id.clone());
                            if !sources.contains(&a.source_name) {
                                sources.push(a.source_name.clone());
                            }
                            used_ids.insert(a.id.clone());
                        }
                    }
                    if let Some((a, is_ext)) = primary {
                        let merged_count = valid_ids.len();
                        let zh_headline = if pick.headline.trim().is_empty() {
                            display_title(a)
                        } else {
                            pick.headline.trim().to_string()
                        };
                        let headline_orig =
                            original_foreign_title(a).filter(|o| o != &zh_headline);
                        briefs.push(BriefingQuickItem {
                            id: a.id.clone(),
                            article_ids: valid_ids,
                            group: if pick.group.trim().is_empty() {
                                classify_group(a).to_string()
                            } else {
                                pick.group.trim().to_string()
                            },
                            headline: zh_headline,
                            headline_orig,
                            summary: if pick.summary.trim().is_empty() {
                                best_snippet(a, 180)
                            } else {
                                pick.summary.trim().to_string()
                            },
                            image: cluster_image,
                            sources,
                            merged_count,
                            is_read: a.is_read,
                            is_external: is_ext,
                            published_ts: a.published_ts,
                        });
                    }
                }
            }

            for fb in &offline_payload.briefs {
                if briefs.len() >= 10 {
                    break;
                }
                if !used_ids.contains(&fb.id) {
                    briefs.push(fb.clone());
                    used_ids.insert(fb.id.clone());
                }
            }

            DailyBriefingPayload {
                date: today.clone(),
                weekday: weekday.clone(),
                issue_number,
                headline,
                subhead,
                scanned_count,
                newsletter_count,
                generated_by_ai: true,
                model_name: Some(resolved.provider.model.clone()),
                ai_error: None,
                profile_summary: profile_summary.clone(),
                deep_reads,
                briefs,
                hot_news: Vec::new(),
                available_dates: Vec::new(),
            }
        } else {
            let err_msg = res_a
                .err()
                .or_else(|| res_b.err())
                .map(|e| format!("AI 精编暂不可用：{}", e))
                .unwrap_or_else(|| "AI 返回格式解析失败，已保留本地编排".to_string());
            offline_payload.ai_error = Some(err_msg);
            offline_payload
        }
    } else {
        offline_payload
    };

    let mut final_payload = final_payload;
    // Populate Section 03 "24 小时热点": up to 8 freshest unused items from the last 48h
    {
        let mut occupied: HashSet<String> = HashSet::new();
        for d in &final_payload.deep_reads {
            occupied.insert(d.id.clone());
        }
        for b in &final_payload.briefs {
            occupied.insert(b.id.clone());
            for aid in &b.article_ids {
                occupied.insert(aid.clone());
            }
        }
        let mut hot_cands: Vec<&ScoredCandidate<'_>> = scored
            .iter()
            .filter(|c| !occupied.contains(&c.article.id))
            .collect();
        // Sort by freshness (published_ts desc), breaking ties by consensus/score
        hot_cands.sort_by(|a, b| {
            b.article
                .published_ts
                .cmp(&a.article.published_ts)
                .then_with(|| b.score.partial_cmp(&a.score).unwrap_or(std::cmp::Ordering::Equal))
        });
        let mut hot_news: Vec<BriefingHotItem> = Vec::new();
        let mut hot_vecs: Vec<HashMap<String, f64>> = Vec::new();
        for c in hot_cands {
            if hot_news.len() >= 8 {
                break;
            }
            if hot_vecs.iter().any(|v| cosine(&c.tokens, v) >= 0.45) {
                continue;
            }
            let primary_title = display_title(c.article);
            let headline_orig = original_foreign_title(c.article).filter(|o| o != &primary_title);
            hot_news.push(BriefingHotItem {
                id: c.article.id.clone(),
                headline: primary_title,
                headline_orig,
                source_name: c.article.source_name.clone(),
                published_ts: c.article.published_ts,
            });
            hot_vecs.push(c.tokens.clone());
        }
        final_payload.hot_news = hot_news;
    }

    // Final sweep: guarantee zero untranslated English titles/summaries/hot-news even on fallback slots
    fast_translate_offline_titles(state, &mut final_payload).await;
    let link_map: HashMap<String, String> = combined
        .iter()
        .filter(|(a, _)| !a.link.trim().is_empty())
        .map(|(a, _)| (a.id.clone(), a.link.clone()))
        .collect();
    enrich_payload_images(state, &mut final_payload, &link_map, &prefetched_og, use_ai).await;

    if let Ok(serialized) = serde_json::to_string(&final_payload) {
        let _ = state.rss_db.lock().set_kv(&cache_key, &serialized);
    }

    let live = overlay_live_read_state(state, final_payload);
    Ok(serde_json::to_value(live)?)
}

pub fn mark_briefing_items_read(state: &SipState, ids: &[String], read: bool) -> Result<Value> {
    let db = state.rss_db.lock();
    for id in ids {
        if !id.trim().is_empty() {
            let _ = db.set_read(id, read);
        }
    }
    Ok(json!({ "ok": true, "count": ids.len(), "read": read }))
}

/// Records `not_interested` for a rejected deep-read item and swaps that single slot in today's cached briefing.
pub async fn replace_briefing_deep_item(
    state: &SipState,
    dismissed_id: &str,
    exclude_ids: &[String],
) -> Result<Value> {
    let now_local = Local::now();
    let today = now_local.format("%Y-%m-%d").to_string();
    let cache_key = format!("daily_briefing_v5:{today}");

    // 1. Load today's cached briefing
    let cached_raw = state.rss_read().get_kv(&cache_key);
    let mut payload = match cached_raw.and_then(|r| serde_json::from_str::<DailyBriefingPayload>(&r).ok()) {
        Some(p) => p,
        None => return get_daily_briefing(state, false, false, None).await,
    };

    // 2. Record `not_interested` behavior event for the dismissed item
    if let Some(old) = payload.deep_reads.iter().find(|d| d.id == dismissed_id) {
        let _ = crate::recommender::record_event(
            state,
            &old.id,
            "article",
            &old.source_id,
            "not_interested",
            1.0,
            &format!("{} {}", old.title, old.tag),
        );
    }

    let mut blocked: HashSet<String> = exclude_ids.iter().cloned().collect();
    blocked.insert(dismissed_id.to_string());
    for d in &payload.deep_reads {
        blocked.insert(d.id.clone());
    }
    for b in &payload.briefs {
        blocked.insert(b.id.clone());
        for aid in &b.article_ids {
            blocked.insert(aid.clone());
        }
    }

    // 3. Pick the next best unread deep-read candidate from local DB + cached public newsletter pool
    let (mut local_articles, events) = {
        let db = state.rss_read();
        let arts = db.list_articles(None, None, None, None, false, false, None, 350)?;
        let evs = db.list_recent_behavior_events(60, 400).unwrap_or_default();
        (arts, evs)
    };
    for ev in &events {
        if ev.event_type == "not_interested" {
            blocked.insert(ev.item_id.clone());
        }
    }

    let public_nl = load_public_newsletter_pool(state, false, None, None, None, None, &today).await;
    let mut candidates: Vec<(RssArticle, bool)> = Vec::new();
    for a in public_nl {
        if !blocked.contains(&a.id) && is_deep_read_eligible(&a) {
            candidates.push((a, true));
        }
    }
    {
        let db = state.rss_read();
        for a in &mut local_articles {
            if a.is_read || blocked.contains(&a.id) || is_blocked_noise(a) || is_hn_firehose(a) {
                continue;
            }
            if let Ok(Some(full)) = db.get_article(&a.id) {
                a.content_html = full.content_html;
                a.rewrite_body = full.rewrite_body;
                a.translation_md = full.translation_md;
            }
            if is_deep_read_eligible(a) {
                candidates.push((a.clone(), false));
                if candidates.len() >= 12 {
                    break;
                }
            }
        }
    }

    // Prefer a candidate whose source is not already in the remaining deep reads
    let active_sources: HashSet<String> = payload
        .deep_reads
        .iter()
        .filter(|d| d.id != dismissed_id)
        .map(|d| d.source_name.clone())
        .collect();

    let picked = candidates
        .iter()
        .find(|(a, _)| !active_sources.contains(&a.source_name))
        .or_else(|| candidates.first());

    if let Some((art, is_ext)) = picked {
        let mut new_title = display_title(art);
        let title_orig = original_foreign_title(art);
        let mut new_tag = infer_tag(art);
        let mut new_hook = best_snippet(art, 150);
        let mut new_why = "已为你换入一篇高匹配深度长文，并降低了刚才主题的推荐权重。".to_string();

        // Fast single-article AI polish & Chinese title translation using briefing scenario provider (12s cap)
        let resolved_provider = resolve_briefing_provider(state);

        if let Some(resolved) = resolved_provider {
            let system = "你是 Sip（细品）晨报编辑。请把这篇候选长文精编为中文推荐卡，严格输出 JSON：{\"title\":\"自然精炼的中文标题\",\"tag\":\"2-4字标签\",\"hook\":\"2句以内中文读前钩子\",\"why\":\"1句推荐理由\"}，不要输出其他内容。";
            let prompt = format!(
                "来源：{}\n原标题：{}\n摘要：{}",
                art.source_name,
                display_title(art),
                best_snippet(art, 260)
            );
            let sink = state.stream_sink(None);
            let req_id = format!("briefing-replace:{}", chrono::Utc::now().timestamp_millis());
            if let Ok(Ok(raw)) = tokio::time::timeout(
                std::time::Duration::from_secs(12),
                ops::llm_chat(
                    &state.subcast,
                    &req_id,
                    &resolved.provider,
                    system,
                    &[llm::Message {
                        role: "user".to_string(),
                        content: prompt,
                    }],
                    Some(400),
                    None,
                    None,
                    &sink,
                ),
            )
            .await
            {
                if let Ok(v) = serde_json::from_str::<Value>(strip_json_fence(&raw)) {
                    if let Some(t) = v.get("title").and_then(Value::as_str).filter(|s| !s.trim().is_empty()) {
                        new_title = t.trim().to_string();
                    }
                    if let Some(t) = v.get("tag").and_then(Value::as_str).filter(|s| !s.trim().is_empty()) {
                        new_tag = t.trim().to_string();
                    }
                    if let Some(h) = v.get("hook").and_then(Value::as_str).filter(|s| !s.trim().is_empty()) {
                        new_hook = h.trim().to_string();
                    }
                    if let Some(w) = v.get("why").and_then(Value::as_str).filter(|s| !s.trim().is_empty()) {
                        new_why = w.trim().to_string();
                    }
                }
            }
        }

        let slot_note = payload
            .deep_reads
            .iter()
            .find(|d| d.id == dismissed_id)
            .map(|d| d.slot_note.clone())
            .unwrap_or_else(|| "为你换入".to_string());

        let mut replacement_image = extract_editorial_image(art);
        if replacement_image.is_none() && !art.link.trim().is_empty() {
            let http = crate::http_client::client();
            replacement_image = fetch_og_image(&http, &art.link).await;
        }

        let replacement = BriefingDeepItem {
            id: art.id.clone(),
            title: new_title.clone(),
            title_orig: title_orig.filter(|o| o != &new_title),
            source_id: art.source_id.clone(),
            source_name: art.source_name.clone(),
            tag: new_tag,
            slot_note,
            minutes: estimate_minutes(art),
            hook: if new_hook.is_empty() {
                format!("来自 {} 的深度长文。", art.source_name)
            } else {
                new_hook
            },
            why: new_why,
            image: replacement_image,
            is_read: art.is_read,
            is_external: *is_ext,
            published_ts: art.published_ts,
        };

        for d in &mut payload.deep_reads {
            if d.id == dismissed_id {
                *d = replacement;
                break;
            }
        }
    } else {
        payload.deep_reads.retain(|d| d.id != dismissed_id);
    }

    if let Ok(serialized) = serde_json::to_string(&payload) {
        let _ = state.rss_db.lock().set_kv(&cache_key, &serialized);
    }

    Ok(serde_json::to_value(overlay_live_read_state(state, payload))?)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn editorial_image_filter_rejects_pixels_and_icons() {
        assert!(!is_valid_editorial_image_url("https://example.com/pixel.gif"));
        assert!(!is_valid_editorial_image_url("https://example.com/logo.svg"));
        assert!(!is_valid_editorial_image_url("https://www.gravatar.com/avatar/abc?s=48"));
        assert!(!is_valid_editorial_image_url("https://example.com/1x1.png"));
        assert!(is_valid_editorial_image_url(
            "https://substackcdn.com/image/fetch/w_1456,c_limit,f_auto/https%3A%2F%2Fsubstack-post-media.s3.amazonaws.com%2Fpublic%2Fimages%2Fhero.png"
        ));
    }

    #[test]
    fn html_extractor_skips_tiny_tracker_and_picks_hero() {
        let html = r#"
            <img src="https://track.example.com/open" width="1" height="1" />
            <img class="author-avatar" src="https://cdn.example.com/u/1.jpg" />
            <figure><img src="https://cdn.example.com/articles/hero.jpg?w=1200&amp;q=80" alt="Hero" /></figure>
        "#;
        assert_eq!(
            extract_best_image_from_html(html).as_deref(),
            Some("https://cdn.example.com/articles/hero.jpg?w=1200&q=80")
        );
    }

    #[test]
    fn markdown_and_og_image_extraction_work() {
        let md = "Intro text\n\n![cover](https://images.example.com/cover.webp)\n";
        assert_eq!(
            extract_best_image_from_markdown(md).as_deref(),
            Some("https://images.example.com/cover.webp")
        );

        let head = r#"
            <html><head>
            <meta property="og:image:width" content="1200" />
            <meta property="og:image" content="/assets/lead-photo.jpg" />
            </head></html>
        "#;
        assert_eq!(
            parse_og_image_from_html(head, "https://magazine.example.com/posts/ai-agents").as_deref(),
            Some("https://magazine.example.com/assets/lead-photo.jpg")
        );
    }

    #[test]
    fn profile_router_picks_12_unique_sources_and_respects_behavior_strength() {
        assert!(PUBLIC_NEWSLETTERS.len() >= 48);
        assert!(briefing_behavior_strength("highlight", 1.0) > briefing_behavior_strength("open", 1.0));
        assert!(briefing_behavior_strength("dwell", 300.0) > briefing_behavior_strength("dwell", 20.0));
        assert!(briefing_behavior_strength("skip", 1.0) < 0.0);

        let short_vec = tokenize("design typography photography cinema music culture");
        let long_vec = tokenize("ai product indie startup psychology wealth");
        let neg_vec = HashMap::new();
        let ignored = HashMap::new();
        let picked = select_profile_public_sources(&long_vec, &short_vec, &neg_vec, &ignored, "2026-12-17");
        assert_eq!(picked.len(), 12);
        let unique: HashSet<&str> = picked.iter().map(|s| s.id).collect();
        assert_eq!(unique.len(), 12);
    }
}
