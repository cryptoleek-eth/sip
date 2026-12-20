/**
 * [INPUT]: 内嵌压缩 SQLite 英文词典 (en.sqlite.gz)。depends on subcast_core::{vocab, settings, ops, llm, ctx::NoopSink}, state::SipState, rss_db::HighlightItem, flate2, rusqlite
 * [OUTPUT]: exports unified Highlights CRUD, and SubCast Vocab lookup/SRS review/Anki export handlers
 * [POS]: Knowledge studio backend unifying RSS article highlights, SubCast media quotes, and spaced-repetition vocabulary
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use crate::rss_db::HighlightItem;
use crate::state::SipState;
use anyhow::{anyhow, Result};
use flate2::read::GzDecoder;
use parking_lot::Mutex;
use rusqlite::{Connection, OpenFlags, params};
use serde_json::{json, Value};
use std::io::Read;
use std::path::Path;
use std::sync::OnceLock;
use subcast_core::{ctx::NoopSink, llm, ops, settings, vocab};

pub fn list_highlights(
    state: &SipState,
    kind: Option<&str>,
    query: Option<&str>,
) -> Result<Value> {
    let db = state.rss_read();
    let mut items = if kind == Some("doc_note") {
        Vec::new()
    } else {
        db.list_highlights(kind, query)?
    };
    let mut doc_notes = db.list_article_doc_notes_as_highlights(kind, query, 200)?;
    items.append(&mut doc_notes);
    items.sort_by(|a, b| b.created_at.cmp(&a.created_at));
    Ok(json!({ "highlights": items }))
}

pub fn add_highlight(state: &SipState, payload: &Value) -> Result<Value> {
    let quote_orig = payload
        .get("quoteOrig")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string();
    let quote_zh = payload
        .get("quoteZh")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string();
    if quote_orig.is_empty() && quote_zh.is_empty() {
        return Err(anyhow!("请输入或选择要摘录的金句内容"));
    }
    let now = chrono::Utc::now().timestamp_millis();
    let id = format!(
        "hl:{}:{}",
        now,
        crate::rss_api::sha256_short(&format!("{quote_orig}|{quote_zh}|{now}"))
    );
    let raw_color = payload
        .get("color")
        .and_then(Value::as_str)
        .unwrap_or("");
    let raw_note = payload
        .get("note")
        .and_then(Value::as_str)
        .unwrap_or("");
    let (norm_color, clean_note) = crate::rss_db::clean_highlight_color_and_note(raw_color, raw_note);
    let color = norm_color.to_string();
    let tags: Vec<String> = payload
        .get("tags")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(Value::as_str)
                .map(|s| s.trim().trim_start_matches('#').to_string())
                .filter(|s| !s.is_empty())
                .collect()
        })
        .unwrap_or_default();
    let anchor_json = payload
        .get("anchorJson")
        .and_then(Value::as_str)
        .unwrap_or("{}")
        .to_string();
    let position_order = payload
        .get("positionOrder")
        .and_then(Value::as_f64)
        .unwrap_or(0.0);
    let external_id = payload
        .get("externalId")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let item = HighlightItem {
        id,
        source_kind: payload
            .get("sourceKind")
            .and_then(Value::as_str)
            .unwrap_or("article")
            .to_string(),
        source_id: payload
            .get("sourceId")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        source_title: payload
            .get("sourceTitle")
            .and_then(Value::as_str)
            .unwrap_or("未命名来源")
            .to_string(),
        source_author: payload
            .get("sourceAuthor")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        source_url: payload
            .get("sourceUrl")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        quote_orig,
        quote_zh,
        note: clean_note,
        time_label: payload
            .get("timeLabel")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        timestamp_sec: payload.get("timestampSec").and_then(Value::as_f64),
        created_at: now,
        color,
        tags,
        anchor_json,
        position_order,
        external_id,
    };
    state.rss_db.lock().insert_highlight(&item)?;
    if item.source_kind == "book" {
        let db = state.book_db.lock();
        let _ = db.clear_tombstone("highlight", &item.id);
        db.mark_sync_dirty();
    }
    if !item.source_id.is_empty() {
        let _ = crate::obsidian_source::writeback_article_to_obsidian(state, &item.source_id);
    }
    Ok(json!({ "highlight": item }))
}

pub fn update_highlight_note(state: &SipState, id: &str, note: &str) -> Result<Value> {
    let trimmed = note.trim();
    if let Some(article_id) = id.strip_prefix("docnote:") {
        state.rss_db.lock().upsert_article_meta(
            article_id,
            None,
            None,
            Some(trimmed),
            None,
            None,
            None,
        )?;
        state.update_preview_article_meta(article_id, None, Some(trimmed), None);
        if !article_id.is_empty() {
            let _ = crate::obsidian_source::writeback_article_to_obsidian(state, article_id);
        }
        return Ok(json!({ "ok": true }));
    }
    let existing = state.rss_db.lock().get_highlight(id)?;
    let source_id = existing.as_ref().map(|h| h.source_id.clone()).unwrap_or_default();
    state.rss_db.lock().update_highlight_note(id, trimmed)?;
    if existing.as_ref().is_some_and(|h| h.source_kind == "book") {
        state.book_db.lock().mark_sync_dirty();
    }
    if !source_id.is_empty() {
        let _ = crate::obsidian_source::writeback_article_to_obsidian(state, &source_id);
    }
    Ok(json!({ "ok": true }))
}

pub fn delete_highlight(state: &SipState, id: &str) -> Result<Value> {
    if let Some(article_id) = id.strip_prefix("docnote:") {
        state.rss_db.lock().upsert_article_meta(
            article_id,
            None,
            None,
            Some(""),
            None,
            None,
            None,
        )?;
        state.update_preview_article_meta(article_id, None, Some(""), None);
        if !article_id.is_empty() {
            let _ = crate::obsidian_source::writeback_article_to_obsidian(state, article_id);
        }
        return Ok(json!({ "ok": true }));
    }
    let existing = state.rss_db.lock().get_highlight(id)?;
    let source_id = existing.as_ref().map(|h| h.source_id.clone()).unwrap_or_default();
    state.rss_db.lock().delete_highlight(id)?;
    if let Some(ref hl) = existing {
        if hl.source_kind == "book" {
            let db = state.book_db.lock();
            let book_hash = db
                .get_book(&hl.source_id)
                .ok()
                .flatten()
                .map(|b| b.file_hash)
                .unwrap_or_default();
            if !book_hash.is_empty() {
                let _ = db.record_tombstone(
                    "highlight",
                    id,
                    &book_hash,
                    chrono::Utc::now().timestamp_millis(),
                );
            }
            db.mark_sync_dirty();
        }
    }
    if !source_id.is_empty() {
        let _ = crate::obsidian_source::writeback_article_to_obsidian(state, &source_id);
    }
    Ok(json!({ "ok": true }))
}

pub fn export_highlights_markdown(state: &SipState) -> Result<Value> {
    let (mut items, mut doc_notes) = {
        let db = state.rss_db.lock();
        (
            db.list_highlights(None, None)?,
            db.list_article_doc_notes_as_highlights(None, None, 500)?,
        )
    };
    items.append(&mut doc_notes);
    items.sort_by(|a, b| b.created_at.cmp(&a.created_at));
    let mut md = String::from("# Sip · 细品笔记库\n\n");
    for h in items {
        let is_doc_note = h.id.starts_with("docnote:");
        md.push_str(&format!("## {}\n", h.source_title));
        if !h.source_author.is_empty() {
            md.push_str(&format!("- 来源：{}\n", h.source_author));
        }
        if !h.tags.is_empty() {
            let tag_line = h
                .tags
                .iter()
                .map(|t| format!("#{t}"))
                .collect::<Vec<_>>()
                .join(" ");
            md.push_str(&format!("- 标签：{tag_line}\n"));
        }
        if !h.time_label.is_empty() {
            md.push_str(&format!("- 时间点：`{}`\n", h.time_label));
        }
        if !h.source_url.is_empty() {
            md.push_str(&format!("- 链接：{}\n", h.source_url));
        }
        md.push('\n');
        if is_doc_note && h.quote_orig.is_empty() {
            md.push_str("### 整篇笔记\n\n");
            if !h.note.trim().is_empty() {
                md.push_str(&format!("{}\n", h.note.trim()));
            }
        } else {
            if !h.quote_orig.is_empty() {
                md.push_str(&format!("> {}\n", h.quote_orig.replace('\n', "\n> ")));
            }
            if !h.quote_zh.is_empty() {
                md.push_str(&format!(">\n> {}\n", h.quote_zh.replace('\n', "\n> ")));
            }
            let (_, clean_note) = crate::rss_db::clean_highlight_color_and_note(&h.color, &h.note);
            if !clean_note.is_empty() {
                md.push_str(&format!("\n**思考笔记**：{}\n", clean_note));
            }
        }
        md.push_str("\n---\n\n");
    }
    Ok(json!({ "markdown": md }))
}

// ── SubCast Vocab & Spaced Repetition Flashcards ─────────────────────────────

pub fn get_vocab_book(state: &SipState) -> Result<Value> {
    let book = vocab::load_book(&state.subcast)?;
    let now = chrono::Utc::now().timestamp_millis();
    let due = vocab::review_queue(&book, 20, now);
    let mut words: Vec<vocab::Word> = book.words.values().cloned().collect();
    words.sort_by(|a, b| b.added.cmp(&a.added));
    let mastered = words.iter().filter(|w| vocab::is_mastered(w)).count();
    let today = vocab::today_str();
    let today_reviewed = book.log.get(&today).map(|l| l.r).unwrap_or(0);

    Ok(json!({
        "words": words,
        "due": due,
        "stats": {
            "total": words.len(),
            "dueCount": due.len(),
            "masteredCount": mastered,
            "todayReviewed": today_reviewed,
        }
    }))
}

const DICT_SQLITE_GZ: &[u8] = include_bytes!("../assets/dict/en.sqlite.gz");
const DICT_SQLITE_NAME: &str = "sip-english-dict-v1.sqlite";

fn open_sqlite_dict_at(data_dir: &Path) -> Option<Mutex<Connection>> {
    let path = data_dir.join(DICT_SQLITE_NAME);
    if !path.is_file() || path.metadata().is_ok_and(|m| m.len() < 100_000) {
        let mut dec = GzDecoder::new(DICT_SQLITE_GZ);
        let mut raw = Vec::with_capacity(4_100_000);
        dec.read_to_end(&mut raw).ok()?;
        let tmp = path.with_extension(format!("{}.tmp", std::process::id()));
        std::fs::write(&tmp, &raw).ok()?;
        std::fs::rename(&tmp, &path).ok()?;
    }
    let conn = Connection::open_with_flags(
        &path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .ok()?;
    let _ = conn.pragma_update(None, "mmap_size", 16_777_216_i64);
    let _ = conn.pragma_update(None, "query_only", "ON");
    Some(Mutex::new(conn))
}

pub(crate) fn sqlite_dict(data_dir: &Path) -> Option<&'static Mutex<Connection>> {
    static SQLITE_DICT: OnceLock<Mutex<Connection>> = OnceLock::new();
    if let Some(conn) = SQLITE_DICT.get() {
        return Some(conn);
    }
    let conn = open_sqlite_dict_at(data_dir)?;
    Some(SQLITE_DICT.get_or_init(|| conn))
}

fn normalize_lookup_token(token: &str) -> String {
    let mut w = token
        .to_lowercase()
        .replace(['’', '‘'], "'")
        .trim_matches('\'')
        .to_string();
    if let Some(base) = w.strip_suffix("'s") {
        w = base.to_string();
    }
    w
}

pub(crate) fn lookup_sqlite_conn(conn: &Connection, token: &str) -> Option<vocab::DictEntry> {
    let w = normalize_lookup_token(token);
    if w.is_empty() {
        return None;
    }
    let query_word = |lemma: &str| -> Option<vocab::DictEntry> {
        let mut stmt = conn
            .prepare_cached("SELECT ipa, m, t, r FROM words WHERE w = ?1 LIMIT 1")
            .ok()?;
        stmt.query_row(params![lemma], |row| {
            let tags: u32 = row.get(2)?;
            Ok(vocab::DictEntry {
                lemma: lemma.to_string(),
                ipa: row.get(0)?,
                meaning: row.get(1)?,
                tags,
                tag_label: vocab::tag_label(tags).to_string(),
                rank: row.get(3)?,
            })
        })
        .ok()
    };
    if let Some(entry) = query_word(&w) {
        return Some(entry);
    }
    let base: String = conn
        .prepare_cached("SELECT w FROM forms WHERE f = ?1 LIMIT 1")
        .ok()?
        .query_row(params![w], |row| row.get(0))
        .ok()?;
    query_word(&base)
}

pub(crate) fn lookup_local_dict(state: &SipState, token: &str) -> Option<vocab::DictEntry> {
    static CUSTOM_DICT: OnceLock<Option<vocab::Dict>> = OnceLock::new();
    let custom = CUSTOM_DICT.get_or_init(|| {
        vocab::Dict::find_path(&state.subcast.data, None)
            .and_then(|path| vocab::Dict::load(&path).ok())
    });
    if let Some(dict) = custom {
        return dict.lookup(token);
    }
    let conn = sqlite_dict(&state.data_dir)?;
    let guard = conn.lock();
    lookup_sqlite_conn(&guard, token)
}

pub async fn lookup_vocab_word(
    state: &SipState,
    token: &str,
    context: Option<&str>,
) -> Result<Value> {
    let clean = token.trim();
    if clean.is_empty() {
        return Err(anyhow!("请输入要查询的英文单词或短语"));
    }
    if let Some(entry) = lookup_local_dict(state, clean) {
        return Ok(json!({
            "word": entry.lemma,
            "ipa": entry.ipa,
            "meaning": entry.meaning,
            "tag": entry.tag_label,
            "source": "dict",
        }));
    }
    // Fallback to configured LLM for contextual Chinese definition
    let resolved = settings::resolve_chat_provider(&state.subcast, None, None)?;
    if !settings::provider_ready(&resolved) {
        return Ok(json!({
            "word": clean,
            "ipa": "",
            "meaning": "本地词典未收录；配置 AI 模型后可自动生成语境释义，也可手动填写释义加入生词本。",
            "tag": "",
            "source": "manual",
        }));
    }
    let ctx_str = context.unwrap_or("").trim();
    let prompt = format!(
        "请用简洁中文解释英文词/短语「{clean}」。{}\n只返回 JSON：{{\"ipa\":\"音标\",\"meaning\":\"简洁中文释义\",\"tag\":\"分类标签\"}}",
        if ctx_str.is_empty() {
            String::new()
        } else {
            format!("语境句子：{ctx_str}")
        }
    );
    let sink = NoopSink;
    let req_id = format!("vocab-lookup:{}", chrono::Utc::now().timestamp_millis());
    let answer = ops::llm_chat(
        &state.subcast,
        &req_id,
        &resolved.provider,
        "你是专业双语词典助手，只输出紧凑 JSON。",
        &[llm::Message {
            role: "user".to_string(),
            content: prompt,
        }],
        Some(256),
        Some(true),
        Some(true),
        &sink,
    )
    .await?;

    let parsed: Value = serde_json::from_str(answer.trim()).unwrap_or_else(|_| {
        json!({ "ipa": "", "meaning": answer.trim(), "tag": "AI" })
    });
    Ok(json!({
        "word": clean,
        "ipa": parsed.get("ipa").and_then(Value::as_str).unwrap_or(""),
        "meaning": parsed.get("meaning").and_then(Value::as_str).unwrap_or(answer.trim()),
        "tag": parsed.get("tag").and_then(Value::as_str).unwrap_or(""),
        "source": "ai",
    }))
}

pub fn add_vocab_word(state: &SipState, payload: &Value) -> Result<Value> {
    let word_str = payload
        .get("word")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string();
    if word_str.is_empty() {
        return Err(anyhow!("单词不能为空"));
    }
    let now = chrono::Utc::now().timestamp_millis();
    let id = format!(
        "w:{}",
        crate::rss_api::sha256_short(&format!("{}|{now}", word_str.to_lowercase()))
    );
    let new_word = vocab::Word {
        id: id.clone(),
        word: word_str,
        ipa: payload
            .get("ipa")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        meaning: payload
            .get("meaning")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        ctx: payload
            .get("ctx")
            .and_then(Value::as_str)
            .map(String::from),
        tag: payload
            .get("tag")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        sentence: payload
            .get("sentence")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        sentence_zh: payload
            .get("sentenceZh")
            .and_then(Value::as_str)
            .map(String::from),
        episode_id: payload
            .get("episodeId")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        episode_title: payload
            .get("episodeTitle")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        show_title: payload
            .get("showTitle")
            .and_then(Value::as_str)
            .map(String::from),
        start: payload.get("start").and_then(Value::as_f64).unwrap_or(0.0),
        end: payload.get("end").and_then(Value::as_f64).unwrap_or(0.0),
        added: now,
        card: vocab::create_empty_card(now),
    };

    let saved_id = new_word.id.clone();
    let saved_word_lower = new_word.word.trim().to_ascii_lowercase();
    vocab::mutate_book(&state.subcast, |book| {
        if let Some((_, existing)) = book
            .words
            .iter_mut()
            .find(|(_, w)| w.word.eq_ignore_ascii_case(&new_word.word))
        {
            if !new_word.meaning.is_empty() {
                existing.meaning = new_word.meaning.clone();
            }
            if !new_word.sentence.is_empty() {
                existing.sentence = new_word.sentence.clone();
                existing.sentence_zh = new_word.sentence_zh.clone();
                existing.episode_id = new_word.episode_id.clone();
                existing.episode_title = new_word.episode_title.clone();
                existing.show_title = new_word.show_title.clone();
                existing.start = new_word.start;
                existing.end = new_word.end;
            }
        } else {
            book.words.insert(new_word.id.clone(), new_word.clone());
        }
        Ok(())
    })?;
    {
        let rss = state.rss_db.lock();
        let _ = rss.clear_sync_tombstone("vocab", &saved_id);
        let _ = rss.clear_sync_tombstone("vocab", &saved_word_lower);
    }

    get_vocab_book(state)
}

pub fn rate_vocab_word(state: &SipState, id: &str, grade: u8) -> Result<Value> {
    let now = chrono::Utc::now().timestamp_millis();
    let updated = vocab::rate_word(&state.subcast, id, grade.clamp(1, 4), now)?;
    let book = get_vocab_book(state)?;
    Ok(json!({
        "updated": updated,
        "book": book,
    }))
}

pub fn delete_vocab_word(state: &SipState, id: &str) -> Result<Value> {
    let mut removed_keys: Vec<String> = vec![id.to_string()];
    vocab::mutate_book(&state.subcast, |book| {
        for (k, w) in book.words.iter() {
            if k == id || w.id == id {
                removed_keys.push(k.clone());
                removed_keys.push(w.id.clone());
                removed_keys.push(w.word.trim().to_ascii_lowercase());
            }
        }
        book.words.retain(|k, w| k != id && w.id != id);
        Ok(())
    })?;
    let now = chrono::Utc::now().timestamp_millis();
    {
        let rss = state.rss_db.lock();
        for k in removed_keys {
            let _ = rss.record_sync_tombstone("vocab", &k, now);
        }
    }
    get_vocab_book(state)
}

pub async fn export_vocab_anki(state: &SipState) -> Result<Value> {
    let dir = dirs::download_dir().unwrap_or_else(|| state.data_dir.clone());
    let path = dir.join("Sip-Vocab.apkg");
    let count = vocab::export_anki_from_book(&state.subcast, &path, "Sip · 细品生词本", "SipVocab", false).await?;
    Ok(json!({
        "count": count,
        "path": path.to_string_lossy(),
    }))
}

pub fn export_vocab_csv(state: &SipState) -> Result<Value> {
    let book = vocab::load_book(&state.subcast)?;
    let mut words: Vec<vocab::Word> = book.words.values().cloned().collect();
    words.sort_by(|a, b| b.added.cmp(&a.added));
    let csv = vocab::to_csv(&words);
    Ok(json!({ "csv": csv, "count": words.len() }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sqlite_dict_lookup_and_forms_are_fast() {
        let tmp = tempfile::tempdir().unwrap();
        let mtx = open_sqlite_dict_at(tmp.path()).expect("sqlite dict should open");
        let conn = mtx.lock();
        let direct = lookup_sqlite_conn(&conn, "Serendipity").expect("serendipity");
        assert_eq!(direct.lemma, "serendipity");
        assert!(!direct.meaning.is_empty());

        let inflected = lookup_sqlite_conn(&conn, "running").expect("form lookup");
        assert!(!inflected.lemma.is_empty());

        let t0 = std::time::Instant::now();
        for _ in 0..1000 {
            let _ = lookup_sqlite_conn(&conn, "serendipity");
        }
        let elapsed = t0.elapsed();
        assert!(elapsed.as_millis() < 200, "1000 lookups took {:?}", elapsed);
    }
}
