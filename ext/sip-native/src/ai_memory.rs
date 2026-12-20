/**
 * [INPUT]: depends on state::SipState, subcast_core::{db, llm, ops, settings}, anyhow, serde_json, chrono
 * [OUTPUT]: exports generate_ai_memory for guided AI optimization of MEMORY.md with optional local reading footprint
 * [POS]: Backend generator for AiMemoryDialog guided mode; produces recommender-compatible MEMORY.md sections
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use anyhow::{anyhow, Result};
use serde_json::{json, Value};
use subcast_core::{db, llm, ops, settings};

use crate::state::SipState;

#[derive(Debug, Default)]
struct FootprintSummary {
    feeds: Vec<String>,
    shows: Vec<String>,
    books: Vec<String>,
    highlights: Vec<String>,
}

impl FootprintSummary {
    fn total_count(&self) -> usize {
        self.feeds.len() + self.shows.len() + self.books.len() + self.highlights.len()
    }

    fn format_for_prompt(&self) -> String {
        let mut lines = Vec::new();
        if !self.feeds.is_empty() {
            lines.push(format!("- 已订阅文章/动态源：{}", self.feeds.join("、")));
        }
        if !self.shows.is_empty() {
            lines.push(format!("- 已订阅播客/视频节目：{}", self.shows.join("、")));
        }
        if !self.books.is_empty() {
            lines.push(format!("- 书架在读/藏书：{}", self.books.join("、")));
        }
        if !self.highlights.is_empty() {
            lines.push(format!("- 近期沉淀金句摘录：{}", self.highlights.join("；")));
        }
        lines.join("\n")
    }
}

fn truncate_chars(text: &str, max_chars: usize) -> String {
    let clean = text.split_whitespace().collect::<Vec<_>>().join(" ");
    let mut chars = clean.chars();
    let head: String = chars.by_ref().take(max_chars).collect();
    if chars.next().is_some() {
        format!("{head}…")
    } else {
        head
    }
}

fn collect_reading_footprint(state: &SipState) -> FootprintSummary {
    let mut out = FootprintSummary::default();

    if let Ok(feeds) = state.rss_db.lock().list_personal_feeds() {
        for f in feeds.into_iter().take(18) {
            let title = f.title.trim();
            if !title.is_empty() && !out.feeds.iter().any(|x| x == title) {
                out.feeds.push(truncate_chars(title, 28));
            }
            if out.feeds.len() >= 14 {
                break;
            }
        }
    }

    if let Ok(shows) = db::list_shows(&state.subcast.db.lock()) {
        for s in shows.into_iter().take(16) {
            if s.id == "single" || s.kind == "single" {
                continue;
            }
            let title = s.title.trim();
            if !title.is_empty() && !out.shows.iter().any(|x| x == title) {
                out.shows.push(truncate_chars(title, 28));
            }
            if out.shows.len() >= 12 {
                break;
            }
        }
    }

    if let Ok(books) = state.book_db.lock().list_books() {
        for b in books.into_iter().take(16) {
            let title = b.title.trim();
            if title.is_empty() {
                continue;
            }
            let label = if b.author.trim().is_empty() {
                truncate_chars(title, 28)
            } else {
                format!("{}（{}）", truncate_chars(title, 24), truncate_chars(b.author.trim(), 14))
            };
            if !out.books.iter().any(|x| x == &label) {
                out.books.push(label);
            }
            if out.books.len() >= 12 {
                break;
            }
        }
    }

    if let Ok(highlights) = state.rss_db.lock().list_highlights_limit(12) {
        for h in highlights {
            let text = if !h.quote_zh.trim().is_empty() {
                h.quote_zh.trim()
            } else {
                h.quote_orig.trim()
            };
            if !text.is_empty() {
                out.highlights.push(truncate_chars(text, 44));
            }
            if out.highlights.len() >= 8 {
                break;
            }
        }
    }

    out
}

fn read_str_list(payload: &Value, key: &str) -> Vec<String> {
    payload
        .get(key)
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(Value::as_str)
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .collect()
        })
        .unwrap_or_default()
}

pub(crate) fn clean_generated_markdown(raw: &str) -> String {
    let trimmed = raw.trim();
    if let Some(rest) = trimmed.strip_prefix("```") {
        let after_lang = match rest.find('\n') {
            Some(idx) => &rest[idx + 1..],
            None => rest,
        };
        if let Some(body) = after_lang.trim_end().strip_suffix("```") {
            return body.trim().to_string();
        }
    }
    trimmed.to_string()
}

pub async fn generate_ai_memory(state: &SipState, payload: &Value) -> Result<Value> {
    let topics = read_str_list(payload, "topics");
    let avoid_topics = read_str_list(payload, "avoidTopics");
    let reply_styles = read_str_list(payload, "replyStyles");
    let language_prefs = read_str_list(payload, "languagePrefs");
    let extra_note = payload
        .get("extraNote")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim();
    let existing_markdown = payload
        .get("existingMarkdown")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim();
    let include_footprint = payload
        .get("includeFootprint")
        .and_then(Value::as_bool)
        .unwrap_or(true);

    let footprint = if include_footprint {
        collect_reading_footprint(state)
    } else {
        FootprintSummary::default()
    };

    if topics.is_empty()
        && avoid_topics.is_empty()
        && reply_styles.is_empty()
        && language_prefs.is_empty()
        && extra_note.is_empty()
        && existing_markdown.is_empty()
        && footprint.total_count() == 0
    {
        return Err(anyhow!(
            "请先至少选择或输入几项兴趣话题 / 偏好，或先订阅一些内容后再生成阅读记忆"
        ));
    }

    let resolved = settings::resolve_guide_provider(&state.subcast, None, None)
        .ok()
        .filter(settings::provider_ready)
        .or_else(|| {
            settings::resolve_chat_provider(&state.subcast, None, None)
                .ok()
                .filter(settings::provider_ready)
        })
        .ok_or_else(|| {
            anyhow!("请先在「设置 → AI 模型与本机工具」配置模型 API Key 后再使用 AI 优化生成")
        })?;

    let mut sections = Vec::new();
    if !topics.is_empty() {
        sections.push(format!("【用户选择的关注话题】\n{}", topics.join("、")));
    }
    if !avoid_topics.is_empty() {
        sections.push(format!(
            "【用户选择的不想看 / 降权方向】\n{}",
            avoid_topics.join("、")
        ));
    }
    if !reply_styles.is_empty() {
        sections.push(format!(
            "【用户喜欢的伴读与回复风格】\n{}",
            reply_styles.join("；")
        ));
    }
    if !language_prefs.is_empty() {
        sections.push(format!(
            "【用户选择的翻译与术语偏好】\n{}",
            language_prefs.join("；")
        ));
    }
    if !extra_note.is_empty() {
        sections.push(format!("【用户一句话补充】\n{extra_note}"));
    }
    if footprint.total_count() > 0 {
        sections.push(format!(
            "【用户本机阅读足迹（仅供参考，用于补全真实兴趣关键词，切勿生硬罗列全部书名）】\n{}",
            footprint.format_for_prompt()
        ));
    }
    if !existing_markdown.is_empty() {
        sections.push(format!(
            "【用户原有的 MEMORY.md（请温和融合其中仍有价值的个性规则，不要粗暴丢弃；若与本次新选择冲突则以新选择为准）】\n{existing_markdown}"
        ));
    }

    let system = "你是 Sip（细品）的私人阅读记忆编排师。请根据用户提供的轻量偏好（以及可选的阅读足迹、旧版记忆），输出一份干净、精准、可直接生效的中文 `MEMORY.md`。\n\n严格遵守以下格式与工程约束：\n1. 只输出纯 Markdown 正文，不要加任何开场白、解释或 ```markdown 代码围栏。\n2. 必须严格使用以下一级标题与四个二级标题（标题文字不要改，因为推荐引擎会按这些标题解析正负向权重）：\n# 我的阅读与伴读记忆（MEMORY.md）\n## 关注领域\n## 不想看 / 降权方向\n## 伴读与回答风格\n## 翻译与生词偏好\n3. `## 关注领域` 与 `## 不想看 / 降权方向` 里的条目要凝练、富含高区分度领域关键词（中英文专业词均可），便于推荐检索与加权/降权。\n4. `## 伴读与回答风格` 与 `## 翻译与生词偏好` 里的条目要写成具体、可执行的 AI 行为准则，避免空洞形容词。\n5. 总字数控制在 220–480 字之间，每节 2–4 条 `- ` 列表项，克制精炼、像成熟编辑写的个人阅读宪章。";

    let req_id = format!("ai-memory-gen:{}", chrono::Utc::now().timestamp_millis());
    let sink = state.stream_sink(None);
    let raw = ops::llm_chat(
        &state.subcast,
        &req_id,
        &resolved.provider,
        system,
        &[llm::Message {
            role: "user".to_string(),
            content: sections.join("\n\n"),
        }],
        Some(1200),
        None,
        None,
        &sink,
    )
    .await?;

    let markdown = clean_generated_markdown(&raw);
    if markdown.is_empty() {
        return Err(anyhow!("模型未返回有效内容，请重试"));
    }

    Ok(json!({
        "markdown": markdown,
        "model": resolved.provider.model,
        "usedFootprint": footprint.total_count() > 0,
        "footprintCounts": {
            "feeds": footprint.feeds.len(),
            "shows": footprint.shows.len(),
            "books": footprint.books.len(),
            "highlights": footprint.highlights.len(),
        }
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clean_generated_markdown_strips_code_fences() {
        let fenced = "```markdown\n# 我的阅读与伴读记忆（MEMORY.md）\n\n## 关注领域\n- AI 工程\n```";
        assert_eq!(
            clean_generated_markdown(fenced),
            "# 我的阅读与伴读记忆（MEMORY.md）\n\n## 关注领域\n- AI 工程"
        );
    }

    #[test]
    fn clean_generated_markdown_preserves_plain_text() {
        let plain = "  # 我的阅读与伴读记忆（MEMORY.md）\n- 独立开发  ";
        assert_eq!(
            clean_generated_markdown(plain),
            "# 我的阅读与伴读记忆（MEMORY.md）\n- 独立开发"
        );
    }

    #[test]
    fn truncate_chars_normalizes_whitespace_and_truncates() {
        assert_eq!(truncate_chars("  hello\n   world  ", 20), "hello world");
        assert_eq!(truncate_chars("一二三四五六七", 5), "一二三四五…");
    }
}
