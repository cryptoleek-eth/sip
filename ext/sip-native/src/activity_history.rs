/**
 * [INPUT]: depends on rusqlite (Connection, params), serde, serde_json, state::{SipState, TaskStatus}, rss_db::RssDb, subcast_core::db::get_episode_resolved
 * [OUTPUT]: exports ActivityHistoryRecord (with disk-enriched previewUrl, fileSizeBytes, durationSec, aspectRatio, hasKit, fileExists) and CRUD/backfill/dismiss/scoped-clear/export/output-folder helpers
 * [POS]: 跳过带 .pending 的未验收视频。Durable SQLite-backed background task & artifact history store in ext/sip-native, bridging live backend/client jobs with persistent cross-restart history, legacy generated-videos/generated-images discovery, single-item dismiss, scoped task clear, and Downloads export
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use crate::rss_db::RssDb;
use crate::state::{SipState, TaskStatus};
use anyhow::{anyhow, Context, Result};
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::UNIX_EPOCH;

const MAX_HISTORY_ROWS: usize = 200;
const KV_CLEARED_AT: &str = "activity_history_cleared_at";

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ActivityHistoryRecord {
    pub id: String,
    pub kind: String,
    pub title: String,
    pub message: String,
    pub status: String,
    #[serde(default)]
    pub target_key: Option<String>,
    #[serde(default)]
    pub open_label: Option<String>,
    #[serde(default)]
    pub artifact_path: Option<String>,
    #[serde(default)]
    pub reveal_label: Option<String>,
    pub updated_at: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub preview_url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub file_size_bytes: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub duration_sec: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub aspect_ratio: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub has_kit: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub file_exists: Option<bool>,
}

pub fn ensure_schema(conn: &Connection) -> Result<()> {
    conn.execute_batch(
        "
        CREATE TABLE IF NOT EXISTS activity_history (
            id TEXT PRIMARY KEY,
            kind TEXT NOT NULL,
            title TEXT NOT NULL,
            message TEXT NOT NULL,
            status TEXT NOT NULL,
            target_key TEXT,
            open_label TEXT,
            artifact_path TEXT,
            reveal_label TEXT,
            updated_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_activity_history_updated
            ON activity_history(updated_at DESC);
        ",
    )?;
    Ok(())
}

pub fn upsert_in_db(db: &RssDb, record: &ActivityHistoryRecord) -> Result<()> {
    let conn = db.conn();
    ensure_schema(conn)?;
    let id = record.id.trim();
    if id.is_empty() {
        return Err(anyhow!("activity_history id 不能为空"));
    }
    let status = match record.status.as_str() {
        "error" => "error",
        _ => "done",
    };
    let updated_at = if record.updated_at > 0 {
        record.updated_at
    } else {
        chrono::Utc::now().timestamp_millis()
    };
    let clean_target = clean_opt(record.target_key.as_deref());
    let clean_kind = record.kind.trim();
    if status == "done" {
        if let Some(ref tk) = clean_target {
            let _ = conn.execute(
                "DELETE FROM activity_history
                 WHERE status = 'error' AND kind = ?1 AND target_key = ?2 AND id != ?3",
                params![clean_kind, tk, id],
            );
        }
    }
    conn.execute(
        "INSERT INTO activity_history(
            id, kind, title, message, status, target_key, open_label, artifact_path, reveal_label, updated_at
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
         ON CONFLICT(id) DO UPDATE SET
            kind = excluded.kind,
            title = excluded.title,
            message = excluded.message,
            status = excluded.status,
            target_key = COALESCE(excluded.target_key, activity_history.target_key),
            open_label = COALESCE(excluded.open_label, activity_history.open_label),
            artifact_path = COALESCE(excluded.artifact_path, activity_history.artifact_path),
            reveal_label = COALESCE(excluded.reveal_label, activity_history.reveal_label),
            updated_at = excluded.updated_at",
        params![
            id,
            clean_kind,
            record.title.trim(),
            record.message.trim(),
            status,
            clean_target,
            clean_opt(record.open_label.as_deref()),
            clean_opt(record.artifact_path.as_deref()),
            clean_opt(record.reveal_label.as_deref()),
            updated_at,
        ],
    )?;
    conn.execute(
        "DELETE FROM activity_history
         WHERE id NOT IN (
             SELECT id FROM activity_history ORDER BY updated_at DESC LIMIT ?1
         )",
        params![MAX_HISTORY_ROWS as i64],
    )?;
    Ok(())
}

pub fn query_in_db(db: &RssDb, limit: usize) -> Result<Vec<ActivityHistoryRecord>> {
    let conn = db.conn();
    ensure_schema(conn)?;
    // Auto-heal legacy error rows already superseded by a newer completed run for the same target.
    let _ = conn.execute(
        "DELETE FROM activity_history
         WHERE status = 'error'
           AND target_key IS NOT NULL
           AND target_key != ''
           AND EXISTS (
               SELECT 1 FROM activity_history AS newer
               WHERE newer.status = 'done'
                 AND newer.kind = activity_history.kind
                 AND newer.target_key = activity_history.target_key
                 AND newer.updated_at >= activity_history.updated_at
           )",
        [],
    );
    let cap = limit.clamp(1, MAX_HISTORY_ROWS) as i64;
    let mut stmt = conn.prepare(
        "SELECT id, kind, title, message, status, target_key, open_label, artifact_path, reveal_label, updated_at
         FROM activity_history
         ORDER BY updated_at DESC
         LIMIT ?1",
    )?;
    let rows = stmt.query_map(params![cap], |r| {
        Ok(ActivityHistoryRecord {
            id: r.get(0)?,
            kind: r.get(1)?,
            title: r.get(2)?,
            message: r.get(3)?,
            status: r.get(4)?,
            target_key: r.get(5)?,
            open_label: r.get(6)?,
            artifact_path: r.get(7)?,
            reveal_label: r.get(8)?,
            updated_at: r.get(9)?,
            ..Default::default()
        })
    })?;
    let mut out = Vec::new();
    for row in rows {
        let mut rec = row?;
        enrich_disk_metadata(&mut rec);
        out.push(rec);
    }
    Ok(out)
}

pub fn dismiss_record_in_db(db: &RssDb, id: &str) -> Result<usize> {
    let conn = db.conn();
    ensure_schema(conn)?;
    let trimmed = id.trim();
    if trimmed.is_empty() {
        return Err(anyhow!("activity_history id 不能为空"));
    }
    let deleted = conn.execute("DELETE FROM activity_history WHERE id = ?1", params![trimmed])?;
    Ok(deleted)
}

pub fn clear_completed_scoped_in_db(db: &RssDb, now_ms: i64, scope: &str) -> Result<usize> {
    if scope == "tasks" {
        let conn = db.conn();
        ensure_schema(conn)?;
        let deleted = conn.execute(
            "DELETE FROM activity_history
             WHERE kind NOT IN ('video', 'ai')
               AND (artifact_path IS NULL OR artifact_path = '')",
            [],
        )?;
        return Ok(deleted);
    }
    clear_completed_in_db(db, now_ms)
}

pub fn clear_completed_in_db(db: &RssDb, now_ms: i64) -> Result<usize> {
    let conn = db.conn();
    ensure_schema(conn)?;
    let deleted = conn.execute("DELETE FROM activity_history", [])?;
    db.set_kv(KV_CLEARED_AT, &now_ms.to_string())?;
    Ok(deleted)
}

pub fn sync_disk_artifacts_in_db(
    db: &RssDb,
    data_dir: &Path,
    include_cleared: bool,
) -> Result<usize> {
    let conn = db.conn();
    ensure_schema(conn)?;

    let cleared_at = if include_cleared {
        0_i64
    } else {
        db.get_kv(KV_CLEARED_AT)
            .and_then(|v| v.trim().parse::<i64>().ok())
            .unwrap_or(0)
    };

    let mut existing_paths: HashSet<String> = HashSet::new();
    {
        let mut stmt = conn.prepare(
            "SELECT artifact_path FROM activity_history WHERE artifact_path IS NOT NULL AND artifact_path != ''",
        )?;
        let rows = stmt.query_map([], |r| r.get::<_, String>(0))?;
        for row in rows.flatten() {
            existing_paths.insert(row);
        }
    }

    let mut added = 0_usize;

    // 1. Scan generated-videos/*/video.mp4 (+ optional meta.json)
    let videos_root = data_dir.join("generated-videos");
    if let Ok(entries) = std::fs::read_dir(&videos_root) {
        for entry in entries.flatten() {
            let dir_path = entry.path();
            if !dir_path.is_dir() {
                continue;
            }
            let mp4_path = dir_path.join("video.mp4");
            if dir_path.join(".pending").exists() || !mp4_path.is_file() {
                continue;
            }
            let mp4_str = mp4_path.to_string_lossy().into_owned();
            if existing_paths.contains(&mp4_str) {
                continue;
            }
            let mtime_ms = file_mtime_ms(&mp4_path);
            if !include_cleared && cleared_at > 0 && mtime_ms <= cleared_at {
                continue;
            }
            let dir_name = entry.file_name().to_string_lossy().into_owned();
            let (title, message) = read_video_meta(&dir_path, &dir_name);
            let rec = ActivityHistoryRecord {
                id: format!("video-disk:{dir_name}"),
                kind: "video".to_string(),
                title,
                message,
                status: "done".to_string(),
                target_key: None,
                open_label: None,
                artifact_path: Some(mp4_str.clone()),
                reveal_label: Some("打开文件夹".to_string()),
                updated_at: mtime_ms,
                ..Default::default()
            };
            if upsert_in_db(db, &rec).is_ok() {
                existing_paths.insert(mp4_str);
                added += 1;
            }
        }
    }

    // 2. Scan generated-images/*.(png|jpg|jpeg|webp)
    let images_root = data_dir.join("generated-images");
    if let Ok(entries) = std::fs::read_dir(&images_root) {
        for entry in entries.flatten() {
            let path = entry.path();
            if !path.is_file() || !is_supported_image(&path) {
                continue;
            }
            let path_str = path.to_string_lossy().into_owned();
            if existing_paths.contains(&path_str) {
                continue;
            }
            let mtime_ms = file_mtime_ms(&path);
            if !include_cleared && cleared_at > 0 && mtime_ms <= cleared_at {
                continue;
            }
            let file_name = entry.file_name().to_string_lossy().into_owned();
            let stem = path
                .file_stem()
                .map(|s| s.to_string_lossy().into_owned())
                .unwrap_or_else(|| file_name.clone());
            let rec = ActivityHistoryRecord {
                id: format!("image-disk:{file_name}"),
                kind: "ai".to_string(),
                title: format!("AI 生图 · {stem}"),
                message: "本地已生成的图片文件".to_string(),
                status: "done".to_string(),
                target_key: None,
                open_label: None,
                artifact_path: Some(path_str.clone()),
                reveal_label: Some("打开文件夹".to_string()),
                updated_at: mtime_ms,
                ..Default::default()
            };
            if upsert_in_db(db, &rec).is_ok() {
                existing_paths.insert(path_str);
                added += 1;
            }
        }
    }

    Ok(added)
}

pub fn record_backend_task(state: &SipState, task: &TaskStatus) {
    if !task.done {
        return;
    }
    let (title, target_key, open_label) = match task.kind.as_str() {
        "transcribe" => {
            let ep_id = task.id.strip_prefix("transcribe:").unwrap_or("").trim();
            let ep_title = lookup_episode_title(state, ep_id);
            let title = match ep_title {
                Some(t) => format!("音视频转写 · {t}"),
                None => "音视频转写".to_string(),
            };
            let key = (!ep_id.is_empty()).then(|| format!("media:{ep_id}"));
            (title, key, Some("前往查看".to_string()))
        }
        "translate" => {
            let ep_id = task.id.strip_prefix("translate:").unwrap_or("").trim();
            let ep_title = lookup_episode_title(state, ep_id);
            let title = match ep_title {
                Some(t) => format!("字幕双语翻译 · {t}"),
                None => "字幕双语翻译".to_string(),
            };
            let key = (!ep_id.is_empty()).then(|| format!("media:{ep_id}"));
            (title, key, Some("前往查看".to_string()))
        }
        "model" => ("离线模型下载".to_string(), None, None),
        _ => ("后台任务".to_string(), None, None),
    };
    let status = if task.error.is_some() { "error" } else { "done" }.to_string();
    let message = task
        .error
        .clone()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| {
            if task.message.trim().is_empty() {
                "已完成".to_string()
            } else {
                task.message.clone()
            }
        });
    let rec = ActivityHistoryRecord {
        id: format!("backend:{}", task.id),
        kind: task.kind.clone(),
        title,
        message,
        status,
        target_key,
        open_label,
        artifact_path: None,
        reveal_label: None,
        updated_at: task.updated_at,
        ..Default::default()
    };
    let db = state.rss_db.lock();
    let _ = upsert_in_db(&db, &rec);
}

pub fn list_history(state: &SipState, limit: usize) -> Result<Value> {
    let db = state.rss_db.lock();
    let _ = sync_disk_artifacts_in_db(&db, &state.data_dir, false);
    let items = query_in_db(&db, limit)?;
    let has_videos_dir = dir_has_files(&state.data_dir.join("generated-videos"));
    let has_images_dir = dir_has_files(&state.data_dir.join("generated-images"));
    Ok(json!({
        "items": items,
        "hasOutputFiles": has_videos_dir || has_images_dir,
    }))
}

pub fn rescan_disk_artifacts(state: &SipState, limit: usize) -> Result<Value> {
    let db = state.rss_db.lock();
    let added = sync_disk_artifacts_in_db(&db, &state.data_dir, true)?;
    let items = query_in_db(&db, limit)?;
    Ok(json!({
        "added": added,
        "items": items,
    }))
}

pub fn upsert_from_payload(state: &SipState, payload: &Value) -> Result<Value> {
    let rec: ActivityHistoryRecord =
        serde_json::from_value(payload.clone()).context("解析任务历史记录失败")?;
    let db = state.rss_db.lock();
    upsert_in_db(&db, &rec)?;
    Ok(json!({ "ok": true }))
}

pub fn dismiss_record(state: &SipState, payload: &Value) -> Result<Value> {
    let id = payload
        .get("id")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| anyhow!("缺少任务记录 id"))?;
    let db = state.rss_db.lock();
    let deleted = dismiss_record_in_db(&db, id)?;
    Ok(json!({ "ok": true, "deleted": deleted }))
}

pub fn clear_completed(state: &SipState, payload: &Value) -> Result<Value> {
    let scope = payload
        .get("scope")
        .and_then(Value::as_str)
        .unwrap_or("all");
    let now_ms = chrono::Utc::now().timestamp_millis();
    let db = state.rss_db.lock();
    let deleted = clear_completed_scoped_in_db(&db, now_ms, scope)?;
    Ok(json!({ "ok": true, "deleted": deleted }))
}

pub fn export_artifact_to_dir(src_raw: &str, title_raw: Option<&str>, dest_dir: &Path) -> Result<PathBuf> {
    let clean_src = src_raw.trim().strip_prefix("file://").unwrap_or(src_raw.trim());
    let src = Path::new(clean_src);
    if !src.is_file() {
        return Err(anyhow!("文件不存在：{clean_src}"));
    }
    let ext = src
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .filter(|e| matches!(e.as_str(), "mp4" | "png" | "jpg" | "jpeg" | "webp"))
        .unwrap_or_else(|| "mp4".to_string());
    let stripped_title = title_raw
        .map(str::trim)
        .map(|t| {
            t.strip_prefix("讲解视频 · ")
                .or_else(|| t.strip_prefix("AI 生图 · "))
                .unwrap_or(t)
                .trim()
        })
        .filter(|s| !s.is_empty())
        .unwrap_or("Sip-Output");
    let safe_base: String = stripped_title
        .chars()
        .map(|c| match c {
            '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|' => ' ',
            _ if c.is_control() => ' ',
            _ => c,
        })
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .take(64)
        .collect();
    let base = if safe_base.is_empty() {
        "Sip-Output".to_string()
    } else {
        safe_base
    };
    std::fs::create_dir_all(dest_dir).context("创建下载目录失败")?;
    let mut dest = dest_dir.join(format!("{base}.{ext}"));
    if dest.exists() {
        for n in 2..1000 {
            let cand = dest_dir.join(format!("{base} ({n}).{ext}"));
            if !cand.exists() {
                dest = cand;
                break;
            }
        }
    }
    std::fs::copy(src, &dest).context("保存文件到下载文件夹失败")?;
    Ok(dest)
}

pub fn export_artifact_to_downloads(payload: &Value) -> Result<Value> {
    let raw_path = payload["path"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| anyhow!("缺少产出文件路径"))?;
    let title = payload.get("title").and_then(Value::as_str);
    let downloads = dirs::download_dir()
        .or_else(|| dirs::home_dir().map(|h| h.join("Downloads")))
        .ok_or_else(|| anyhow!("找不到下载文件夹"))?;
    let dest = export_artifact_to_dir(raw_path, title, &downloads)?;
    Ok(json!({ "ok": true, "path": dest.to_string_lossy() }))
}

pub fn open_outputs_dir(state: &SipState, kind: Option<&str>) -> Result<Value> {
    let videos_dir = state.data_dir.join("generated-videos");
    let images_dir = state.data_dir.join("generated-images");
    let target: PathBuf = match kind {
        Some("video") | Some("videos") => {
            std::fs::create_dir_all(&videos_dir)?;
            videos_dir
        }
        Some("image") | Some("images") => {
            std::fs::create_dir_all(&images_dir)?;
            images_dir
        }
        _ => {
            let has_v = dir_has_files(&videos_dir);
            let has_i = dir_has_files(&images_dir);
            if has_v && !has_i {
                videos_dir
            } else if has_i && !has_v {
                images_dir
            } else {
                std::fs::create_dir_all(&state.data_dir)?;
                state.data_dir.clone()
            }
        }
    };
    #[cfg(target_os = "macos")]
    {
        Command::new("open")
            .arg(&target)
            .spawn()
            .context("无法在 Finder 中打开产出目录")?;
    }
    Ok(json!({ "ok": true, "path": target.to_string_lossy() }))
}

fn clean_opt(s: Option<&str>) -> Option<String> {
    s.map(str::trim)
        .filter(|v| !v.is_empty())
        .map(str::to_string)
}

fn lookup_episode_title(state: &SipState, ep_id: &str) -> Option<String> {
    if ep_id.is_empty() {
        return None;
    }
    let conn = state.subcast.db.lock();
    subcast_core::db::get_episode_resolved(&conn, ep_id)
        .ok()
        .flatten()
        .map(|ep| ep.title.trim().to_string())
        .filter(|t| !t.is_empty())
}

fn file_mtime_ms(path: &Path) -> i64 {
    std::fs::metadata(path)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as i64)
        .unwrap_or_else(|| chrono::Utc::now().timestamp_millis())
}

fn is_supported_image(path: &Path) -> bool {
    matches!(
        path.extension()
            .and_then(|e| e.to_str())
            .map(|s| s.to_ascii_lowercase())
            .as_deref(),
        Some("png" | "jpg" | "jpeg" | "webp")
    )
}

fn path_to_file_url(path: &Path) -> String {
    let s = path.to_string_lossy();
    let mut encoded = String::with_capacity(s.len() + 16);
    for ch in s.chars() {
        match ch {
            '%' => encoded.push_str("%25"),
            ' ' => encoded.push_str("%20"),
            '#' => encoded.push_str("%23"),
            '?' => encoded.push_str("%3F"),
            _ => encoded.push(ch),
        }
    }
    if encoded.starts_with('/') {
        format!("file://{encoded}")
    } else {
        format!("file:///{encoded}")
    }
}

fn enrich_disk_metadata(rec: &mut ActivityHistoryRecord) {
    let Some(raw) = rec.artifact_path.clone() else {
        return;
    };
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return;
    }
    let clean = trimmed.strip_prefix("file://").unwrap_or(trimmed);
    let p = Path::new(clean);
    let exists = p.is_file();
    rec.file_exists = Some(exists);
    if exists {
        rec.file_size_bytes = std::fs::metadata(p).ok().map(|m| m.len());
    }
    let is_mp4 = p
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.eq_ignore_ascii_case("mp4"))
        .unwrap_or(false);
    if rec.kind == "video" || is_mp4 {
        if let Some(dir) = p.parent() {
            let poster = dir.join("poster.jpg");
            let kit_dir = dir.join("kit");
            let kit_cover = kit_dir.join("cover.jpg");
            if poster.is_file() {
                rec.preview_url = Some(path_to_file_url(&poster));
            } else if kit_cover.is_file() {
                rec.preview_url = Some(path_to_file_url(&kit_cover));
            }
            if kit_dir.is_dir() {
                rec.has_kit = Some(true);
            }
            let meta_path = dir.join("meta.json");
            if let Ok(raw_meta) = std::fs::read_to_string(&meta_path) {
                if let Ok(v) = serde_json::from_str::<Value>(&raw_meta) {
                    if let Some(d) = v["durationSec"].as_f64().filter(|d| *d > 0.0) {
                        rec.duration_sec = Some(d);
                    }
                    if let Some(ar) = v["aspectRatio"]
                        .as_str()
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                    {
                        rec.aspect_ratio = Some(ar.to_string());
                    }
                }
            }
        }
    } else if rec.kind == "ai" && exists && is_supported_image(p) {
        rec.preview_url = Some(path_to_file_url(p));
    }
}

fn dir_has_files(dir: &Path) -> bool {
    std::fs::read_dir(dir)
        .ok()
        .map(|mut it| it.next().is_some())
        .unwrap_or(false)
}

fn read_video_meta(dir_path: &Path, dir_name: &str) -> (String, String) {
    let meta_path = dir_path.join("meta.json");
    if let Ok(raw) = std::fs::read_to_string(&meta_path) {
        if let Ok(v) = serde_json::from_str::<Value>(&raw) {
            let title = v["title"]
                .as_str()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or(dir_name);
            let archetype = v["archetype"]
                .as_str()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or("AI 讲解");
            let dur = v["durationSec"].as_f64();
            let msg = match dur {
                Some(d) if d > 0.0 => format!("已完成（{archetype} · {d:.1}s）"),
                _ => format!("已完成（{archetype}）"),
            };
            return (format!("讲解视频 · {title}"), msg);
        }
    }
    (
        format!("讲解视频 · {dir_name}"),
        "本地已生成的讲解视频".to_string(),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "sip-activity-history-test-{}-{}",
            name,
            chrono::Utc::now().timestamp_nanos_opt().unwrap_or(0)
        ));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn persists_upserts_and_orders_history() {
        let dir = temp_dir("upsert");
        let db = RssDb::open(&dir.join("rss.sqlite")).unwrap();

        upsert_in_db(
            &db,
            &ActivityHistoryRecord {
                id: "job-1".into(),
                kind: "ai".into(),
                title: "AI 生图 · 第一张".into(),
                message: "16:9 图解已生成".into(),
                status: "done".into(),
                target_key: Some("article:a1".into()),
                open_label: Some("查看原对话".into()),
                artifact_path: Some("/tmp/a.png".into()),
                reveal_label: Some("打开文件夹".into()),
                updated_at: 1000,
                ..Default::default()
            },
        )
        .unwrap();
        upsert_in_db(
            &db,
            &ActivityHistoryRecord {
                id: "job-2".into(),
                kind: "transcribe".into(),
                title: "音视频转写 · Ep 1".into(),
                message: "转写完成".into(),
                status: "done".into(),
                target_key: Some("media:ep1".into()),
                open_label: Some("前往查看".into()),
                artifact_path: None,
                reveal_label: None,
                updated_at: 2000,
                ..Default::default()
            },
        )
        .unwrap();

        let rows = query_in_db(&db, 50).unwrap();
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0].id, "job-2");
        assert_eq!(rows[1].id, "job-1");
        assert_eq!(rows[1].artifact_path.as_deref(), Some("/tmp/a.png"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn backfills_legacy_disk_artifacts_and_respects_clear_watermark() {
        let dir = temp_dir("backfill");
        let db = RssDb::open(&dir.join("rss.sqlite")).unwrap();

        let vid_dir = dir.join("generated-videos").join("v-abc");
        std::fs::create_dir_all(&vid_dir).unwrap();
        let mp4 = vid_dir.join("video.mp4");
        std::fs::write(&mp4, b"fake-mp4").unwrap();
        std::fs::write(
            vid_dir.join("meta.json"),
            r#"{"title":"深度解读","archetype":"概念拆解","durationSec":32.5}"#,
        )
        .unwrap();

        let img_dir = dir.join("generated-images");
        std::fs::create_dir_all(&img_dir).unwrap();
        let png = img_dir.join("chart-01.png");
        std::fs::write(&png, b"fake-png").unwrap();

        let added = sync_disk_artifacts_in_db(&db, &dir, false).unwrap();
        assert_eq!(added, 2);

        // Second sync does not duplicate existing paths
        let added_again = sync_disk_artifacts_in_db(&db, &dir, false).unwrap();
        assert_eq!(added_again, 0);

        let rows = query_in_db(&db, 50).unwrap();
        assert_eq!(rows.len(), 2);
        assert!(rows.iter().any(|r| r.title == "讲解视频 · 深度解读" && r.message.contains("32.5s")));
        assert!(rows.iter().any(|r| r.title == "AI 生图 · chart-01"));

        // Clearing sets watermark so old files do not immediately reappear
        let future_ms = chrono::Utc::now().timestamp_millis() + 60_000;
        clear_completed_in_db(&db, future_ms).unwrap();
        assert_eq!(sync_disk_artifacts_in_db(&db, &dir, false).unwrap(), 0);
        assert_eq!(query_in_db(&db, 50).unwrap().len(), 0);

        // Manual rescan restores them
        assert_eq!(sync_disk_artifacts_in_db(&db, &dir, true).unwrap(), 2);
        assert_eq!(query_in_db(&db, 50).unwrap().len(), 2);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn enriches_disk_metadata_for_video_and_image() {
        let dir = temp_dir("enrich");
        let db = RssDb::open(&dir.join("rss.sqlite")).unwrap();

        let vid_dir = dir.join("generated-videos").join("v with space");
        let kit_dir = vid_dir.join("kit");
        std::fs::create_dir_all(&kit_dir).unwrap();
        std::fs::write(vid_dir.join("video.mp4"), b"0123456789").unwrap();
        std::fs::write(vid_dir.join("poster.jpg"), b"jpg").unwrap();
        std::fs::write(
            vid_dir.join("meta.json"),
            r#"{"title":"测试视频","archetype":"概念拆解","durationSec":42.5,"aspectRatio":"9:16"}"#,
        )
        .unwrap();

        let img_dir = dir.join("generated-images");
        std::fs::create_dir_all(&img_dir).unwrap();
        std::fs::write(img_dir.join("diagram.png"), b"png-bytes").unwrap();

        assert_eq!(sync_disk_artifacts_in_db(&db, &dir, false).unwrap(), 2);
        let rows = query_in_db(&db, 50).unwrap();
        let vid = rows.iter().find(|r| r.kind == "video").unwrap();
        assert_eq!(vid.file_exists, Some(true));
        assert_eq!(vid.file_size_bytes, Some(10));
        assert_eq!(vid.duration_sec, Some(42.5));
        assert_eq!(vid.aspect_ratio.as_deref(), Some("9:16"));
        assert_eq!(vid.has_kit, Some(true));
        assert!(vid.preview_url.as_deref().unwrap().contains("v%20with%20space/poster.jpg"));

        let img = rows.iter().find(|r| r.kind == "ai").unwrap();
        assert_eq!(img.file_exists, Some(true));
        assert_eq!(img.file_size_bytes, Some(9));
        assert!(img.preview_url.as_deref().unwrap().ends_with("/diagram.png"));

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn dismiss_and_scoped_clear_preserve_deliverables() {
        let dir = temp_dir("scoped");
        let db = RssDb::open(&dir.join("rss.sqlite")).unwrap();

        for rec in [
            ActivityHistoryRecord {
                id: "vid-1".into(),
                kind: "video".into(),
                title: "讲解视频 · A".into(),
                message: "完成".into(),
                status: "done".into(),
                updated_at: 4000,
                ..Default::default()
            },
            ActivityHistoryRecord {
                id: "img-1".into(),
                kind: "ai".into(),
                title: "AI 生图 · B".into(),
                message: "完成".into(),
                status: "done".into(),
                updated_at: 3000,
                ..Default::default()
            },
            ActivityHistoryRecord {
                id: "err-1".into(),
                kind: "transcribe".into(),
                title: "音视频转写 · C".into(),
                message: "no speech detected".into(),
                status: "error".into(),
                updated_at: 2000,
                ..Default::default()
            },
            ActivityHistoryRecord {
                id: "sync-1".into(),
                kind: "sync".into(),
                title: "WebDAV 同步".into(),
                message: "认证失败".into(),
                status: "error".into(),
                updated_at: 1000,
                ..Default::default()
            },
        ] {
            upsert_in_db(&db, &rec).unwrap();
        }

        // Single-item dismiss removes only err-1
        assert_eq!(dismiss_record_in_db(&db, "err-1").unwrap(), 1);
        assert_eq!(query_in_db(&db, 50).unwrap().len(), 3);

        // Scoped task clear removes sync-1 but preserves vid-1 and img-1, and does not advance cleared watermark
        assert_eq!(clear_completed_scoped_in_db(&db, 999999, "tasks").unwrap(), 1);
        assert!(db.get_kv(KV_CLEARED_AT).is_none());
        let left = query_in_db(&db, 50).unwrap();
        assert_eq!(left.len(), 2);
        assert!(left.iter().any(|r| r.id == "vid-1"));
        assert!(left.iter().any(|r| r.id == "img-1"));

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn export_artifact_strips_prefix_and_handles_collisions() {
        let dir = temp_dir("export");
        let src_mp4 = dir.join("video.mp4");
        let src_png = dir.join("image.png");
        let downloads = dir.join("downloads");
        std::fs::write(&src_mp4, b"mp4-data").unwrap();
        std::fs::write(&src_png, b"png-data").unwrap();

        let p1 = export_artifact_to_dir(
            &format!("file://{}", src_mp4.to_string_lossy()),
            Some("讲解视频 · 量子计算: 入门/进阶"),
            &downloads,
        )
        .unwrap();
        assert_eq!(p1.file_name().unwrap().to_string_lossy(), "量子计算 入门 进阶.mp4");

        let p2 = export_artifact_to_dir(
            &src_mp4.to_string_lossy(),
            Some("讲解视频 · 量子计算: 入门/进阶"),
            &downloads,
        )
        .unwrap();
        assert_eq!(p2.file_name().unwrap().to_string_lossy(), "量子计算 入门 进阶 (2).mp4");

        let p3 = export_artifact_to_dir(
            &src_png.to_string_lossy(),
            Some("AI 生图 · 提示词框架"),
            &downloads,
        )
        .unwrap();
        assert_eq!(p3.file_name().unwrap().to_string_lossy(), "提示词框架.png");

        let _ = std::fs::remove_dir_all(&dir);
    }
}
