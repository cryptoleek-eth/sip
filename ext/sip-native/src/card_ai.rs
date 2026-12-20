/**
 * [INPUT]: depends on cards::XhsSlide, media::resolve_scenario_provider, state::SipState, regex, serde_json, subcast_core::{agents, llm, ops, settings}
 * [OUTPUT]: exports CardContentKind, CardAiOutcome, CARD_COUNT_MIN, CARD_COUNT_MAX, normalize_card_target_count, enforce_target_slide_count, distill_cards_with_ai, parse_slides_json, is_mechanical_fallback_deck, and has_ready_cards_provider
 * [POS]: Shared AI distillation, CLI-agent cooperative timeout/cancellation, resilient JSON parser, and anti-cache-poisoning guard for cards.rs
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use crate::cards::XhsSlide;
use crate::state::SipState;
use anyhow::{anyhow, Result};
use once_cell::sync::Lazy;
use regex::Regex;
use serde_json::Value;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;
use subcast_core::{agents, llm, ops, settings};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CardContentKind {
    Episode,
    Article,
    Social,
    Book,
}

pub enum CardAiOutcome {
    Slides {
        slides: Vec<XhsSlide>,
        model_label: String,
    },
    Fallback {
        source_note: String,
        warning: Option<String>,
    },
}

pub(crate) const CARD_COUNT_MIN: usize = 3;
pub(crate) const CARD_COUNT_MAX: usize = 20;

pub(crate) fn normalize_card_target_count(raw: Option<u32>) -> Option<usize> {
    match raw {
        None | Some(0) => None,
        Some(n) => Some((n as usize).clamp(CARD_COUNT_MIN, CARD_COUNT_MAX)),
    }
}

pub(crate) fn enforce_target_slide_count(
    slides: Vec<XhsSlide>,
    target_count: Option<usize>,
) -> Vec<XhsSlide> {
    let Some(n) = target_count else {
        return slides;
    };
    if n < CARD_COUNT_MIN || slides.len() <= n {
        return slides;
    }
    let last_idx = slides.len() - 1;
    let need = n - 2;
    let middle = &slides[1..last_idx];
    let mut out = Vec::with_capacity(n);
    out.push(slides[0].clone());
    if need == 1 {
        out.push(middle[0].clone());
    } else if !middle.is_empty() {
        let max_mid = middle.len() - 1;
        for i in 0..need {
            let pick = i * max_mid / (need - 1);
            out.push(middle[pick].clone());
        }
    }
    out.push(slides[last_idx].clone());
    out
}

/// Detects mechanical fallback slide decks previously generated when AI was unconfigured or timed out,
/// allowing `cards.rs` to self-heal poisoned SQLite cache entries automatically once an AI engine is ready.
pub(crate) fn is_mechanical_fallback_deck(slides: &[XhsSlide]) -> bool {
    let Some(last) = slides.last() else {
        return false;
    };
    if last.quote.contains("可用大模型重写更具传播力的小红书金句文案")
        || last.quote.contains("生成更具小红书网感的精炼卡片")
    {
        return true;
    }
    let points: Vec<&XhsSlide> = slides.iter().filter(|s| s.kind == "point").collect();
    !points.is_empty()
        && points
            .iter()
            .all(|s| s.kicker.starts_with("PART ") && s.subtitle.trim().is_empty())
}

pub(crate) fn has_ready_cards_provider(
    state: &SipState,
    provider_id: Option<&str>,
    model: Option<&str>,
) -> bool {
    crate::media::resolve_scenario_provider(
        &state.subcast,
        "cardsProvider",
        "cardsModel",
        provider_id.filter(|s| !s.trim().is_empty()),
        model.filter(|s| !s.trim().is_empty()),
    )
    .is_ok_and(|r| settings::provider_ready(&r))
}

/// Keeps the system prompt invariant per content kind (no per-item title/source embedded here)
/// so `Claude Code` (`ClaudeConn` pools warm processes by `(model, hash(system))`) reuses warm processes across items.
pub(crate) fn build_xhs_system_prompt(kind: CardContentKind) -> String {
    let (kind_label, count_rule) = match kind {
        CardContentKind::Social => (
            "社交媒体动态/长文与讨论",
            "按内容干货密度自然决定张数（短动态 3-6 张，长帖/讨论 7-15 张）",
        ),
        CardContentKind::Article => (
            "深度文章",
            "按内容干货密度自然决定张数（短内容 5-8 张，长内容 9-16 张）",
        ),
        CardContentKind::Book => (
            "书籍章节与划线笔记",
            "按内容干货密度自然决定张数（短章节 5-8 张，长章节 8-15 张）",
        ),
        CardContentKind::Episode => (
            "播客/视频内容",
            "按内容干货密度自然决定张数（短节目 5-8 张，长节目 9-16 张）",
        ),
    };
    format!(
        "你是顶级小红书知识博主兼平面排版编辑。请把用户提供的{kind_label}拆解成一套 3:4 竖版小红书图文卡片 PPT（纯 JSON 数组）。\n\n\
         核心要求：\n\
         1. 默认{count_rule}（若用户消息指定了具体总张数，则严格以用户指定的总张数为准），不遗漏核心论点、反常识洞察、案例与关键数据。\n\
         2. 每张卡片聚焦 1 个独立主题，文字精炼有呼吸感，适合手机一屏阅读。\n\
         3. 严格输出纯 JSON 数组（禁止 markdown 代码块与多余解释），元素格式：\n\
         {{\n\
           \"kind\": \"cover\" | \"point\" | \"summary\",\n\
           \"kicker\": \"短眉标（2-8字，如 深度拆解 / 观点 01 / 核心带走）\",\n\
           \"title\": \"卡片大标题（封面≤22字有吸引力；内容卡≤18字直击要点）\",\n\
           \"subtitle\": \"副标题或金句钩子（封面≤42字；内容卡可空或≤24字）\",\n\
           \"bullets\": [\"精炼要点1（16-42字，含细节或数据）\", \"要点2\", \"要点3\"],\n\
           \"quote\": \"一句值得划线转发的犀利金句（≤40字，可空）\",\n\
           \"timestamp\": \"对应时间戳如 14:25（文章/书籍留空字符串）\"\n\
         }}\n\
         4. 第 1 张为 kind=\"cover\"，最后 1 张为 kind=\"summary\"，中间均为 kind=\"point\"。全程自然流畅简体中文，遵循中文排版规范（中英文、中文与数字之间留 1 个半角空格，如「提速 26 倍」「OpenAI 颠覆」；全角标点旁不加空格）。"
    )
}

fn provider_short_name(p: &llm::Provider) -> String {
    if p.protocol == "cli" {
        let raw = p.id.trim_start_matches("cli-");
        agents::Kind::parse(raw)
            .map(|k| agents::display(k).to_string())
            .unwrap_or_else(|| raw.to_string())
    } else if !p.model.trim().is_empty() {
        p.model.trim().to_string()
    } else {
        p.id.clone()
    }
}

fn provider_full_label(p: &llm::Provider) -> String {
    if p.protocol == "cli" {
        let base = provider_short_name(p);
        let mdl = p.model.trim();
        if !mdl.is_empty() && mdl != "default" {
            format!("{base} · {mdl}")
        } else {
            base
        }
    } else {
        provider_short_name(p)
    }
}

fn clean_error_summary(err: &str) -> String {
    let single_line = err
        .trim()
        .trim_start_matches("Error:")
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .collect::<Vec<_>>()
        .join(" ");
    let mut out: String = single_line.chars().take(120).collect();
    if single_line.chars().count() > 120 {
        out.push('…');
    }
    out
}

pub(crate) async fn distill_cards_with_ai(
    state: &SipState,
    kind: CardContentKind,
    source_name: &str,
    title: &str,
    material: &str,
    fallback_prefix: &str,
    provider_id: Option<&str>,
    model: Option<&str>,
    stream_key: Option<&str>,
    target_count: Option<usize>,
) -> Result<CardAiOutcome> {
    if material.trim().is_empty() {
        return Ok(CardAiOutcome::Fallback {
            source_note: fallback_prefix.to_string(),
            warning: None,
        });
    }

    let Ok(resolved) = crate::media::resolve_scenario_provider(
        &state.subcast,
        "cardsProvider",
        "cardsModel",
        provider_id.filter(|s| !s.trim().is_empty()),
        model.filter(|s| !s.trim().is_empty()),
    ) else {
        return Ok(CardAiOutcome::Fallback {
            source_note: fallback_prefix.to_string(),
            warning: None,
        });
    };

    if !settings::provider_ready(&resolved) {
        return Ok(CardAiOutcome::Fallback {
            source_note: fallback_prefix.to_string(),
            warning: None,
        });
    }

    let is_cli = resolved.provider.protocol == "cli";
    let max_chars = if is_cli { 15_000 } else { 18_000 };
    let clipped_material: String = material.chars().take(max_chars).collect();
    let tag = match kind {
        CardContentKind::Episode => "content",
        CardContentKind::Book => "book_excerpt",
        CardContentKind::Article | CardContentKind::Social => "article",
    };
    let system = build_xhs_system_prompt(kind);
    let count_instruction = match target_count {
        Some(n) => format!(
            "请严格提炼恰好 {n} 张小红书图文卡片（共 {n} 个 JSON 数组元素：第 1 张 kind=\"cover\"，中间 {} 张 kind=\"point\"，最后 1 张 kind=\"summary\"；不要多于也不要少于 {n} 张），直接输出纯 JSON 数组。",
            n.saturating_sub(2)
        ),
        None => "请提炼完整小红书图文卡片 JSON 数组（不限张数，按内容体量与干货密度自然分卡，直接输出纯 JSON 数组）。".to_string(),
    };
    let user_content = format!(
        "来源：{source_name}\n标题：{title}\n\n<{tag}>\n{clipped_material}\n</{tag}>\n\n{count_instruction}"
    );
    let msgs = [llm::Message {
        role: "user".to_string(),
        content: user_content,
    }];

    let req_id = stream_key
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| format!("xhs-cards:{}", chrono::Utc::now().timestamp_millis()));
    let sink = state.stream_sink(Some(&req_id));

    // CLI agents pay a 5-10s subprocess/ACP session startup + structured thinking tokens;
    // give CLI 180s (vs 90s for direct HTTP APIs) and cancel cooperatively so warm pools stay intact.
    let timeout_secs: u64 = if is_cli { 180 } else { 90 };
    let timed_out = Arc::new(AtomicBool::new(false));
    let timed_out_watch = Arc::clone(&timed_out);
    let subcast_ctx = Arc::clone(&state.subcast);
    let req_id_watch = req_id.clone();
    let watchdog = tokio::spawn(async move {
        tokio::time::sleep(Duration::from_secs(timeout_secs)).await;
        timed_out_watch.store(true, Ordering::Relaxed);
        subcast_ctx.cancel(&req_id_watch);
    });

    let max_tokens: u32 = match target_count {
        Some(n) if n <= 6 => 4096,
        Some(n) if n <= 12 => 6144,
        Some(_) | None => 8192,
    };

    let chat_res = tokio::time::timeout(
        Duration::from_secs(timeout_secs + 6),
        ops::llm_chat(
            &state.subcast,
            &req_id,
            &resolved.provider,
            &system,
            &msgs,
            Some(max_tokens),
            // Pass json_mode=true for CLI agents (adds JSON-only reminder without OpenAI object-only response_format).
            Some(is_cli),
            None,
            &sink,
        ),
    )
    .await;

    watchdog.abort();
    state.clear_stream(&req_id);

    let short_name = provider_short_name(&resolved.provider);
    let full_label = provider_full_label(&resolved.provider);

    match chat_res {
        Ok(Ok(raw)) => {
            if let Some(parsed) = parse_slides_json(&raw) {
                Ok(CardAiOutcome::Slides {
                    slides: enforce_target_slide_count(parsed, target_count),
                    model_label: full_label,
                })
            } else {
                Ok(CardAiOutcome::Fallback {
                    source_note: format!("{fallback_prefix}（{short_name} 输出格式回退）"),
                    warning: Some(format!(
                        "{full_label} 返回的内容未能解析为卡片 JSON，已暂用智能切片（可点击「重绘」重试）"
                    )),
                })
            }
        }
        Ok(Err(e)) => {
            if timed_out.load(Ordering::Relaxed) {
                return Ok(CardAiOutcome::Fallback {
                    source_note: format!("{fallback_prefix}（{short_name} 超时已回退）"),
                    warning: Some(format!(
                        "{full_label} 响应超过 {timeout_secs} 秒已暂回退切片，可点击「重绘」重试或换更快的模型档位"
                    )),
                });
            }
            let msg = e.to_string();
            if msg.contains("已取消") {
                return Err(anyhow!("已取消"));
            }
            let summary = clean_error_summary(&msg);
            Ok(CardAiOutcome::Fallback {
                source_note: format!("{fallback_prefix}（{short_name} 未就绪）"),
                warning: Some(if summary.contains(&short_name) {
                    summary
                } else {
                    format!("{short_name}：{summary}")
                }),
            })
        }
        Err(_) => {
            state.subcast.cancel(&req_id);
            Ok(CardAiOutcome::Fallback {
                source_note: format!("{fallback_prefix}（{short_name} 超时已回退）"),
                warning: Some(format!(
                    "{full_label} 响应超过 {timeout_secs} 秒已暂回退切片，可点击「重绘」重试或换更快的模型档位"
                )),
            })
        }
    }
}

fn strip_reasoning_and_fences(raw: &str) -> String {
    static RE_THINK: Lazy<Regex> =
        Lazy::new(|| Regex::new(r"(?is)<think>.*?</think>").unwrap());
    static RE_FENCE: Lazy<Regex> =
        Lazy::new(|| Regex::new(r"(?is)```(?:json)?\s*(.*?)\s*```").unwrap());

    let no_think = RE_THINK.replace_all(raw, "").into_owned();
    if let Some(cap) = RE_FENCE.captures(&no_think) {
        if let Some(inner) = cap.get(1) {
            let s = inner.as_str().trim();
            if s.starts_with('[') || s.starts_with('{') {
                return s.to_string();
            }
        }
    }
    no_think.trim().to_string()
}

fn extract_slides_array_from_value(val: Value) -> Option<Vec<Value>> {
    match val {
        Value::Array(arr) => Some(arr),
        Value::Object(mut map) => {
            for key in ["slides", "cards", "items", "data", "deck", "pages"] {
                if let Some(Value::Array(arr)) = map.remove(key) {
                    return Some(arr);
                }
            }
            for (_, v) in map {
                if let Value::Array(arr) = v {
                    if arr.iter().any(Value::is_object) {
                        return Some(arr);
                    }
                }
            }
            None
        }
        _ => None,
    }
}

fn coerce_slide(val: Value, idx: usize, total: usize) -> Option<XhsSlide> {
    let obj = val.as_object()?;
    let pick_str = |keys: &[&str]| -> String {
        for k in keys {
            if let Some(s) = obj.get(*k).and_then(Value::as_str) {
                let t = s.trim();
                if !t.is_empty() {
                    return t.to_string();
                }
            }
        }
        String::new()
    };

    let title = pick_str(&["title", "heading", "headline"]);
    let bullets: Vec<String> = obj
        .get("bullets")
        .or_else(|| obj.get("points"))
        .or_else(|| obj.get("items"))
        .map(|b| match b {
            Value::Array(arr) => arr
                .iter()
                .filter_map(|x| x.as_str().map(str::trim).filter(|s| !s.is_empty()).map(String::from))
                .collect(),
            Value::String(s) => s
                .lines()
                .map(|l| l.trim().trim_start_matches(['-', '*', '•']).trim())
                .filter(|l| !l.is_empty())
                .map(String::from)
                .collect(),
            _ => Vec::new(),
        })
        .unwrap_or_default();

    if title.is_empty() && bullets.is_empty() {
        return None;
    }

    let raw_kind = pick_str(&["kind", "type"]).to_ascii_lowercase();
    let kind = match raw_kind.as_str() {
        "cover" | "point" | "summary" => raw_kind,
        _ if idx == 0 => "cover".to_string(),
        _ if idx + 1 == total && total >= 3 => "summary".to_string(),
        _ => "point".to_string(),
    };

    Some(XhsSlide {
        kind,
        kicker: pick_str(&["kicker", "tag", "eyebrow", "badge"]),
        title: if title.is_empty() {
            bullets.first().cloned().unwrap_or_default()
        } else {
            title
        },
        subtitle: pick_str(&["subtitle", "subTitle", "desc", "description"]),
        bullets,
        quote: pick_str(&["quote", "highlight", "goldenQuote"]),
        timestamp: pick_str(&["timestamp", "time"]),
        image_url: pick_str(&["imageUrl", "image_url"]),
    })
}

fn try_parse_slides_from_str(s: &str) -> Option<Vec<XhsSlide>> {
    for (byte_idx, ch) in s.char_indices() {
        if ch != '[' && ch != '{' {
            continue;
        }
        let candidate = &s[byte_idx..];
        let mut stream = serde_json::Deserializer::from_str(candidate).into_iter::<Value>();
        let Some(Ok(val)) = stream.next() else {
            continue;
        };
        let Some(arr) = extract_slides_array_from_value(val) else {
            continue;
        };
        let total = arr.len();
        if total < 2 {
            continue;
        }
        let slides: Vec<XhsSlide> = arr
            .into_iter()
            .take(40)
            .enumerate()
            .filter_map(|(i, item)| coerce_slide(item, i, total.min(40)))
            .collect();
        if slides.len() >= 2 {
            return Some(slides);
        }
    }
    None
}

/// Resilient slide deck JSON parser handling CLI prose with `[...]` brackets, `<think>` blocks,
/// markdown code fences, and `{ "slides": [...] }` / `{ "cards": [...] }` object wrappers.
pub(crate) fn parse_slides_json(raw: &str) -> Option<Vec<XhsSlide>> {
    let cleaned = strip_reasoning_and_fences(raw);
    try_parse_slides_from_str(&cleaned).or_else(|| try_parse_slides_from_str(raw.trim()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_slides_despite_leading_bracketed_prose_think_tags_and_fences() {
        let noisy = r#"
<think>先规划一下 [共 3 张] 卡片结构...</think>
已为你提炼 [3 张] 小红书知识卡片如下：
```json
[
  {"kind":"cover","kicker":"深度拆解","title":"为什么 Agent 需要守门人","subtitle":"三个模型的安全与延迟权衡","bullets":[],"quote":"便宜不等于决策便宜"},
  {"kind":"point","tag":"核心洞察","title":"提示注入藏在工具返回里","points":["攻击面在外部网页与邮件","守门模型只做二元拦截判断"],"quote":""},
  {"type":"summary","kicker":"核心带走","title":"架构落地的两条铁律","bullets":["高风险写操作必过守门层","读写分离降低 80% 延迟"]}
]
```
希望这套 [3:4] 卡片对你有帮助！
"#;
        let slides = parse_slides_json(noisy).expect("should parse noisy CLI output");
        assert_eq!(slides.len(), 3);
        assert_eq!(slides[0].kind, "cover");
        assert_eq!(slides[1].kicker, "核心洞察");
        assert_eq!(slides[1].bullets.len(), 2);
        assert_eq!(slides[2].kind, "summary");
    }

    #[test]
    fn parses_object_wrapped_slides_and_infers_cover_summary_kinds() {
        let wrapped = r#"{"cards":[
            {"title":"第一张封面","subtitle":"副标题","bullets":["导览"]},
            {"title":"中间论点","bullets":["细节 A","细节 B"]},
            {"title":"总结收束","bullets":["结论 1"]}
        ]}"#;
        let slides = parse_slides_json(wrapped).expect("should unwrap cards object");
        assert_eq!(slides.len(), 3);
        assert_eq!(slides[0].kind, "cover");
        assert_eq!(slides[1].kind, "point");
        assert_eq!(slides[2].kind, "summary");
    }

    #[test]
    fn detects_mechanical_fallback_decks_without_flagging_ai_decks() {
        let fallback = vec![
            XhsSlide {
                kind: "cover".into(),
                kicker: "热议讨论".into(),
                title: "DeepSeek-v4.1-Flash".into(),
                subtitle: "导语".into(),
                bullets: vec![],
                quote: String::new(),
                timestamp: String::new(),
                image_url: String::new(),
            },
            XhsSlide {
                kind: "point".into(),
                kicker: "PART 01".into(),
                title: "更新日志".into(),
                subtitle: String::new(),
                bullets: vec!["条目 1".into()],
                quote: String::new(),
                timestamp: String::new(),
                image_url: String::new(),
            },
            XhsSlide {
                kind: "summary".into(),
                kicker: "核心带走".into(),
                title: "这篇文章值得记住的要点".into(),
                subtitle: String::new(),
                bullets: vec![],
                quote: "在右上角点击「AI 精炼」可用大模型重写更具传播力的小红书金句文案。".into(),
                timestamp: String::new(),
                image_url: String::new(),
            },
        ];
        assert!(is_mechanical_fallback_deck(&fallback));

        let real_ai = vec![
            XhsSlide {
                kind: "cover".into(),
                kicker: "深度拆解".into(),
                title: "便宜十倍的旗舰模型来了".into(),
                subtitle: "跑分接近，成本差一个数量级".into(),
                bullets: vec![],
                quote: "单价便宜，不等于决策便宜。".into(),
                timestamp: String::new(),
                image_url: String::new(),
            },
            XhsSlide {
                kind: "point".into(),
                kicker: "观点 01".into(),
                title: "持久模式改变长任务".into(),
                subtitle: "单请求可持续运行".into(),
                bullets: vec!["支持 24 小时连续工作".into()],
                quote: String::new(),
                timestamp: String::new(),
                image_url: String::new(),
            },
            XhsSlide {
                kind: "summary".into(),
                kicker: "核心带走".into(),
                title: "Agent 团队该重算账了".into(),
                subtitle: String::new(),
                bullets: vec!["先跑真实评测再迁移".into()],
                quote: "算力越贵，架构越值钱。".into(),
                timestamp: String::new(),
                image_url: String::new(),
            },
        ];
        assert!(!is_mechanical_fallback_deck(&real_ai));
    }

    #[test]
    fn normalizes_card_target_count_and_enforces_upper_bound() {
        assert_eq!(normalize_card_target_count(None), None);
        assert_eq!(normalize_card_target_count(Some(0)), None);
        assert_eq!(normalize_card_target_count(Some(1)), Some(CARD_COUNT_MIN));
        assert_eq!(normalize_card_target_count(Some(6)), Some(6));
        assert_eq!(normalize_card_target_count(Some(99)), Some(CARD_COUNT_MAX));

        let make = |kind: &str, title: &str| XhsSlide {
            kind: kind.into(),
            kicker: String::new(),
            title: title.into(),
            subtitle: String::new(),
            bullets: vec![],
            quote: String::new(),
            timestamp: String::new(),
            image_url: String::new(),
        };
        let deck = vec![
            make("cover", "C"),
            make("point", "P1"),
            make("point", "P2"),
            make("point", "P3"),
            make("point", "P4"),
            make("point", "P5"),
            make("summary", "S"),
        ];

        assert_eq!(enforce_target_slide_count(deck.clone(), None).len(), 7);
        assert_eq!(enforce_target_slide_count(deck.clone(), Some(10)).len(), 7);

        let trimmed4 = enforce_target_slide_count(deck.clone(), Some(4));
        assert_eq!(
            trimmed4.iter().map(|s| s.title.as_str()).collect::<Vec<_>>(),
            vec!["C", "P1", "P5", "S"]
        );

        let trimmed3 = enforce_target_slide_count(deck, Some(3));
        assert_eq!(
            trimmed3.iter().map(|s| s.title.as_str()).collect::<Vec<_>>(),
            vec!["C", "P1", "S"]
        );
    }

    #[test]
    #[ignore]
    fn live_antigravity_cli_heals_poisoned_fallback_and_generates_ai_cards() -> Result<()> {
        let state = SipState::global()?;
        let _ = crate::router::dispatch(
            "/settings/save",
            r#"{"subcast":{"defaultProvider":"cli-antigravity","defaultModel":"","chatProvider":"deepseek","chatModel":"deepseek-flash","shareTranscripts":false,"providers":{"cli-antigravity":{"id":"cli-antigravity","protocol":"cli","model":"gemini-4-neon-medium"}}}}"#,
        )?;

        let art_id = "hn-topic:frontpage:hn:live-agy-verify";
        let poisoned_fallback = serde_json::to_string(&vec![
            XhsSlide {
                kind: "cover".into(),
                kicker: "热议讨论".into(),
                title: "Skydive 语音与眼神操控电脑".into(),
                subtitle: "旧机械切片".into(),
                bullets: vec![],
                quote: String::new(),
                timestamp: String::new(),
                image_url: String::new(),
            },
            XhsSlide {
                kind: "point".into(),
                kicker: "PART 01".into(),
                title: "旧切片内容".into(),
                subtitle: String::new(),
                bullets: vec!["机械摘录".into()],
                quote: String::new(),
                timestamp: String::new(),
                image_url: String::new(),
            },
            XhsSlide {
                kind: "summary".into(),
                kicker: "核心带走".into(),
                title: "这篇文章值得记住的要点".into(),
                subtitle: String::new(),
                bullets: vec![],
                quote: "在右上角点击「AI 精炼」可用大模型重写更具传播力的小红书金句文案。".into(),
                timestamp: String::new(),
                image_url: String::new(),
            },
        ])?;

        {
            let mut db = state.rss_db.lock();
            db.upsert_articles(&[crate::rss_db::RssArticle {
                id: art_id.into(),
                source_id: "social-hn".into(),
                source_name: "Hacker News".into(),
                origin: "social".into(),
                title: "Meet Skydive: Use your computer at the speed of thought".into(),
                summary: "An accessibility-first desktop controller built for low-latency hands-free workflows.".into(),
                link: "https://example.com/skydive-live-test".into(),
                published_ts: 1_700_000_200_000,
                content_html: Some("<p>Skydive turns voice and gaze intent into sub-50ms desktop actions without fragile screen-scraping macros. Developers and accessibility advocates on Hacker News highlighted how modern vibecoded web apps often break screen readers, making deterministic OS-level accessibility APIs more essential than ever.</p><p>Key benchmarks show 3.2x faster form navigation and zero cloud audio uploads because speech decoding runs 100% locally on Apple Silicon.</p>".into()),
                ..Default::default()
            }])?;
            db.set_kv(&format!("xhs_article_v2:{art_id}"), &poisoned_fallback)?;
        }

        let raw = crate::router::dispatch(
            "/rss/xhs-generate",
            &serde_json::json!({
                "id": art_id,
                "regenerate": false,
                "fast": false,
                "cacheOnly": false
            })
            .to_string(),
        )?;
        let res: Value = serde_json::from_str(&raw)?;
        let source = res["source"].as_str().unwrap_or("");
        println!("live card generation source={source}, slides={}", res["slides"].as_array().map(|a| a.len()).unwrap_or(0));
        assert!(
            source.starts_with("AI 提炼 · Antigravity CLI"),
            "expected Antigravity CLI distillation, got source={source}, aiWarning={:?}",
            res.get("aiWarning")
        );
        let slides: Vec<XhsSlide> = serde_json::from_value(res["slides"].clone())?;
        assert!(slides.len() >= 3);
        assert!(!is_mechanical_fallback_deck(&slides));

        // Verify SQLite cache was upgraded to the real AI deck so subsequent loads hit "本地缓存"!
        let second_raw = crate::router::dispatch(
            "/rss/xhs-generate",
            &serde_json::json!({
                "id": art_id,
                "regenerate": false,
                "fast": false,
                "cacheOnly": false
            })
            .to_string(),
        )?;
        let second: Value = serde_json::from_str(&second_raw)?;
        assert_eq!(second["source"].as_str(), Some("本地缓存"));
        Ok(())
    }
}
