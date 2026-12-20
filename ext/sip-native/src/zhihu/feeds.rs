/**
 * [INPUT]: depends on super::{html_escape, json_id_str, normalize_zhihu_html, is_usable_zhihu_image, wk_fetch_zhihu, zhihu_get_json, ZhihuSingleTarget}, state::SipState, rss_db::RssArticle, rss_api::sha256_short, social::{get_secret, make_post_title, plain_social_text_to_html, proxy_if_needed, strip_tags_keep_breaks, SocialPostMeta, KEY_ZHIHU_COOKIE}, serde_json, tokio
 * [OUTPUT]: exports fetch_zhihu_person (answers + articles + pins merged newest-first), fetch_zhihu_column (preserves column title & per-post author), and clip_zhihu_single_post (answer/article/pin direct API + WKWebView fallback + preview cache)
 * [POS]: Zhihu feed & single-post extraction module inside ext/sip-native/src/zhihu
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
use super::{
    html_escape, is_usable_zhihu_image, json_id_str, normalize_zhihu_html, wk_fetch_zhihu,
    zhihu_get_json, ZhihuSingleTarget,
};
use crate::rss_api::sha256_short;
use crate::rss_db::RssArticle;
use crate::social::{
    get_secret, make_post_title, plain_social_text_to_html,
    proxy_if_needed, strip_tags_keep_breaks, SocialPostMeta, KEY_ZHIHU_COOKIE,
};
use crate::state::SipState;
use anyhow::{anyhow, Result};
use serde_json::{json, Value};
use std::collections::HashSet;

const ZHIHU_WK_FEED_JS: &str = r##"(() => {
  try {
    const el = document.getElementById("js-initialData");
    if (!el) return JSON.stringify({ ready: false });
    const data = JSON.parse(el.textContent || "{}");
    const ent = (data.initialState && data.initialState.entities) || {};
    return JSON.stringify({
      ready: true,
      users: ent.users || {},
      answers: ent.answers || {},
      articles: ent.articles || {},
      pins: ent.pins || {},
      columns: ent.columns || {},
      questions: ent.questions || {}
    });
  } catch { return JSON.stringify({ ready: false }); }
})()"##;

const ZHIHU_WK_SINGLE_POST_JS: &str = r##"(() => {
  try {
    const out = { ready: false, url: location.href || "" };
    const el = document.getElementById("js-initialData");
    if (el) {
      const ent = ((JSON.parse(el.textContent || "{}").initialState || {}).entities) || {};
      const pick = (o) => (o && typeof o === "object" ? Object.values(o).find(Boolean) || null : null);
      out.answer = pick(ent.answers);
      out.article = pick(ent.articles);
      out.pin = pick(ent.pins);
      out.question = pick(ent.questions);
    }
    if (!out.answer && !out.article && !out.pin) {
      const qTitle = document.querySelector("h1.QuestionHeader-title, h1.Post-Title");
      const bodyEl = document.querySelector(".RichContent-inner, .Post-RichTextContainer, .PinItem-content-originpin");
      const authorEl = document.querySelector(".AuthorInfo-name a, .UserLink-link");
      if (bodyEl && (bodyEl.innerHTML || "").trim().length > 0) {
        out.dom = {
          title: qTitle ? (qTitle.textContent || "").trim() : (document.title || "").trim(),
          html: bodyEl.innerHTML,
          authorName: authorEl ? (authorEl.textContent || "").trim() : "",
          authorHref: authorEl ? (authorEl.getAttribute("href") || "") : ""
        };
      }
    }
    if (out.answer || out.article || out.pin || out.dom) out.ready = true;
    return JSON.stringify(out);
  } catch { return JSON.stringify({ ready: false }); }
})()"##;

fn author_from_obj(
    state: &SipState,
    obj: &Value,
    fallback_name: &str,
    fallback_avatar: Option<&str>,
) -> (String, Option<String>, Option<String>) {
    let name = obj
        .pointer("/author/name")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(fallback_name)
        .to_string();
    let avatar = obj
        .pointer("/author/avatar_url")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .map(|u| proxy_if_needed(state, u))
        .or_else(|| fallback_avatar.map(String::from));
    let token = obj
        .pointer("/author/url_token")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from);
    (name, avatar, token)
}

#[allow(clippy::too_many_arguments)]
fn build_zhihu_rss_article(
    state: &SipState,
    feed_id: &str,
    stable_id: String,
    source_name: String,
    handle: &str,
    title: String,
    link: String,
    raw_html: &str,
    ts_sec: i64,
    likes: i64,
    replies: i64,
    author_name: String,
    author_avatar: Option<String>,
    cover_override: Option<String>,
    kind_label: &str,
) -> RssArticle {
    let (normalized_html, mut images, links) = normalize_zhihu_html(state, raw_html);
    if let Some(ref cov) = cover_override {
        let p = proxy_if_needed(state, cov);
        if is_usable_zhihu_image(&p) && !images.contains(&p) {
            images.insert(0, p);
        }
    }
    let plain = strip_tags_keep_breaks(&normalized_html);
    let final_title = if !title.trim().is_empty() {
        title.trim().to_string()
    } else {
        make_post_title(&plain, &author_name)
    };
    let content_html = if !normalized_html.trim().is_empty() {
        normalized_html
    } else {
        plain_social_text_to_html(&plain)
    };
    let meta = SocialPostMeta {
        platform: "zhihu".to_string(),
        author: author_name,
        handle: handle.to_string(),
        avatar: author_avatar,
        images: images.clone(),
        link_card: links.first().cloned(),
        links,
        likes,
        replies,
        ..Default::default()
    };
    RssArticle {
        id: stable_id,
        source_id: feed_id.to_string(),
        source_name,
        origin: "social".to_string(),
        title: final_title,
        title_zh: None,
        summary: plain.chars().take(280).collect(),
        link,
        image: images.first().cloned(),
        audio_url: None,
        video_url: None,
        published: chrono::DateTime::<chrono::Utc>::from_timestamp(ts_sec, 0).map(|d| d.to_rfc3339()),
        published_ts: ts_sec * 1000,
        content_html: Some(content_html),
        rewrite_title: None,
        rewrite_body: None,
        translation_md: None,
        is_read: false,
        is_bookmarked: false,
        has_rewrite: false,
        has_translation: false,
        local_path: None,
        labels: vec!["知乎".to_string(), kind_label.to_string()],
        doc_note: None,
        triage_status: String::new(),
        reading_minutes: ((plain.chars().count() / 350).max(1)) as i32,
        highlight_count: 0,
        social_meta_json: serde_json::to_string(&meta).ok(),
    }
}

fn parse_zhihu_answer_obj(
    state: &SipState,
    feed_id: &str,
    obj: &Value,
    handle: &str,
    fallback_name: &str,
    fallback_avatar: Option<&str>,
    source_override: Option<&str>,
    question_override: Option<&str>,
) -> Option<RssArticle> {
    let id = json_id_str(obj.get("id")?)?;
    let q_title = question_override
        .map(String::from)
        .or_else(|| obj.pointer("/question/title").and_then(Value::as_str).map(String::from))
        .unwrap_or_default();
    let link = match obj.pointer("/question/id").and_then(json_id_str) {
        Some(qid) => format!("https://www.zhihu.com/question/{qid}/answer/{id}"),
        None => format!("https://www.zhihu.com/answer/{id}"),
    };
    let raw_html = obj
        .get("content")
        .or_else(|| obj.get("excerpt"))
        .and_then(Value::as_str)
        .unwrap_or("");
    let ts_sec = obj
        .get("updated_time")
        .or_else(|| obj.get("created_time"))
        .and_then(Value::as_i64)
        .unwrap_or_else(|| chrono::Utc::now().timestamp());
    let likes = obj.get("voteup_count").and_then(Value::as_i64).unwrap_or(0);
    let replies = obj.get("comment_count").and_then(Value::as_i64).unwrap_or(0);
    let (a_name, a_av, _) = author_from_obj(state, obj, fallback_name, fallback_avatar);
    let src_name = source_override.unwrap_or(&a_name).to_string();
    Some(build_zhihu_rss_article(
        state,
        feed_id,
        format!("social:zhihu:answer:{id}"),
        src_name,
        handle,
        q_title,
        link,
        raw_html,
        ts_sec,
        likes,
        replies,
        a_name,
        a_av,
        None,
        "回答",
    ))
}

fn parse_zhihu_article_obj(
    state: &SipState,
    feed_id: &str,
    obj: &Value,
    handle: &str,
    fallback_name: &str,
    fallback_avatar: Option<&str>,
    source_override: Option<&str>,
) -> Option<RssArticle> {
    let id = json_id_str(obj.get("id")?)?;
    let title = obj.get("title").and_then(Value::as_str).unwrap_or("").to_string();
    let raw_html = obj
        .get("content")
        .or_else(|| obj.get("excerpt"))
        .and_then(Value::as_str)
        .unwrap_or("");
    let ts_sec = obj
        .get("updated")
        .or_else(|| obj.get("created"))
        .and_then(Value::as_i64)
        .unwrap_or_else(|| chrono::Utc::now().timestamp());
    let likes = obj.get("voteup_count").and_then(Value::as_i64).unwrap_or(0);
    let replies = obj.get("comment_count").and_then(Value::as_i64).unwrap_or(0);
    let cover = obj
        .get("image_url")
        .or_else(|| obj.get("title_image"))
        .and_then(Value::as_str)
        .map(String::from);
    let (a_name, a_av, _) = author_from_obj(state, obj, fallback_name, fallback_avatar);
    let src_name = source_override.unwrap_or(&a_name).to_string();
    Some(build_zhihu_rss_article(
        state,
        feed_id,
        format!("social:zhihu:article:{id}"),
        src_name,
        handle,
        title,
        format!("https://zhuanlan.zhihu.com/p/{id}"),
        raw_html,
        ts_sec,
        likes,
        replies,
        a_name,
        a_av,
        cover,
        "专栏文章",
    ))
}

fn render_pin_content_html(obj: &Value) -> String {
    if let Some(arr) = obj.get("content").and_then(Value::as_array) {
        let mut parts = Vec::new();
        for seg in arr {
            match seg.get("type").and_then(Value::as_str).unwrap_or("") {
                "text" => {
                    if let Some(txt) = seg.get("content").and_then(Value::as_str).filter(|s| !s.trim().is_empty()) {
                        parts.push(txt.to_string());
                    }
                }
                "image" => {
                    if let Some(u) = seg.get("url").and_then(Value::as_str) {
                        parts.push(format!(r#"<p><img src="{}" /></p>"#, html_escape(u)));
                    }
                }
                "link" => {
                    let u = seg.get("url").and_then(Value::as_str).unwrap_or("");
                    let t = seg.get("title").and_then(Value::as_str).unwrap_or(u);
                    if u.starts_with("http") {
                        parts.push(format!(r#"<p><a class="link-card" href="{}">{}</a></p>"#, html_escape(u), html_escape(t)));
                    }
                }
                _ => {}
            }
        }
        return parts.join("\n");
    }
    obj.get("excerpt_title")
        .or_else(|| obj.get("content_html"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string()
}

fn parse_zhihu_pin_obj(
    state: &SipState,
    feed_id: &str,
    obj: &Value,
    handle: &str,
    fallback_name: &str,
    fallback_avatar: Option<&str>,
    source_override: Option<&str>,
) -> Option<RssArticle> {
    let id = json_id_str(obj.get("id")?)?;
    let raw_html = render_pin_content_html(obj);
    if raw_html.trim().is_empty() {
        return None;
    }
    let ts_sec = obj
        .get("updated")
        .or_else(|| obj.get("created"))
        .and_then(Value::as_i64)
        .unwrap_or_else(|| chrono::Utc::now().timestamp());
    let likes = obj
        .get("like_count")
        .or_else(|| obj.get("reaction_count"))
        .and_then(Value::as_i64)
        .unwrap_or(0);
    let replies = obj.get("comment_count").and_then(Value::as_i64).unwrap_or(0);
    let (a_name, a_av, _) = author_from_obj(state, obj, fallback_name, fallback_avatar);
    let src_name = source_override.unwrap_or(&a_name).to_string();
    Some(build_zhihu_rss_article(
        state,
        feed_id,
        format!("social:zhihu:pin:{id}"),
        src_name,
        handle,
        String::new(),
        format!("https://www.zhihu.com/pin/{id}"),
        &raw_html,
        ts_sec,
        likes,
        replies,
        a_name,
        a_av,
        None,
        "想法",
    ))
}

fn parse_zhihu_mixed_entity(
    state: &SipState,
    feed_id: &str,
    obj: &Value,
    handle: &str,
    fallback_name: &str,
    fallback_avatar: Option<&str>,
    source_override: Option<&str>,
) -> Option<RssArticle> {
    let target = obj.get("target").unwrap_or(obj);
    let kind = target.get("type").and_then(Value::as_str).unwrap_or("");
    if kind == "article" {
        parse_zhihu_article_obj(state, feed_id, target, handle, fallback_name, fallback_avatar, source_override)
    } else if kind == "pin" {
        parse_zhihu_pin_obj(state, feed_id, target, handle, fallback_name, fallback_avatar, source_override)
    } else if target.get("question").is_some() || kind == "answer" {
        parse_zhihu_answer_obj(state, feed_id, target, handle, fallback_name, fallback_avatar, source_override, None)
    } else if target.get("title").is_some() {
        parse_zhihu_article_obj(state, feed_id, target, handle, fallback_name, fallback_avatar, source_override)
    } else {
        None
    }
}

fn extract_wk_feed_articles(
    state: &SipState,
    feed_id: &str,
    wk: &Value,
    handle: &str,
    fallback_name: &str,
    source_override: Option<&str>,
) -> (Option<String>, Option<String>, Vec<RssArticle>) {
    let mut name = None;
    let mut avatar = None;
    if let Some(users) = wk.get("users").and_then(Value::as_object) {
        if let Some((_, u)) = users.iter().find(|(k, u)| {
            handle.strip_prefix("zhihu:").is_some_and(|tok| {
                k.as_str() == tok || u.get("urlToken").and_then(Value::as_str) == Some(tok)
            })
        }) {
            name = u.get("name").and_then(Value::as_str).map(|s| s.trim().to_string());
            avatar = u.get("avatarUrl").and_then(Value::as_str).map(|u| proxy_if_needed(state, u));
        }
    }
    let eff = name.as_deref().unwrap_or(fallback_name);
    let questions = wk.get("questions").and_then(Value::as_object);
    let mut out = Vec::new();
    for obj in wk.get("answers").and_then(Value::as_object).into_iter().flat_map(|m| m.values()) {
        let q_title = obj
            .pointer("/question/id")
            .and_then(json_id_str)
            .and_then(|qid| questions?.get(&qid)?.get("title")?.as_str());
        if let Some(a) = parse_zhihu_answer_obj(state, feed_id, obj, handle, eff, avatar.as_deref(), source_override, q_title) {
            out.push(a);
        }
    }
    for obj in wk.get("articles").and_then(Value::as_object).into_iter().flat_map(|m| m.values()) {
        if let Some(a) = parse_zhihu_article_obj(state, feed_id, obj, handle, eff, avatar.as_deref(), source_override) {
            out.push(a);
        }
    }
    for obj in wk.get("pins").and_then(Value::as_object).into_iter().flat_map(|m| m.values()) {
        if let Some(a) = parse_zhihu_pin_obj(state, feed_id, obj, handle, eff, avatar.as_deref(), source_override) {
            out.push(a);
        }
    }
    (name, avatar, out)
}

pub(crate) async fn fetch_zhihu_person(
    state: &SipState,
    feed_id: &str,
    token: &str,
) -> Result<(String, Option<String>, String, Vec<RssArticle>)> {
    let clean = token.trim();
    let cookie = get_secret(state, KEY_ZHIHU_COOKIE);
    let referer = format!("https://www.zhihu.com/people/{clean}");
    let handle = format!("zhihu:{clean}");

    let ans_url = format!(
        "https://www.zhihu.com/api/v4/members/{clean}/answers?include=data[*].question,content,voteup_count,comment_count,created_time,updated_time&limit=15&sort_by=created"
    );
    let art_url = format!(
        "https://www.zhihu.com/api/v4/members/{clean}/articles?include=data[*].content,voteup_count,comment_count,created,updated,image_url&limit=15&sort_by=created"
    );
    let pin_url = format!("https://www.zhihu.com/api/v4/members/{clean}/pins?limit=10");

    let (ans_res, art_res, pin_res) = tokio::join!(
        zhihu_get_json(state, &ans_url, cookie.as_deref(), &referer),
        zhihu_get_json(state, &art_url, cookie.as_deref(), &referer),
        zhihu_get_json(state, &pin_url, cookie.as_deref(), &referer)
    );

    let mut resolved_name = clean.to_string();
    let mut resolved_avatar: Option<String> = None;
    let mut articles: Vec<RssArticle> = Vec::new();
    let mut seen_ids = HashSet::new();

    for res in [&ans_res, &art_res, &pin_res] {
        let Ok(v) = res else { continue };
        for item in v.get("data").and_then(Value::as_array).into_iter().flatten() {
            let obj = item.get("target").unwrap_or(item);
            if resolved_name == clean {
                if let Some(n) = obj.pointer("/author/name").and_then(Value::as_str).filter(|s| !s.trim().is_empty()) {
                    resolved_name = n.trim().to_string();
                }
            }
            if resolved_avatar.is_none() {
                resolved_avatar = obj
                    .pointer("/author/avatar_url")
                    .and_then(Value::as_str)
                    .filter(|s| !s.is_empty())
                    .map(|u| proxy_if_needed(state, u));
            }
            if let Some(art) = parse_zhihu_mixed_entity(state, feed_id, obj, &handle, &resolved_name, resolved_avatar.as_deref(), None) {
                if seen_ids.insert(art.id.clone()) {
                    articles.push(art);
                }
            }
        }
    }

    if articles.is_empty() {
        if let Some(wk) = wk_fetch_zhihu(&referer, ZHIHU_WK_FEED_JS, 12_000).await {
            let (wk_name, wk_av, wk_arts) = extract_wk_feed_articles(state, feed_id, &wk, &handle, &resolved_name, None);
            if let Some(n) = wk_name.filter(|s| !s.is_empty()) {
                resolved_name = n;
            }
            if resolved_avatar.is_none() {
                resolved_avatar = wk_av;
            }
            articles = wk_arts;
        }
    }

    if !articles.is_empty() {
        articles.sort_by(|a, b| b.published_ts.cmp(&a.published_ts));
        articles.truncate(25);
        return Ok((resolved_name, resolved_avatar, referer, articles));
    }

    let hint = [ans_res, art_res, pin_res]
        .into_iter()
        .find_map(|r| r.err())
        .map(|(st, _)| format!("HTTP {st}"))
        .unwrap_or_else(|| "需要知乎登录态".to_string());
    Err(anyhow!("无法读取该知乎答主主页（{hint}）。请一键扫码登录知乎后重试。"))
}

pub(crate) async fn fetch_zhihu_column(
    state: &SipState,
    feed_id: &str,
    id: &str,
) -> Result<(String, Option<String>, String, Vec<RssArticle>)> {
    let clean = id.trim();
    let cookie = get_secret(state, KEY_ZHIHU_COOKIE);
    let site_url = format!("https://zhuanlan.zhihu.com/{clean}");
    let handle = format!("zhihu:column:{clean}");
    let meta_url = format!("https://www.zhihu.com/api/v4/columns/{clean}");
    let items_url = format!("https://www.zhihu.com/api/v4/columns/{clean}/items?limit=20");
    let (meta_res, items_res) = tokio::join!(
        zhihu_get_json(state, &meta_url, cookie.as_deref(), &site_url),
        zhihu_get_json(state, &items_url, cookie.as_deref(), &site_url)
    );

    let mut col_title = meta_res
        .as_ref()
        .ok()
        .and_then(|v| v.get("title")?.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(clean)
        .to_string();
    let mut col_avatar = meta_res
        .as_ref()
        .ok()
        .and_then(|v| v.get("image_url")?.as_str())
        .filter(|s| !s.is_empty())
        .map(|u| proxy_if_needed(state, u));

    let mut articles: Vec<RssArticle> = items_res
        .as_ref()
        .ok()
        .and_then(|v| v.get("data")?.as_array())
        .into_iter()
        .flatten()
        .filter_map(|item| {
            parse_zhihu_mixed_entity(state, feed_id, item, &handle, &col_title, col_avatar.as_deref(), Some(&col_title))
        })
        .collect();

    if articles.is_empty() {
        let col_page = format!("https://www.zhihu.com/column/{clean}");
        if let Some(wk) = wk_fetch_zhihu(&col_page, ZHIHU_WK_FEED_JS, 12_000).await {
            if let Some((_, c)) = wk.get("columns").and_then(Value::as_object).and_then(|m| m.iter().next()) {
                if let Some(t) = c.get("title").and_then(Value::as_str).filter(|s| !s.trim().is_empty()) {
                    col_title = t.trim().to_string();
                }
                if col_avatar.is_none() {
                    col_avatar = c.get("imageUrl").and_then(Value::as_str).map(|u| proxy_if_needed(state, u));
                }
            }
            let (_, _, wk_arts) = extract_wk_feed_articles(state, feed_id, &wk, &handle, &col_title, Some(&col_title));
            articles = wk_arts;
        }
    }

    if !articles.is_empty() {
        articles.sort_by(|a, b| b.published_ts.cmp(&a.published_ts));
        return Ok((col_title, col_avatar, site_url, articles));
    }

    let hint = items_res.err().map(|(st, _)| format!("HTTP {st}")).unwrap_or_else(|| "需要知乎登录态".to_string());
    Err(anyhow!("无法读取该知乎专栏（{hint}）。请一键扫码登录知乎后重试。"))
}

pub(crate) async fn clip_zhihu_single_post(
    state: &SipState,
    raw_url: &str,
    target: &ZhihuSingleTarget,
) -> Result<Value> {
    let cookie = get_secret(state, KEY_ZHIHU_COOKIE);
    let mut article_opt: Option<RssArticle> = None;
    let mut author_token: Option<String> = None;

    match target {
        ZhihuSingleTarget::Answer { answer_id, .. } => {
            let api = format!("https://www.zhihu.com/api/v4/answers/{answer_id}?include=content,question,author,voteup_count,comment_count,created_time,updated_time");
            if let Ok(v) = zhihu_get_json(state, &api, cookie.as_deref(), raw_url).await {
                author_token = author_from_obj(state, &v, "知乎答主", None).2;
                article_opt = parse_zhihu_answer_obj(state, "preview-clip:zhihu", &v, "zhihu", "知乎答主", None, None, None);
            }
        }
        ZhihuSingleTarget::Article { article_id } => {
            let api = format!("https://www.zhihu.com/api/v4/articles/{article_id}?include=content,author,voteup_count,comment_count,created,updated,image_url");
            if let Ok(v) = zhihu_get_json(state, &api, cookie.as_deref(), raw_url).await {
                author_token = author_from_obj(state, &v, "知乎作者", None).2;
                article_opt = parse_zhihu_article_obj(state, "preview-clip:zhihu", &v, "zhihu", "知乎作者", None, None);
            }
        }
        ZhihuSingleTarget::Pin { pin_id } => {
            let api = format!("https://www.zhihu.com/api/v4/pins/{pin_id}");
            if let Ok(v) = zhihu_get_json(state, &api, cookie.as_deref(), raw_url).await {
                author_token = author_from_obj(state, &v, "知乎用户", None).2;
                article_opt = parse_zhihu_pin_obj(state, "preview-clip:zhihu", &v, "zhihu", "知乎用户", None, None);
            }
        }
    }

    if article_opt.is_none() {
        if let Some(wk) = wk_fetch_zhihu(raw_url, ZHIHU_WK_SINGLE_POST_JS, 12_000).await {
            if let Some(ans) = wk.get("answer").filter(|v| !v.is_null()) {
                let q_title = wk.pointer("/question/title").and_then(Value::as_str);
                author_token = author_from_obj(state, ans, "知乎答主", None).2;
                article_opt = parse_zhihu_answer_obj(state, "preview-clip:zhihu", ans, "zhihu", "知乎答主", None, None, q_title);
            } else if let Some(art) = wk.get("article").filter(|v| !v.is_null()) {
                author_token = author_from_obj(state, art, "知乎作者", None).2;
                article_opt = parse_zhihu_article_obj(state, "preview-clip:zhihu", art, "zhihu", "知乎作者", None, None);
            } else if let Some(pin) = wk.get("pin").filter(|v| !v.is_null()) {
                author_token = author_from_obj(state, pin, "知乎用户", None).2;
                article_opt = parse_zhihu_pin_obj(state, "preview-clip:zhihu", pin, "zhihu", "知乎用户", None, None);
            } else if let Some(dom) = wk.get("dom").filter(|v| !v.is_null()) {
                let title = dom.get("title").and_then(Value::as_str).unwrap_or("").to_string();
                let html = dom.get("html").and_then(Value::as_str).unwrap_or("");
                let author = dom.get("authorName").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()).unwrap_or("知乎作者").to_string();
                if let Some(href) = dom.get("authorHref").and_then(Value::as_str) {
                    author_token = href.split("/people/").nth(1).map(|s| s.split(['/', '?', '#']).next().unwrap_or("").trim().to_string()).filter(|s| !s.is_empty());
                }
                let final_url = wk.get("url").and_then(Value::as_str).filter(|s| !s.is_empty()).unwrap_or(raw_url).to_string();
                article_opt = Some(build_zhihu_rss_article(
                    state, "preview-clip:zhihu", format!("clip:{}", sha256_short(&final_url)),
                    author.clone(), "zhihu", title, final_url, html, chrono::Utc::now().timestamp(),
                    0, 0, author, None, None, "知乎",
                ));
            }
        }
    }

    let mut article = article_opt.ok_or_else(|| anyhow!("无法读取该知乎内容，可能需要一键登录知乎后重试。"))?;
    if article.link.is_empty() {
        article.link = raw_url.to_string();
    }
    let author_name = article.source_name.clone();
    let author_feed_url = author_token.map(|t| format!("https://www.zhihu.com/people/{t}"));
    let already_subscribed = author_feed_url.as_ref().is_some_and(|fu| {
        let low = fu.to_ascii_lowercase();
        state.rss_db.lock().list_personal_feeds().unwrap_or_default().into_iter().any(|f| f.url.trim().to_ascii_lowercase() == low)
    });
    state.cache_preview_article(article.clone());
    Ok(json!({
        "article": article,
        "platform": "zhihu",
        "platformLabel": "知乎",
        "authorFeedUrl": author_feed_url,
        "authorName": author_name,
        "alreadySubscribed": already_subscribed,
    }))
}
