/**
 * [INPUT]: depends on dom_smoothie, dom_query, htmd, flate2, reqwest, regex, chrono, parking_lot, serde_json, state::SipState, wk_cookies::fetch_page_via_wkwebview_with_script
 * [OUTPUT]: exports ExtractedArticle, extract_from_html, fetch_and_extract_article, html_to_markdown, build_obsidian_clipper_markdown, google_doc_mobilebasic_url, is_google_doc_editor_shell, detect_x_short_link_post, and wayback_page_url
 * [POS]: Unified 3-layer web content extraction engine in ext/sip-native (Layer 0 site-specific extractors -> Layer 1 pure-Rust HTML5 dom_smoothie -> Layer 2 macOS offscreen WKWebView + embedded Defuddle -> polite Wayback fallback) with Pandoc/footnote/MathML protection, Google Docs /mobilebasic, and X short-post auto-expansion
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use crate::state::SipState;
use crate::wk_cookies::fetch_page_via_wkwebview_with_script;
use anyhow::{anyhow, Result};
use chrono::{DateTime, Utc};
use dom_query::Document;
use dom_smoothie::{Config, Readability};
use flate2::read::GzDecoder;
use once_cell::sync::Lazy;
use parking_lot::Mutex;
use regex::Regex;
use reqwest::Url;
use std::io::Read;
use std::sync::OnceLock;
use std::time::{Duration, Instant};

const DEFUDDLE_JS_GZ: &[u8] = include_bytes!("../assets/sip-defuddle.js.gz");
static DEFUDDLE_JS: OnceLock<String> = OnceLock::new();

const DESKTOP_SAFARI_UA: &str = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.6 Safari/605.1.15";
const WAYBACK_UA: &str = "Sip/1.0 (+https://sip.qiaomu.ai)";
const MATH_PLACEHOLDER: &str = "\u{E000}";
const SIP_ANCHOR_PREFIX: &str = "#sip-anchor:";
const X_SHORT_POST_MAX_WORDS: usize = 80;
const WAYBACK_MIN_INTERVAL: Duration = Duration::from_secs(12);
const WAYBACK_MAX_PER_MIN: u32 = 5;

#[derive(Default)]
struct WaybackState {
    last_request_at: Option<Instant>,
    window_minute: i64,
    window_count: u32,
    paused_until: Option<Instant>,
    paused_reason: Option<&'static str>,
}

static WAYBACK_GATE: Lazy<Mutex<WaybackState>> = Lazy::new(|| Mutex::new(WaybackState::default()));

#[derive(Clone, Debug)]
pub struct XShortLinkPost {
    pub quote_html: String,
    pub quote_markdown: String,
    pub shared_url: String,
    pub fallback_post_html: String,
    pub title: String,
    pub byline: Option<String>,
}

#[derive(Clone, Debug)]
pub struct ExtractedArticle {
    pub url: String,
    pub title: String,
    pub byline: Option<String>,
    pub site_name: Option<String>,
    pub excerpt: Option<String>,
    pub published_time: Option<String>,
    pub lead_image: Option<String>,
    pub content_html: String,
    pub content_markdown: String,
    pub text_content: String,
    pub engine: String,
}

fn defuddle_bundle_js() -> &'static str {
    DEFUDDLE_JS
        .get_or_init(|| {
            let mut dec = GzDecoder::new(DEFUDDLE_JS_GZ);
            let mut out = String::new();
            let _ = dec.read_to_string(&mut out);
            out
        })
        .as_str()
}

fn resolve_url(base: Option<&Url>, raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty()
        || trimmed.starts_with("http://")
        || trimmed.starts_with("https://")
        || trimmed.starts_with("data:")
        || trimmed.starts_with("mailto:")
        || trimmed.starts_with('#')
    {
        return trimmed.to_string();
    }
    if trimmed.starts_with("//") {
        let scheme = base.map(|u| u.scheme()).unwrap_or("https");
        return format!("{scheme}:{trimmed}");
    }
    if let Some(b) = base {
        if let Ok(joined) = b.join(trimmed) {
            return joined.to_string();
        }
    }
    trimmed.to_string()
}

fn first_srcset_url(srcset: &str) -> Option<String> {
    srcset
        .split(',')
        .filter_map(|part| part.split_whitespace().next())
        .map(str::trim)
        .find(|u| !u.is_empty() && !u.starts_with("data:image/"))
        .map(ToString::to_string)
}

fn is_placeholder_src(src: &str) -> bool {
    let s = src.trim().to_ascii_lowercase();
    s.is_empty()
        || s.starts_with("data:image/")
        || s.contains("placeholder")
        || s.contains("blank.gif")
        || s.contains("spacer.gif")
        || s.ends_with("/pixel.png")
}

/// Normalizes a parsed DOM in place: hydrates lazy images, resolves relative URLs,
/// protects Pandoc table headers, footnote anchors, and MathML formulas, removes chrome images & noise.
fn preprocess_document(doc: &Document, base: Option<&Url>) {
    static CHROME_IMG_RE: Lazy<Regex> = Lazy::new(|| {
        Regex::new(r"(?i)\b(icon|logo|avatar|emoji|badge|toggle|share|social|sprite)\b").unwrap()
    });
    static MW_ALIGN_RE: Lazy<Regex> =
        Lazy::new(|| Regex::new(r"mwe-math-columnalign-([lrc])\b").unwrap());

    // 0a. Strip non-<figure> site chrome images (logos, avatars, theme toggles, share buttons)
    for node in doc.select("img, picture").iter() {
        if node.ancestors(None).is("figure") {
            continue;
        }
        let cls = node.attr("class").map(|v| v.to_string()).unwrap_or_default();
        let parent_cls = node
            .parent()
            .attr("class")
            .map(|v| v.to_string())
            .unwrap_or_default();
        let alt = node.attr("alt").map(|v| v.to_string()).unwrap_or_default();
        let combined = format!("{cls} {parent_cls} {alt}");
        if CHROME_IMG_RE.is_match(&combined) {
            node.remove();
        }
    }

    // 0b. Preserve legacy <a name="..."> footnote targets through extractors
    for a in doc.select("a[name]:not([href])").iter() {
        if let Some(name) = a.attr("name") {
            let trimmed = name.trim();
            if !trimmed.is_empty() {
                a.set_attr("href", &format!("{SIP_ANCHOR_PREFIX}{trimmed}"));
            }
        }
    }

    // 0c. Protect Pandoc / academic table header rows from extractors stripping `.header`
    for cell in doc
        .select("table thead.header, table tr.header, table th.header, table td.header")
        .iter()
    {
        cell.remove_class("header");
    }

    // 0d. Protect Wikipedia MathML column alignment and empty formula spacer elements
    for mtd in doc.select("mtd[class*=\"mwe-math-columnalign-\"]").iter() {
        if let Some(cls) = mtd.attr("class") {
            if let Some(cap) = MW_ALIGN_RE.captures(&cls) {
                let side = match cap.get(1).map(|m| m.as_str()) {
                    Some("l") => "left",
                    Some("r") => "right",
                    Some("c") => "center",
                    _ => "",
                };
                if !side.is_empty() {
                    mtd.set_attr("columnalign", side);
                }
            }
        }
    }
    for el in doc.select("math *").iter() {
        if el.ancestors(None).is("annotation, annotation-xml") {
            continue;
        }
        if el.children().is_empty() && el.text().trim().is_empty() {
            el.set_text(MATH_PLACEHOLDER);
        }
    }

    // 1. Hydrate lazy-loaded images before Readability / site extractors run
    for img in doc.select("img").iter() {
        let current = img.attr("src").map(|v| v.to_string()).unwrap_or_default();
        if is_placeholder_src(&current) {
            let candidate = ["data-src", "data-original", "data-lazy-src", "data-actualsrc", "data-url"]
                .iter()
                .find_map(|attr| {
                    img.attr(attr)
                        .map(|v| v.trim().to_string())
                        .filter(|s| !is_placeholder_src(s))
                })
                .or_else(|| {
                    img.attr("data-srcset")
                        .or_else(|| img.attr("srcset"))
                        .and_then(|v| first_srcset_url(&v))
                });
            if let Some(best) = candidate {
                img.set_attr("src", &resolve_url(base, &best));
            }
        } else {
            img.set_attr("src", &resolve_url(base, &current));
        }
        img.remove_attr("srcset");
        img.remove_attr("data-srcset");
        img.remove_attr("loading");
    }

    // 2. Resolve relative href on links
    for a in doc.select("a[href]").iter() {
        if let Some(href) = a.attr("href") {
            let raw = href.to_string();
            if raw.starts_with(SIP_ANCHOR_PREFIX) {
                continue;
            }
            let resolved = resolve_url(base, &raw);
            if !resolved.is_empty() {
                a.set_attr("href", &resolved);
            }
        }
    }

    // 3. Remove pure boilerplate/invisible chrome elements
    for sel in [
        "script",
        "style",
        "noscript",
        "template",
        "svg",
        "[aria-hidden=\"true\"]",
        "[hidden]",
        ".uni-breadcrumb",
        "[class*=\"breadcrumb\"]",
        "[class*=\"cookie-banner\"]",
        "[id*=\"cookie-banner\"]",
        "[class*=\"share-buttons\"]",
    ] {
        doc.select(sel).remove();
    }
}

fn escape_html_attr(raw: &str) -> String {
    raw.replace('&', "&amp;")
        .replace('"', "&quot;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
}

/// Cleans extracted fragment HTML: resolves URLs, restores footnote anchors, tidies layout tables
/// and duplicate captions, sanitizes MathML to presentation MathML, and wraps wide formulas.
fn postprocess_fragment_html(fragment: &str, base: Option<&Url>) -> String {
    let cleaned_placeholder = fragment.replace(MATH_PLACEHOLDER, "");
    let doc = Document::from(cleaned_placeholder.as_str());

    // Restore preserved <a href="#sip-anchor:foo"> back into <a id="foo">
    for a in doc.select("a[href^=\"#sip-anchor:\"]").iter() {
        if let Some(href) = a.attr("href") {
            if let Some(anchor_name) = href.strip_prefix(SIP_ANCHOR_PREFIX) {
                let clean = anchor_name.trim();
                if !clean.is_empty() {
                    a.set_attr("id", clean);
                    a.remove_attr("href");
                }
            }
        }
    }

    // Collapse single-row presentation layout tables into plain block divs
    for table in doc.select("table[role=\"presentation\"]").iter() {
        let rows = table.select("tr");
        if rows.length() == 1 {
            let mut blocks = String::new();
            for cell in table.select("td, th").iter() {
                let inner = cell.inner_html().to_string();
                if !inner.trim().is_empty() {
                    blocks.push_str(&format!("<div>{inner}</div>"));
                }
            }
            if !blocks.is_empty() {
                table.replace_with_html(blocks);
            }
        }
    }

    // Remove <p> immediately following <figure> if it repeats the <figcaption> text
    for fig in doc.select("figure").iter() {
        let cap_text = plain_text_from_html(&fig.select("figcaption").inner_html());
        if cap_text.is_empty() {
            continue;
        }
        if let Some(node) = fig.nodes().first() {
            let mut sib = node.next_sibling();
            while let Some(s) = sib {
                if s.is_element() {
                    let s_sel = dom_query::Selection::from(s);
                    if s_sel.is("p") {
                        let p_text = plain_text_from_html(&s_sel.inner_html());
                        if !p_text.is_empty() && p_text == cap_text {
                            s_sel.remove();
                        }
                    }
                    break;
                }
                sib = s.next_sibling();
            }
        }
    }

    // Remove <li> holding only a single tiny unlabelled icon <img>
    for li in doc.select("li").iter() {
        if !li.text().trim().is_empty() {
            continue;
        }
        let imgs = li.select("img");
        if imgs.length() == 1 {
            let alt = imgs.attr("alt").map(|v| v.trim().to_string()).unwrap_or_default();
            let w = imgs.attr("width").and_then(|v| v.trim().parse::<u32>().ok()).unwrap_or(0);
            let h = imgs.attr("height").and_then(|v| v.trim().parse::<u32>().ok()).unwrap_or(0);
            if alt.is_empty() && ((w > 0 && w <= 32) || (h > 0 && h <= 32)) {
                li.remove();
            }
        }
    }

    // Sanitize MathML to presentation MathML and wrap block / long inline formulas for scrolling
    doc.select("math annotation-xml, math mglyph, math maction, math script, math a").remove();
    for el in doc.select("math *").iter() {
        el.remove_attrs(&["id", "style", "class"]);
        let on_attrs: Vec<String> = el
            .attrs()
            .into_iter()
            .map(|a| a.name.local.to_string())
            .filter(|n| n.to_ascii_lowercase().starts_with("on"))
            .collect();
        for name in on_attrs {
            el.remove_attr(&name);
        }
    }
    for math in doc.select("math").iter() {
        if math.ancestors(None).is("span[data-formula]") {
            continue;
        }
        math.remove_attrs(&["id", "style", "class"]);
        let is_block = math
            .attr("display")
            .map(|v| v.trim().eq_ignore_ascii_case("block"))
            .unwrap_or(false);
        let text_len = math.text().trim().chars().count();
        if is_block || text_len > 40 {
            let outer = math.html().to_string();
            math.replace_with_html(format!("<span data-formula=\"true\">{outer}</span>"));
        }
    }

    for img in doc.select("img").iter() {
        if let Some(src) = img.attr("src") {
            let resolved = resolve_url(base, &src);
            if is_placeholder_src(&resolved) {
                img.remove();
            } else {
                img.set_attr("src", &resolved);
            }
        } else {
            img.remove();
        }
    }
    for a in doc.select("a[href]").iter() {
        if let Some(href) = a.attr("href") {
            let resolved = resolve_url(base, &href);
            a.set_attr("href", &resolved);
        }
    }
    doc.select("script, style, noscript, iframe, form, button").remove();
    let body = doc.select("body");
    if body.exists() {
        body.inner_html().to_string().trim().to_string()
    } else {
        doc.html().to_string().trim().to_string()
    }
}

/// Maps a Google Docs editor/share URL to its plain HTML `/mobilebasic` endpoint.
pub fn google_doc_mobilebasic_url(url: &str) -> Option<String> {
    static RE_GDOC: Lazy<Regex> = Lazy::new(|| {
        Regex::new(r"^https://docs\.google\.com/document/(?:u/\d+/)?d/([\w-]{25,})").unwrap()
    });
    let caps = RE_GDOC.captures(url.trim())?;
    let doc_id = caps.get(1)?.as_str();
    Some(format!("https://docs.google.com/document/d/{doc_id}/mobilebasic"))
}

/// Detects the Google Docs canvas editor shell (`kix-appview`) which holds no readable body text.
pub fn is_google_doc_editor_shell(html: &str) -> bool {
    html.contains("kix-appview")
}

/// Builds a Wayback Machine `id_` (unrewritten original) snapshot URL.
pub fn wayback_page_url(url: &str, ts: DateTime<Utc>) -> String {
    format!("https://web.archive.org/web/{}id_/{url}", ts.format("%Y%m%d%H%M%S"))
}

fn is_private_or_local_url(url: &str) -> bool {
    let Ok(parsed) = Url::parse(url) else {
        return true;
    };
    match parsed.host_str().map(|h| h.to_ascii_lowercase()) {
        None => true,
        Some(h) if h == "localhost" || h.ends_with(".local") || h == "127.0.0.1" || h == "::1" => true,
        Some(h) => {
            if let Ok(ip) = h.parse::<std::net::Ipv4Addr>() {
                ip.is_private() || ip.is_loopback() || ip.is_link_local()
            } else {
                false
            }
        }
    }
}

fn try_reserve_wayback_slot() -> Result<Duration, &'static str> {
    let now = Instant::now();
    let minute = Utc::now().timestamp() / 60;
    let mut gate = WAYBACK_GATE.lock();
    if let Some(until) = gate.paused_until {
        if now < until {
            return Err(gate.paused_reason.unwrap_or("Wayback Machine 冷却中"));
        }
        gate.paused_until = None;
        gate.paused_reason = None;
    }
    if gate.window_minute != minute {
        gate.window_minute = minute;
        gate.window_count = 0;
    }
    if gate.window_count >= WAYBACK_MAX_PER_MIN {
        return Err("Wayback Machine 请求频率已达上限");
    }
    let wait = gate
        .last_request_at
        .map(|last| WAYBACK_MIN_INTERVAL.saturating_sub(now.saturating_duration_since(last)))
        .unwrap_or(Duration::ZERO);
    gate.window_count += 1;
    gate.last_request_at = Some(now + wait);
    Ok(wait)
}

fn record_wayback_pause(blocked: bool) {
    let mut gate = WAYBACK_GATE.lock();
    let dur = if blocked {
        Duration::from_secs(60 * 60)
    } else {
        Duration::from_secs(2 * 60)
    };
    gate.paused_until = Some(Instant::now() + dur);
    gate.paused_reason = Some(if blocked {
        "Wayback Machine 连接被拒绝，已暂停 1 小时"
    } else {
        "Wayback Machine 返回 429，已暂停 2 分钟"
    });
}

fn is_x_status_url(url: &str) -> bool {
    static RE_STATUS: Lazy<Regex> = Lazy::new(|| Regex::new(r"^/\w+/status(?:es)?/\d+").unwrap());
    let Ok(parsed) = Url::parse(url.trim()) else {
        return false;
    };
    let host = parsed.host_str().unwrap_or("").to_ascii_lowercase();
    let on_x = host == "x.com"
        || host.ends_with(".x.com")
        || host == "twitter.com"
        || host.ends_with(".twitter.com");
    on_x && RE_STATUS.is_match(parsed.path())
}

fn is_internal_x_url(raw: &str) -> bool {
    let Ok(parsed) = Url::parse(raw.trim()) else {
        return true;
    };
    let host = parsed.host_str().unwrap_or("").to_ascii_lowercase();
    host == "x.com"
        || host.ends_with(".x.com")
        || host == "twitter.com"
        || host.ends_with(".twitter.com")
        || host == "t.co"
        || host.ends_with(".t.co")
        || host == "pic.x.com"
}

/// Detects a short X/Twitter post (<= 80 words outside links) that shares exactly one external link.
pub fn detect_x_short_link_post(raw_html: &str, url: &str) -> Option<XShortLinkPost> {
    if !is_x_status_url(url) {
        return None;
    }
    let doc = Document::from(raw_html);
    let mut target_text_node = None;
    let mut target_article = None;
    for art in doc.select("article").iter() {
        let has_permalink = art
            .select("a[aria-current=\"page\"][href*=\"/status/\"]")
            .exists();
        if has_permalink {
            let text_el = art.select("div[dir=\"auto\"][lang]");
            if text_el.exists() {
                target_text_node = Some(text_el);
                target_article = Some(art);
                break;
            }
        }
    }
    let text_sel = target_text_node?;
    let article_sel = target_article?;

    let mut external_links: Vec<String> = Vec::new();
    let mut link_words = 0usize;
    for a in text_sel.select("a[href]").iter() {
        let title_attr = a.attr("title").map(|v| v.trim().to_string()).unwrap_or_default();
        let href_attr = a.attr("href").map(|v| v.trim().to_string()).unwrap_or_default();
        let real = if title_attr.starts_with("http://") || title_attr.starts_with("https://") {
            title_attr
        } else {
            href_attr
        };
        link_words += a.text().split_whitespace().count();
        if real.starts_with("http://") || real.starts_with("https://") {
            if !is_internal_x_url(&real) && !external_links.contains(&real) {
                external_links.push(real);
            }
        }
    }
    if external_links.len() != 1 {
        return None;
    }
    let post_text = text_sel.text().to_string();
    let total_words = post_text.split_whitespace().count();
    if total_words.saturating_sub(link_words) > X_SHORT_POST_MAX_WORDS {
        return None;
    }

    let handle = article_sel
        .select("a[aria-current=\"page\"][href*=\"/status/\"]")
        .attr("href")
        .and_then(|h| h.split('/').nth(1).map(ToString::to_string))
        .or_else(|| {
            Url::parse(url)
                .ok()
                .and_then(|u| u.path().split('/').nth(1).map(ToString::to_string))
        })
        .unwrap_or_default();
    let byline = if handle.is_empty() {
        None
    } else {
        Some(format!("@{handle}"))
    };
    let clean_text = post_text.trim().to_string();
    let esc_text = escape_html_attr(&clean_text);
    let esc_url = escape_html_attr(url);
    let footer = if handle.is_empty() {
        format!("<a href=\"{esc_url}\">原推文 on X</a>")
    } else {
        format!("<a href=\"{esc_url}\">@{handle} on X</a>", handle = escape_html_attr(&handle))
    };
    let quote_html = format!("<blockquote><p>{esc_text}</p><footer>{footer}</footer></blockquote><hr/>");
    let quote_markdown = format!("> {clean_text}\n>\n> — [{label}]({url})\n\n---\n\n", label = byline.as_deref().unwrap_or("X"));

    let mut fallback_post_html = format!("<p>{esc_text}</p>");
    for img in article_sel.select("img[src]").iter() {
        if let Some(src) = img.attr("src") {
            let s = src.to_string();
            if s.starts_with("http") && !s.contains("profile_images") {
                fallback_post_html.push_str(&format!("<figure><img src=\"{}\" alt=\"\"/></figure>", escape_html_attr(&s)));
            }
        }
    }
    let title = byline
        .as_deref()
        .map(|h| format!("Post by {h}"))
        .unwrap_or_else(|| "X Post".to_string());

    Some(XShortLinkPost {
        quote_html,
        quote_markdown,
        shared_url: external_links.remove(0),
        fallback_post_html,
        title,
        byline,
    })
}

fn plain_text_from_html(html: &str) -> String {
    let doc = Document::from(html);
    doc.select("script, style, noscript").remove();
    let raw = doc.text().to_string();
    static WS_RE: Lazy<Regex> = Lazy::new(|| Regex::new(r"\s+").unwrap());
    WS_RE.replace_all(raw.trim(), " ").into_owned()
}

fn meta_content(doc: &Document, selectors: &[&str]) -> Option<String> {
    for sel in selectors {
        let el = doc.select(sel);
        if let Some(val) = el.attr("content") {
            let t = val.trim();
            if !t.is_empty() {
                return Some(t.to_string());
            }
        }
    }
    None
}

/// Layer 0: Site-specific DOM extractors inspired by Defuddle's extractor registry.
fn try_site_specific_extractor(doc: &Document, url: &str, base: Option<&Url>) -> Option<ExtractedArticle> {
    let host = base
        .and_then(|u| u.host_str())
        .unwrap_or("")
        .to_ascii_lowercase();

    let (selector, title_sel, author_sel): (&str, Option<&str>, Option<&str>) =
        if host.contains("mp.weixin.qq.com") {
            ("#js_content", Some("#activity-name"), Some("#js_name"))
        } else if host == "github.com" || host.ends_with(".github.com") {
            ("article.markdown-body, .comment-body.markdown-body", Some("h1, title"), None)
        } else if host.ends_with(".substack.com") || host == "substack.com" {
            (".available-content .body.markup, .body.markup", Some("h1.post-title"), None)
        } else if host == "arxiv.org" {
            ("article.ltx_document, blockquote.abstract", Some("h1.title"), Some(".authors"))
        } else {
            return None;
        };

    let node = doc.select(selector);
    if !node.exists() {
        return None;
    }
    let raw_inner = node.inner_html().to_string();
    let content_html = postprocess_fragment_html(&raw_inner, base);
    let text_content = plain_text_from_html(&content_html);
    if text_content.chars().count() < 80 {
        return None;
    }

    let title = title_sel
        .and_then(|s| {
            let t = doc.select(s).text().to_string();
            let clean = t.trim().to_string();
            if clean.is_empty() { None } else { Some(clean) }
        })
        .or_else(|| meta_content(doc, &["meta[property=\"og:title\"]", "meta[name=\"twitter:title\"]"]))
        .or_else(|| {
            let t = doc.select("title").text().to_string();
            let clean = t.trim().to_string();
            if clean.is_empty() { None } else { Some(clean) }
        })
        .unwrap_or_else(|| url.to_string());

    let byline = author_sel
        .and_then(|s| {
            let t = doc.select(s).text().to_string();
            let clean = t.trim().to_string();
            if clean.is_empty() { None } else { Some(clean) }
        })
        .or_else(|| meta_content(doc, &["meta[name=\"author\"]", "meta[property=\"article:author\"]"]));

    let excerpt = meta_content(
        doc,
        &["meta[property=\"og:description\"]", "meta[name=\"description\"]"],
    );
    let lead_image = meta_content(
        doc,
        &["meta[property=\"og:image\"]", "meta[name=\"twitter:image\"]"],
    )
    .map(|u| resolve_url(base, &u));
    let site_name = meta_content(doc, &["meta[property=\"og:site_name\"]"])
        .or_else(|| if !host.is_empty() { Some(host) } else { None });
    let published_time = meta_content(
        doc,
        &[
            "meta[property=\"article:published_time\"]",
            "meta[name=\"pubdate\"]",
            "meta[name=\"date\"]",
        ],
    );
    let content_markdown = html_to_markdown(&content_html);

    Some(ExtractedArticle {
        url: url.to_string(),
        title,
        byline,
        site_name,
        excerpt,
        published_time,
        lead_image,
        content_html,
        content_markdown,
        text_content,
        engine: "site-extractor".to_string(),
    })
}

/// Converts cleaned article HTML into readable Markdown (Turndown-style via `htmd`).
pub fn html_to_markdown(html: &str) -> String {
    static CONVERTER: Lazy<htmd::HtmlToMarkdown> = Lazy::new(|| {
        htmd::HtmlToMarkdown::builder()
            .skip_tags(vec!["script", "style", "noscript", "svg", "iframe", "form", "button"])
            .build()
    });
    let md = CONVERTER
        .convert(html)
        .unwrap_or_else(|_| plain_text_from_html(html));
    static MULTI_NL: Lazy<Regex> = Lazy::new(|| Regex::new(r"\n{3,}").unwrap());
    MULTI_NL.replace_all(md.trim(), "\n\n").into_owned()
}

/// Pure-Rust HTML5 DOM extraction (Layer 0 site-specific -> Layer 1 dom_smoothie).
pub fn extract_from_html(raw_html: &str, url: &str) -> Result<ExtractedArticle> {
    if is_google_doc_editor_shell(raw_html) {
        return Err(anyhow!(
            "检测到 Google Docs 画布编辑壳，无法直接提取正文；请使用公开分享链接（/mobilebasic）或通过浏览器扩展剪藏"
        ));
    }
    let base = Url::parse(url).ok();
    let doc = Document::from(raw_html);
    preprocess_document(&doc, base.as_ref());

    // Special path: Google Docs /mobilebasic plain HTML
    if url.contains("docs.google.com/document/") && raw_html.contains("doc-content") {
        let node = doc.select(".doc-content, #contents");
        if node.exists() {
            let content_html = postprocess_fragment_html(&node.inner_html(), base.as_ref());
            let text_content = plain_text_from_html(&content_html);
            if text_content.chars().count() >= 10 {
                let raw_title = doc.select("title").text().to_string();
                let title = raw_title
                    .trim()
                    .strip_suffix(" - Google Docs")
                    .unwrap_or(raw_title.trim())
                    .to_string();
                let content_markdown = html_to_markdown(&content_html);
                return Ok(ExtractedArticle {
                    url: url.to_string(),
                    title: if title.is_empty() { url.to_string() } else { title },
                    byline: None,
                    site_name: Some("Google Docs".to_string()),
                    excerpt: None,
                    published_time: None,
                    lead_image: None,
                    content_html,
                    content_markdown,
                    text_content,
                    engine: "google-doc".to_string(),
                });
            }
        }
    }

    // Layer 0: Site-specific extractor
    if let Some(extracted) = try_site_specific_extractor(&doc, url, base.as_ref()) {
        return Ok(extracted);
    }

    // Layer 1: dom_smoothie (Mozilla Readability port on html5ever + dom_query)
    let normalized_html = doc.html().to_string();
    let cfg = Config {
        strict_visibility: true,
        ..Default::default()
    };
    let mut readability = Readability::new(normalized_html.as_str(), Some(url), Some(cfg))
        .map_err(|e| anyhow!("DOM 解析失败：{e}"))?;
    let article = readability
        .parse()
        .map_err(|e| anyhow!("未能提取正文：{e}"))?;

    let content_html = postprocess_fragment_html(article.content.as_ref(), base.as_ref());
    let text_content = plain_text_from_html(&content_html);
    if text_content.chars().count() < 30 {
        return Err(anyhow!("未能从原文页提取到有效正文"));
    }

    let content_markdown = html_to_markdown(&content_html);
    let title = if article.title.trim().is_empty() {
        url.to_string()
    } else {
        article.title.trim().to_string()
    };

    Ok(ExtractedArticle {
        url: article.url.unwrap_or_else(|| url.to_string()),
        title,
        byline: article.byline.filter(|s| !s.trim().is_empty()),
        site_name: article
            .site_name
            .filter(|s| !s.trim().is_empty())
            .or_else(|| base.as_ref().and_then(|u| u.host_str()).map(ToString::to_string)),
        excerpt: article.excerpt.filter(|s| !s.trim().is_empty()),
        published_time: article.published_time.filter(|s| !s.trim().is_empty()),
        lead_image: article
            .image
            .filter(|s| !s.trim().is_empty())
            .map(|u| resolve_url(base.as_ref(), &u)),
        content_html,
        content_markdown,
        text_content,
        engine: "dom-smoothie".to_string(),
    })
}

fn looks_like_weak_or_js_shell(art: &ExtractedArticle) -> bool {
    let char_count = art.text_content.chars().count();
    if char_count < 140 {
        return true;
    }
    let lower = art.text_content.to_ascii_lowercase();
    let shell_signals = [
        "enable javascript",
        "javascript is disabled",
        "please enable cookies",
        "just a moment",
        "checking your browser",
        "access denied",
        "verify you are human",
    ];
    char_count < 600 && shell_signals.iter().any(|sig| lower.contains(sig))
}

/// Layer 2: macOS offscreen WKWebView + embedded Obsidian Web Clipper Defuddle engine.
async fn extract_via_wkwebview_defuddle(url: &str) -> Result<ExtractedArticle> {
    let target = url.to_string();
    let val = tokio::task::spawn_blocking(move || {
        let bundle = defuddle_bundle_js();
        if bundle.is_empty() {
            return None;
        }
        fetch_page_via_wkwebview_with_script(
            &target,
            bundle,
            "window.__sipDefuddleExtract ? window.__sipDefuddleExtract() : '{\"ready\":false}'",
            14_000,
        )
    })
    .await
    .map_err(|e| anyhow!("离屏渲染线程异常：{e}"))?
    .ok_or_else(|| anyhow!("离屏 WKWebView 未返回内容"))?;

    if !val.get("ready").and_then(|v| v.as_bool()).unwrap_or(false) {
        let err = val
            .get("error")
            .and_then(|v| v.as_str())
            .unwrap_or("页面未就绪");
        return Err(anyhow!("Defuddle 提取未完成：{err}"));
    }

    let final_url = val
        .get("url")
        .and_then(|v| v.as_str())
        .filter(|s| !s.trim().is_empty())
        .unwrap_or(url)
        .to_string();
    let base = Url::parse(&final_url).ok();
    let raw_html = val.get("contentHtml").and_then(|v| v.as_str()).unwrap_or("");
    let content_html = postprocess_fragment_html(raw_html, base.as_ref());
    let text_content = plain_text_from_html(&content_html);
    if text_content.chars().count() < 40 {
        return Err(anyhow!("Defuddle 未能提取到足够正文"));
    }

    let raw_md = val
        .get("contentMarkdown")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim();
    let content_markdown = if raw_md.len() >= 40 {
        raw_md.to_string()
    } else {
        html_to_markdown(&content_html)
    };

    let str_opt = |k: &str| -> Option<String> {
        val.get(k)
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string)
    };

    Ok(ExtractedArticle {
        url: final_url.clone(),
        title: str_opt("title").unwrap_or(final_url),
        byline: str_opt("author"),
        site_name: str_opt("site")
            .or_else(|| base.as_ref().and_then(|u| u.host_str()).map(ToString::to_string)),
        excerpt: str_opt("description"),
        published_time: str_opt("published"),
        lead_image: str_opt("image").map(|u| resolve_url(base.as_ref(), &u)),
        content_html,
        content_markdown,
        text_content,
        engine: "wkwebview-defuddle".to_string(),
    })
}

async fn fetch_via_wayback(state: &SipState, url: &str) -> Result<ExtractedArticle> {
    if is_private_or_local_url(url) || google_doc_mobilebasic_url(url).is_some() {
        return Err(anyhow!("跳过 Wayback 回源"));
    }
    let wait = try_reserve_wayback_slot().map_err(|r| anyhow!("{r}"))?;
    if !wait.is_zero() && wait <= Duration::from_secs(15) {
        tokio::time::sleep(wait).await;
    } else if wait > Duration::from_secs(15) {
        return Err(anyhow!("Wayback Machine 队列繁忙，请稍后再试"));
    }
    let wb_url = wayback_page_url(url, Utc::now());
    let resp = match state
        .http()
        .get(&wb_url)
        .header("User-Agent", WAYBACK_UA)
        .header("Accept", "text/html,application/xhtml+xml;q=0.9,*/*;q=0.8")
        .send()
        .await
    {
        Ok(r) => r,
        Err(e) => {
            if e.is_connect() {
                record_wayback_pause(true);
            }
            return Err(anyhow!("Wayback 请求失败：{e}"));
        }
    };
    if resp.status().as_u16() == 429 {
        record_wayback_pause(false);
        return Err(anyhow!("Wayback Machine 返回 429，已暂停"));
    }
    if !resp.status().is_success() {
        return Err(anyhow!("Wayback 快照不可用（HTTP {}）", resp.status().as_u16()));
    }
    let bytes = resp.bytes().await?;
    if bytes.len() > 6 * 1024 * 1024 {
        return Err(anyhow!("Wayback 页面过大"));
    }
    let html = String::from_utf8_lossy(&bytes).into_owned();
    let mut art = extract_from_html(&html, url)?;
    art.engine = format!("wayback-{}", art.engine);
    Ok(art)
}

/// Full 3-layer extraction pipeline:
/// Google Docs `/mobilebasic` | HTTP fetch -> X short-link expansion -> Layer 0/1 -> Layer 2 (WKWebView + Defuddle) -> polite Wayback fallback.
pub async fn fetch_and_extract_article(
    state: &SipState,
    url: &str,
    allow_wkwebview_fallback: bool,
) -> Result<ExtractedArticle> {
    Box::pin(fetch_and_extract_article_inner(state, url, allow_wkwebview_fallback, 0)).await
}

async fn fetch_and_extract_article_inner(
    state: &SipState,
    url: &str,
    allow_wkwebview_fallback: bool,
    depth: u8,
) -> Result<ExtractedArticle> {
    let trimmed = url.trim();
    if !trimmed.starts_with("http://") && !trimmed.starts_with("https://") {
        return Err(anyhow!("无效的文章链接"));
    }

    // Dedicated Google Docs `/mobilebasic` path (never fall back to Wayback)
    if let Some(mb_url) = google_doc_mobilebasic_url(trimmed) {
        let resp = state
            .http()
            .get(&mb_url)
            .header("User-Agent", DESKTOP_SAFARI_UA)
            .send()
            .await?;
        if resp.status().as_u16() == 401 || resp.status().as_u16() == 403 {
            return Err(anyhow!(
                "该 Google Doc 未公开分享，请设为「知道链接的任何人可查看」或通过浏览器扩展直接剪藏当前页面"
            ));
        }
        let resp = resp.error_for_status()?;
        let html = resp.text().await?;
        if !html.contains("doc-content") {
            return Err(anyhow!(
                "该 Google Doc 未公开分享，请设为「知道链接的任何人可查看」或通过浏览器扩展直接剪藏当前页面"
            ));
        }
        let mut art = extract_from_html(&html, &mb_url)?;
        art.url = trimmed.to_string();
        return Ok(art);
    }

    let http_attempt: Result<ExtractedArticle> = async {
        let resp = state
            .http()
            .get(trimmed)
            .header("User-Agent", DESKTOP_SAFARI_UA)
            .header(
                "Accept",
                "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
            )
            .header("Accept-Language", "zh-CN,zh;q=0.9,en-US;q=0.8,en;q=0.7")
            .send()
            .await?
            .error_for_status()?;
        let final_url = resp.url().to_string();
        let bytes = resp.bytes().await?;
        if bytes.len() > 6 * 1024 * 1024 {
            return Err(anyhow!("页面内容过大"));
        }
        let html = String::from_utf8_lossy(&bytes).into_owned();

        // Short X post sharing a single external article: expand & quote original post on top
        if depth == 0 {
            if let Some(x_post) = detect_x_short_link_post(&html, &final_url) {
                if let Ok(mut linked) = Box::pin(fetch_and_extract_article_inner(
                    state,
                    &x_post.shared_url,
                    allow_wkwebview_fallback,
                    1,
                ))
                .await
                {
                    linked.content_html = format!("{}{}", x_post.quote_html, linked.content_html);
                    linked.content_markdown = format!("{}{}", x_post.quote_markdown, linked.content_markdown);
                    linked.engine = format!("x-expanded-{}", linked.engine);
                    return Ok(linked);
                }
                let text_content = plain_text_from_html(&x_post.fallback_post_html);
                return Ok(ExtractedArticle {
                    url: final_url,
                    title: x_post.title,
                    byline: x_post.byline,
                    site_name: Some("X".to_string()),
                    excerpt: Some(text_content.chars().take(200).collect()),
                    published_time: None,
                    lead_image: None,
                    content_markdown: html_to_markdown(&x_post.fallback_post_html),
                    content_html: x_post.fallback_post_html,
                    text_content,
                    engine: "x-post".to_string(),
                });
            }
        }

        extract_from_html(&html, &final_url)
    }
    .await;

    match http_attempt {
        Ok(art) if !allow_wkwebview_fallback || !looks_like_weak_or_js_shell(&art) => Ok(art),
        Ok(weak_art) => {
            // Try Layer 2 WKWebView + Defuddle and keep whichever extracted more meaningful text
            if let Ok(wk_art) = extract_via_wkwebview_defuddle(trimmed).await {
                if wk_art.text_content.chars().count() > weak_art.text_content.chars().count() {
                    return Ok(wk_art);
                }
            }
            Ok(weak_art)
        }
        Err(http_err) => {
            if allow_wkwebview_fallback {
                if let Ok(wk_art) = extract_via_wkwebview_defuddle(trimmed).await {
                    return Ok(wk_art);
                }
            }
            if depth == 0 {
                if let Ok(wb_art) = fetch_via_wayback(state, trimmed).await {
                    return Ok(wb_art);
                }
            }
            Err(http_err)
        }
    }
}

fn yaml_escape(s: &str) -> String {
    let clean = s.replace(['\r', '\n'], " ").trim().to_string();
    format!("\"{}\"", clean.replace('\\', "\\\\").replace('"', "\\\""))
}

/// Builds an Obsidian Web Clipper-compatible Markdown document with YAML frontmatter.
pub fn build_obsidian_clipper_markdown(
    article: &ExtractedArticle,
    body_md: &str,
    extra_tags: &[&str],
) -> String {
    let created = chrono::Local::now().format("%Y-%m-%d").to_string();
    let mut fm = String::from("---\n");
    fm.push_str(&format!("title: {}\n", yaml_escape(&article.title)));
    fm.push_str(&format!("source: {}\n", yaml_escape(&article.url)));
    if let Some(ref author) = article.byline {
        fm.push_str(&format!("author:\n  - {}\n", yaml_escape(author)));
    }
    if let Some(ref published) = article.published_time {
        fm.push_str(&format!("published: {}\n", yaml_escape(published)));
    }
    fm.push_str(&format!("created: {created}\n"));
    if let Some(ref desc) = article.excerpt {
        let short: String = desc.chars().take(240).collect();
        fm.push_str(&format!("description: {}\n", yaml_escape(&short)));
    }
    if let Some(ref site) = article.site_name {
        fm.push_str(&format!("site: {}\n", yaml_escape(site)));
    }
    fm.push_str("tags:\n");
    if extra_tags.is_empty() {
        fm.push_str("  - clippings\n");
    } else {
        for tag in extra_tags {
            let t = tag.trim().trim_start_matches('#');
            if !t.is_empty() {
                fm.push_str(&format!("  - {t}\n"));
            }
        }
    }
    fm.push_str("---\n\n");
    format!("{fm}{}\n", body_md.trim())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn blog_google_hero_json_attributes_never_leak_into_body() {
        let sample = r#"<!doctype html>
        <html>
          <head>
            <title>Gemini Decision 2: A frontier decision model</title>
            <meta property="og:description" content="Introducing Gemini Decision 2" />
          </head>
          <body>
            <header class="uni-header">
              <nav><a href="/home">Home</a><svg><path d="M0 0"/></svg></nav>
            </header>
            <main>
              <div class="uni-hero"
                   data-hero-type="standard"
                   data-gradient-overlay="none"
                   data-content-position="middle-center"
                   data-abstract-text-size="large"
                   data-enable-abstract-animation="true"
                   data-analytics-module='{
                     "module_name": "Hero Menu",
                     "section_header": "Gemini Decision 2: A frontier decision model"
                   }'>
                <a class="uni-breadcrumb__button font-body-s"
                   data-ga4-analytics-landing-lead='{
                     "event": "landing_page_lead",
                     "link_text": "Innovation \u0026 AI"
                   }' href="/innovation">Innovation &amp; AI</a>
                <h1>Gemini Decision 2: A frontier decision model</h1>
              </div>
              <article class="uni-article-body">
                <p>Today we are introducing Gemini Decision 2, our most capable model for complex multi-step reasoning and real-world decision making across engineering, science, and everyday workflows.</p>
                <p>Unlike earlier systems that only optimize single-turn accuracy, Gemini Decision 2 evaluates tradeoffs, verifies constraints, and adapts dynamically when new evidence arrives.</p>
                <img data-src="/images/hero-chart.png" src="data:image/gif;base64,R0lGODlhAQABAIAAAP///wAAACH5BAEAAAAALAAAAAABAAEAAAICRAEAOw==" alt="Benchmark Chart" />
                <p>Developers can try the model starting today through the API and Google AI Studio with full support for structured outputs and long-horizon tool use.</p>
              </article>
            </main>
          </body>
        </html>"#;

        let extracted = extract_from_html(sample, "https://blog.google/technology/ai/gemini-decision-2/").unwrap();
        assert!(!extracted.text_content.contains("data-hero-type"), "leaked attribute in text: {}", extracted.text_content);
        assert!(!extracted.text_content.contains("data-analytics-module"));
        assert!(!extracted.text_content.contains("uni-breadcrumb__button"));
        assert!(extracted.text_content.contains("most capable model for complex multi-step reasoning"));
        assert!(extracted.content_html.contains("https://blog.google/images/hero-chart.png"));
        assert!(extracted.content_markdown.contains("https://blog.google/images/hero-chart.png"));
    }

    #[test]
    fn wechat_site_extractor_hydrates_data_src_images() {
        let sample = r#"<!doctype html>
        <html>
          <head><title>Ignored</title></head>
          <body>
            <h1 id="activity-name">深度实测：本地优先阅读器</h1>
            <a id="js_name">向阳乔木</a>
            <div id="js_content">
              <p>这是一篇来自微信公众号的完整长文，测试站点特化提取器是否能够精准抓出正文并还原所有懒加载图片。</p>
              <p>第二段继续展开技术细节，确保字数超过阈值并且完整保留图片和排版结构。</p>
              <img data-src="https://mmbiz.qpic.cn/mmbiz_png/example/640?wx_fmt=png" alt="配图" />
            </div>
          </body>
        </html>"#;

        let extracted = extract_from_html(sample, "https://mp.weixin.qq.com/s/abcdef12345").unwrap();
        assert_eq!(extracted.engine, "site-extractor");
        assert_eq!(extracted.title, "深度实测：本地优先阅读器");
        assert_eq!(extracted.byline.as_deref(), Some("向阳乔木"));
        assert!(extracted.content_html.contains("https://mmbiz.qpic.cn/mmbiz_png/example/640?wx_fmt=png"));
    }

    #[test]
    fn preprocess_protects_pandoc_headers_anchors_and_mathml() {
        let html = r#"<!doctype html>
        <html><body>
          <article>
            <p>Academic table test with enough body text to pass readability thresholds comfortably for extraction.</p>
            <a name="fn1"></a>
            <table><thead><tr class="header"><th>Metric</th><th>Score</th></tr></thead><tbody><tr><td>F1</td><td>0.92</td></tr></tbody></table>
            <math display="block" id="eq1" style="color:red"><mtd class="mwe-math-columnalign-l"></mtd><mi>x</mi><mo>=</mo><mn>1</mn><annotation-xml><svg></svg></annotation-xml></math>
            <figure><img src="https://example.com/fig.png" alt="Figure 1" /><figcaption>Caption text</figcaption></figure>
            <p>Caption text</p>
            <img class="site-logo" src="https://example.com/logo.png" alt="Logo" />
          </article>
        </body></html>"#;
        let doc = Document::from(html);
        let base = Url::parse("https://gwern.net/paper").ok();
        preprocess_document(&doc, base.as_ref());
        assert!(!doc.select("tr.header").exists(), "pandoc tr.header class must be removed");
        assert!(doc.select("a[href=\"#sip-anchor:fn1\"]").exists(), "a[name] must be protected");
        assert!(doc.select("mtd[columnalign=\"left\"]").exists(), "wikipedia math alignment must persist");
        assert!(!doc.select("img.site-logo").exists(), "chrome logo outside figure must be stripped");

        let post = postprocess_fragment_html(&doc.select("article").inner_html(), base.as_ref());
        assert!(!post.contains(MATH_PLACEHOLDER), "placeholder must be stripped");
        assert!(post.contains("id=\"fn1\""), "footnote anchor id must be restored");
        assert!(post.contains("data-formula=\"true\""), "block math must be wrapped in scrollable span");
        assert!(!post.contains("annotation-xml"), "annotation-xml must be sanitized out");
        assert!(!post.contains("style=\"color:red\""), "math inline style must be stripped");
        assert_eq!(post.matches("Caption text").count(), 1, "duplicate caption paragraph must be dropped");
    }

    #[test]
    fn google_doc_helpers_and_editor_shell_detection() {
        let mb = google_doc_mobilebasic_url("https://docs.google.com/document/u/0/d/1AbCdEfGhIjKlMnOpQrStUvWxYz12345/edit");
        assert_eq!(mb.as_deref(), Some("https://docs.google.com/document/d/1AbCdEfGhIjKlMnOpQrStUvWxYz12345/mobilebasic"));
        assert!(google_doc_mobilebasic_url("https://example.com/doc").is_none());
        assert!(is_google_doc_editor_shell("<div class='kix-appview'></div>"));
        let err = extract_from_html("<div class='kix-appview'>canvas</div>", "https://docs.google.com/document/d/12345/edit");
        assert!(err.is_err());

        let ok = extract_from_html(
            "<html><head><title>Design Notes - Google Docs</title></head><body><div class='doc-content'><p>Readable Google Doc body content extracted cleanly from mobilebasic.</p></div></body></html>",
            "https://docs.google.com/document/d/1AbCdEfGhIjKlMnOpQrStUvWxYz12345/mobilebasic",
        ).unwrap();
        assert_eq!(ok.engine, "google-doc");
        assert_eq!(ok.title, "Design Notes");
    }

    #[test]
    fn detects_short_x_post_with_single_external_link() {
        let html = r#"<html><body>
          <article>
            <a aria-current="page" href="/vista8/status/1234567890">time</a>
            <div dir="auto" lang="en">Great deep dive on local-first software <a href="https://t.co/xyz" title="https://inkandswitch.com/local-first/">inkandswitch.com</a></div>
          </article>
        </body></html>"#;
        let post = detect_x_short_link_post(html, "https://x.com/vista8/status/1234567890").unwrap();
        assert_eq!(post.shared_url, "https://inkandswitch.com/local-first/");
        assert!(post.quote_html.contains("<blockquote>"));
        assert_eq!(post.byline.as_deref(), Some("@vista8"));
    }

    #[test]
    fn wayback_url_and_private_host_guard() {
        let dt = chrono::DateTime::parse_from_rfc3339("2026-12-01T08:09:10Z")
            .unwrap()
            .with_timezone(&Utc);
        assert_eq!(
            wayback_page_url("https://example.com/post", dt),
            "https://web.archive.org/web/20261201080910id_/https://example.com/post"
        );
        assert!(is_private_or_local_url("http://127.0.0.1:41937/mcp"));
        assert!(is_private_or_local_url("http://localhost:3000"));
        assert!(!is_private_or_local_url("https://example.com/article"));
    }
}
