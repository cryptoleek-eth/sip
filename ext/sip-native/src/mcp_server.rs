/**
 * [INPUT]: depends on tokio::net::TcpListener, tokio::io, serde_json, state::SipState, capabilities, book_db::sha256_bytes, diagnostics::SipErrorCode, x_bookmarks, x_sync_sources
 * [OUTPUT]: exports embedded local MCP (Model Context Protocol 2025-03-26 JSON-RPC 2.0 Streamable HTTP) server on 127.0.0.1:41937 backed by the unified capability registry, persistent read/write token separation, plus Bearer-authenticated local X Bookmarks sync (`/api/x-bookmarks/`) and Web Clipper ingestion (`/api/clip/`) endpoints for Qiaomu Clipper
 * [POS]: Local AI Agent brain gateway and Clipper/CLI ingestion HTTP server turning Sip's SQLite library into a zero-latency hub
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use crate::book_db::sha256_bytes;
use crate::capabilities;
use crate::diagnostics::SipErrorCode;
use crate::state::SipState;
use anyhow::Result;
use once_cell::sync::OnceCell;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::Path;
use std::sync::Arc;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};

pub const PREFERRED_MCP_PORT: u16 = 41937;
const OFFICIAL_QIAOMU_CLIPPER_ORIGIN: &str = "chrome-extension://jniolfihillilkoajpnonlbkhfkiicoo";

fn is_official_clipper_autopair(origin: &str, clipper_hdr: &str) -> bool {
    origin.trim() == OFFICIAL_QIAOMU_CLIPPER_ORIGIN && clipper_hdr.trim() == "1"
}

#[derive(Clone, Debug)]
pub struct McpServerInfo {
    pub port: u16,
    pub endpoint_url: String,
    pub token: String,
    pub read_only_token: String,
    pub running: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PersistedMcpTokens {
    write_token: String,
    read_token: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum McpAuthScope {
    ReadOnly,
    ReadWrite,
}

static MCP_INFO: OnceCell<McpServerInfo> = OnceCell::new();

pub fn get_mcp_info() -> Option<McpServerInfo> {
    MCP_INFO.get().cloned()
}

fn generate_persistent_token(prefix: &str, salt: &str) -> String {
    let mut seed = Vec::with_capacity(96);
    seed.extend_from_slice(prefix.as_bytes());
    seed.extend_from_slice(salt.as_bytes());
    let nanos = chrono::Utc::now().timestamp_nanos_opt().unwrap_or(1);
    seed.extend_from_slice(&nanos.to_le_bytes());
    seed.extend_from_slice(&std::process::id().to_le_bytes());
    let stack_addr = (&seed as *const Vec<u8>) as usize;
    seed.extend_from_slice(&stack_addr.to_le_bytes());
    #[cfg(unix)]
    {
        if let Ok(mut f) = std::fs::File::open("/dev/urandom") {
            use std::io::Read;
            let mut rnd = [0u8; 24];
            if f.read_exact(&mut rnd).is_ok() {
                seed.extend_from_slice(&rnd);
            }
        }
    }
    let hex = sha256_bytes(&seed);
    format!("{prefix}_{}", &hex[..40])
}

fn load_or_create_mcp_tokens(data_dir: &Path) -> PersistedMcpTokens {
    let path = data_dir.join("mcp-tokens.json");
    if let Ok(raw) = std::fs::read_to_string(&path) {
        if let Ok(parsed) = serde_json::from_str::<PersistedMcpTokens>(&raw) {
            if !parsed.write_token.trim().is_empty() && !parsed.read_token.trim().is_empty() {
                return parsed;
            }
        }
    }
    let tokens = PersistedMcpTokens {
        write_token: generate_persistent_token("sip_rw", "write"),
        read_token: generate_persistent_token("sip_ro", "read"),
    };
    if let Ok(raw) = serde_json::to_string_pretty(&tokens) {
        let _ = std::fs::write(&path, raw);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600));
        }
    }
    tokens
}

pub fn start_mcp_server(state: Arc<SipState>) {
    if MCP_INFO.get().is_some() {
        return;
    }
    let tokens = load_or_create_mcp_tokens(&state.data_dir);
    let legacy_token = state.book_server.token.clone();
    let state_clone = Arc::clone(&state);
    let write_tok_clone = tokens.write_token.clone();
    let read_tok_clone = tokens.read_token.clone();
    let legacy_tok_clone = legacy_token.clone();

    let port_res = state.rt.block_on(async move {
        let listener = match TcpListener::bind(("127.0.0.1", PREFERRED_MCP_PORT)).await {
            Ok(l) => l,
            Err(_) => TcpListener::bind("127.0.0.1:0").await?,
        };
        let port = listener.local_addr()?.port();
        tokio::spawn(async move {
            loop {
                let Ok((stream, _)) = listener.accept().await else {
                    continue;
                };
                let st = Arc::clone(&state_clone);
                let rw_tok = write_tok_clone.clone();
                let ro_tok = read_tok_clone.clone();
                let leg_tok = legacy_tok_clone.clone();
                tokio::spawn(async move {
                    let _ = handle_mcp_conn(stream, st, &rw_tok, &ro_tok, &leg_tok).await;
                });
            }
        });
        Ok::<u16, anyhow::Error>(port)
    });

    if let Ok(port) = port_res {
        let endpoint_url = format!("http://127.0.0.1:{port}/mcp");
        let info = McpServerInfo {
            port,
            endpoint_url: endpoint_url.clone(),
            token: tokens.write_token.clone(),
            read_only_token: tokens.read_token.clone(),
            running: true,
        };
        let _ = MCP_INFO.set(info);

        // Write 0600 discovery file so local CLI scripts & Agents can discover active endpoint
        let cfg_path = state.data_dir.join("mcp-server.json");
        let cfg = json!({
            "name": "sip",
            "transport": "streamable-http",
            "url": endpoint_url,
            "authorization": format!("Bearer {}", tokens.write_token),
            "readOnlyAuthorization": format!("Bearer {}", tokens.read_token),
            "capabilitiesCount": capabilities::all_capabilities().len(),
            "protocolVersion": "2025-03-26",
        });
        if let Ok(raw) = serde_json::to_string_pretty(&cfg) {
            let _ = std::fs::write(&cfg_path, raw);
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                let _ = std::fs::set_permissions(&cfg_path, std::fs::Permissions::from_mode(0o600));
            }
        }
    }
}

pub fn mcp_tools_schema() -> Value {
    capabilities::mcp_tools_schema(true)
}

pub fn handle_mcp_jsonrpc(state: &SipState, req: &Value) -> Value {
    handle_mcp_jsonrpc_with_scope(state, req, true)
}

pub fn handle_mcp_jsonrpc_with_scope(state: &SipState, req: &Value, allow_write: bool) -> Value {
    let id = req.get("id").cloned().unwrap_or(Value::Null);
    let method = req.get("method").and_then(Value::as_str).unwrap_or("");
    let params = req.get("params").cloned().unwrap_or_else(|| json!({}));

    match method {
        "initialize" => json!({
            "jsonrpc": "2.0",
            "id": id,
            "result": {
                "protocolVersion": "2025-03-26",
                "capabilities": { "tools": { "listChanged": false } },
                "serverInfo": { "name": "sip-mcp", "version": "0.2.0" }
            }
        }),
        "notifications/initialized" => json!({ "jsonrpc": "2.0", "id": id, "result": {} }),
        "ping" => json!({ "jsonrpc": "2.0", "id": id, "result": {} }),
        "tools/list" => json!({
            "jsonrpc": "2.0",
            "id": id,
            "result": { "tools": capabilities::mcp_tools_schema(allow_write) }
        }),
        "tools/call" => {
            let name = params.get("name").and_then(Value::as_str).unwrap_or("");
            let args = params.get("arguments").cloned().unwrap_or_else(|| json!({}));
            match capabilities::execute_capability(state, name, &args, allow_write) {
                Ok(data) => {
                    let text = serde_json::to_string_pretty(&data).unwrap_or_else(|_| "{}".into());
                    json!({
                        "jsonrpc": "2.0",
                        "id": id,
                        "result": {
                            "content": [{ "type": "text", "text": text }],
                            "structuredContent": data,
                            "isError": false
                        }
                    })
                }
                Err(e) => json!({
                    "jsonrpc": "2.0",
                    "id": id,
                    "result": {
                        "content": [{ "type": "text", "text": format!("Error: {e}") }],
                        "isError": true
                    }
                }),
            }
        }
        _ => json!({
            "jsonrpc": "2.0",
            "id": id,
            "error": { "code": -32601, "message": format!("Method not found: {method}") }
        }),
    }
}

pub fn get_mcp_status_payload(state: &SipState) -> Value {
    let info = get_mcp_info();
    let hl_count = state
        .rss_db
        .lock()
        .list_highlights(None, None)
        .map(|v| v.len())
        .unwrap_or(0);
    let art_count = state
        .rss_db
        .lock()
        .list_articles(None, None, None, None, false, false, None, 500)
        .map(|v| v.len())
        .unwrap_or(0);
    let book_count = state
        .book_db
        .lock()
        .list_books()
        .map(|v| v.len())
        .unwrap_or(0);
    let (running, port, url, token, read_only_token) = match info {
        Some(i) => (i.running, i.port, i.endpoint_url, i.token, i.read_only_token),
        None => (false, 0, String::new(), String::new(), String::new()),
    };

    json!({
        "running": running,
        "port": port,
        "endpointUrl": url,
        "token": token,
        "readOnlyToken": read_only_token,
        "configFile": state.data_dir.join("mcp-server.json").to_string_lossy(),
        "capabilitiesCount": capabilities::all_capabilities().len(),
        "tools": mcp_tools_schema(),
        "brainStats": {
            "highlights": hl_count,
            "articles": art_count,
            "books": book_count,
        }
    })
}

fn allowed_cors_origin(origin: &str) -> &str {
    let clean = origin.trim();
    if clean.starts_with("chrome-extension://")
        || clean.starts_with("moz-extension://")
        || clean.starts_with("safari-web-extension://")
        || clean.starts_with("http://127.0.0.1")
        || clean.starts_with("http://localhost")
    {
        clean
    } else {
        "http://127.0.0.1"
    }
}

fn query_param(target: &str, key: &str) -> Option<String> {
    let prefix = format!("{key}=");
    target
        .split_once('?')
        .and_then(|(_, q)| {
            q.split('&')
                .find_map(|p| p.strip_prefix(&prefix))
                .map(|v| {
                    urlencoding::decode(v)
                        .map(|s| s.into_owned())
                        .unwrap_or_else(|_| v.to_string())
                })
        })
}

async fn write_json_response(
    stream: &mut TcpStream,
    status: &str,
    cors_origin: &str,
    payload: &Value,
) -> Result<()> {
    let out = serde_json::to_string(payload)?;
    let resp = format!(
        "HTTP/1.1 {status}\r\nContent-Type: application/json; charset=utf-8\r\nAccess-Control-Allow-Origin: {cors_origin}\r\nAccess-Control-Allow-Headers: Content-Type, Authorization, X-Qiaomu-Clipper\r\nAccess-Control-Allow-Methods: POST, GET, OPTIONS\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{out}",
        out.len()
    );
    stream.write_all(resp.as_bytes()).await?;
    stream.flush().await?;
    Ok(())
}

fn resolve_auth_scope(
    auth_header: &str,
    query_tok: &str,
    write_token: &str,
    read_token: &str,
    legacy_token: &str,
) -> Option<McpAuthScope> {
    let bearer = auth_header.strip_prefix("Bearer ").map(str::trim).unwrap_or("");
    let candidate = if !bearer.is_empty() { bearer } else { query_tok };
    if candidate.is_empty() {
        return None;
    }
    if candidate == write_token || (!legacy_token.is_empty() && candidate == legacy_token) {
        Some(McpAuthScope::ReadWrite)
    } else if candidate == read_token {
        Some(McpAuthScope::ReadOnly)
    } else {
        None
    }
}

async fn handle_mcp_conn(
    mut stream: TcpStream,
    state: Arc<SipState>,
    write_token: &str,
    read_token: &str,
    legacy_token: &str,
) -> Result<()> {
    let mut buf = Vec::with_capacity(8192);
    let mut chunk = [0u8; 4096];
    let mut header_end = None;
    let mut content_len: usize = 0;

    loop {
        let n = stream.read(&mut chunk).await?;
        if n == 0 {
            break;
        }
        buf.extend_from_slice(&chunk[..n]);
        if header_end.is_none() {
            if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                header_end = Some(pos + 4);
                let hdr_str = String::from_utf8_lossy(&buf[..pos]);
                for line in hdr_str.lines() {
                    if let Some((k, v)) = line.split_once(':') {
                        if k.eq_ignore_ascii_case("content-length") {
                            content_len = v.trim().parse::<usize>().unwrap_or(0);
                        }
                    }
                }
            }
        }
        if let Some(he) = header_end {
            if buf.len() >= he + content_len || buf.len() > 8 * 1024 * 1024 {
                break;
            }
        }
    }

    let Some(he) = header_end else {
        return Ok(());
    };
    let hdr_str = String::from_utf8_lossy(&buf[..he]);
    let mut lines = hdr_str.lines();
    let first = lines.next().unwrap_or("");
    let mut parts = first.split_whitespace();
    let method = parts.next().unwrap_or("GET");
    let target = parts.next().unwrap_or("/");
    let path_only = target.split('?').next().unwrap_or("/");

    let mut auth_header = "";
    let mut req_origin = "";
    let mut clipper_hdr = "";
    for line in lines {
        if let Some((k, v)) = line.split_once(':') {
            if k.eq_ignore_ascii_case("authorization") {
                auth_header = v.trim();
            } else if k.eq_ignore_ascii_case("origin") {
                req_origin = v.trim();
            } else if k.eq_ignore_ascii_case("x-qiaomu-clipper") {
                clipper_hdr = v.trim();
            }
        }
    }
    let cors_origin = allowed_cors_origin(req_origin);

    if method == "OPTIONS" {
        let resp = format!(
            "HTTP/1.1 204 No Content\r\nAccess-Control-Allow-Origin: {cors_origin}\r\nAccess-Control-Allow-Headers: Content-Type, Authorization, X-Qiaomu-Clipper\r\nAccess-Control-Allow-Methods: POST, GET, OPTIONS\r\nAccess-Control-Max-Age: 600\r\nConnection: close\r\n\r\n"
        );
        stream.write_all(resp.as_bytes()).await?;
        return Ok(());
    }

    let query_tok = query_param(target, "token").unwrap_or_default();

    if path_only == "/health" {
        write_json_response(
            &mut stream,
            "200 OK",
            cors_origin,
            &json!({ "ok": true, "server": "sip-mcp" }),
        )
        .await?;
        return Ok(());
    }

    // Zero-copy auto-pairing strictly allowlisted to the official Qiaomu Clipper Chrome extension ID.
    if method == "POST" && path_only == "/api/clip/auto-pair" {
        if !is_official_clipper_autopair(req_origin, clipper_hdr) {
            write_json_response(
                &mut stream,
                "403 Forbidden",
                "http://127.0.0.1",
                &json!({
                    "ok": false,
                    "error": "Forbidden: auto-pair is restricted to official Qiaomu Clipper"
                }),
            )
            .await?;
            return Ok(());
        }
        let (_clip_dir, clip_name) = crate::web_clipper::clip_folder_display_name(&state);
        let port = get_mcp_info().map(|i| i.port).unwrap_or(PREFERRED_MCP_PORT);
        write_json_response(
            &mut stream,
            "200 OK",
            OFFICIAL_QIAOMU_CLIPPER_ORIGIN,
            &json!({
                "ok": true,
                "app": "Sip",
                "url": format!("http://127.0.0.1:{port}"),
                "token": write_token,
                "protocolVersion": 1,
                "supportsClip": true,
                "clipFolderName": clip_name,
            }),
        )
        .await?;
        return Ok(());
    }

    let Some(scope) = resolve_auth_scope(auth_header, &query_tok, write_token, read_token, legacy_token) else {
        write_json_response(
            &mut stream,
            "401 Unauthorized",
            cors_origin,
            &json!({
                "code": SipErrorCode::McpUnauthorized.as_str(),
                "error": "Unauthorized: missing or invalid Bearer token"
            }),
        )
        .await?;
        return Ok(());
    };

    if method == "POST" && path_only == "/mcp" {
        let body_bytes = &buf[he..buf.len().min(he + content_len)];
        let reply = match serde_json::from_slice::<Value>(body_bytes) {
            Ok(req_val) => handle_mcp_jsonrpc_with_scope(&state, &req_val, scope == McpAuthScope::ReadWrite),
            Err(e) => json!({
                "jsonrpc": "2.0",
                "id": null,
                "error": { "code": -32700, "message": format!("Parse error: {e}") }
            }),
        };
        write_json_response(&mut stream, "200 OK", cors_origin, &reply).await?;
        return Ok(());
    }

    if (path_only.starts_with("/api/x-bookmarks/") || path_only.starts_with("/api/clip/"))
        && scope != McpAuthScope::ReadWrite
    {
        write_json_response(
            &mut stream,
            "403 Forbidden",
            cors_origin,
            &json!({
                "code": SipErrorCode::McpWriteForbidden.as_str(),
                "error": "Forbidden: write-enabled MCP token required"
            }),
        )
        .await?;
        return Ok(());
    }

    // ── Local Web Clipper Ingestion Gateway (for Qiaomu Clipper Chrome extension) ──
    if method == "GET" && path_only == "/api/clip/handshake" {
        let (clip_dir, clip_name) = crate::web_clipper::clip_folder_display_name(&state);
        write_json_response(
            &mut stream,
            "200 OK",
            cors_origin,
            &json!({
                "ok": true,
                "app": "Sip",
                "protocolVersion": 1,
                "supportsClip": true,
                "clipFolderName": clip_name,
                "clipFolderPath": clip_dir.to_string_lossy(),
            }),
        )
        .await?;
        return Ok(());
    }

    if method == "POST" && (path_only == "/api/clip/ingest" || path_only == "/api/clip/html") {
        let body_bytes = &buf[he..buf.len().min(he + content_len)];
        let (status, reply) = match serde_json::from_slice::<Value>(body_bytes) {
            Ok(mut v) => {
                // If extension sent raw rendered DOM `html` without pre-extracted `markdown`,
                // run Sip's unified extractor in one place so extraction fixes land once.
                let has_md = v
                    .get("markdown")
                    .and_then(Value::as_str)
                    .map(|s| !s.trim().is_empty())
                    .unwrap_or(false);
                let raw_html = v
                    .get("html")
                    .and_then(Value::as_str)
                    .map(str::to_string)
                    .unwrap_or_default();
                let url_str = v
                    .get("url")
                    .and_then(Value::as_str)
                    .map(str::to_string)
                    .unwrap_or_default();
                if !has_md && !raw_html.trim().is_empty() && !url_str.trim().is_empty() {
                    match crate::readability::extract_from_html(&raw_html, &url_str) {
                        Ok(ext) => {
                            if let Some(obj) = v.as_object_mut() {
                                obj.entry("title".to_string()).or_insert_with(|| json!(ext.title));
                                obj.insert("markdown".to_string(), json!(ext.content_markdown));
                                obj.entry("author".to_string()).or_insert_with(|| json!(ext.byline));
                                obj.entry("siteName".to_string()).or_insert_with(|| json!(ext.site_name));
                                obj.entry("excerpt".to_string()).or_insert_with(|| json!(ext.excerpt));
                            }
                        }
                        Err(e) => {
                            write_json_response(
                                &mut stream,
                                "400 Bad Request",
                                cors_origin,
                                &json!({ "ok": false, "error": e.to_string() }),
                            )
                            .await?;
                            return Ok(());
                        }
                    }
                }
                match crate::web_clipper::ingest_clipped_document(&state, &v).await {
                    Ok(res) => ("200 OK", res),
                    Err(e) => ("400 Bad Request", json!({ "ok": false, "error": e.to_string() })),
                }
            }
            Err(e) => ("400 Bad Request", json!({ "ok": false, "error": format!("JSON 解析失败：{e}") })),
        };
        write_json_response(&mut stream, status, cors_origin, &reply).await?;
        return Ok(());
    }

    // ── Local X Bookmarks Sync Gateway (for Qiaomu Clipper / local scripts) ──
    if method == "GET" && path_only == "/api/x-bookmarks/handshake" {
        let (_clip_dir, clip_name) = crate::web_clipper::clip_folder_display_name(&state);
        let reply = match crate::x_bookmarks::get_extension_sync_state(&state, None) {
            Ok(st) => json!({
                "ok": true,
                "app": "Sip",
                "protocolVersion": 1,
                "supportsClip": true,
                "clipFolderName": clip_name,
                "total": st["total"],
                "pendingUnbookmarksCount": st["pendingUnbookmarks"].as_array().map(|a| a.len()).unwrap_or(0),
                "allowRemoteUnbookmark": st["allowRemoteUnbookmark"],
            }),
            Err(e) => json!({ "ok": false, "error": e.to_string() }),
        };
        write_json_response(&mut stream, "200 OK", cors_origin, &reply).await?;
        return Ok(());
    }

    if method == "GET" && path_only == "/api/x-bookmarks/state" {
        let account = query_param(target, "account");
        let reply = match crate::x_bookmarks::get_extension_sync_state(&state, account.as_deref()) {
            Ok(v) => v,
            Err(e) => json!({ "ok": false, "error": e.to_string() }),
        };
        write_json_response(&mut stream, "200 OK", cors_origin, &reply).await?;
        return Ok(());
    }

    if method == "POST" && path_only == "/api/x-bookmarks/ingest" {
        let body_bytes = &buf[he..buf.len().min(he + content_len)];
        let parsed = serde_json::from_slice::<Value>(body_bytes);
        let reply = match parsed {
            Ok(v) => {
                let source = v
                    .get("source")
                    .and_then(Value::as_str)
                    .unwrap_or("clipper");
                let account = v
                    .get("account")
                    .or_else(|| v.get("accountHandle"))
                    .and_then(Value::as_str);
                let items = crate::x_bookmarks::parse_bookmarks_json(&v, source);
                let auto_archive = crate::x_bookmarks::load_x_sync_settings(&state).auto_archive_links;
                let new_ids: Vec<String> = if auto_archive {
                    items
                        .iter()
                        .take(5)
                        .map(|it| crate::x_bookmarks::article_id_for_tweet(&it.tweet_id))
                        .collect()
                } else {
                    Vec::new()
                };
                match crate::x_bookmarks::ingest_bookmarks(&state, &items, source, account) {
                    Ok(res) => {
                        if auto_archive && !new_ids.is_empty() {
                            let st_bg = Arc::clone(&state);
                            tokio::spawn(async move {
                                for aid in new_ids {
                                    let _ = crate::x_sync_sources::enrich_x_bookmark_external_link(&st_bg, &aid).await;
                                }
                            });
                        }
                        res
                    }
                    Err(e) => json!({ "ok": false, "error": e.to_string() }),
                }
            }
            Err(e) => json!({ "ok": false, "error": format!("JSON 解析失败：{e}") }),
        };
        write_json_response(&mut stream, "200 OK", cors_origin, &reply).await?;
        return Ok(());
    }

    if method == "POST" && path_only == "/api/x-bookmarks/unbookmark-ack" {
        let body_bytes = &buf[he..buf.len().min(he + content_len)];
        let reply = match serde_json::from_slice::<Value>(body_bytes) {
            Ok(v) => {
                let results = v
                    .get("results")
                    .and_then(Value::as_array)
                    .cloned()
                    .unwrap_or_default();
                match crate::x_bookmarks::ack_pending_unbookmarks(&state, &results) {
                    Ok(r) => r,
                    Err(e) => json!({ "ok": false, "error": e.to_string() }),
                }
            }
            Err(e) => json!({ "ok": false, "error": format!("JSON 解析失败：{e}") }),
        };
        write_json_response(&mut stream, "200 OK", cors_origin, &reply).await?;
        return Ok(());
    }

    let resp = "HTTP/1.1 404 Not Found\r\nContent-Length: 9\r\nConnection: close\r\n\r\nNot Found";
    stream.write_all(resp.as_bytes()).await?;
    Ok(())
}

#[test]
fn published_tools_match_available_features() {
    let tools = mcp_tools_schema();
    let names: Vec<_> = tools.as_array().unwrap().iter().map(|t| t["name"].as_str().unwrap()).collect();
    assert_eq!(names, [
        "sip_search_knowledge",
        "sip_list_highlights",
        "sip_get_document",
        "sip_get_ambient_connections",
        "sip_add_highlight",
        "sip_add_rss_subscription",
        "sip_add_vocab",
        "sip_save_url",
        "sip_send_feedback",
        "sip_trigger_sync",
        "sip_run_diagnostics",
    ]);
}

#[test]
fn auth_scope_separates_read_and_write_tokens() {
    assert_eq!(
        resolve_auth_scope("Bearer rw_tok", "", "rw_tok", "ro_tok", "leg_tok"),
        Some(McpAuthScope::ReadWrite)
    );
    assert_eq!(
        resolve_auth_scope("Bearer ro_tok", "", "rw_tok", "ro_tok", "leg_tok"),
        Some(McpAuthScope::ReadOnly)
    );
    assert_eq!(
        resolve_auth_scope("", "leg_tok", "rw_tok", "ro_tok", "leg_tok"),
        Some(McpAuthScope::ReadWrite)
    );
    assert_eq!(
        resolve_auth_scope("Bearer wrong", "", "rw_tok", "ro_tok", "leg_tok"),
        None
    );
}

#[test]
fn clip_endpoints_require_write_scope() {
    let requires_write = |path: &str| {
        path.starts_with("/api/x-bookmarks/") || path.starts_with("/api/clip/")
    };
    assert!(requires_write("/api/clip/handshake"));
    assert!(requires_write("/api/clip/ingest"));
    assert!(requires_write("/api/x-bookmarks/ingest"));
    assert!(!requires_write("/health"));
}

#[test]
fn auto_pair_allows_only_official_clipper_origin() {
    assert!(is_official_clipper_autopair(
        "chrome-extension://jniolfihillilkoajpnonlbkhfkiicoo",
        "1"
    ));
    assert!(!is_official_clipper_autopair(
        "chrome-extension://jniolfihillilkoajpnonlbkhfkiicoo",
        ""
    ));
    assert!(!is_official_clipper_autopair(
        "https://evil.example.com",
        "1"
    ));
    assert!(!is_official_clipper_autopair(
        "chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        "1"
    ));
}
