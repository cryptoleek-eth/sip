//! [INPUT]: Index 翻译服务、模型传输层和有序原文片段。
//! [OUTPUT]: 免费翻译按批请求 JSON。小模型按编号对齐译文。
//! [POS]: 两条入口共用输入预算。每段的所有片段齐全后才交付。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use super::{LineParts, clear_endpoint_cooldown, mark_endpoint_failed, request_groups};
use crate::{
    ctx::{CoreCtx, ProgressSink},
    llm, net, ops,
};
use anyhow::{Result, anyhow};
use futures_util::stream::{self, StreamExt};
use serde_json::{Value, json};
use std::time::Duration;

const BILIBILI_TRANSLATE_URL: &str = "https://index-translate.bilibili.com/v1/chat/completions";
const BILIBILI_TRANSLATE_MODEL: &str = "Index-Translate-35B-A3B";
const BILIBILI_TIMEOUT: Duration = Duration::from_secs(12);
// 控制 35B 首批等待时间。字符数只约束输入，输出仍由服务端按 token 计量。
pub const INDEX_TRANSLATE_BATCH_ITEMS: usize = 10;
pub const INDEX_TRANSLATE_BATCH_CHARS: usize = 700;

fn bilibili_target_label(tl: &str) -> &'static str {
    match tl.trim().to_ascii_lowercase().as_str() {
        "zh" | "zh-cn" | "zh-hans" => "简体中文",
        "zh-tw" | "zh-hk" | "zh-hant" => "繁体中文",
        "en" | "en-us" | "en-gb" => "英文",
        "ja" | "jp" => "日文",
        "ko" | "kr" => "韩文",
        "fr" => "法文",
        "de" => "德文",
        "es" => "西班牙文",
        _ => "简体中文",
    }
}

pub(super) fn parse_bilibili_translations_json(raw: &str, expected: usize) -> Option<Vec<String>> {
    let trimmed = raw.trim();
    let unfenced = if trimmed.starts_with("```") {
        let body = trimmed.trim_start_matches("```");
        let body = body
            .strip_prefix("json")
            .or_else(|| body.strip_prefix("JSON"))
            .unwrap_or(body);
        body.trim().trim_end_matches("```").trim()
    } else {
        trimmed
    };
    let slice = match (unfenced.find('{'), unfenced.rfind('}')) {
        (Some(s), Some(e)) if e > s => &unfenced[s..=e],
        _ => unfenced,
    };
    let v: Value = serde_json::from_str(slice).ok()?;
    let arr = v.get("translations")?.as_array()?;
    if arr.len() != expected {
        return None;
    }
    let out: Vec<String> = arr
        .iter()
        .map(|item| item.as_str().unwrap_or("").trim().to_string())
        .collect();
    if out.iter().any(|s| s.is_empty()) {
        return None;
    }
    Some(out)
}

async fn bilibili_chat(messages: Value) -> Result<String> {
    let body = json!({
        "model": BILIBILI_TRANSLATE_MODEL,
        "messages": messages,
        "max_tokens": llm::INDEX_TRANSLATE_OUTPUT_LIMIT,
        "temperature": 0.1
    });
    let res = net::client()
        .post(BILIBILI_TRANSLATE_URL)
        .header("Content-Type", "application/json")
        .json(&body)
        .timeout(BILIBILI_TIMEOUT)
        .send()
        .await
        .map_err(|e| {
            mark_endpoint_failed("bilibili");
            e
        })?;
    if !res.status().is_success() {
        mark_endpoint_failed("bilibili");
        return Err(anyhow!("B 站免费翻译返回 {}", res.status().as_u16()));
    }
    let data: Value = res.json().await.map_err(|e| {
        mark_endpoint_failed("bilibili");
        e
    })?;
    llm::ensure_complete_translation(matches!(
        data["choices"][0]["finish_reason"].as_str(),
        Some("length" | "max_tokens")
    ))?;
    let content = data["choices"][0]["message"]["content"]
        .as_str()
        .unwrap_or("")
        .trim()
        .to_string();
    if content.is_empty() {
        mark_endpoint_failed("bilibili");
        return Err(anyhow!("B 站免费翻译没有返回内容"));
    }
    clear_endpoint_cooldown("bilibili");
    Ok(content)
}

async fn bilibili_single(text: &str, tl: &str) -> Result<(String, String)> {
    let target = bilibili_target_label(tl);
    let system_prompt = format!(
        "你是专业科技与人文双语翻译，请将用户输入准确自然地翻译为{target}。\
        保留行业公认的公司名、产品名、专有名词和常见缩写（如 LLMs、AI、a16z 等），不要把 LLMs 误译为法学硕士；\
        只输出译文正文，不要加引号、前缀或解释。"
    );
    let out = bilibili_chat(json!([
        { "role": "system", "content": system_prompt },
        { "role": "user", "content": text }
    ]))
    .await?;
    Ok((out, String::new()))
}

async fn bilibili_batch(lines: &[String], tl: &str) -> Result<Vec<String>> {
    if lines.is_empty() {
        return Ok(vec![]);
    }
    if lines.len() == 1 {
        let (t, _) = bilibili_single(&lines[0], tl).await?;
        return Ok(vec![t]);
    }
    let target = bilibili_target_label(tl);
    let system_prompt = format!(
        "你是资深科技与人文双语编辑，请将输入数组中的每一条文本翻译为自然、准确、简洁的{target}：\n\
        1. 保留行业公认或无通译的公司名、产品名、专有名词及缩写（如 LLMs、AI、a16z 等），严禁将 LLMs 误译为法学硕士；\n\
        2. 不要加多余引号或解释，严格保持输入数组逐项 1:1 对应，不得合并或遗漏；\n\
        3. 仅返回合法 JSON 对象：{{\"translations\": [\"译文1\", \"译文2\", ...]}}，长度与输入完全一致。"
    );
    let payload: Vec<Value> = lines
        .iter()
        .enumerate()
        .map(|(i, s)| json!({ "i": i, "text": s }))
        .collect();
    let user_prompt = serde_json::to_string(&payload).unwrap_or_default();
    let raw = bilibili_chat(json!([
        { "role": "system", "content": system_prompt },
        { "role": "user", "content": user_prompt }
    ]))
    .await?;
    parse_bilibili_translations_json(&raw, lines.len()).ok_or_else(|| {
        mark_endpoint_failed("bilibili");
        anyhow!("B 站免费翻译批量 JSON 格式不匹配")
    })
}

pub(super) async fn run_bilibili_lines(lines: &[String], tl: &str) -> Result<Vec<String>> {
    let parts = LineParts::new(lines, INDEX_TRANSLATE_BATCH_CHARS);
    let batches = request_groups(
        &parts.texts,
        INDEX_TRANSLATE_BATCH_ITEMS,
        INDEX_TRANSLATE_BATCH_CHARS,
    )
    .into_iter()
    .map(<[String]>::to_vec)
    .collect::<Vec<_>>();
    let tl_owned = tl.to_string();
    let res: Vec<Result<Vec<String>>> = stream::iter(batches)
        .map(|b| {
            let t = tl_owned.clone();
            async move { bilibili_batch(&b, &t).await }
        })
        .buffered(4)
        .collect()
        .await;
    let mut out = Vec::with_capacity(lines.len());
    for r in res {
        out.extend(r?);
    }
    parts.complete(out, tl)
}

// 小模型常把输入 JSON 一起翻译。逐行核对编号，错位时整批退回。
fn parse_numbered(raw: &str, expected: usize) -> Option<Vec<String>> {
    let mut out = Vec::with_capacity(expected);
    for line in raw.lines().map(str::trim).filter(|line| !line.is_empty()) {
        let (index, end) = super::parse_marker_at(line.as_bytes(), 0)?;
        let translation = line[end..].trim();
        if index != out.len() || translation.is_empty() {
            return None;
        }
        out.push(translation.to_owned());
    }
    (out.len() == expected).then_some(out)
}

pub async fn translate_numbered(
    ctx: &CoreCtx,
    provider: &llm::Provider,
    lines: &[String],
    tl: &str,
    sink: &dyn ProgressSink,
) -> Result<Vec<String>> {
    let target = bilibili_target_label(tl);
    let system = format!(
        "将下面每一行翻译成自然、准确的{target}。保留行首的方括号和编号，不得合并或遗漏。只输出译文。"
    );
    let parts = LineParts::new(lines, INDEX_TRANSLATE_BATCH_CHARS);
    let mut out = Vec::with_capacity(parts.texts.len());
    for group in request_groups(
        &parts.texts,
        INDEX_TRANSLATE_BATCH_ITEMS,
        INDEX_TRANSLATE_BATCH_CHARS,
    ) {
        let content = group
            .iter()
            .enumerate()
            .map(|(i, text)| format!("[{i}] {}", text.replace(['\n', '\r'], " ")))
            .collect::<Vec<_>>()
            .join("\n");
        let raw = ops::llm_chat(
            ctx,
            &format!("translation-{}", uuid::Uuid::new_v4().simple()),
            provider,
            &system,
            &[llm::Message {
                role: "user".into(),
                content,
            }],
            Some(llm::INDEX_TRANSLATE_OUTPUT_LIMIT),
            Some(false),
            Some(true),
            sink,
        )
        .await?;
        let translated =
            parse_numbered(&raw, group.len()).ok_or_else(|| anyhow!("翻译行数或编号不匹配"))?;
        out.extend(translated);
    }
    parts.complete(out, tl)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn numbered_output_requires_all_markers_once_and_in_order() {
        assert_eq!(
            parse_numbered("[0] 第一行\n\n【1】第二行", 2).unwrap(),
            ["第一行", "第二行"]
        );
        for invalid in [
            "[0] 缺行",
            "[0] 首行\n[0] 重复",
            "[1] 末行\n[0] 首行",
            "[0] 第一行\n[1] ",
            "[0] 首行\n[1] 尾行\n[2] 多余",
        ] {
            assert!(parse_numbered(invalid, 2).is_none());
        }
    }
}
