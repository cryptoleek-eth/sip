/**
 * [INPUT]: depends on state::SipState, book_db, book_discovery, rusqlite, base64, std::process::Command, assets/book-engine/kindle-converter.cjs
 * [OUTPUT]: Windows system TTS and legacy macos request compatibility; exports local book/font/cover importers & font removal, native rusqlite Calibre library search & importer, Kindle wireless (KOReader & Native AZW3) transfer, and macOS native / extended TTS engines
 * [POS]: Desktop power-tool backend bringing full Qiaomu Reader Calibre, Kindle, Font, and TTS parity into Sip
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
use crate::book_db::{sha256_bytes, supported_book_format, BookItem, CustomFontEntry};
use crate::book_discovery::import_downloaded_book;
use crate::state::SipState;
use anyhow::{anyhow, Result};
use base64::{engine::general_purpose::STANDARD as B64, Engine as _};
use rusqlite::{Connection, OpenFlags};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::process::Command;

const KINDLE_CONVERTER_CJS_GZ: &[u8] = include_bytes!("../assets/book-engine/kindle-converter.cjs.gz");

// ── 1. Local Book / Cover / Font Import ──────────────────────────────────────
pub fn import_book_base64(state: &SipState, payload: &Value) -> Result<Value> {
    let file_name = payload
        .get("fileName")
        .and_then(Value::as_str)
        .ok_or_else(|| anyhow!("缺少文件名"))?;
    let data_b64 = payload
        .get("base64")
        .and_then(Value::as_str)
        .ok_or_else(|| anyhow!("缺少文件数据"))?;
    let bytes = B64
        .decode(data_b64)
        .map_err(|e| anyhow!("文件数据解码失败：{e}"))?;
    let book = import_downloaded_book(state, &bytes, file_name, "", "", "local", None)?;
    Ok(json!({ "book": book }))
}

fn percent_decode_path(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            let h1 = (bytes[i + 1] as char).to_digit(16);
            let h2 = (bytes[i + 2] as char).to_digit(16);
            if let (Some(a), Some(b)) = (h1, h2) {
                out.push(((a << 4) | b) as u8);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

#[cfg(target_os = "macos")]
fn resolve_macos_file_reference_url(file_url: &str) -> Option<String> {
    let script = r#"ObjC.import('Foundation');
function run(argv) {
  var u = $.NSURL.URLWithString(argv[0]);
  if (!u || !u.filePathURL) return '';
  var p = u.filePathURL.path;
  return p ? ObjC.unwrap(p) : '';
}"#;
    let output = Command::new("osascript")
        .args(["-l", "JavaScript", "-e", script, "--", file_url])
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let resolved = String::from_utf8_lossy(&output.stdout).trim().to_string();
    if resolved.is_empty() {
        None
    } else {
        Some(resolved)
    }
}

fn resolve_dropped_book_path(raw: &str) -> Result<PathBuf> {
    let trimmed = raw.trim().trim_matches('"').trim_matches('\'');
    if trimmed.is_empty() {
        return Err(anyhow!("拖入的文件路径为空"));
    }

    // Handle macOS AppKit / WeChat File Reference URLs: file:///.file/id=...
    if trimmed.contains("/.file/id=") {
        #[cfg(target_os = "macos")]
        {
            let full_url = if trimmed.starts_with("file://") {
                trimmed.to_string()
            } else {
                format!("file://{trimmed}")
            };
            if let Some(posix) = resolve_macos_file_reference_url(&full_url) {
                return Ok(PathBuf::from(posix));
            }
        }
        return Err(anyhow!(
            "无法解析系统文件引用（若从微信拖入，请先在微信中打开/下载文件，或先拖到桌面再导入）"
        ));
    }

    // Strip file://localhost/ or file:// and decode percent-encoding
    let without_scheme = if let Some(rest) = trimmed.strip_prefix("file://localhost") {
        rest
    } else if let Some(rest) = trimmed.strip_prefix("file://") {
        rest
    } else {
        trimmed
    };
    let without_query = without_scheme
        .split('?')
        .next()
        .unwrap_or(without_scheme)
        .split('#')
        .next()
        .unwrap_or(without_scheme);

    let direct = PathBuf::from(without_query);
    if direct.is_file() {
        return Ok(direct);
    }
    let decoded = percent_decode_path(without_query);
    Ok(PathBuf::from(decoded))
}

fn detect_book_format_from_bytes(bytes: &[u8]) -> Option<&'static str> {
    if bytes.len() >= 5 && bytes.starts_with(b"%PDF-") {
        return Some("pdf");
    }
    if bytes.len() >= 68 && &bytes[60..68] == b"BOOKMOBI" {
        return Some("mobi");
    }
    // ZIP container: inspect for EPUB signature
    if bytes.len() >= 4 && bytes.starts_with(b"PK\x03\x04") {
        let head_len = bytes.len().min(4096);
        let head = &bytes[..head_len];
        if head.windows(20).any(|w| w == b"application/epub+zip")
            || head.windows(22).any(|w| w == b"META-INF/container.xml")
        {
            return Some("epub");
        }
    }
    None
}

fn is_transient_app_cache_path(p: &Path) -> bool {
    let s = p.to_string_lossy();
    s.contains("com.tencent.xinWeChat")
        || s.contains("/WeChat/")
        || s.starts_with("/var/folders/")
        || s.starts_with("/private/var/folders/")
        || s.starts_with("/tmp/")
        || s.starts_with("/private/tmp/")
}

pub fn import_book_from_path(state: &SipState, path_str: &str, link_only: bool) -> Result<Value> {
    let src = resolve_dropped_book_path(path_str)?;
    let clean = src.to_string_lossy().to_string();
    if !src.is_file() {
        if clean.contains("xinWeChat") || clean.contains("WeChat") {
            return Err(anyhow!(
                "找不到该微信文件（请先在微信中点击下载完成，或先拖到桌面/下载目录后再导入）"
            ));
        }
        return Err(anyhow!("找不到本地书籍文件：{clean}"));
    }
    let bytes = std::fs::read(&src).map_err(|e| {
        if e.kind() == std::io::ErrorKind::PermissionDenied {
            anyhow!("无权读取该文件（请先保存到桌面或下载目录后再拖入）")
        } else {
            anyhow!("读取书籍文件失败：{e}")
        }
    })?;

    let ext = src.extension().and_then(|e| e.to_str()).unwrap_or("");
    let format = supported_book_format(ext)
        .or_else(|| detect_book_format_from_bytes(&bytes))
        .ok_or_else(|| {
            if ext.is_empty() {
                anyhow!("无法识别该文件格式（支持 EPUB / PDF / MOBI / AZW3 / FB2 / CBZ / MD / TXT / HTML）")
            } else {
                anyhow!("暂不支持该格式：.{ext}")
            }
        })?;

    let raw_name = src
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("book");
    let file_name = if src.extension().is_none() {
        format!("{raw_name}.{format}")
    } else {
        raw_name.to_string()
    };

    // Never leave a link-only reference pointing inside transient WeChat / system temp caches
    let effective_link_only = link_only && !is_transient_app_cache_path(&src);

    if !effective_link_only {
        let book = import_downloaded_book(state, &bytes, &file_name, "", "", "local", None)?;
        return Ok(json!({ "book": book }));
    }

    // Link-only mode: reference original file path without copying
    let hash = sha256_bytes(&bytes);
    let db = state.book_db.lock();
    if let Some(existing) = db.find_by_hash(&hash)? {
        return Ok(json!({ "book": existing }));
    }
    let now = chrono::Utc::now().timestamp_millis();
    let book_id = format!("book:{}:{}", now, &hash[..8]);
    let embedded = crate::book_extract::extract_embedded_book_meta(&bytes, format);
    let title = embedded
        .title
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| {
            src.file_stem()
                .and_then(|s| s.to_str())
                .unwrap_or("未命名书籍")
                .to_string()
        });
    let cover_path = match (embedded.cover_bytes.as_deref(), embedded.cover_ext) {
        (Some(cb), Some(ext)) => {
            crate::book_extract::save_extracted_cover(&db.covers_dir(), &book_id, cb, ext)
        }
        _ => None,
    };
    let book = BookItem {
        id: book_id,
        file_path: src.canonicalize().unwrap_or_else(|_| src.to_path_buf()).to_string_lossy().to_string(),
        file_name: file_name.to_string(),
        format: format.to_string(),
        file_size: bytes.len() as i64,
        file_hash: hash,
        title,
        author: embedded.author.unwrap_or_default(),
        language: embedded.language.unwrap_or_default(),
        cover_path,
        status: "unread".to_string(),
        progress_fraction: 0.0,
        last_cfi: String::new(),
        last_page: 1,
        total_pages: 0,
        current_chapter: String::new(),
        reading_seconds: 0,
        is_starter: false,
        starter_id: None,
        linked_only: true,
        source_tag: "local-link".to_string(),
        added_at: now,
        last_read_at: 0,
        highlight_count: 0,
        description: embedded.description.unwrap_or_default(),
        tags: String::new(),
        publisher: embedded.publisher.unwrap_or_default(),
        isbn: String::new(),
        rating: 0.0,
        audio_path: String::new(),
        sync_status: "local".to_string(),
        remote_path: String::new(),
        meta_updated_at: now,
    };
    db.upsert_book(&book)?;
    Ok(json!({ "book": book }))
}

pub fn save_book_cover_data_url(state: &SipState, book_id: &str, data_url: &str) -> Result<Value> {
    let Some((header, b64)) = data_url.split_once(',') else {
        return Ok(json!({ "ok": false }));
    };
    let ext = if header.contains("png") { "png" } else if header.contains("webp") { "webp" } else { "jpg" };
    let bytes = B64.decode(b64)?;
    if bytes.len() < 120 {
        return Ok(json!({ "ok": false }));
    }
    let db = state.book_db.lock();
    let cp = db
        .covers_dir()
        .join(format!("{}.{ext}", book_id.replace(':', "_")));
    std::fs::write(&cp, &bytes)?;
    db.update_book_meta(book_id, None, None, None, None, Some(&cp.to_string_lossy()))?;
    Ok(json!({ "ok": true, "coverUrl": state.book_server.cover_url(book_id) }))
}

pub fn import_custom_font(
    state: &SipState,
    file_name: &str,
    data_b64: &str,
    apply_to_book: bool,
) -> Result<Value> {
    let ext = Path::new(file_name)
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if !matches!(ext.as_str(), "ttf" | "otf" | "woff" | "woff2") {
        return Err(anyhow!("仅支持 TTF / OTF / WOFF / WOFF2 字体文件"));
    }
    let bytes = B64.decode(data_b64)?;
    let db = state.book_db.lock();
    let dir = db.custom_fonts_dir();
    let id = format!("cf-{}", &sha256_bytes(&bytes)[..10]);
    let target = dir.join(format!("{id}.{ext}"));
    std::fs::write(&target, &bytes)?;
    let name = Path::new(file_name)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("自定义字体")
        .to_string();

    let entry = CustomFontEntry {
        id: id.clone(),
        name: name.clone(),
        file_path: target.to_string_lossy().to_string(),
    };
    let mut app = db.get_appearance();
    app.custom_fonts.retain(|f| f.id != id);
    app.custom_fonts.push(entry.clone());
    if apply_to_book {
        app.font_family = name;
    }
    db.save_appearance(&app)?;
    Ok(json!({ "appearance": app, "font": entry }))
}

pub fn delete_custom_font(state: &SipState, id: &str) -> Result<Value> {
    let db = state.book_db.lock();
    let mut app = db.get_appearance();
    let removed = app.custom_fonts.iter().find(|f| f.id == id).cloned();
    app.custom_fonts.retain(|f| f.id != id);
    if let Some(ref entry) = removed {
        let _ = std::fs::remove_file(&entry.file_path);
        if app.font_family == entry.name {
            app.font_family = "LXGW WenKai".to_string();
        }
        if app.english_font_family == entry.name {
            app.english_font_family = String::new();
        }
    }
    db.save_appearance(&app)?;
    Ok(json!({ "appearance": app }))
}

// ── 2. Calibre Local Library (Native rusqlite Read-Only, Zero Python Needed!) ──
const CALIBRE_FORMATS: &[&str] = &["epub", "pdf", "fb2", "fbz", "azw3", "mobi", "azw", "cbz"];

pub fn calibre_detect(state: &SipState, configured: Option<&str>) -> Value {
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Some(c) = configured.filter(|s| !s.trim().is_empty()) {
        candidates.push(PathBuf::from(c.trim()));
    }
    if let Some(saved) = state.book_db.lock().get_kv("calibre_path") {
        if !saved.trim().is_empty() {
            candidates.push(PathBuf::from(saved.trim()));
        }
    }
    if let Some(home) = dirs::home_dir() {
        candidates.push(home.join("Calibre Library"));
        candidates.push(home.join("Documents").join("Calibre Library"));
        candidates.push(home.join("Calibre 书库"));
        candidates.push(home.join("Books").join("Calibre Library"));
    }
    for dir in candidates {
        if dir.join("metadata.db").is_file() {
            let path_s = dir.to_string_lossy().to_string();
            let _ = state.book_db.lock().set_kv("calibre_path", &path_s);
            return json!({ "found": true, "path": path_s });
        }
    }
    json!({ "found": false, "path": "" })
}

pub fn calibre_search(state: &SipState, library_path: &str, query: &str, recent: bool, limit: i64) -> Result<Value> {
    let dir = Path::new(library_path.trim());
    let db_path = dir.join("metadata.db");
    if !db_path.is_file() {
        return Err(anyhow!("未在该目录找到 Calibre metadata.db：{}", dir.display()));
    }
    let _ = state.book_db.lock().set_kv("calibre_path", library_path.trim());

    let conn = Connection::open_with_flags(&db_path, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    let lim = limit.clamp(1, 80);

    let base_select = "SELECT b.id, b.title, b.path, b.has_cover, b.last_modified,
      COALESCE((SELECT group_concat(a.name, ' & ') FROM books_authors_link al JOIN authors a ON a.id=al.author WHERE al.book=b.id), '') AS authors,
      COALESCE((SELECT group_concat(d.format, ',') FROM data d WHERE d.book=b.id), '') AS formats,
      COALESCE((SELECT group_concat(d.format || ':' || d.uncompressed_size, ',') FROM data d WHERE d.book=b.id), '') AS sizes,
      COALESCE((SELECT group_concat(d.format || ':' || d.name, '||') FROM data d WHERE d.book=b.id), '') AS stems
      FROM books b ";

    let q = query.trim();
    let (sql, bind_term): (String, Option<String>) = if recent && q.is_empty() {
        (
            format!("{base_select} ORDER BY b.last_modified DESC LIMIT {lim}"),
            None,
        )
    } else if q.is_empty() {
        (
            format!("{base_select} ORDER BY b.last_modified DESC LIMIT {lim}"),
            None,
        )
    } else {
        let (field, term_raw) = if let Some((f, rest)) = q.split_once(':') {
            (f.trim().to_ascii_lowercase(), rest.trim())
        } else {
            (String::new(), q)
        };
        let like = format!("%{}%", term_raw.replace('%', " ").replace('_', " "));
        let where_clause = match field.as_str() {
            "title" => "WHERE b.title LIKE ?1 COLLATE NOCASE",
            "author" => "WHERE EXISTS (SELECT 1 FROM books_authors_link al JOIN authors a ON a.id=al.author WHERE al.book=b.id AND a.name LIKE ?1 COLLATE NOCASE)",
            "tag" => "WHERE EXISTS (SELECT 1 FROM books_tags_link tl JOIN tags t ON t.id=tl.tag WHERE tl.book=b.id AND t.name LIKE ?1 COLLATE NOCASE)",
            "format" => "WHERE EXISTS (SELECT 1 FROM data d WHERE d.book=b.id AND d.format LIKE ?1 COLLATE NOCASE)",
            _ => "WHERE b.title LIKE ?1 COLLATE NOCASE OR EXISTS (SELECT 1 FROM books_authors_link al JOIN authors a ON a.id=al.author WHERE al.book=b.id AND a.name LIKE ?1 COLLATE NOCASE) OR EXISTS (SELECT 1 FROM books_tags_link tl JOIN tags t ON t.id=tl.tag WHERE tl.book=b.id AND t.name LIKE ?1 COLLATE NOCASE)",
        };
        (
            format!("{base_select} {where_clause} ORDER BY b.last_modified DESC LIMIT {lim}"),
            Some(like),
        )
    };

    let mut stmt = conn.prepare(&sql)?;
    let mut results = Vec::new();
    let map_row = |r: &rusqlite::Row<'_>| -> rusqlite::Result<Value> {
        let id: i64 = r.get(0)?;
        let title: String = r.get(1)?;
        let rel_path: String = r.get(2)?;
        let has_cover: i64 = r.get(3)?;
        let authors: String = r.get(5)?;
        let formats_str: String = r.get(6)?;
        let sizes_str: String = r.get(7)?;
        let stems_str: String = r.get(8)?;

        let formats: Vec<String> = formats_str
            .split(',')
            .map(|s| s.trim().to_ascii_lowercase())
            .filter(|s| CALIBRE_FORMATS.contains(&s.as_str()))
            .collect();
        let preferred = CALIBRE_FORMATS
            .iter()
            .find(|f| formats.iter().any(|x| x == *f))
            .map(|s| s.to_string())
            .unwrap_or_default();

        let mut sizes = serde_json::Map::new();
        for p in sizes_str.split(',') {
            if let Some((f, sz)) = p.split_once(':') {
                if let Ok(n) = sz.parse::<i64>() {
                    sizes.insert(f.to_ascii_lowercase(), json!(n));
                }
            }
        }
        let mut stems = serde_json::Map::new();
        for p in stems_str.split("||") {
            if let Some((f, nm)) = p.split_once(':') {
                stems.insert(f.to_ascii_lowercase(), json!(nm));
            }
        }

        Ok(json!({
            "id": id,
            "title": title,
            "authors": authors,
            "relPath": rel_path,
            "hasCover": has_cover != 0,
            "formats": formats,
            "preferredFormat": preferred,
            "sizes": sizes,
            "stems": stems,
        }))
    };

    if let Some(like) = bind_term {
        let iter = stmt.query_map([like], map_row)?;
        for item in iter.flatten() {
            results.push(item);
        }
    } else {
        let iter = stmt.query_map([], map_row)?;
        for item in iter.flatten() {
            results.push(item);
        }
    }

    Ok(json!({ "books": results, "path": library_path }))
}

pub fn calibre_import_book(state: &SipState, payload: &Value) -> Result<Value> {
    let lib_dir = Path::new(
        payload
            .get("libraryPath")
            .and_then(Value::as_str)
            .ok_or_else(|| anyhow!("缺少 Calibre 书库路径"))?,
    );
    let rel_path = payload
        .get("relPath")
        .and_then(Value::as_str)
        .ok_or_else(|| anyhow!("缺少书籍相对路径"))?;
    let format = payload
        .get("format")
        .and_then(Value::as_str)
        .ok_or_else(|| anyhow!("缺少格式"))?
        .to_ascii_lowercase();
    let stem = payload.get("stem").and_then(Value::as_str).unwrap_or("");
    let title = payload.get("title").and_then(Value::as_str).unwrap_or("Book");
    let authors = payload.get("authors").and_then(Value::as_str).unwrap_or("");

    let book_dir = lib_dir.join(rel_path);
    let candidate = if !stem.is_empty() {
        book_dir.join(format!("{stem}.{format}"))
    } else {
        std::fs::read_dir(&book_dir)?
            .flatten()
            .map(|e| e.path())
            .find(|p| {
                p.extension()
                    .and_then(|e| e.to_str())
                    .is_some_and(|e| e.eq_ignore_ascii_case(&format))
            })
            .ok_or_else(|| anyhow!("在 Calibre 目录中找不到 .{format} 文件"))?
    };

    if !candidate.is_file() {
        return Err(anyhow!("找不到文件：{}", candidate.display()));
    }
    let bytes = std::fs::read(&candidate)?;
    if bytes.len() > 150 * 1024 * 1024 {
        return Err(anyhow!("书籍体积超过 150 MB 上限"));
    }

    let file_name = format!("{title}.{format}");
    let book = import_downloaded_book(state, &bytes, &file_name, title, authors, "calibre", None)?;

    // Copy Calibre cover.jpg if available
    let cover_src = book_dir.join("cover.jpg");
    if cover_src.is_file() {
        let dst = state
            .book_db
            .lock()
            .covers_dir()
            .join(format!("{}.jpg", book.id.replace(':', "_")));
        if std::fs::copy(&cover_src, &dst).is_ok() {
            let _ = state.book_db.lock().update_book_meta(
                &book.id,
                None,
                None,
                None,
                None,
                Some(&dst.to_string_lossy()),
            );
        }
    }

    let final_book = state.book_db.lock().get_book(&book.id)?.unwrap_or(book);
    Ok(json!({ "book": final_book }))
}

// ── 3. Wireless Send to Kindle (KOReader + Native Kindle + Offline AZW3) ─────
pub fn kindle_get_config(state: &SipState) -> Value {
    state
        .book_db
        .lock()
        .get_kv("kindle_config")
        .and_then(|s| serde_json::from_str::<Value>(&s).ok())
        .unwrap_or_else(|| {
            json!({
                "mode": "koreader",
                "host": "",
                "port": 2222,
                "user": "root",
                "paired": false,
                "remoteDir": "/mnt/us/documents"
            })
        })
}

pub fn kindle_save_config(state: &SipState, cfg: &Value) -> Result<Value> {
    state
        .book_db
        .lock()
        .set_kv("kindle_config", &cfg.to_string())?;
    Ok(cfg.clone())
}

pub fn kindle_find_usb(mode: &str) -> Value {
    let mut found = Vec::new();
    if let Ok(entries) = std::fs::read_dir("/Volumes") {
        for entry in entries.flatten() {
            let root = entry.path();
            let ver_file = root.join("system").join("version.txt");
            if !ver_file.is_file() {
                continue;
            }
            if let Ok(txt) = std::fs::read_to_string(&ver_file) {
                if !txt.trim_start().starts_with("Kindle") {
                    continue;
                }
                let has_koreader = root.join("koreader").join("koreader.sh").is_file();
                if mode == "koreader" && !has_koreader {
                    continue;
                }
                found.push(json!({
                    "path": root.to_string_lossy(),
                    "name": entry.file_name().to_string_lossy(),
                    "version": txt.lines().next().unwrap_or("Kindle").trim(),
                    "hasKoreader": has_koreader,
                }));
            }
        }
    }
    json!({ "devices": found })
}

pub(crate) fn ensure_kindle_ssh_key(state: &SipState) -> Result<(PathBuf, String)> {
    let key_dir = state.data_dir.join("kindle");
    std::fs::create_dir_all(&key_dir)?;
    let priv_path = key_dir.join("id_ecdsa_sip");
    let pub_path = key_dir.join("id_ecdsa_sip.pub");
    if !priv_path.is_file() || !pub_path.is_file() {
        let out = Command::new("ssh-keygen")
            .args([
                "-t",
                "ecdsa",
                "-b",
                "256",
                "-N",
                "",
                "-C",
                "sip-reader",
                "-f",
                &priv_path.to_string_lossy(),
            ])
            .output()?;
        if !out.status.success() {
            return Err(anyhow!("生成 Kindle SSH 密钥失败"));
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(&priv_path, std::fs::Permissions::from_mode(0o600));
        }
    }
    let pub_key = std::fs::read_to_string(&pub_path)?.trim().to_string();
    Ok((priv_path, pub_key))
}

pub fn kindle_pair_usb(state: &SipState, usb_path: &str, mode: &str) -> Result<Value> {
    let root = Path::new(usb_path.trim());
    if !root.join("system").join("version.txt").is_file() {
        return Err(anyhow!("所选路径不是有效的 Kindle USB 磁盘"));
    }
    let (_, pub_key) = ensure_kindle_ssh_key(state)?;
    let auth_path = if mode == "native" {
        let dir = root.join("usbnet").join("etc");
        std::fs::create_dir_all(&dir)?;
        dir.join("authorized_keys")
    } else {
        let dir = root.join("koreader").join("settings").join("SSH");
        std::fs::create_dir_all(&dir)?;
        dir.join("authorized_keys")
    };
    let mut existing = std::fs::read_to_string(&auth_path).unwrap_or_default();
    if !existing.contains(&pub_key) {
        if !existing.is_empty() && !existing.ends_with('\n') {
            existing.push('\n');
        }
        existing.push_str(&pub_key);
        existing.push('\n');
        std::fs::write(&auth_path, &existing)?;
    }

    let mut cfg = kindle_get_config(state);
    cfg["mode"] = json!(mode);
    cfg["port"] = json!(if mode == "native" { 22 } else { 2222 });
    cfg["paired"] = json!(true);
    kindle_save_config(state, &cfg)?;
    Ok(json!({ "paired": true, "config": cfg }))
}

pub fn kindle_test_connection(state: &SipState, host: &str, port: u16, mode: &str) -> Result<Value> {
    let clean_host = host.trim();
    if clean_host.is_empty() {
        return Err(anyhow!("请输入 Kindle 的局域网 IP 地址"));
    }
    let (priv_path, _) = ensure_kindle_ssh_key(state)?;
    let out = Command::new("ssh")
        .args([
            "-i",
            &priv_path.to_string_lossy(),
            "-p",
            &port.to_string(),
            "-o",
            "BatchMode=yes",
            "-o",
            "ConnectTimeout=5",
            "-o",
            "StrictHostKeyChecking=accept-new",
            &format!("root@{clean_host}"),
            "echo SIP_KINDLE_OK",
        ])
        .output()?;
    if !out.status.success() {
        let err = String::from_utf8_lossy(&out.stderr);
        return Err(anyhow!("Kindle 连接失败，请确认设备已唤醒并开启 Wi-Fi/SSH：{err}"));
    }
    let mut cfg = kindle_get_config(state);
    cfg["host"] = json!(clean_host);
    cfg["port"] = json!(port);
    cfg["mode"] = json!(mode);
    cfg["paired"] = json!(true);
    kindle_save_config(state, &cfg)?;
    Ok(json!({ "ok": true, "config": cfg }))
}

fn convert_epub_to_azw3_if_needed(state: &SipState, src_path: &Path, title: &str) -> Result<(PathBuf, bool)> {
    let ext = src_path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if ext != "epub" {
        return Ok((src_path.to_path_buf(), false));
    }
    let tmp_dir = state.data_dir.join("kindle").join("tmp");
    std::fs::create_dir_all(&tmp_dir)?;
    let converter_path = tmp_dir.join("kindle-converter.cjs");
    if !converter_path.is_file() {
        let mut dec = flate2::read::GzDecoder::new(KINDLE_CONVERTER_CJS_GZ);
        let mut raw = Vec::with_capacity(360_000);
        std::io::Read::read_to_end(&mut dec, &mut raw)?;
        std::fs::write(&converter_path, raw)?;
    }
    let out_azw3 = tmp_dir.join(format!("{}-{}.azw3", title.replace('/', "_"), chrono::Utc::now().timestamp_millis()));
    let runner_script = r#"
const fs = require('fs');
const conv = require(process.argv[1]);
const src = fs.readFileSync(process.argv[2]);
const fn = typeof conv === 'function' ? conv : (conv.convertEpubToAzw3 || conv.default);
if (typeof fn !== 'function') { process.exit(2); }
Promise.resolve(fn(src)).then(out => { fs.writeFileSync(process.argv[3], Buffer.from(out)); }).catch(() => process.exit(3));
"#;
    if let Ok(out) = Command::new("node")
        .args([
            "-e",
            runner_script,
            &converter_path.to_string_lossy(),
            &src_path.to_string_lossy(),
            &out_azw3.to_string_lossy(),
        ])
        .output()
    {
        if out.status.success() && out_azw3.is_file() {
            return Ok((out_azw3, true));
        }
    }
    // Fallback: try calibre ebook-convert if installed, else send original
    if let Ok(out) = Command::new("ebook-convert")
        .args([src_path.as_os_str(), out_azw3.as_os_str()])
        .output()
    {
        if out.status.success() && out_azw3.is_file() {
            return Ok((out_azw3, true));
        }
    }
    Ok((src_path.to_path_buf(), false))
}

pub fn kindle_send_file_path(state: &SipState, file_path: &Path, title: &str) -> Result<Value> {
    if !file_path.is_file() {
        return Err(anyhow!("待发送的文件不存在：{}", file_path.display()));
    }
    let cfg = kindle_get_config(state);
    let host = cfg
        .get("host")
        .and_then(Value::as_str)
        .filter(|s| !s.trim().is_empty())
        .ok_or_else(|| anyhow!("请先配对并填写 Kindle IP 地址"))?;
    let mode = cfg.get("mode").and_then(Value::as_str).unwrap_or("koreader");
    let port = cfg
        .get("port")
        .and_then(Value::as_u64)
        .unwrap_or(if mode == "native" { 22 } else { 2222 }) as u16;
    let remote_dir = cfg
        .get("remoteDir")
        .and_then(Value::as_str)
        .unwrap_or("/mnt/us/documents");

    let (priv_path, _) = ensure_kindle_ssh_key(state)?;
    let (send_path, converted) = if mode == "native" {
        convert_epub_to_azw3_if_needed(state, file_path, title)?
    } else {
        (file_path.to_path_buf(), false)
    };

    let fallback_name = file_path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("book.epub");
    let dest_name = send_path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or(fallback_name);
    let remote_target = format!("root@{host}:{remote_dir}/{dest_name}");

    let out = Command::new("scp")
        .args([
            "-i",
            &priv_path.to_string_lossy(),
            "-P",
            &port.to_string(),
            "-o",
            "BatchMode=yes",
            "-o",
            "ConnectTimeout=8",
            "-o",
            "StrictHostKeyChecking=accept-new",
            &send_path.to_string_lossy(),
            &remote_target,
        ])
        .output()?;

    if converted {
        let _ = std::fs::remove_file(&send_path);
    }
    if !out.status.success() {
        let err = String::from_utf8_lossy(&out.stderr);
        return Err(anyhow!("发送到 Kindle 失败：{err}"));
    }

    // Native Kindle: request library refresh via dbus
    let mut scan_requested = false;
    if mode == "native" {
        if let Ok(r) = Command::new("ssh")
            .args([
                "-i",
                &priv_path.to_string_lossy(),
                "-p",
                &port.to_string(),
                "-o",
                "BatchMode=yes",
                "-o",
                "ConnectTimeout=5",
                &format!("root@{host}"),
                "dbus-send --system /default com.lab126.powerd.resuming int32:1 || true",
            ])
            .output()
        {
            scan_requested = r.status.success();
        }
    }

    Ok(json!({
        "ok": true,
        "mode": mode,
        "converted": converted,
        "fileName": dest_name,
        "scanRequested": scan_requested,
    }))
}

pub fn kindle_send_book(state: &SipState, book_id: &str) -> Result<Value> {
    let book = state
        .book_db
        .lock()
        .get_book(book_id)?
        .ok_or_else(|| anyhow!("书籍不存在"))?;
    kindle_send_file_path(state, Path::new(&book.file_path), &book.title)
}

// ── 4. Enhanced TTS: macOS Native Voices + Unified Segment Synthesis ─────────
// Keep the original IPC endpoint for clients with saved macOS voice profiles.
#[cfg(windows)]
pub fn list_macos_voices() -> Value {
    let voices: Vec<_> = subcast_core::speech::list_system_voices().into_iter().map(|v|
        json!({"id": v.id, "name": v.name, "lang": v.lang, "quality": "standard", "sample": ""})
    ).collect();
    json!({ "voices": voices })
}

#[cfg(not(windows))]
pub fn list_macos_voices() -> Value {
    let mut voices = Vec::new();
    if let Ok(out) = Command::new("say").args(["-v", "?"]).output() {
        if out.status.success() {
            let stdout = String::from_utf8_lossy(&out.stdout);
            for line in stdout.lines() {
                let parts: Vec<&str> = line.split('#').collect();
                let left = parts.first().copied().unwrap_or("").trim();
                if left.is_empty() {
                    continue;
                }
                let mut tokens = left.rsplitn(2, char::is_whitespace);
                let lang = tokens.next().unwrap_or("").trim();
                let name = tokens.next().unwrap_or("").trim();
                if name.is_empty() || lang.is_empty() {
                    continue;
                }
                let quality = if name.contains("Premium") {
                    "premium"
                } else if name.contains("Enhanced") {
                    "enhanced"
                } else {
                    "standard"
                };
                voices.push(json!({
                    "id": name,
                    "name": name,
                    "lang": lang,
                    "quality": quality,
                    "sample": parts.get(1).copied().unwrap_or("").trim(),
                }));
            }
        }
    }
    json!({ "voices": voices })
}

pub async fn synthesize_book_tts(state: &SipState, payload: &Value) -> Result<Value> {
    let text = payload
        .get("text")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| anyhow!("缺少朗读文本"))?;
    let engine = payload
        .get("engine")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .unwrap_or("edge");
    let voice = payload.get("voice").and_then(Value::as_str).unwrap_or("");
    let rate = payload.get("rate").and_then(Value::as_f64).unwrap_or(1.0);

    #[cfg(windows)]
    if matches!(engine, "system" | "macos") {
        // Use the native SAPI path even for stale Mac or cloud voice settings.
        return crate::media::tts_preview(state, &json!({
            "engine": "system", "protocol": "system", "text": text,
            "voice": if engine == "macos" { "" } else { voice }, "rate": rate
        })).await;
    }

    #[cfg(target_os = "macos")]
    if engine == "macos" {
        let tmp = state.data_dir.join("tts_cache");
        std::fs::create_dir_all(&tmp)?;
        let wpm = (185.0 * rate.clamp(0.5, 2.0)).round() as i32;
        let hash = sha256_bytes(format!("mac|{voice}|{wpm}|{text}").as_bytes());
        let aiff = tmp.join(format!("{}.aiff", &hash[..16]));
        let m4a = tmp.join(format!("{}.m4a", &hash[..16]));
        if !m4a.is_file() {
            let mut cmd = Command::new("say");
            if !voice.is_empty() {
                cmd.args(["-v", voice]);
            }
            cmd.args(["-r", &wpm.to_string(), "-o", &aiff.to_string_lossy(), text]);
            let out = cmd.output()?;
            if !out.status.success() {
                return Err(anyhow!("macOS 本地语音合成失败"));
            }
            let conv = Command::new("afconvert")
                .args([
                    "-f",
                    "m4af",
                    "-d",
                    "aac",
                    &aiff.to_string_lossy(),
                    &m4a.to_string_lossy(),
                ])
                .output();
            let _ = std::fs::remove_file(&aiff);
            if conv.is_err() || !m4a.is_file() {
                return Err(anyhow!("macOS 语音编码失败"));
            }
        }
        return Ok(json!({
            "filePath": m4a.to_string_lossy(),
            "mime": "audio/mp4",
        }));
    }

    // Reuse Sip's unified TTS engine (Edge, Doubao, OpenAI, Qwen, MiniMax, ElevenLabs, Azure, Compatible)
    let mut synth_payload = payload.clone();
    synth_payload["text"] = json!(text);
    synth_payload["engine"] = json!(engine);
    if !voice.is_empty() {
        synth_payload["voice"] = json!(voice);
    }
    synth_payload["rate"] = json!(rate);
    crate::media::tts_preview(state, &synth_payload).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(windows)]
    #[test]
    #[ignore = "requires installed Windows voices and a separate Sip test profile"]
    fn windows_reader_speech() -> Result<()> {
        assert!(std::env::var_os("SIP_DATA_DIR").is_some());
        assert!(std::env::var_os("SUBCAST_DATA_DIR").is_some());
        let voices = list_macos_voices();
        let voices = voices["voices"].as_array().unwrap();
        assert!(!voices.is_empty());
        let first = voices[0]["id"].as_str().unwrap();
        for (engine, voice, text) in [
            ("macos", "zh_female_vv_uranus_bigtts", "Alice was beginning to get very tired of sitting by her sister on the bank."),
            ("system", "", "爱丽丝看见一只白兔从她身边跑过。"),
            ("system", first, "Welcome to the reading room. 欢迎来到书房。"),
        ] {
            let payload = json!({"engine": engine, "voice": voice, "text": text});
            let reply = crate::router::dispatch("/books/tts-synthesize", &payload.to_string())?;
            let result: Value = serde_json::from_str(&reply)?;
            let wave = std::fs::read(result["path"].as_str().unwrap())?;
            assert_eq!(&wave[..4], b"RIFF");
            assert_eq!(&wave[8..12], b"WAVE");
            assert!(wave.len() > 1000);
            println!("{engine} / {voice}: {} bytes, {} seconds", wave.len(), result["seconds"]);
        }
        Ok(())
    }

    #[test]
    fn resolve_dropped_path_handles_localhost_and_percent_encoding() {
        let p = resolve_dropped_book_path(
            "file://localhost/Users/joe/Downloads/Impro%20-%20Keith%20Johnstone.pdf",
        )
        .unwrap();
        assert_eq!(
            p.to_string_lossy(),
            "/Users/joe/Downloads/Impro - Keith Johnstone.pdf"
        );

        let p2 = resolve_dropped_book_path(
            "file:///Users/joe/Downloads/Impro%20-%20Keith%20Johnstone.epub?foo=1",
        )
        .unwrap();
        assert_eq!(
            p2.to_string_lossy(),
            "/Users/joe/Downloads/Impro - Keith Johnstone.epub"
        );
    }

    #[test]
    fn magic_bytes_detect_pdf_and_epub_without_extension() {
        assert_eq!(detect_book_format_from_bytes(b"%PDF-1.4\n..."), Some("pdf"));
        let mut fake_epub = b"PK\x03\x04\x14\x00\x00\x00mimetypeapplication/epub+zip".to_vec();
        fake_epub.extend_from_slice(b"extra");
        assert_eq!(detect_book_format_from_bytes(&fake_epub), Some("epub"));
        assert_eq!(detect_book_format_from_bytes(b"random text"), None);
    }

    #[test]
    fn transient_wechat_cache_forces_copy_not_link() {
        assert!(is_transient_app_cache_path(Path::new(
            "/Users/joe/Library/Containers/com.tencent.xinWeChat/Data/Library/Application Support/com.tencent.xinWeChat/2.0/Message/MessageTemp/abc/File/Impro.pdf"
        )));
        assert!(!is_transient_app_cache_path(Path::new(
            "/Users/joe/Downloads/Impro - Keith Johnstone.pdf"
        )));
    }
}
