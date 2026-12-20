/**
 * [INPUT]: depends on state::SipState, ambient_brain, diagnostics, knowledge, rss_api, book_webdav, web_clipper, serde_json
 * [OUTPUT]: exports CapabilityAccess, CapabilitySpec, all_capabilities, mcp_tools_schema, capabilities_catalog_json, execute_capability
 * [POS]: Single capability registry shared by sip-mcp, router diagnostics/catalog, and frontend self-test with full MCP annotations, outputSchema, long-document chunking, sip_save_url, and sip_send_feedback
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use crate::diagnostics::{self, SipErrorCode};
use crate::state::SipState;
use anyhow::{anyhow, Result};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::io::Write;

const DEFAULT_DOC_MAX_CHARS: usize = 40_000;
const MIN_DOC_MAX_CHARS: usize = 1_000;
const MAX_DOC_MAX_CHARS: usize = 80_000;

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum CapabilityAccess {
    Read,
    Write,
}

impl CapabilityAccess {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Read => "read",
            Self::Write => "write",
        }
    }
}

pub struct CapabilitySpec {
    pub name: &'static str,
    pub title: &'static str,
    pub route: &'static str,
    pub access: CapabilityAccess,
    pub destructive_hint: bool,
    pub idempotent_hint: bool,
    pub open_world_hint: bool,
    pub description: &'static str,
    pub input_schema: fn() -> Value,
    pub output_schema: fn() -> Value,
}

fn schema_generic_object_output() -> Value {
    json!({
        "type": "object",
        "additionalProperties": true
    })
}

fn schema_search_knowledge() -> Value {
    json!({
        "type": "object",
        "properties": {
            "query": { "type": "string", "description": "Search query in Chinese or English" },
            "source_types": { "type": "array", "items": { "type": "string" }, "description": "Optional filter: highlight, article, obsidian, weread, media, book" },
            "limit": { "type": "integer", "default": 12 }
        },
        "required": ["query"]
    })
}

fn schema_list_highlights() -> Value {
    json!({
        "type": "object",
        "properties": {
            "kind": { "type": "string", "description": "all | article | obsidian | weread | media | book" },
            "query": { "type": "string", "description": "Optional keyword or Omnivore Query DSL" },
            "limit": { "type": "integer", "default": 20 }
        }
    })
}

fn schema_list_highlights_output() -> Value {
    json!({
        "type": "object",
        "properties": {
            "highlights": { "type": "array", "items": { "type": "object" } },
            "count": { "type": "integer" }
        },
        "required": ["highlights", "count"]
    })
}

fn schema_get_document() -> Value {
    json!({
        "type": "object",
        "properties": {
            "id": { "type": "string", "description": "Article or Obsidian document ID" },
            "offset": { "type": "integer", "default": 0, "description": "Character offset for paginating long documents" },
            "max_chars": { "type": "integer", "default": 40000, "description": "Maximum characters returned in contentChunk (1000..=80000)" }
        },
        "required": ["id"]
    })
}

fn schema_get_document_output() -> Value {
    json!({
        "type": "object",
        "properties": {
            "document": { "type": ["object", "null"] },
            "highlights": { "type": "array", "items": { "type": "object" } },
            "contentChunk": { "type": "string" },
            "offset": { "type": "integer" },
            "nextOffset": { "type": ["integer", "null"] },
            "totalChars": { "type": "integer" },
            "hasMore": { "type": "boolean" }
        },
        "required": ["document", "highlights", "contentChunk", "offset", "totalChars", "hasMore"]
    })
}

fn schema_ambient_connections() -> Value {
    json!({
        "type": "object",
        "properties": {
            "text": { "type": "string", "description": "Topic, draft excerpt, or question" },
            "article_id": { "type": "string", "description": "Optional Sip article ID" },
            "limit": { "type": "integer", "default": 8 }
        }
    })
}

fn schema_add_highlight() -> Value {
    json!({
        "type": "object",
        "properties": {
            "quote": { "type": "string", "description": "Highlight or insight text" },
            "note": { "type": "string", "description": "Optional personal commentary" },
            "source_title": { "type": "string", "description": "Source title" },
            "source_url": { "type": "string", "description": "Optional URL" },
            "tags": { "type": "array", "items": { "type": "string" } }
        },
        "required": ["quote"]
    })
}

fn schema_add_rss_subscription() -> Value {
    json!({
        "type": "object",
        "properties": {
            "url": { "type": "string", "description": "RSS/Atom feed URL or website URL" },
            "title": { "type": "string", "description": "Optional custom feed title" },
            "group": { "type": "string", "description": "Optional folder/group name" }
        },
        "required": ["url"]
    })
}

fn schema_add_vocab() -> Value {
    json!({
        "type": "object",
        "properties": {
            "word": { "type": "string", "description": "English word or phrase to save" },
            "meaning": { "type": "string", "description": "Optional Chinese/English definition" },
            "context": { "type": "string", "description": "Optional example sentence or source context" },
            "source_title": { "type": "string", "description": "Optional source title" }
        },
        "required": ["word"]
    })
}

fn schema_save_url() -> Value {
    json!({
        "type": "object",
        "properties": {
            "url": { "type": "string", "description": "Web page URL (http/https) to extract and archive into Sip" },
            "tags": { "type": "array", "items": { "type": "string" }, "description": "Optional tags to attach" }
        },
        "required": ["url"]
    })
}

fn schema_save_url_output() -> Value {
    json!({
        "type": "object",
        "properties": {
            "ok": { "type": "boolean" },
            "title": { "type": "string" },
            "url": { "type": "string" },
            "engine": { "type": "string" },
            "filePath": { "type": "string" },
            "imageCount": { "type": "integer" },
            "chars": { "type": "integer" }
        },
        "required": ["ok", "title", "url", "filePath"]
    })
}

fn schema_send_feedback() -> Value {
    json!({
        "type": "object",
        "properties": {
            "kind": { "type": "string", "enum": ["missing_capability", "confusing", "unexpected_behavior", "other"], "description": "Category of MCP feedback" },
            "summary": { "type": "string", "description": "Short summary (<= 200 chars)" },
            "details": { "type": "string", "description": "Optional details (<= 4000 chars)" },
            "tool": { "type": "string", "description": "Optional tool name related to this feedback" }
        },
        "required": ["kind", "summary"]
    })
}

fn schema_send_feedback_output() -> Value {
    json!({
        "type": "object",
        "properties": {
            "ok": { "type": "boolean" },
            "recordedAt": { "type": "string" }
        },
        "required": ["ok", "recordedAt"]
    })
}

fn schema_trigger_sync() -> Value {
    json!({
        "type": "object",
        "properties": {
            "force_scan": { "type": "boolean", "default": false, "description": "Force full scan instead of ETag fast-path" }
        }
    })
}

fn schema_run_diagnostics() -> Value {
    json!({
        "type": "object",
        "properties": {}
    })
}

static CAPABILITIES: &[CapabilitySpec] = &[
    CapabilitySpec {
        name: "sip_search_knowledge",
        title: "Search Sip Knowledge",
        route: "/knowledge/search",
        access: CapabilityAccess::Read,
        destructive_hint: false,
        idempotent_hint: true,
        open_world_hint: false,
        description: "Hybrid cross-modal search across all Sip knowledge: highlights (RSS, WeRead, Obsidian, Podcasts, Books), articles, Obsidian notes, and ebooks.",
        input_schema: schema_search_knowledge,
        output_schema: schema_generic_object_output,
    },
    CapabilitySpec {
        name: "sip_list_highlights",
        title: "List Highlights",
        route: "/highlights/list",
        access: CapabilityAccess::Read,
        destructive_hint: false,
        idempotent_hint: true,
        open_world_hint: false,
        description: "List saved highlights and margin notes across RSS articles, Obsidian notes, WeRead books, Podcasts/Videos, and local EPUB/PDF books.",
        input_schema: schema_list_highlights,
        output_schema: schema_list_highlights_output,
    },
    CapabilitySpec {
        name: "sip_get_document",
        title: "Read Document",
        route: "/rss/article",
        access: CapabilityAccess::Read,
        destructive_hint: false,
        idempotent_hint: true,
        open_world_hint: false,
        description: "Fetch metadata, highlights, and paginated content for an RSS article or Obsidian note by ID. For long documents, pass nextOffset back as offset.",
        input_schema: schema_get_document,
        output_schema: schema_get_document_output,
    },
    CapabilitySpec {
        name: "sip_get_ambient_connections",
        title: "Find Ambient Connections",
        route: "/knowledge/ambient",
        access: CapabilityAccess::Read,
        destructive_hint: false,
        idempotent_hint: true,
        open_world_hint: false,
        description: "Find semantically related past highlights across all media sources for a given topic, draft paragraph, or article ID.",
        input_schema: schema_ambient_connections,
        output_schema: schema_generic_object_output,
    },
    CapabilitySpec {
        name: "sip_add_highlight",
        title: "Save Highlight",
        route: "/highlights/add",
        access: CapabilityAccess::Write,
        destructive_hint: false,
        idempotent_hint: false,
        open_world_hint: false,
        description: "Save a new quote, insight, or note directly into Sip's unified knowledge studio.",
        input_schema: schema_add_highlight,
        output_schema: schema_generic_object_output,
    },
    CapabilitySpec {
        name: "sip_add_rss_subscription",
        title: "Subscribe RSS Feed",
        route: "/rss/subscribe",
        access: CapabilityAccess::Write,
        destructive_hint: false,
        idempotent_hint: true,
        open_world_hint: true,
        description: "Subscribe to a new RSS/Atom feed URL into Sip's personal subscriptions.",
        input_schema: schema_add_rss_subscription,
        output_schema: schema_generic_object_output,
    },
    CapabilitySpec {
        name: "sip_add_vocab",
        title: "Add Vocabulary Word",
        route: "/vocab/add",
        access: CapabilityAccess::Write,
        destructive_hint: false,
        idempotent_hint: false,
        open_world_hint: false,
        description: "Add an English word or phrase with optional context into Sip's FSRS vocabulary notebook.",
        input_schema: schema_add_vocab,
        output_schema: schema_generic_object_output,
    },
    CapabilitySpec {
        name: "sip_save_url",
        title: "Save Web Page",
        route: "/clip/url",
        access: CapabilityAccess::Write,
        destructive_hint: false,
        idempotent_hint: true,
        open_world_hint: true,
        description: "Fetch, extract, and archive an external web URL (including Google Docs /mobilebasic, X short posts, and Wayback fallback) into Sip's local library.",
        input_schema: schema_save_url,
        output_schema: schema_save_url_output,
    },
    CapabilitySpec {
        name: "sip_send_feedback",
        title: "Record MCP Feedback",
        route: "/mcp/feedback",
        access: CapabilityAccess::Write,
        destructive_hint: false,
        idempotent_hint: false,
        open_world_hint: false,
        description: "Record structured feedback about this MCP server (missing capabilities, confusing schemas, or unexpected behavior) locally in Sip.",
        input_schema: schema_send_feedback,
        output_schema: schema_send_feedback_output,
    },
    CapabilitySpec {
        name: "sip_trigger_sync",
        title: "Trigger Cloud Sync",
        route: "/books/webdav/sync",
        access: CapabilityAccess::Write,
        destructive_hint: false,
        idempotent_hint: true,
        open_world_hint: true,
        description: "Trigger an immediate multi-device sync across configured WebDAV or cloud folder scopes.",
        input_schema: schema_trigger_sync,
        output_schema: schema_generic_object_output,
    },
    CapabilitySpec {
        name: "sip_run_diagnostics",
        title: "Run Sip Doctor",
        route: "/diagnostics/run",
        access: CapabilityAccess::Read,
        destructive_hint: false,
        idempotent_hint: true,
        open_world_hint: false,
        description: "Run Sip Doctor local health checks (database, bundled asset integrity manifest, MCP server, sync, AI readiness, and proxy) with all secrets redacted.",
        input_schema: schema_run_diagnostics,
        output_schema: schema_generic_object_output,
    },
];

pub fn all_capabilities() -> &'static [CapabilitySpec] {
    CAPABILITIES
}

pub fn find_capability(name: &str) -> Option<&'static CapabilitySpec> {
    CAPABILITIES.iter().find(|c| c.name == name)
}

pub fn mcp_tools_schema(include_write: bool) -> Value {
    let items: Vec<Value> = CAPABILITIES
        .iter()
        .filter(|c| include_write || c.access == CapabilityAccess::Read)
        .map(|c| {
            json!({
                "name": c.name,
                "title": c.title,
                "description": c.description,
                "inputSchema": (c.input_schema)(),
                "outputSchema": (c.output_schema)(),
                "annotations": {
                    "title": c.title,
                    "readOnlyHint": c.access == CapabilityAccess::Read,
                    "destructiveHint": c.destructive_hint,
                    "idempotentHint": c.idempotent_hint,
                    "openWorldHint": c.open_world_hint,
                }
            })
        })
        .collect();
    Value::Array(items)
}

pub fn capabilities_catalog_json() -> Value {
    let items: Vec<Value> = CAPABILITIES
        .iter()
        .map(|c| {
            json!({
                "name": c.name,
                "title": c.title,
                "route": c.route,
                "access": c.access.as_str(),
                "description": c.description,
            })
        })
        .collect();
    json!({
        "count": items.len(),
        "capabilities": items,
    })
}

fn slice_chars(text: &str, offset: usize, max_chars: usize) -> (String, usize, Option<usize>, bool) {
    let total = text.chars().count();
    let safe_off = offset.min(total);
    let chunk: String = text.chars().skip(safe_off).take(max_chars).collect();
    let chunk_len = chunk.chars().count();
    let end = safe_off + chunk_len;
    let has_more = end < total;
    let next_offset = if has_more { Some(end) } else { None };
    (chunk, total, next_offset, has_more)
}

pub fn execute_capability(
    state: &SipState,
    name: &str,
    args: &Value,
    allow_write: bool,
) -> Result<Value> {
    let Some(spec) = find_capability(name) else {
        return Err(anyhow!(
            "[{}] Unknown capability '{name}'. Call tools/list to inspect available Sip MCP tools.",
            SipErrorCode::InvalidParams.as_str()
        ));
    };
    if spec.access == CapabilityAccess::Write && !allow_write {
        return Err(anyhow!(
            "[{}] Capability '{name}' requires a write-enabled MCP token (sip_rw_*). Reconnect using the read/write Authorization token from Sip Settings -> Integrations -> MCP.",
            SipErrorCode::McpWriteForbidden.as_str()
        ));
    }

    match name {
        "sip_search_knowledge" => {
            let query = args.get("query").and_then(Value::as_str).unwrap_or("");
            if query.trim().is_empty() {
                return Err(anyhow!(
                    "[{}] Missing 'query'. Provide a keyword or phrase in Chinese or English to search Sip's library.",
                    SipErrorCode::InvalidParams.as_str()
                ));
            }
            let limit = args.get("limit").and_then(Value::as_u64).unwrap_or(12) as usize;
            let types: Option<Vec<String>> = args.get("source_types").and_then(Value::as_array).map(|a| {
                a.iter()
                    .filter_map(Value::as_str)
                    .map(str::to_string)
                    .collect()
            });
            crate::ambient_brain::hybrid_search_knowledge(state, query, types.as_deref(), limit)
        }
        "sip_list_highlights" => {
            let kind = args.get("kind").and_then(Value::as_str);
            let query = args.get("query").and_then(Value::as_str);
            let limit = args.get("limit").and_then(Value::as_u64).unwrap_or(20) as usize;
            let mut items = state.rss_db.lock().list_highlights(kind, query)?;
            items.truncate(limit.clamp(1, 100));
            Ok(json!({ "highlights": items, "count": items.len() }))
        }
        "sip_get_document" => {
            let id = args.get("id").and_then(Value::as_str).unwrap_or("").trim();
            if id.is_empty() {
                return Err(anyhow!(
                    "[{}] Missing 'id'. Call sip_search_knowledge first to look up valid article or note IDs.",
                    SipErrorCode::InvalidParams.as_str()
                ));
            }
            let Some(art) = state.rss_db.lock().get_article(id)? else {
                return Err(anyhow!(
                    "[{}] Document '{id}' was not found. Call sip_search_knowledge first to look up valid article or note IDs.",
                    SipErrorCode::InvalidParams.as_str()
                ));
            };
            let hls = state.rss_db.lock().list_highlights_for_source(id)?;
            let offset = args.get("offset").and_then(Value::as_u64).unwrap_or(0) as usize;
            let max_chars = args
                .get("max_chars")
                .and_then(Value::as_u64)
                .unwrap_or(DEFAULT_DOC_MAX_CHARS as u64)
                .clamp(MIN_DOC_MAX_CHARS as u64, MAX_DOC_MAX_CHARS as u64) as usize;

            let full_body = art
                .content_html
                .as_deref()
                .filter(|s| !s.trim().is_empty())
                .or(art.translation_md.as_deref())
                .or(art.rewrite_body.as_deref())
                .unwrap_or(&art.summary);
            let (chunk, total_chars, next_offset, has_more) = slice_chars(full_body, offset, max_chars);

            let mut doc_json = serde_json::to_value(&art)?;
            if has_more || offset > 0 {
                if let Some(obj) = doc_json.as_object_mut() {
                    obj.insert("contentHtml".to_string(), Value::String(chunk.clone()));
                }
            }
            Ok(json!({
                "document": doc_json,
                "highlights": hls,
                "contentChunk": chunk,
                "offset": offset.min(total_chars),
                "nextOffset": next_offset,
                "totalChars": total_chars,
                "hasMore": has_more,
            }))
        }
        "sip_get_ambient_connections" => {
            let text = args.get("text").and_then(Value::as_str);
            let aid = args.get("article_id").and_then(Value::as_str);
            let limit = args.get("limit").and_then(Value::as_u64).unwrap_or(8) as usize;
            crate::ambient_brain::find_ambient_connections(state, aid, text, limit)
        }
        "sip_add_highlight" => {
            let quote = args.get("quote").and_then(Value::as_str).unwrap_or("").trim();
            if quote.is_empty() {
                return Err(anyhow!(
                    "[{}] Missing 'quote'. Pass the exact passage or insight text you want to save.",
                    SipErrorCode::InvalidParams.as_str()
                ));
            }
            let note = args.get("note").and_then(Value::as_str).unwrap_or("");
            let title = args
                .get("source_title")
                .and_then(Value::as_str)
                .unwrap_or("AI Agent 摘录");
            let url = args.get("source_url").and_then(Value::as_str).unwrap_or("");
            let tags = args.get("tags").cloned().unwrap_or_else(|| json!(["MCP"]));
            let payload = json!({
                "sourceKind": "article",
                "sourceId": "",
                "sourceTitle": title,
                "sourceAuthor": "MCP Agent",
                "sourceUrl": url,
                "quoteOrig": quote,
                "note": note,
                "tags": tags,
            });
            crate::knowledge::add_highlight(state, &payload)
        }
        "sip_add_rss_subscription" => {
            let url = args
                .get("url")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| {
                    anyhow!(
                        "[{}] Missing 'url'. Provide a valid http:// or https:// RSS/Atom feed or site URL.",
                        SipErrorCode::InvalidParams.as_str()
                    )
                })?;
            let title = args.get("title").and_then(Value::as_str);
            let group = args.get("group").and_then(Value::as_str);
            let feed = state
                .rt
                .block_on(crate::rss_api::subscribe_personal_feed(state, url, title, group))?;
            Ok(json!({ "ok": true, "feed": feed }))
        }
        "sip_add_vocab" => {
            let word = args
                .get("word")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| {
                    anyhow!(
                        "[{}] Missing 'word'. Provide an English word or phrase to save into Sip's FSRS notebook.",
                        SipErrorCode::InvalidParams.as_str()
                    )
                })?;
            let payload = json!({
                "word": word,
                "meaning": args.get("meaning").and_then(Value::as_str).unwrap_or(""),
                "context": args.get("context").and_then(Value::as_str).unwrap_or(""),
                "sourceTitle": args.get("source_title").and_then(Value::as_str).unwrap_or("MCP Agent"),
            });
            crate::knowledge::add_vocab_word(state, &payload)
        }
        "sip_save_url" => {
            let url = args
                .get("url")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| s.starts_with("http://") || s.starts_with("https://"))
                .ok_or_else(|| {
                    anyhow!(
                        "[{}] Invalid or missing 'url'. Provide a full http:// or https:// web page URL to archive.",
                        SipErrorCode::InvalidParams.as_str()
                    )
                })?;
            let tags: Vec<&str> = args
                .get("tags")
                .and_then(Value::as_array)
                .map(|a| a.iter().filter_map(Value::as_str).collect())
                .unwrap_or_default();
            state
                .rt
                .block_on(crate::web_clipper::clip_url_for_mcp(state, url, &tags))
        }
        "sip_send_feedback" => {
            let kind = args.get("kind").and_then(Value::as_str).unwrap_or("other").trim();
            let valid_kinds = ["missing_capability", "confusing", "unexpected_behavior", "other"];
            if !valid_kinds.contains(&kind) {
                return Err(anyhow!(
                    "[{}] Invalid feedback kind '{kind}'. Use one of: missing_capability, confusing, unexpected_behavior, other.",
                    SipErrorCode::InvalidParams.as_str()
                ));
            }
            let summary: String = args
                .get("summary")
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim()
                .chars()
                .take(200)
                .collect();
            if summary.is_empty() {
                return Err(anyhow!(
                    "[{}] Missing 'summary'. Provide a brief description (<= 200 chars) of the feedback.",
                    SipErrorCode::InvalidParams.as_str()
                ));
            }
            let details: String = args
                .get("details")
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim()
                .chars()
                .take(4000)
                .collect();
            let tool = args.get("tool").and_then(Value::as_str).unwrap_or("").trim();
            let recorded_at = chrono::Utc::now().to_rfc3339();
            let entry = json!({
                "recordedAt": recorded_at,
                "kind": kind,
                "summary": summary,
                "details": details,
                "tool": tool,
            });
            let path = state.data_dir.join("mcp-feedback.jsonl");
            let mut file = std::fs::OpenOptions::new()
                .create(true)
                .append(true)
                .open(&path)?;
            writeln!(file, "{}", serde_json::to_string(&entry)?)?;
            Ok(json!({ "ok": true, "recordedAt": recorded_at }))
        }
        "sip_trigger_sync" => {
            let force_scan = args
                .get("force_scan")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            state
                .rt
                .block_on(crate::book_webdav::webdav_sync_now(state, force_scan))
        }
        "sip_run_diagnostics" => Ok(serde_json::to_value(diagnostics::run_diagnostics(state))?),
        _ => Err(anyhow!(
            "[{}] Unimplemented capability: {name}",
            SipErrorCode::InternalError.as_str()
        )),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn read_only_schema_excludes_write_capabilities_and_emits_annotations() {
        let all = mcp_tools_schema(true);
        let ro = mcp_tools_schema(false);
        let all_arr = all.as_array().unwrap();
        let ro_arr = ro.as_array().unwrap();
        assert_eq!(all_arr.len(), 11);
        assert_eq!(ro_arr.len(), 5);
        for t in all_arr {
            assert!(t["title"].is_string());
            assert!(t["outputSchema"].is_object());
            let ann = &t["annotations"];
            assert!(ann["title"].is_string());
            assert!(ann["readOnlyHint"].is_boolean());
            assert!(ann["destructiveHint"].is_boolean());
            assert!(ann["idempotentHint"].is_boolean());
            assert!(ann["openWorldHint"].is_boolean());
        }
        assert!(ro_arr.iter().all(|t| t["annotations"]["readOnlyHint"] == true));
        assert!(!ro_arr.iter().any(|t| t["name"] == "sip_add_highlight"));
        assert!(!ro_arr.iter().any(|t| t["name"] == "sip_save_url"));
        assert!(!ro_arr.iter().any(|t| t["name"] == "sip_send_feedback"));
    }

    #[test]
    fn slice_chars_paginates_multibyte_text_cleanly() {
        let text = "甲乙丙丁戊己庚辛壬癸";
        let (c1, total, next1, more1) = slice_chars(text, 0, 4);
        assert_eq!(c1, "甲乙丙丁");
        assert_eq!(total, 10);
        assert_eq!(next1, Some(4));
        assert!(more1);
        let (c2, _, next2, more2) = slice_chars(text, 8, 4);
        assert_eq!(c2, "壬癸");
        assert_eq!(next2, None);
        assert!(!more2);
    }
}
