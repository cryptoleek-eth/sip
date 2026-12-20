/**
 * [INPUT]: depends on state::SipState, rss_api::{fetch_feed_text, parse_feed_xml, sha256_short}, rss_db::{PersonalFeed, RssArticle}, social::DESKTOP_UA, base64, chrono, once_cell, regex, serde_json, tokio
 * [OUTPUT]: exports KEY_WECHAT_MP_COOKIE, KEY_WECHAT_MP_TOKEN, WechatAccountMeta, is_wechat_article_url, is_wechat_mp_feed_url, parse_wechat_feed_biz, decode_biz_to_numeric_id, extract_wechat_account_meta, subscribe_wechat_url, refresh_wechat_feed, test_wechat_mp_connection, reset_wechat_circuit, and wechat_circuit_status
 * [POS]: Dual-track WeChat Official Account subscription engine in ext/sip-native (Track 1: free bridge/RSS auto-probe; Track 2: native mp.weixin.qq.com WKWebView Cookie+Token appmsgpublish/appmsg direct fetcher with rate-limit pacing)
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use crate::rss_api::{fetch_feed_text, parse_feed_xml, sha256_short};
use crate::rss_db::{PersonalFeed, RssArticle};
use crate::social::{get_secret, DESKTOP_UA};
use crate::state::SipState;
use anyhow::{anyhow, Result};
use base64::Engine;
use once_cell::sync::Lazy;
use parking_lot::Mutex;
use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::time::{Duration, Instant};

pub const KEY_WECHAT_MP_COOKIE: &str = "social_wechat_mp_cookie";
pub const KEY_WECHAT_MP_TOKEN: &str = "social_wechat_mp_token";
pub const KEY_WECHAT_DAJIALA_KEY: &str = "social_wechat_dajiala_key";
pub const KEY_WECHAT_DAJIALA_VERIFYCODE: &str = "social_wechat_dajiala_verifycode";
pub const DEFAULT_WECHAT_BRIDGE_URL: &str = "https://rss.t5t6.com/weread";
pub const WECHAT_FEED_URL_PREFIX: &str = "wechat-mp://";
pub const WECHAT_NAME_URL_PREFIX: &str = "wechat-name://";

const DAJIALA_POST_HISTORY_URL: &str = "https://www.dajiala.com/fbmain/monitor/v3/post_history";
const DAJIALA_REMAIN_MONEY_URL: &str = "https://www.dajiala.com/fbmain/monitor/v3/get_remain_money";
const DAJIALA_ACCOUNT_SEARCH_URL: &str = "https://www.dajiala.com/fbmain/monitor/v3/wx_account/search";
const DAJIALA_ARTICLE_SEARCH_URL: &str = "https://www.dajiala.com/fbmain/monitor/v3/kw_search";
const SEARCH_CACHE_TTL_SECS: u64 = 600;
const MIN_REQUEST_INTERVAL_MS: u64 = 2_500;
const FREQ_CIRCUIT_COOLDOWN_SECS: u64 = 90;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WechatSearchAccount {
    pub name: String,
    pub biz: String,
    pub ghid: String,
    pub wxid: String,
    pub owner_name: String,
    #[serde(default)]
    pub intro: String,
    pub avatar: Option<String>,
    pub week_articles: i64,
    pub fans: i64,
    #[serde(default)]
    pub source: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WechatSearchArticle {
    pub title: String,
    pub url: String,
    pub summary: String,
    pub cover: Option<String>,
    pub wx_name: String,
    pub ghid: String,
    pub published_ts: i64,
    pub read_count: i64,
    pub praise_count: i64,
}

static WECHAT_SEARCH_CACHE: Lazy<Mutex<std::collections::HashMap<String, (Instant, Vec<WechatSearchAccount>)>>> =
    Lazy::new(|| Mutex::new(std::collections::HashMap::new()));

static WECHAT_ARTICLE_SEARCH_CACHE: Lazy<Mutex<std::collections::HashMap<String, (Instant, Vec<WechatSearchArticle>)>>> =
    Lazy::new(|| Mutex::new(std::collections::HashMap::new()));

#[derive(Default)]
struct WechatCircuitState {
    last_request_at: Option<Instant>,
    circuit_until: Option<Instant>,
    circuit_reason: Option<String>,
}

static WECHAT_CIRCUIT: Lazy<Mutex<WechatCircuitState>> =
    Lazy::new(|| Mutex::new(WechatCircuitState::default()));

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct WechatAccountMeta {
    pub biz: String,
    pub numeric_id: Option<String>,
    pub nickname: String,
    pub user_name: Option<String>,
    pub avatar_url: Option<String>,
    pub article_title: Option<String>,
}

pub fn is_wechat_mp_feed_url(url: &str) -> bool {
    url.trim()
        .to_ascii_lowercase()
        .starts_with(WECHAT_FEED_URL_PREFIX)
}

pub fn parse_wechat_feed_biz(url: &str) -> Option<String> {
    let trimmed = url.trim();
    if !is_wechat_mp_feed_url(trimmed) {
        return None;
    }
    let rest = &trimmed[WECHAT_FEED_URL_PREFIX.len()..];
    let biz = rest.split(['/', '?', '#']).next()?.trim();
    if biz.is_empty() {
        None
    } else {
        Some(biz.to_string())
    }
}

pub fn is_wechat_article_url(url: &str) -> bool {
    let low = url.trim().to_ascii_lowercase();
    if low.starts_with(WECHAT_FEED_URL_PREFIX) || low.starts_with(WECHAT_NAME_URL_PREFIX) {
        return true;
    }
    let Ok(parsed) = reqwest::Url::parse(url.trim()) else {
        return false;
    };
    let host = parsed.host_str().unwrap_or("").to_ascii_lowercase();
    if host != "mp.weixin.qq.com" {
        return false;
    }
    let path = parsed.path();
    path == "/s"
        || path.starts_with("/s/")
        || path.starts_with("/mp/profile_ext")
        || path.starts_with("/mp/appmsgalbum")
        || parsed.query_pairs().any(|(k, _)| k == "__biz")
}

pub fn decode_biz_to_numeric_id(biz: &str) -> Option<String> {
    let decoded_url = urlencoding::decode(biz.trim())
        .map(|c| c.into_owned())
        .unwrap_or_else(|_| biz.trim().to_string());
    let cleaned = decoded_url.trim();
    if cleaned.is_empty() {
        return None;
    }
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(cleaned)
        .or_else(|_| base64::engine::general_purpose::STANDARD_NO_PAD.decode(cleaned.trim_end_matches('=')))
        .ok()?;
    let text = String::from_utf8(bytes).ok()?;
    let trimmed = text.trim();
    if !trimmed.is_empty() && trimmed.chars().all(|c| c.is_ascii_digit()) {
        Some(trimmed.to_string())
    } else {
        None
    }
}

pub fn clean_wechat_bridge_base(raw: &str) -> String {
    let trimmed = raw.trim().trim_end_matches('/');
    if trimmed.is_empty() {
        return String::new();
    }
    if trimmed.starts_with("http://") || trimmed.starts_with("https://") {
        trimmed.to_string()
    } else {
        format!("https://{trimmed}")
    }
}

fn html_unescape_basic(raw: &str) -> String {
    raw.replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&nbsp;", " ")
        .trim()
        .to_string()
}

fn upgrade_https(url: &str) -> String {
    let t = url.trim();
    if let Some(rest) = t.strip_prefix("http://") {
        format!("https://{rest}")
    } else if t.starts_with("//") {
        format!("https:{t}")
    } else {
        t.to_string()
    }
}

pub fn extract_wechat_account_meta(html: &str, article_url: &str) -> Option<WechatAccountMeta> {
    static RE_BIZ_QUOTED: Lazy<Regex> = Lazy::new(|| {
        Regex::new(r#"(?i)(?:var\s+biz\s*=|__biz=)[^"'\n;]{0,24}["']([A-Za-z0-9+/=%_-]{8,40})["']"#)
            .unwrap()
    });
    static RE_BIZ_QUERY: Lazy<Regex> =
        Lazy::new(|| Regex::new(r#"(?i)__biz=([A-Za-z0-9+/=%_-]{8,40})"#).unwrap());
    static RE_NICKNAME_JS: Lazy<Regex> = Lazy::new(|| {
        Regex::new(r#"var\s+nickname\s*=\s*(?:htmlDecode\()?\s*["']([^"'\n]{1,120})["']"#).unwrap()
    });
    static RE_NICKNAME_SPAN: Lazy<Regex> = Lazy::new(|| {
        Regex::new(r#"id=["']js_name["'][^>]*>\s*([^<]{1,120})\s*<"#).unwrap()
    });
    static RE_USER_NAME: Lazy<Regex> =
        Lazy::new(|| Regex::new(r#"var\s+user_name\s*=\s*["'](gh_[A-Za-z0-9_-]+)["']"#).unwrap());
    static RE_AVATAR: Lazy<Regex> = Lazy::new(|| {
        Regex::new(r#"var\s+round_head_img\s*=\s*["'](https?://[^"'\s]+)["']"#).unwrap()
    });
    static RE_OG_TITLE: Lazy<Regex> = Lazy::new(|| {
        Regex::new(r#"(?i)<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']"#)
            .unwrap()
    });

    let mut biz: Option<String> = None;
    if let Ok(parsed) = reqwest::Url::parse(article_url) {
        for (k, v) in parsed.query_pairs() {
            if k == "__biz" && !v.trim().is_empty() {
                biz = Some(v.trim().to_string());
                break;
            }
        }
    }
    if biz.is_none() {
        for cap in RE_BIZ_QUOTED.captures_iter(html) {
            if let Some(m) = cap.get(1) {
                let candidate = urlencoding::decode(m.as_str())
                    .map(|c| c.into_owned())
                    .unwrap_or_else(|_| m.as_str().to_string());
                if decode_biz_to_numeric_id(&candidate).is_some() {
                    biz = Some(candidate);
                    break;
                }
            }
        }
    }
    if biz.is_none() {
        for cap in RE_BIZ_QUERY.captures_iter(html) {
            if let Some(m) = cap.get(1) {
                let candidate = urlencoding::decode(m.as_str())
                    .map(|c| c.into_owned())
                    .unwrap_or_else(|_| m.as_str().to_string());
                if decode_biz_to_numeric_id(&candidate).is_some() {
                    biz = Some(candidate);
                    break;
                }
            }
        }
    }
    let biz = biz?;
    let numeric_id = decode_biz_to_numeric_id(&biz);

    let nickname = RE_NICKNAME_JS
        .captures(html)
        .and_then(|c| c.get(1))
        .or_else(|| RE_NICKNAME_SPAN.captures(html).and_then(|c| c.get(1)))
        .map(|m| html_unescape_basic(m.as_str()))
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| format!("公众号 {}", numeric_id.as_deref().unwrap_or(&biz)));

    let user_name = RE_USER_NAME
        .captures(html)
        .and_then(|c| c.get(1))
        .map(|m| m.as_str().trim().to_string());

    let avatar_url = RE_AVATAR
        .captures(html)
        .and_then(|c| c.get(1))
        .map(|m| upgrade_https(m.as_str()));

    let article_title = RE_OG_TITLE
        .captures(html)
        .and_then(|c| c.get(1))
        .map(|m| html_unescape_basic(m.as_str()))
        .filter(|s| !s.is_empty());

    Some(WechatAccountMeta {
        biz,
        numeric_id,
        nickname,
        user_name,
        avatar_url,
        article_title,
    })
}

pub fn build_bridge_candidate_urls(
    custom_bridge_base: &str,
    biz: &str,
    numeric_id: Option<&str>,
) -> Vec<String> {
    let mut out = Vec::new();
    let mut push_unique = |u: String| {
        if !u.is_empty() && !out.contains(&u) {
            out.push(u);
        }
    };

    let custom = clean_wechat_bridge_base(custom_bridge_base);
    if !custom.is_empty() {
        if custom.contains("{num}") || custom.contains("{biz}") || custom.contains("{id}") {
            if let Some(num) = numeric_id {
                let replaced = custom
                    .replace("{num}", num)
                    .replace("{id}", &format!("MP_WXS_{num}"))
                    .replace("{biz}", biz);
                push_unique(replaced);
            } else if custom.contains("{biz}") {
                push_unique(custom.replace("{biz}", biz));
            }
        } else if let Some(num) = numeric_id {
            // Support rss.t5t6.com/weread, wewe-rss, and we-mp-rss standard feed paths
            push_unique(format!("{custom}/MP_WXS_{num}.xml"));
            push_unique(format!("{custom}/feeds/MP_WXS_{num}.atom"));
            push_unique(format!("{custom}/feeds/MP_WXS_{num}.rss"));
            push_unique(format!("{custom}/feed/MP_WXS_{num}.rss"));
            push_unique(format!("{custom}/feed/{biz}.rss"));
            push_unique(format!("{custom}/weread/MP_WXS_{num}.xml"));
        } else {
            push_unique(format!("{custom}/feed/{biz}.rss"));
        }
    }

    if let Some(num) = numeric_id {
        push_unique(format!("{DEFAULT_WECHAT_BRIDGE_URL}/MP_WXS_{num}.xml"));
    }

    out
}

pub fn wechat_circuit_status() -> (u64, Option<String>) {
    let guard = WECHAT_CIRCUIT.lock();
    if let Some(until) = guard.circuit_until {
        let now = Instant::now();
        if until > now {
            return (
                until.duration_since(now).as_secs(),
                guard.circuit_reason.clone(),
            );
        }
    }
    (0, None)
}

pub fn reset_wechat_circuit() {
    let mut guard = WECHAT_CIRCUIT.lock();
    guard.circuit_until = None;
    guard.circuit_reason = None;
}

fn trip_wechat_circuit(reason: &str) {
    let mut guard = WECHAT_CIRCUIT.lock();
    guard.circuit_until = Some(Instant::now() + Duration::from_secs(FREQ_CIRCUIT_COOLDOWN_SECS));
    guard.circuit_reason = Some(reason.to_string());
}

async fn enforce_wechat_pacing() -> Result<()> {
    let wait_dur = {
        let mut guard = WECHAT_CIRCUIT.lock();
        let now = Instant::now();
        if let Some(until) = guard.circuit_until {
            if until > now {
                let rem = until.duration_since(now).as_secs().max(1);
                let reason = guard
                    .circuit_reason
                    .clone()
                    .unwrap_or_else(|| "触发微信公众平台频控".to_string());
                return Err(anyhow!(
                    "{reason}，为保护账号安全已进入冷却（剩余 {rem} 秒），请稍后再试"
                ));
            }
            guard.circuit_until = None;
            guard.circuit_reason = None;
        }
        let min_gap = Duration::from_millis(MIN_REQUEST_INTERVAL_MS);
        let delay = guard
            .last_request_at
            .and_then(|last| min_gap.checked_sub(now.saturating_duration_since(last)));
        guard.last_request_at = Some(now + delay.unwrap_or(Duration::ZERO));
        delay
    };
    if let Some(d) = wait_dur {
        tokio::time::sleep(d).await;
    }
    Ok(())
}

pub fn get_wechat_mp_credentials(state: &SipState) -> Option<(String, String)> {
    let cookie = get_secret(state, KEY_WECHAT_MP_COOKIE)?;
    let token = get_secret(state, KEY_WECHAT_MP_TOKEN)?;
    Some((cookie, token))
}

pub fn get_dajiala_credentials(state: &SipState) -> Option<(String, String)> {
    let key = get_secret(state, KEY_WECHAT_DAJIALA_KEY)?;
    let verifycode = get_secret(state, KEY_WECHAT_DAJIALA_VERIFYCODE).unwrap_or_default();
    Some((key, verifycode))
}

fn parse_wechat_mp_ret(v: &Value) -> (i64, String) {
    let ret = v
        .pointer("/base_resp/ret")
        .and_then(Value::as_i64)
        .unwrap_or(-1);
    let err_msg = v
        .pointer("/base_resp/err_msg")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    (ret, err_msg)
}

fn check_wechat_ret_error(ret: i64, err_msg: &str) -> Result<()> {
    if ret == 0 {
        return Ok(());
    }
    let low = err_msg.to_ascii_lowercase();
    if ret == 200013 || low.contains("freq") {
        trip_wechat_circuit("微信公众平台接口触发频控（ret=200013）");
        return Err(anyhow!(
            "微信公众平台触发频控（ret=200013），已自动冷却 90 秒以保护账号（也可在「设置 › 社交平台 › 公众号」重置冷却）"
        ));
    }
    if matches!(ret, 200003 | 200040 | 200041)
        || low.contains("invalid session")
        || low.contains("invalid token")
        || low.contains("not login")
    {
        return Err(anyhow!(
            "微信公众平台登录态失效（ret={ret}），请重新扫码登录 mp.weixin.qq.com"
        ));
    }
    Err(anyhow!(
        "微信公众平台返回错误（ret={ret}{}）",
        if err_msg.is_empty() {
            String::new()
        } else {
            format!(": {err_msg}")
        }
    ))
}

#[derive(Clone, Debug)]
struct MpRawArticle {
    title: String,
    link: String,
    digest: String,
    cover: Option<String>,
    published_ts: i64,
}

fn parse_appmsgpublish_items(v: &Value) -> Vec<MpRawArticle> {
    let mut out = Vec::new();
    let Some(page_str) = v.get("publish_page").and_then(Value::as_str) else {
        return out;
    };
    let Ok(page_val) = serde_json::from_str::<Value>(page_str) else {
        return out;
    };
    let Some(list) = page_val.get("publish_list").and_then(Value::as_array) else {
        return out;
    };
    for entry in list {
        let Some(info_str) = entry.get("publish_info").and_then(Value::as_str) else {
            continue;
        };
        let Ok(info_val) = serde_json::from_str::<Value>(info_str) else {
            continue;
        };
        let sent_ts = info_val
            .pointer("/sent_info/time")
            .and_then(Value::as_i64)
            .unwrap_or(0);
        let Some(appmsgs) = info_val.get("appmsgex").and_then(Value::as_array) else {
            continue;
        };
        for item in appmsgs {
            let title = item
                .get("title")
                .and_then(Value::as_str)
                .map(html_unescape_basic)
                .unwrap_or_default();
            let link = item
                .get("link")
                .and_then(Value::as_str)
                .map(html_unescape_basic)
                .unwrap_or_default();
            if title.is_empty() || link.is_empty() {
                continue;
            }
            let digest = item
                .get("digest")
                .and_then(Value::as_str)
                .map(html_unescape_basic)
                .unwrap_or_default();
            let cover = item
                .get("cover")
                .and_then(Value::as_str)
                .map(upgrade_https)
                .filter(|s| !s.is_empty());
            let ts_sec = item
                .get("update_time")
                .and_then(Value::as_i64)
                .or_else(|| item.get("create_time").and_then(Value::as_i64))
                .filter(|&t| t > 0)
                .unwrap_or(sent_ts);
            out.push(MpRawArticle {
                title,
                link: upgrade_https(&link),
                digest,
                cover,
                published_ts: ts_sec.saturating_mul(1000),
            });
        }
    }
    out
}

fn parse_appmsg_list_ex_items(v: &Value) -> Vec<MpRawArticle> {
    let mut out = Vec::new();
    let Some(list) = v.get("app_msg_list").and_then(Value::as_array) else {
        return out;
    };
    for item in list {
        let title = item
            .get("title")
            .and_then(Value::as_str)
            .map(html_unescape_basic)
            .unwrap_or_default();
        let link = item
            .get("link")
            .and_then(Value::as_str)
            .map(html_unescape_basic)
            .unwrap_or_default();
        if title.is_empty() || link.is_empty() {
            continue;
        }
        let digest = item
            .get("digest")
            .and_then(Value::as_str)
            .map(html_unescape_basic)
            .unwrap_or_default();
        let cover = item
            .get("cover")
            .and_then(Value::as_str)
            .map(upgrade_https)
            .filter(|s| !s.is_empty());
        let ts_sec = item
            .get("update_time")
            .and_then(Value::as_i64)
            .or_else(|| item.get("create_time").and_then(Value::as_i64))
            .unwrap_or(0);
        out.push(MpRawArticle {
            title,
            link: upgrade_https(&link),
            digest,
            cover,
            published_ts: ts_sec.saturating_mul(1000),
        });
    }
    out
}

fn parse_dajiala_history_items(v: &Value) -> Vec<MpRawArticle> {
    let mut out = Vec::new();
    let Some(list) = v.get("data").and_then(Value::as_array) else {
        return out;
    };
    for item in list {
        let title = item
            .get("title")
            .and_then(Value::as_str)
            .map(html_unescape_basic)
            .unwrap_or_default();
        let link = item
            .get("url")
            .and_then(Value::as_str)
            .map(html_unescape_basic)
            .unwrap_or_default();
        if title.is_empty() || link.is_empty() {
            continue;
        }
        let digest = item
            .get("digest")
            .and_then(Value::as_str)
            .map(html_unescape_basic)
            .unwrap_or_default();
        let cover = item
            .get("cover_url")
            .or_else(|| item.get("pic_cdn_url_235_1"))
            .or_else(|| item.get("pic_cdn_url_16_9"))
            .and_then(Value::as_str)
            .map(upgrade_https)
            .filter(|s| !s.is_empty());
        let ts_sec = item
            .get("post_time")
            .and_then(Value::as_i64)
            .or_else(|| item.get("update_time").and_then(Value::as_i64))
            .unwrap_or(0);
        out.push(MpRawArticle {
            title,
            link: upgrade_https(&link),
            digest,
            cover,
            published_ts: ts_sec.saturating_mul(1000),
        });
    }
    out
}

async fn fetch_mp_articles_dajiala(
    state: &SipState,
    feed_id: &str,
    source_name: &str,
    article_url: Option<&str>,
    ghid: Option<&str>,
) -> Result<Vec<RssArticle>> {
    let Some((key, verifycode)) = get_dajiala_credentials(state) else {
        return Err(anyhow!("未配置极致了 API Key"));
    };

    let clean_url = article_url
        .map(str::trim)
        .filter(|s| s.starts_with("http://") || s.starts_with("https://"))
        .unwrap_or("");
    let clean_name = source_name.trim();
    let clean_ghid = ghid
        .map(str::trim)
        .filter(|s| s.starts_with("gh_"))
        .unwrap_or("");

    let mut body = json!({
        "page": 1,
        "key": key,
        "verifycode": verifycode,
    });
    if !clean_url.is_empty() {
        body["url"] = json!(clean_url);
    } else if !clean_ghid.is_empty() {
        body["ghid"] = json!(clean_ghid);
    } else if !clean_name.is_empty() {
        body["nickname"] = json!(clean_name);
    } else {
        return Err(anyhow!("缺少可用于极致了查询的公众号链接或名称"));
    }

    let resp = state
        .http()
        .post(DAJIALA_POST_HISTORY_URL)
        .header("User-Agent", DESKTOP_UA)
        .json(&body)
        .timeout(Duration::from_secs(20))
        .send()
        .await
        .map_err(|e| anyhow!("请求极致了 API 失败：{e}"))?;

    let status = resp.status();
    let text = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        return Err(anyhow!("极致了 API 返回 HTTP {}", status.as_u16()));
    }
    let val: Value = serde_json::from_str(&text)
        .map_err(|_| anyhow!("极致了 API 返回非 JSON 响应"))?;
    let code = val.get("code").and_then(Value::as_i64).unwrap_or(-1);
    if code != 0 {
        let msg = val
            .get("msg")
            .and_then(Value::as_str)
            .unwrap_or("未知错误");
        return Err(anyhow!("极致了 API 错误（code={code}）：{msg}"));
    }
    let items = parse_dajiala_history_items(&val);
    if items.is_empty() {
        return Err(anyhow!("极致了 API 未返回该公众号的文章列表"));
    }
    Ok(build_rss_articles_from_mp(feed_id, source_name, items))
}

fn extract_biz_from_article_links(articles: &[RssArticle]) -> Option<String> {
    for a in articles {
        if let Ok(parsed) = reqwest::Url::parse(&a.link) {
            for (k, v) in parsed.query_pairs() {
                if k == "__biz" && !v.trim().is_empty() {
                    return Some(v.trim().to_string());
                }
            }
        }
    }
    None
}

pub fn parse_dajiala_search_accounts(v: &Value) -> Vec<WechatSearchAccount> {
    let mut out = Vec::new();
    let Some(list) = v.get("data").and_then(Value::as_array) else {
        return out;
    };
    for item in list {
        let name = item
            .get("name")
            .and_then(Value::as_str)
            .map(html_unescape_basic)
            .unwrap_or_default();
        let biz = item
            .get("biz")
            .and_then(Value::as_str)
            .map(|s| s.trim().to_string())
            .unwrap_or_default();
        if name.is_empty() || biz.is_empty() {
            continue;
        }
        let ghid = item
            .get("ghid")
            .and_then(Value::as_str)
            .map(|s| s.trim().to_string())
            .unwrap_or_default();
        let wxid = item
            .get("wxid")
            .and_then(Value::as_str)
            .map(|s| s.trim().to_string())
            .unwrap_or_default();
        let owner_name = item
            .get("owner_name")
            .and_then(Value::as_str)
            .map(html_unescape_basic)
            .unwrap_or_default();
        let intro = item
            .get("intro")
            .or_else(|| item.get("signature"))
            .or_else(|| item.get("desc"))
            .or_else(|| item.get("function_info"))
            .or_else(|| item.get("brief"))
            .and_then(Value::as_str)
            .map(html_unescape_basic)
            .unwrap_or_default();
        let avatar = item
            .get("avatar")
            .and_then(Value::as_str)
            .map(upgrade_https)
            .filter(|s| !s.is_empty());
        let week_articles = item.get("week_articles").and_then(Value::as_i64).unwrap_or(0);
        let fans = item.get("fans").and_then(Value::as_i64).unwrap_or(0);
        out.push(WechatSearchAccount {
            name,
            biz,
            ghid,
            wxid,
            owner_name,
            intro,
            avatar,
            week_articles,
            fans,
            source: "dajiala".to_string(),
        });
    }
    out
}

pub fn parse_mp_search_accounts(v: &Value) -> Vec<WechatSearchAccount> {
    let mut out = Vec::new();
    let Some(list) = v.get("list").and_then(Value::as_array) else {
        return out;
    };
    for item in list {
        let name = item
            .get("nickname")
            .and_then(Value::as_str)
            .map(html_unescape_basic)
            .unwrap_or_default();
        let biz = item
            .get("fakeid")
            .and_then(Value::as_str)
            .map(|s| s.trim().to_string())
            .unwrap_or_default();
        if name.is_empty() || biz.is_empty() {
            continue;
        }
        let wxid = item
            .get("alias")
            .and_then(Value::as_str)
            .map(|s| s.trim().to_string())
            .unwrap_or_default();
        let intro = item
            .get("signature")
            .and_then(Value::as_str)
            .map(html_unescape_basic)
            .unwrap_or_default();
        let avatar = item
            .get("round_head_img")
            .and_then(Value::as_str)
            .map(upgrade_https)
            .filter(|s| !s.is_empty());
        let service_type = item.get("service_type").and_then(Value::as_i64).unwrap_or(0);
        let owner_name = if service_type == 2 {
            "服务号".to_string()
        } else {
            String::new()
        };
        out.push(WechatSearchAccount {
            name,
            biz,
            ghid: String::new(),
            wxid,
            owner_name,
            intro,
            avatar,
            week_articles: 0,
            fans: 0,
            source: "mp".to_string(),
        });
    }
    out
}

async fn search_wechat_accounts_mp(
    state: &SipState,
    kw: &str,
    limit: usize,
) -> Result<Vec<WechatSearchAccount>> {
    let Some((cookie, token)) = get_wechat_mp_credentials(state) else {
        return Err(anyhow!("未登录微信公众平台"));
    };
    enforce_wechat_pacing().await?;
    let safe_limit = limit.clamp(1, 10);
    let referer = format!(
        "https://mp.weixin.qq.com/cgi-bin/appmsg?t=media/appmsg_edit_v2&action=edit&isNew=1&type=77&token={}&lang=zh_CN",
        urlencoding::encode(&token)
    );
    let url = format!(
        "https://mp.weixin.qq.com/cgi-bin/searchbiz?action=search_biz&begin=0&count={}&query={}&token={}&lang=zh_CN&f=json&ajax=1",
        safe_limit,
        urlencoding::encode(kw),
        urlencoding::encode(&token)
    );
    let resp = state
        .http()
        .get(&url)
        .header("User-Agent", DESKTOP_UA)
        .header("Referer", &referer)
        .header("Origin", "https://mp.weixin.qq.com")
        .header("Accept", "application/json, text/javascript, */*; q=0.01")
        .header("Cookie", &cookie)
        .header("X-Requested-With", "XMLHttpRequest")
        .timeout(Duration::from_secs(15))
        .send()
        .await
        .map_err(|e| anyhow!("微信公众平台搜索失败：{e}"))?;
    let status = resp.status();
    let text = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        return Err(anyhow!("微信公众平台搜索返回 HTTP {}", status.as_u16()));
    }
    let val: Value = serde_json::from_str(&text)
        .map_err(|_| anyhow!("微信公众平台搜索返回非 JSON 响应"))?;
    let (ret, err_msg) = parse_wechat_mp_ret(&val);
    check_wechat_ret_error(ret, &err_msg)?;
    Ok(parse_mp_search_accounts(&val))
}

pub async fn search_wechat_accounts(
    state: &SipState,
    keyword: &str,
    limit: usize,
) -> Result<(Vec<WechatSearchAccount>, bool, Option<f64>, String)> {
    let kw = keyword.trim();
    if kw.is_empty() {
        return Ok((Vec::new(), true, None, String::new()));
    }
    let safe_limit = limit.clamp(1, 10);
    let cache_key = format!("{}|{safe_limit}", kw.to_lowercase());
    {
        let cache = WECHAT_SEARCH_CACHE.lock();
        if let Some((ts, cached)) = cache.get(&cache_key) {
            if ts.elapsed() < Duration::from_secs(SEARCH_CACHE_TTL_SECS) {
                let src = cached
                    .first()
                    .map(|a| a.source.clone())
                    .unwrap_or_default();
                return Ok((cached.clone(), true, None, src));
            }
        }
    }

    // Track 1: Free official WeChat MP searchbiz (¥0, returns avatar + intro + fakeid)
    let mut mp_err: Option<anyhow::Error> = None;
    if get_wechat_mp_credentials(state).is_some() {
        match search_wechat_accounts_mp(state, kw, safe_limit).await {
            Ok(accounts) => {
                let mut cache = WECHAT_SEARCH_CACHE.lock();
                cache.retain(|_, (ts, _)| ts.elapsed() < Duration::from_secs(SEARCH_CACHE_TTL_SECS));
                cache.insert(cache_key, (Instant::now(), accounts.clone()));
                return Ok((accounts, false, None, "mp".to_string()));
            }
            Err(e) => {
                mp_err = Some(e);
            }
        }
    }

    // Track 2: Dajiala wx_account/search capped to `size = safe_limit` (default 5 -> max ¥1.00 instead of ¥4.00)
    let Some((key, verifycode)) = get_dajiala_credentials(state) else {
        if let Some(e) = mp_err {
            return Err(e);
        }
        return Err(anyhow!(
            "尚未登录微信公众平台或配置极致了 API Key，请前往「设置 › 社交平台 › 公众号」配置后再搜索"
        ));
    };

    let resp = state
        .http()
        .post(DAJIALA_ACCOUNT_SEARCH_URL)
        .header("User-Agent", DESKTOP_UA)
        .json(&json!({
            "keyword": kw,
            "page": 1,
            "size": safe_limit,
            "mode": 1,
            "key": key,
            "verifycode": verifycode,
        }))
        .timeout(Duration::from_secs(20))
        .send()
        .await
        .map_err(|e| anyhow!("搜索公众号失败：{e}"))?;

    let status = resp.status();
    let text = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        return Err(anyhow!("极致了搜索接口返回 HTTP {}", status.as_u16()));
    }
    let val: Value = serde_json::from_str(&text)
        .map_err(|_| anyhow!("极致了搜索接口返回非 JSON 响应"))?;
    let code = val.get("code").and_then(Value::as_i64).unwrap_or(-1);
    if code != 0 {
        let msg = val.get("msg").and_then(Value::as_str).unwrap_or("未知错误");
        return Err(anyhow!("极致了搜索失败（code={code}）：{msg}"));
    }
    let remain = val.get("remain_money").and_then(Value::as_f64);
    let mut accounts = parse_dajiala_search_accounts(&val);
    if accounts.len() > safe_limit {
        accounts.truncate(safe_limit);
    }
    {
        let mut cache = WECHAT_SEARCH_CACHE.lock();
        cache.retain(|_, (ts, _)| ts.elapsed() < Duration::from_secs(SEARCH_CACHE_TTL_SECS));
        cache.insert(cache_key, (Instant::now(), accounts.clone()));
    }
    Ok((accounts, false, remain, "dajiala".to_string()))
}

pub fn parse_dajiala_search_articles(v: &Value) -> Vec<WechatSearchArticle> {
    let mut out = Vec::new();
    let Some(list) = v.get("data").and_then(Value::as_array) else {
        return out;
    };
    for item in list {
        let title = item
            .get("title")
            .and_then(Value::as_str)
            .map(html_unescape_basic)
            .unwrap_or_default();
        let url = item
            .get("url")
            .or_else(|| item.get("short_link"))
            .and_then(Value::as_str)
            .map(upgrade_https)
            .unwrap_or_default();
        if title.is_empty() || url.is_empty() {
            continue;
        }
        let summary = item
            .get("content")
            .or_else(|| item.get("digest"))
            .and_then(Value::as_str)
            .map(html_unescape_basic)
            .unwrap_or_default();
        let cover = item
            .get("avatar")
            .or_else(|| item.get("cover_url"))
            .and_then(Value::as_str)
            .map(upgrade_https)
            .filter(|s| !s.is_empty());
        let wx_name = item
            .get("wx_name")
            .and_then(Value::as_str)
            .map(html_unescape_basic)
            .unwrap_or_default();
        let ghid = item
            .get("ghid")
            .and_then(Value::as_str)
            .map(|s| s.trim().to_string())
            .unwrap_or_default();
        let ts_sec = item
            .get("publish_time")
            .and_then(Value::as_i64)
            .or_else(|| item.get("update_time").and_then(Value::as_i64))
            .unwrap_or(0);
        let read_count = item.get("read").and_then(Value::as_i64).unwrap_or(0);
        let praise_count = item.get("praise").and_then(Value::as_i64).unwrap_or(0);
        out.push(WechatSearchArticle {
            title,
            url,
            summary,
            cover,
            wx_name,
            ghid,
            published_ts: ts_sec.saturating_mul(1000),
            read_count,
            praise_count,
        });
    }
    out
}

pub async fn search_wechat_articles(
    state: &SipState,
    keyword: &str,
) -> Result<(Vec<WechatSearchArticle>, bool, Option<f64>)> {
    let kw = keyword.trim();
    if kw.is_empty() {
        return Ok((Vec::new(), true, None));
    }
    let cache_key = kw.to_lowercase();
    {
        let cache = WECHAT_ARTICLE_SEARCH_CACHE.lock();
        if let Some((ts, cached)) = cache.get(&cache_key) {
            if ts.elapsed() < Duration::from_secs(SEARCH_CACHE_TTL_SECS) {
                return Ok((cached.clone(), true, None));
            }
        }
    }
    let Some((key, verifycode)) = get_dajiala_credentials(state) else {
        return Err(anyhow!(
            "尚未配置极致了 API Key，请前往「设置 › 社交平台 › 公众号」配置后再搜索全网微信文章"
        ));
    };
    let resp = state
        .http()
        .post(DAJIALA_ARTICLE_SEARCH_URL)
        .header("User-Agent", DESKTOP_UA)
        .json(&json!({
            "kw": kw,
            "any_kw": "",
            "ex_kw": "",
            "sort_type": 1,
            "mode": 1,
            "period": 30,
            "page": 1,
            "type": 1,
            "key": key,
            "verifycode": verifycode,
        }))
        .timeout(Duration::from_secs(20))
        .send()
        .await
        .map_err(|e| anyhow!("搜索微信文章失败：{e}"))?;
    let status = resp.status();
    let text = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        return Err(anyhow!("极致了文章搜索返回 HTTP {}", status.as_u16()));
    }
    let val: Value = serde_json::from_str(&text)
        .map_err(|_| anyhow!("极致了文章搜索返回非 JSON 响应"))?;
    let code = val.get("code").and_then(Value::as_i64).unwrap_or(-1);
    if code != 0 {
        let msg = val.get("msg").and_then(Value::as_str).unwrap_or("未知错误");
        return Err(anyhow!("极致了文章搜索失败（code={code}）：{msg}"));
    }
    let remain = val.get("remain_money").and_then(Value::as_f64);
    let articles = parse_dajiala_search_articles(&val);
    {
        let mut cache = WECHAT_ARTICLE_SEARCH_CACHE.lock();
        cache.retain(|_, (ts, _)| ts.elapsed() < Duration::from_secs(SEARCH_CACHE_TTL_SECS));
        cache.insert(cache_key, (Instant::now(), articles.clone()));
    }
    Ok((articles, false, remain))
}

async fn try_subscribe_bestblogs_free(
    state: &SipState,
    nickname: &str,
    custom_title: Option<&str>,
    group_name: Option<&str>,
    handle_hint: Option<String>,
    avatar_hint: Option<String>,
) -> Option<(PersonalFeed, usize)> {
    let (matched_name, rss_url) = crate::discovery::lookup_bestblogs_wechat_by_name(nickname)?;
    let resp = state
        .http()
        .get(&rss_url)
        .header("User-Agent", DESKTOP_UA)
        .timeout(Duration::from_secs(10))
        .send()
        .await
        .ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let body = resp.text().await.ok()?;
    let feed_id = format!("feed:{}", sha256_short(&rss_url.to_lowercase()));
    let (parsed_title, site_url, articles) =
        parse_feed_xml(&feed_id, &rss_url, &matched_name, &body).ok()?;
    if articles.is_empty() {
        return None;
    }
    let final_title = custom_title
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from)
        .unwrap_or_else(|| {
            if !matched_name.is_empty() {
                matched_name
            } else {
                parsed_title
            }
        });
    let now = chrono::Utc::now().timestamp_millis();
    let count = articles.len();
    let feed = PersonalFeed {
        id: feed_id,
        title: final_title,
        url: rss_url,
        group_name: group_name.unwrap_or("微信公众号").trim().to_string(),
        site_url,
        updated_at: now,
        last_error: None,
        unread_count: count as i64,
        feed_kind: "rss".to_string(),
        platform: "wechat".to_string(),
        handle: handle_hint.unwrap_or_default(),
        avatar_url: avatar_hint,
        created_at: now,
        article_count: count as i64,
        latest_published_ts: articles.iter().map(|a| a.published_ts).max().unwrap_or(0),
    };
    let mut db = state.rss_db.lock();
    db.upsert_personal_feed(&feed).ok()?;
    db.upsert_articles(&articles).ok()?;
    Some((feed, count))
}

/// Direct one-step subscribe by exact WeChat Official Account name (or ghid/biz/avatar):
/// Track 1: free BestBlogs 375-feed catalog (0 cost); Track 2: Dajiala post_history (~¥0.14).
pub async fn subscribe_wechat_by_name(
    state: &SipState,
    name: &str,
    biz_hint: Option<&str>,
    ghid_hint: Option<&str>,
    avatar_hint: Option<&str>,
    group_name: Option<&str>,
) -> Result<(PersonalFeed, usize)> {
    let clean_name = name.trim();
    if clean_name.is_empty() {
        return Err(anyhow!("请输入微信公众号名称"));
    }

    // Track 1: Free BestBlogs 375-feed lookup (0 cost, zero external probe when unmatched)
    if let Some(res) = try_subscribe_bestblogs_free(
        state,
        clean_name,
        Some(clean_name),
        group_name,
        ghid_hint
            .or(biz_hint)
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty()),
        avatar_hint.map(upgrade_https).filter(|s| !s.is_empty()),
    )
    .await
    {
        return Ok(res);
    }

    let provisional_id = format!("feed:wechat-tmp:{}", sha256_short(clean_name));
    let clean_biz_hint = biz_hint.map(str::trim).filter(|s| !s.is_empty());

    // Track 2: Free native mp.weixin.qq.com direct fetch when biz_hint + MP credentials exist
    let mut articles: Option<Vec<RssArticle>> = None;
    let mut native_err: Option<anyhow::Error> = None;
    if let Some(biz) = clean_biz_hint {
        if get_wechat_mp_credentials(state).is_some() {
            match fetch_mp_articles_native(state, &provisional_id, clean_name, biz, 5).await {
                Ok(list) if !list.is_empty() => articles = Some(list),
                Ok(_) => {}
                Err(e) => native_err = Some(e),
            }
        }
    }

    // Track 3: Dajiala post_history (~¥0.14) using ghid or nickname
    let mut articles = match articles {
        Some(list) => list,
        None => {
            if get_dajiala_credentials(state).is_none() {
                if let Some(e) = native_err {
                    return Err(e);
                }
                return Err(anyhow!(
                    "该公众号未收录在免费精选库中，请前往「设置 › 社交平台 › 公众号」扫码登录微信公众平台或配置极致了 API Key"
                ));
            }
            fetch_mp_articles_dajiala(state, &provisional_id, clean_name, None, ghid_hint).await?
        }
    };

    let resolved_biz = biz_hint
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from)
        .or_else(|| extract_biz_from_article_links(&articles))
        .unwrap_or_else(|| sha256_short(clean_name));

    let canonical_url = format!("{WECHAT_FEED_URL_PREFIX}{resolved_biz}");
    let feed_id = format!("feed:{}", sha256_short(&canonical_url.to_lowercase()));
    for a in &mut articles {
        a.source_id = feed_id.clone();
        a.id = format!("art:{}", sha256_short(&format!("{feed_id}::{}", a.link)));
    }
    let first_article_url = articles.first().map(|a| a.link.clone());
    let now = chrono::Utc::now().timestamp_millis();
    let count = articles.len();
    let feed = PersonalFeed {
        id: feed_id,
        title: clean_name.to_string(),
        url: canonical_url,
        group_name: group_name.unwrap_or("微信公众号").trim().to_string(),
        site_url: first_article_url,
        updated_at: now,
        last_error: None,
        unread_count: count as i64,
        feed_kind: "rss".to_string(),
        platform: "wechat".to_string(),
        handle: ghid_hint
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(String::from)
            .unwrap_or_else(|| resolved_biz.clone()),
        avatar_url: avatar_hint
            .map(upgrade_https)
            .filter(|s| !s.is_empty()),
        created_at: now,
        article_count: count as i64,
        latest_published_ts: articles.iter().map(|a| a.published_ts).max().unwrap_or(0),
    };
    let mut db = state.rss_db.lock();
    db.upsert_personal_feed(&feed)?;
    db.upsert_articles(&articles)?;
    Ok((feed, count))
}

fn build_rss_articles_from_mp(
    feed_id: &str,
    source_name: &str,
    items: Vec<MpRawArticle>,
) -> Vec<RssArticle> {
    let now_ms = chrono::Utc::now().timestamp_millis();
    let mut seen = std::collections::HashSet::new();
    let mut out = Vec::new();
    for item in items {
        if !seen.insert(item.link.clone()) {
            continue;
        }
        let pub_ts = if item.published_ts > 0 {
            item.published_ts
        } else {
            now_ms
        };
        let pub_str = chrono::DateTime::from_timestamp_millis(pub_ts)
            .map(|dt| dt.to_rfc3339())
            .unwrap_or_default();
        let id = format!("art:{}", sha256_short(&format!("{feed_id}::{}", item.link)));
        let summary = if item.digest.is_empty() {
            item.title.clone()
        } else {
            item.digest.clone()
        };
        let content_html = if item.digest.is_empty() {
            None
        } else {
            Some(format!("<p>{}</p>", html_escape_minimal(&item.digest)))
        };
        out.push(RssArticle {
            id,
            source_id: feed_id.to_string(),
            source_name: source_name.to_string(),
            origin: "personal".to_string(),
            title: item.title,
            summary,
            link: item.link,
            image: item.cover,
            published: if pub_str.is_empty() { None } else { Some(pub_str) },
            published_ts: pub_ts,
            content_html,
            reading_minutes: 3,
            ..RssArticle::default()
        });
    }
    out
}

fn html_escape_minimal(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
}

async fn fetch_mp_articles_native(
    state: &SipState,
    feed_id: &str,
    source_name: &str,
    biz: &str,
    count: usize,
) -> Result<Vec<RssArticle>> {
    let Some((cookie, token)) = get_wechat_mp_credentials(state) else {
        return Err(anyhow!(
            "未登录微信公众平台：该公众号暂未被免费桥接源收录，请先扫码登录个人订阅号后台（mp.weixin.qq.com）开启全网任意公众号直连，或在「设置 › 社交平台 › 公众号」配置自建桥接地址"
        ));
    };

    enforce_wechat_pacing().await?;

    let safe_count = count.clamp(1, 5);
    let referer = format!(
        "https://mp.weixin.qq.com/cgi-bin/appmsg?t=media/appmsg_edit_v2&action=edit&isNew=1&type=77&token={}&lang=zh_CN",
        urlencoding::encode(&token)
    );
    let client = state.http();

    // Primary: /cgi-bin/appmsg?action=list_ex with count=5 (matches official editor link picker)
    let list_url = format!(
        "https://mp.weixin.qq.com/cgi-bin/appmsg?action=list_ex&begin=0&count={}&fakeid={}&type=9&query=&token={}&lang=zh_CN&f=json&ajax=1",
        safe_count,
        urlencoding::encode(biz),
        urlencoding::encode(&token)
    );
    let mut primary_freq_limited = false;
    if let Ok(resp) = client
        .get(&list_url)
        .header("User-Agent", DESKTOP_UA)
        .header("Referer", &referer)
        .header("Origin", "https://mp.weixin.qq.com")
        .header("Accept", "application/json, text/javascript, */*; q=0.01")
        .header("Cookie", &cookie)
        .header("X-Requested-With", "XMLHttpRequest")
        .timeout(Duration::from_secs(15))
        .send()
        .await
    {
        if resp.status().is_success() {
            let text = resp.text().await.unwrap_or_default();
            if let Ok(val) = serde_json::from_str::<Value>(&text) {
                let (ret, err_msg) = parse_wechat_mp_ret(&val);
                if ret == 0 {
                    let items = parse_appmsg_list_ex_items(&val);
                    if !items.is_empty() {
                        return Ok(build_rss_articles_from_mp(feed_id, source_name, items));
                    }
                } else if ret == 200013 || err_msg.to_ascii_lowercase().contains("freq") {
                    // Don't immediately trip circuit; try fallback endpoint & WKWebView first
                    primary_freq_limited = true;
                } else {
                    check_wechat_ret_error(ret, &err_msg)?;
                }
            }
        }
    }

    // Fallback 1: /cgi-bin/appmsgpublish (publish history endpoint)
    enforce_wechat_pacing().await?;
    let publish_url = format!(
        "https://mp.weixin.qq.com/cgi-bin/appmsgpublish?sub=list&search_field=null&begin=0&count={}&query=&fakeid={}&type=101_1&free_publish_type=1&sub_action=list_ex&token={}&lang=zh_CN&f=json&ajax=1",
        safe_count,
        urlencoding::encode(biz),
        urlencoding::encode(&token)
    );
    let mut fallback_ret = -1i64;
    let mut fallback_err = String::new();
    if let Ok(resp2) = client
        .get(&publish_url)
        .header("User-Agent", DESKTOP_UA)
        .header("Referer", &referer)
        .header("Origin", "https://mp.weixin.qq.com")
        .header("Accept", "application/json, text/javascript, */*; q=0.01")
        .header("Cookie", &cookie)
        .header("X-Requested-With", "XMLHttpRequest")
        .timeout(Duration::from_secs(15))
        .send()
        .await
    {
        if resp2.status().is_success() {
            let text2 = resp2.text().await.unwrap_or_default();
            if let Ok(val2) = serde_json::from_str::<Value>(&text2) {
                let (ret2, err_msg2) = parse_wechat_mp_ret(&val2);
                fallback_ret = ret2;
                fallback_err = err_msg2.clone();
                if ret2 == 0 {
                    let items2 = parse_appmsgpublish_items(&val2);
                    if !items2.is_empty() {
                        return Ok(build_rss_articles_from_mp(feed_id, source_name, items2));
                    }
                } else if ret2 != 200013 && !err_msg2.to_ascii_lowercase().contains("freq") {
                    check_wechat_ret_error(ret2, &err_msg2)?;
                }
            }
        }
    }

    // Fallback 2 (macOS): Execute same-origin fetch() inside native WKWebView (authentic Safari TLS/Cookie session)
    if primary_freq_limited || fallback_ret == 200013 {
        let home_url = format!(
            "https://mp.weixin.qq.com/cgi-bin/home?t=home/index&lang=zh_CN&token={}",
            urlencoding::encode(&token)
        );
        let api_path = format!(
            "/cgi-bin/appmsg?action=list_ex&begin=0&count={}&fakeid={}&type=9&query=&token={}&lang=zh_CN&f=json&ajax=1",
            safe_count,
            urlencoding::encode(biz),
            urlencoding::encode(&token)
        );
        let js_expr = format!(
            "(() => {{ try {{ const xhr = new XMLHttpRequest(); xhr.open('GET', {path:?}, false); xhr.setRequestHeader('X-Requested-With', 'XMLHttpRequest'); xhr.send(null); return xhr.responseText || ''; }} catch (e) {{ return ''; }} }})()",
            path = api_path
        );
        let wk_raw = tokio::task::spawn_blocking(move || {
            crate::wk_cookies::fetch_page_via_wkwebview(&home_url, &js_expr, 12_000)
        })
        .await
        .ok()
        .flatten();
        if let Some(wk_val) = wk_raw {
            let parsed_opt = if let Some(s) = wk_val.as_str() {
                serde_json::from_str::<Value>(s).ok()
            } else {
                Some(wk_val)
            };
            if let Some(val3) = parsed_opt {
                let (ret3, _) = parse_wechat_mp_ret(&val3);
                if ret3 == 0 {
                    let items3 = parse_appmsg_list_ex_items(&val3);
                    if !items3.is_empty() {
                        return Ok(build_rss_articles_from_mp(feed_id, source_name, items3));
                    }
                }
            }
        }
    }

    if fallback_ret == 200013 || primary_freq_limited {
        check_wechat_ret_error(200013, "freq control")?;
    }
    if fallback_ret != 0 && fallback_ret != -1 {
        check_wechat_ret_error(fallback_ret, &fallback_err)?;
    }
    Err(anyhow!(
        "未能从微信公众平台拉取到该公众号的文章列表，请稍后重试或在设置中配置桥接源"
    ))
}

#[allow(dead_code)]
async fn try_probe_bridge_feed(
    state: &SipState,
    custom_bridge_base: &str,
    biz: &str,
    numeric_id: Option<&str>,
    fallback_title: &str,
) -> Option<(String, String, String, Option<String>, Vec<RssArticle>)> {
    let candidates = build_bridge_candidate_urls(custom_bridge_base, biz, numeric_id);
    for cand in candidates {
        let resp = match state
            .http()
            .get(&cand)
            .header("User-Agent", DESKTOP_UA)
            .timeout(Duration::from_secs(6))
            .send()
            .await
        {
            Ok(r) if r.status().is_success() => r,
            _ => continue,
        };
        let Ok(body) = resp.text().await else {
            continue;
        };
        let feed_id = format!("feed:{}", sha256_short(&cand.to_lowercase()));
        if let Ok((parsed_title, site_url, articles)) =
            parse_feed_xml(&feed_id, &cand, fallback_title, &body)
        {
            if !articles.is_empty() {
                return Some((feed_id, cand, parsed_title, site_url, articles));
            }
        }
    }
    None
}

/// Dual-track subscription entry for any `mp.weixin.qq.com/s/...` article URL or `wechat-mp://<biz>` URL.
pub async fn subscribe_wechat_url(
    state: &SipState,
    input_url: &str,
    custom_title: Option<&str>,
    group_name: Option<&str>,
) -> Result<(PersonalFeed, usize)> {
    let trimmed = input_url.trim();
    if let Some(raw_name) = trimmed
        .strip_prefix(WECHAT_NAME_URL_PREFIX)
        .or_else(|| trimmed.strip_prefix("WECHAT-NAME://"))
    {
        let decoded = urlencoding::decode(raw_name)
            .map(|c| c.into_owned())
            .unwrap_or_else(|_| raw_name.to_string());
        return subscribe_wechat_by_name(state, &decoded, None, None, None, group_name).await;
    }

    let meta = if let Some(biz) = parse_wechat_feed_biz(trimmed) {
        let numeric_id = decode_biz_to_numeric_id(&biz);
        WechatAccountMeta {
            nickname: custom_title
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(String::from)
                .unwrap_or_else(|| format!("公众号 {}", numeric_id.as_deref().unwrap_or(&biz))),
            biz,
            numeric_id,
            user_name: None,
            avatar_url: None,
            article_title: None,
        }
    } else {
        let html = fetch_feed_text(state, trimmed)
            .await
            .map_err(|e| anyhow!("无法读取微信公众号文章页：{e}"))?;
        extract_wechat_account_meta(&html, trimmed).ok_or_else(|| {
            anyhow!("未能从该微信链接中解析出公众号 biz 标识，请确认链接为公开可访问的公众号文章")
        })?
    };

    // Track 1: Free BestBlogs 375-feed catalog lookup by nickname (0 cost, no rss.t5t6.com / bridge probe)
    if let Some(res) = try_subscribe_bestblogs_free(
        state,
        &meta.nickname,
        custom_title,
        group_name,
        Some(meta.user_name.clone().unwrap_or_else(|| meta.biz.clone())),
        meta.avatar_url.clone(),
    )
    .await
    {
        return Ok(res);
    }

    let has_dajiala = get_dajiala_credentials(state).is_some();

    // Track 2 / Track 3: Direct Dajiala when configured, otherwise native mp.weixin.qq.com
    let canonical_url = format!("{WECHAT_FEED_URL_PREFIX}{}", meta.biz);
    let feed_id = format!("feed:{}", sha256_short(&canonical_url.to_lowercase()));
    let final_title = custom_title
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from)
        .unwrap_or_else(|| meta.nickname.clone());
    let article_url_opt = if trimmed.starts_with("http://") || trimmed.starts_with("https://") {
        Some(trimmed)
    } else {
        None
    };

    let articles = if has_dajiala {
        fetch_mp_articles_dajiala(
            state,
            &feed_id,
            &final_title,
            article_url_opt,
            meta.user_name.as_deref(),
        )
        .await?
    } else {
        fetch_mp_articles_native(state, &feed_id, &final_title, &meta.biz, 5).await?
    };
    let now = chrono::Utc::now().timestamp_millis();
    let count = articles.len();
    let feed = PersonalFeed {
        id: feed_id,
        title: final_title,
        url: canonical_url,
        group_name: group_name.unwrap_or("微信公众号").trim().to_string(),
        site_url: Some(trimmed.to_string()),
        updated_at: now,
        last_error: None,
        unread_count: count as i64,
        feed_kind: "rss".to_string(),
        platform: "wechat".to_string(),
        handle: meta.user_name.unwrap_or_else(|| meta.biz.clone()),
        avatar_url: meta.avatar_url,
        created_at: now,
        article_count: count as i64,
        latest_published_ts: articles.iter().map(|a| a.published_ts).max().unwrap_or(0),
    };
    let mut db = state.rss_db.lock();
    db.upsert_personal_feed(&feed)?;
    db.upsert_articles(&articles)?;
    Ok((feed, count))
}

pub async fn refresh_wechat_feed(state: &SipState, feed: &PersonalFeed) -> Result<(usize, usize)> {
    let biz = parse_wechat_feed_biz(&feed.url)
        .ok_or_else(|| anyhow!("无效的微信直连订阅地址：{}", feed.url))?;
    let fetched = if get_dajiala_credentials(state).is_some() {
        let ghid_opt = if feed.handle.starts_with("gh_") {
            Some(feed.handle.as_str())
        } else {
            None
        };
        fetch_mp_articles_dajiala(
            state,
            &feed.id,
            &feed.title,
            feed.site_url.as_deref(),
            ghid_opt,
        )
        .await
    } else {
        fetch_mp_articles_native(state, &feed.id, &feed.title, &biz, 5).await
    };
    match fetched {
        Ok(articles) => {
            let count = articles.len();
            let mut db = state.rss_db.lock();
            let added = db.upsert_articles(&articles)?;
            db.set_personal_feed_error(&feed.id, None)?;
            Ok((count, added))
        }
        Err(e) => {
            let msg = e.to_string();
            let _ = state
                .rss_db
                .lock()
                .set_personal_feed_error(&feed.id, Some(&msg));
            Err(e)
        }
    }
}

pub async fn test_dajiala_connection(state: &SipState) -> Result<Value> {
    let started = Instant::now();
    let Some((key, verifycode)) = get_dajiala_credentials(state) else {
        return Ok(json!({
            "ok": false,
            "platform": "wechat_dajiala",
            "ms": 0,
            "message": "尚未配置极致了 API Key"
        }));
    };
    let resp = state
        .http()
        .post(DAJIALA_REMAIN_MONEY_URL)
        .header("User-Agent", DESKTOP_UA)
        .json(&json!({ "key": key, "verifycode": verifycode }))
        .timeout(Duration::from_secs(12))
        .send()
        .await;
    let latency = started.elapsed().as_millis() as u64;
    match resp {
        Ok(r) if r.status().is_success() => {
            let text = r.text().await.unwrap_or_default();
            if let Ok(val) = serde_json::from_str::<Value>(&text) {
                let code = val.get("code").and_then(Value::as_i64).unwrap_or(-1);
                if code == 0 {
                    let remain = val
                        .get("remain_money")
                        .and_then(Value::as_f64)
                        .unwrap_or(0.0);
                    return Ok(json!({
                        "ok": true,
                        "platform": "wechat_dajiala",
                        "ms": latency,
                        "remainMoney": remain,
                        "message": format!("极致了 API 有效（免费查余额），当前余额 ¥{remain:.2}")
                    }));
                }
                let msg = val
                    .get("msg")
                    .and_then(Value::as_str)
                    .unwrap_or("Key 或附加码无效");
                return Ok(json!({
                    "ok": false,
                    "platform": "wechat_dajiala",
                    "ms": latency,
                    "message": format!("极致了返回错误（code={code}）：{msg}")
                }));
            }
            Ok(json!({
                "ok": false,
                "platform": "wechat_dajiala",
                "ms": latency,
                "message": "极致了返回非 JSON 响应"
            }))
        }
        Ok(r) => Ok(json!({
            "ok": false,
            "platform": "wechat_dajiala",
            "ms": latency,
            "message": format!("HTTP {}", r.status().as_u16())
        })),
        Err(e) => Ok(json!({
            "ok": false,
            "platform": "wechat_dajiala",
            "ms": latency,
            "message": format!("连接失败：{e}")
        })),
    }
}

pub async fn test_wechat_mp_connection(state: &SipState) -> Result<Value> {
    let started = Instant::now();
    let Some((cookie, token)) = get_wechat_mp_credentials(state) else {
        return Ok(json!({
            "ok": false,
            "platform": "wechat",
            "ms": 0,
            "message": "尚未登录微信公众平台（mp.weixin.qq.com），点击上方「一键登录」用个人订阅号扫码即可开启全网公众号直连"
        }));
    };
    // Lightweight session check against /cgi-bin/home (does NOT consume searchbiz/appmsg rate-limit quota)
    let home_url = format!(
        "https://mp.weixin.qq.com/cgi-bin/home?t=home/index&lang=zh_CN&token={}",
        urlencoding::encode(&token)
    );
    let resp = state
        .http()
        .get(&home_url)
        .header("User-Agent", DESKTOP_UA)
        .header("Cookie", &cookie)
        .timeout(Duration::from_secs(12))
        .send()
        .await;
    let latency = started.elapsed().as_millis() as u64;
    match resp {
        Ok(r) if r.status().is_success() => {
            let final_url = r.url().to_string();
            let text = r.text().await.unwrap_or_default();
            let valid = final_url.contains("cgi-bin/home")
                && (text.contains(&token) || text.contains("weui-desktop") || text.contains("cgi-bin/appmsg"));
            if valid {
                reset_wechat_circuit();
                return Ok(json!({
                    "ok": true,
                    "platform": "wechat",
                    "ms": latency,
                    "message": "微信公众平台登录态有效（0 频控校验），可粘贴任意公众号文章链接一键订阅"
                }));
            }
            Ok(json!({
                "ok": false,
                "platform": "wechat",
                "ms": latency,
                "message": "微信公众平台登录态已过期，请点击「重新扫码登录」"
            }))
        }
        Ok(r) => Ok(json!({
            "ok": false,
            "platform": "wechat",
            "ms": latency,
            "message": format!("HTTP {}，请检查网络或重新登录", r.status().as_u16())
        })),
        Err(e) => Ok(json!({
            "ok": false,
            "platform": "wechat",
            "ms": latency,
            "message": format!("连接失败：{e}")
        })),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decodes_biz_to_numeric_id() {
        assert_eq!(
            decode_biz_to_numeric_id("MjM5OTAzMjg0MA==").as_deref(),
            Some("2399032840")
        );
        assert_eq!(
            decode_biz_to_numeric_id("MjM5OTAzMjg0MA%3D%3D").as_deref(),
            Some("2399032840")
        );
        assert_eq!(decode_biz_to_numeric_id("not-a-number"), None);
    }

    #[test]
    fn extracts_meta_from_wechat_article_html() {
        let html = r#"
            <meta property="og:title" content="超级网红尝试做游戏，把AI给整崩溃了" />
            <script>
              var biz = "MjM5OTAzMjg0MA==" || "";
              var user_name = "gh_a22681009eac";
              var nickname = htmlDecode("机核");
              var round_head_img = "http://mmbiz.qpic.cn/mmbiz_png/abc/0?wx_fmt=png";
            </script>
        "#;
        let meta = extract_wechat_account_meta(
            html,
            "https://mp.weixin.qq.com/s/0s7K2A7fKfSjiTEpF5emGw",
        )
        .expect("should parse metadata");
        assert_eq!(meta.biz, "MjM5OTAzMjg0MA==");
        assert_eq!(meta.numeric_id.as_deref(), Some("2399032840"));
        assert_eq!(meta.nickname, "机核");
        assert_eq!(meta.user_name.as_deref(), Some("gh_a22681009eac"));
        assert_eq!(
            meta.avatar_url.as_deref(),
            Some("https://mmbiz.qpic.cn/mmbiz_png/abc/0?wx_fmt=png")
        );
    }

    #[test]
    fn builds_bridge_candidates_with_custom_and_default() {
        let urls = build_bridge_candidate_urls(
            "http://127.0.0.1:8001",
            "MjM5OTAzMjg0MA==",
            Some("2399032840"),
        );
        assert!(urls.contains(&"http://127.0.0.1:8001/feeds/MP_WXS_2399032840.atom".to_string()));
        assert!(urls.contains(&"http://127.0.0.1:8001/feed/MjM5OTAzMjg0MA==.rss".to_string()));
        assert!(urls.contains(&"https://rss.t5t6.com/weread/MP_WXS_2399032840.xml".to_string()));
    }

    #[test]
    fn parses_appmsgpublish_payload() {
        let inner = json!({
            "sent_info": { "time": 1734400000 },
            "appmsgex": [{
                "title": "测试文章 &amp; 标题",
                "link": "http://mp.weixin.qq.com/s?__biz=MjM5OTAzMjg0MA==&mid=1",
                "digest": "摘要内容",
                "cover": "http://mmbiz.qpic.cn/cover.jpg",
                "update_time": 1734400100
            }]
        });
        let page = json!({
            "publish_list": [{ "publish_info": inner.to_string() }]
        });
        let resp = json!({
            "base_resp": { "ret": 0, "err_msg": "ok" },
            "publish_page": page.to_string()
        });
        let items = parse_appmsgpublish_items(&resp);
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].title, "测试文章 & 标题");
        assert_eq!(
            items[0].link,
            "https://mp.weixin.qq.com/s?__biz=MjM5OTAzMjg0MA==&mid=1"
        );
        assert_eq!(items[0].published_ts, 1734400100_000);
    }

    #[test]
    fn parses_dajiala_history_payload() {
        let resp = json!({
            "code": 0,
            "cost_money": 0.14,
            "remain_money": 50.86,
            "data": [{
                "position": 1,
                "url": "https://mp.weixin.qq.com/s?__biz=MjM5OTAzMjg0MA==&mid=2650614113&idx=1",
                "post_time": 1797509720,
                "cover_url": "http://mmbiz.qpic.cn/mmbiz_jpg/abc/640",
                "digest": "OpenAI还送上了无限Token？",
                "title": "超级网红尝试做游戏，把AI给整崩溃了"
            }]
        });
        let items = parse_dajiala_history_items(&resp);
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].title, "超级网红尝试做游戏，把AI给整崩溃了");
        assert_eq!(items[0].published_ts, 1797509720_000);
        assert_eq!(
            items[0].cover.as_deref(),
            Some("https://mmbiz.qpic.cn/mmbiz_jpg/abc/640")
        );
    }

    #[test]
    fn parses_mp_and_dajiala_search_accounts_with_intro() {
        let mp_resp = json!({
            "base_resp": { "ret": 0, "err_msg": "ok" },
            "list": [{
                "nickname": "杨攀同学",
                "fakeid": "MzA5OTAzMjg0MA==",
                "alias": "yangpan_ai",
                "round_head_img": "http://mmbiz.qpic.cn/head.jpg",
                "signature": "记录 AI 产品与独立开发思考",
                "service_type": 1
            }]
        });
        let mp_list = parse_mp_search_accounts(&mp_resp);
        assert_eq!(mp_list.len(), 1);
        assert_eq!(mp_list[0].name, "杨攀同学");
        assert_eq!(mp_list[0].intro, "记录 AI 产品与独立开发思考");
        assert_eq!(mp_list[0].source, "mp");
        assert_eq!(mp_list[0].avatar.as_deref(), Some("https://mmbiz.qpic.cn/head.jpg"));

        let dj_resp = json!({
            "code": 0,
            "data": [{
                "name": "杨攀同学",
                "biz": "MzA5OTAzMjg0MA==",
                "ghid": "gh_abc123",
                "wxid": "yangpan_ai",
                "owner_name": "个人",
                "intro": "分享 AI 工具实测",
                "avatar": "http://mmbiz.qpic.cn/dj.jpg",
                "week_articles": 4,
                "fans": 12000
            }]
        });
        let dj_list = parse_dajiala_search_accounts(&dj_resp);
        assert_eq!(dj_list.len(), 1);
        assert_eq!(dj_list[0].intro, "分享 AI 工具实测");
        assert_eq!(dj_list[0].source, "dajiala");
    }
}
