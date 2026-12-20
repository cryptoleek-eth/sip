/**
 * [INPUT]: depends on crate::state::SipState, subcast_core::{db, hlsproxy, model, videoclip}, sha2, serde_json, std::fs
 * [OUTPUT]: exports managed local audio/video import (APFS clone-or-copy staging, fast SHA-256 content-hash deduplication, async ffmpeg duration/thumbnail probing, hlsproxy Range playback resolution, file relocation, Finder reveal, and managed disk stats)
 * [POS]: Managed local media asset engine in ext/sip-native, decoupling local file import from ASR transcription and eliminating fragile raw file:// references
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use crate::state::SipState;
use anyhow::{Context, Result, anyhow};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::fs::{self, File};
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use subcast_core::db;
use subcast_core::model::{Episode, ORIGIN_LOCAL, SINGLE_SHOW_ID, now_ms, short_hash};

pub const LOCAL_VIDEO_PREFIX: &str = "local:";
pub const BLOB_MANAGED_PATH: &str = "local-managed-path";
pub const BLOB_SOURCE_PATH: &str = "local-source-path";
pub const BLOB_MEDIA_KIND: &str = "local-media-kind";
pub const BLOB_COVER_REL: &str = "local-cover-rel";

const VIDEO_EXTS: &[&str] = &["mp4", "m4v", "mov", "webm", "mkv"];
const AUDIO_EXTS: &[&str] = &["mp3", "m4a", "m4b", "wav", "aac", "flac", "ogg", "opus"];

pub fn strip_local_video_id(video_id: &str) -> Option<&str> {
    video_id
        .trim()
        .strip_prefix(LOCAL_VIDEO_PREFIX)
        .filter(|s| !s.is_empty())
}

pub fn classify_local_ext(path: &Path) -> Option<(&'static str, String)> {
    let ext = path.extension()?.to_str()?.trim().to_ascii_lowercase();
    if VIDEO_EXTS.contains(&ext.as_str()) {
        Some(("video", ext))
    } else if AUDIO_EXTS.contains(&ext.as_str()) {
        Some(("audio", ext))
    } else {
        None
    }
}

/// Fast content fingerprint: file size + first 1 MiB + last 1 MiB (full file if <= 2 MiB).
pub fn compute_content_hash(path: &Path) -> Result<String> {
    const CHUNK: usize = 1024 * 1024;
    let mut f = File::open(path).with_context(|| format!("无法打开文件：{}", path.display()))?;
    let len = f.metadata()?.len();
    let mut hasher = Sha256::new();
    hasher.update(len.to_le_bytes());

    if len <= (CHUNK as u64) * 2 {
        let mut buf = Vec::with_capacity(len as usize);
        f.read_to_end(&mut buf)?;
        hasher.update(&buf);
    } else {
        let mut head = vec![0u8; CHUNK];
        f.read_exact(&mut head)?;
        hasher.update(&head);
        f.seek(SeekFrom::End(-(CHUNK as i64)))?;
        let mut tail = vec![0u8; CHUNK];
        f.read_exact(&mut tail)?;
        hasher.update(&tail);
    }
    Ok(hex::encode(hasher.finalize()))
}

fn managed_dir(data_dir: &Path, episode_id: &str) -> PathBuf {
    data_dir.join("local-media").join(episode_id)
}

/// Stages a local file into `data/local-media/<id>/source.<ext>`.
/// On macOS, tries APFS copy-on-write clone (`cp -c`) first for zero extra disk usage on the same volume,
/// falling back to a regular atomic copy across volumes or platforms.
fn stage_managed_copy(src: &Path, data_dir: &Path, episode_id: &str, ext: &str) -> Result<String> {
    let dir = managed_dir(data_dir, episode_id);
    fs::create_dir_all(&dir)?;
    let dest = dir.join(format!("source.{ext}"));
    let tmp = dir.join(format!("source.{ext}.part"));
    let _ = fs::remove_file(&tmp);

    let mut cloned = false;
    #[cfg(target_os = "macos")]
    {
        if let Ok(status) = std::process::Command::new("/bin/cp")
            .arg("-c")
            .arg(src)
            .arg(&tmp)
            .status()
        {
            cloned = status.success() && tmp.is_file();
        }
    }
    if !cloned {
        fs::copy(src, &tmp).with_context(|| format!("复制本地文件失败：{}", src.display()))?;
    }
    fs::rename(&tmp, &dest)?;
    Ok(format!("local-media/{episode_id}/source.{ext}"))
}

/// Resolves the best playable/transcribable local file path for a local episode.
/// Prefers managed copy, then recorded source path, then legacy `guid = "local:<path>"`.
pub fn resolve_local_file_path(
    conn: &rusqlite::Connection,
    data_dir: &Path,
    ep: &Episode,
) -> Option<PathBuf> {
    if let Ok(Some(rel)) = db::get_blob(conn, &ep.id, BLOB_MANAGED_PATH) {
        let p = data_dir.join(rel.trim());
        if p.is_file() {
            return Some(p);
        }
    }
    if let Ok(Some(src)) = db::get_blob(conn, &ep.id, BLOB_SOURCE_PATH) {
        let p = PathBuf::from(src.trim());
        if p.is_file() {
            return Some(p);
        }
    }
    if let Some(raw) = ep.guid.strip_prefix("local:") {
        let p = PathBuf::from(raw.trim());
        if p.is_file() {
            return Some(p);
        }
    }
    None
}

pub fn local_episode_meta(
    conn: &rusqlite::Connection,
    data_dir: &Path,
    ep: &Episode,
) -> Option<Value> {
    if ep.origin != ORIGIN_LOCAL && !ep.guid.starts_with("local:") {
        return None;
    }
    let managed_rel = db::get_blob(conn, &ep.id, BLOB_MANAGED_PATH).ok().flatten();
    let source_path = db::get_blob(conn, &ep.id, BLOB_SOURCE_PATH)
        .ok()
        .flatten()
        .or_else(|| ep.guid.strip_prefix("local:").map(str::to_string));
    let media_kind = db::get_blob(conn, &ep.id, BLOB_MEDIA_KIND)
        .ok()
        .flatten()
        .unwrap_or_else(|| if ep.video_id.is_some() { "video".into() } else { "audio".into() });
    let resolved = resolve_local_file_path(conn, data_dir, ep);
    let size_bytes = resolved.as_ref().and_then(|p| fs::metadata(p).ok()).map(|m| m.len());
    Some(json!({
        "managed": managed_rel.is_some(),
        "missing": resolved.is_none(),
        "sourcePath": source_path,
        "resolvedPath": resolved.as_ref().map(|p| p.display().to_string()),
        "mediaKind": media_kind,
        "sizeBytes": size_bytes,
    }))
}

/// Resolves a local video episode (`video_id = "local:<id>"`) to a loopback Range HTTP stream URL.
pub async fn resolve_local_stream(state: &SipState, video_id: &str) -> Result<Value> {
    let ep_id = strip_local_video_id(video_id)
        .ok_or_else(|| anyhow!("无效的本地视频 ID"))?;
    let path = {
        let conn = state.subcast.db.lock();
        let ep = db::get_episode_resolved(&conn, ep_id)?
            .ok_or_else(|| anyhow!("找不到本地音视频条目"))?;
        resolve_local_file_path(&conn, &state.subcast.data, &ep)
            .ok_or_else(|| anyhow!("本地文件已移动或删除，请点击「重新定位文件」"))?
    };
    let url = subcast_core::hlsproxy::local_file(&path).await?;
    Ok(json!({
        "url": url,
        "kind": "mp4",
        "local": true,
    }))
}

/// Resolves a local audio episode's playback URL via `hlsproxy::local_file`.
pub async fn resolve_local_audio_url(state: &SipState, ep: &Episode) -> Option<String> {
    let path = {
        let conn = state.subcast.db.lock();
        resolve_local_file_path(&conn, &state.subcast.data, ep)
    }?;
    subcast_core::hlsproxy::local_file(&path).await.ok()
}

/// Resolves a local video's generated thumbnail image via `hlsproxy::local_file`.
pub async fn resolve_local_cover_url(state: &SipState, episode_id: &str) -> Option<String> {
    let rel = {
        let conn = state.subcast.db.lock();
        db::get_blob(&conn, episode_id, BLOB_COVER_REL).ok().flatten()
    }?;
    let path = state.subcast.data.join(rel.trim());
    if !path.is_file() {
        return None;
    }
    subcast_core::hlsproxy::local_file(&path).await.ok()
}

/// Imports one or more local audio/video files into Sip's media library without requiring ASR models.
/// Supports `mode = "managed"` (default, APFS clone/copy) or `"reference"`.
pub fn import_local_files(
    state: Arc<SipState>,
    paths: Vec<String>,
    mode: &str,
) -> Result<Value> {
    if paths.is_empty() {
        return Err(anyhow!("请选择至少一个本地音视频文件"));
    }
    let managed = mode.trim() != "reference";
    let mut imported: Vec<Value> = Vec::new();
    let mut skipped: Vec<Value> = Vec::new();
    let mut probe_queue: Vec<(String, PathBuf, bool)> = Vec::new();

    for raw in paths {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            continue;
        }
        let src = match fs::canonicalize(trimmed) {
            Ok(p) if p.is_file() => p,
            _ => {
                skipped.push(json!({ "path": trimmed, "reason": "文件不存在或无法读取" }));
                continue;
            }
        };
        let Some((media_kind, ext)) = classify_local_ext(&src) else {
            skipped.push(json!({ "path": trimmed, "reason": "不支持的音视频格式" }));
            continue;
        };
        let hash = match compute_content_hash(&src) {
            Ok(h) => h,
            Err(e) => {
                skipped.push(json!({ "path": trimmed, "reason": e.to_string() }));
                continue;
            }
        };

        // Deduplicate by content fingerprint.
        {
            let conn = state.subcast.db.lock();
            if let Ok(Some(existing)) = db::find_local_episode_by_hash(&conn, &hash) {
                imported.push(json!({
                    "episode": existing,
                    "duplicate": true,
                }));
                continue;
            }
        }

        let ep_id = short_hash(&format!("local-hash:{hash}"), 20);
        let title = src
            .file_stem()
            .and_then(|s| s.to_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("本地音视频")
            .to_string();

        let managed_rel = if managed {
            Some(stage_managed_copy(&src, &state.subcast.data, &ep_id, &ext)?)
        } else {
            None
        };
        let effective_path = managed_rel
            .as_ref()
            .map(|r| state.subcast.data.join(r))
            .unwrap_or_else(|| src.clone());

        let is_video = media_kind == "video";
        let ep = Episode {
            id: ep_id.clone(),
            show_id: SINGLE_SHOW_ID.into(),
            guid: format!("local-hash:{hash}"),
            title,
            published: Some(now_ms()),
            duration: None,
            audio_url: None,
            video_id: is_video.then(|| format!("{LOCAL_VIDEO_PREFIX}{ep_id}")),
            link: None,
            cover: None,
            notes: None,
            transcript_url: None,
            transcript_type: None,
            progress: 0.0,
            has_transcript: false,
            show_title: Some(if is_video { "本地视频".into() } else { "本地音频".into() }),
            deep: false,
            watched_override: None,
            origin: ORIGIN_LOCAL.into(),
            platform: Some("local".into()),
            content_hash: Some(hash),
        };

        {
            let mut conn = state.subcast.db.lock();
            db::upsert_episodes(&mut conn, std::slice::from_ref(&ep))?;
            let _ = db::set_blob(
                &conn,
                &ep.id,
                "single-author",
                if is_video { "本地视频" } else { "本地音频" },
            );
            let _ = db::set_blob(&conn, &ep.id, BLOB_MEDIA_KIND, media_kind);
            let _ = db::set_blob(&conn, &ep.id, BLOB_SOURCE_PATH, &src.display().to_string());
            if let Some(rel) = managed_rel.as_deref() {
                let _ = db::set_blob(&conn, &ep.id, BLOB_MANAGED_PATH, rel);
            }
        }

        probe_queue.push((ep_id, effective_path, is_video));
        imported.push(json!({
            "episode": ep,
            "duplicate": false,
        }));
    }

    // Probe duration and generate video thumbnail asynchronously so UI returns immediately.
    if !probe_queue.is_empty() {
        let bg = state.clone();
        state.rt.spawn(async move {
            for (ep_id, path, is_video) in probe_queue {
                let _ = probe_and_update_metadata(&bg, &ep_id, &path, is_video).await;
            }
        });
    }

    let (link_count, local_count) = db::count_single_collections(&state.subcast.db.lock())?;
    Ok(json!({
        "imported": imported,
        "skipped": skipped,
        "collections": {
            "linkCount": link_count,
            "localCount": local_count
        }
    }))
}

async fn probe_and_update_metadata(
    state: &SipState,
    ep_id: &str,
    path: &Path,
    is_video: bool,
) -> Result<()> {
    let Some(ffmpeg) = find_ffmpeg(&state.subcast.data) else {
        return Ok(());
    };
    let path_owned = path.to_path_buf();
    let ffmpeg_for_dur = ffmpeg.clone();
    let dur = tokio::task::spawn_blocking(move || probe_duration_via_ffmpeg(&ffmpeg_for_dur, &path_owned))
        .await
        .ok()
        .flatten();

    let cover_rel = if is_video {
        let dir = managed_dir(&state.subcast.data, ep_id);
        let _ = fs::create_dir_all(&dir);
        let cover_path = dir.join("cover.jpg");
        let src = path.to_path_buf();
        let cover_clone = cover_path.clone();
        let ok = tokio::task::spawn_blocking(move || extract_video_thumb(&ffmpeg, &src, &cover_clone))
            .await
            .ok()
            .unwrap_or(false);
        if ok && cover_path.is_file() {
            Some(format!("local-media/{ep_id}/cover.jpg"))
        } else {
            None
        }
    } else {
        None
    };

    let conn = state.subcast.db.lock();
    if let Some(secs) = dur.filter(|s| *s > 0.0) {
        let _ = conn.execute(
            "UPDATE episodes SET duration=?2 WHERE id=?1 AND COALESCE(duration, 0) <= 0",
            rusqlite::params![ep_id, secs],
        );
    }
    if let Some(rel) = cover_rel {
        let _ = db::set_blob(&conn, ep_id, BLOB_COVER_REL, &rel);
    }
    Ok(())
}

fn find_ffmpeg(data_dir: &Path) -> Option<PathBuf> {
    let exe = if cfg!(windows) { "ffmpeg.exe" } else { "ffmpeg" };
    let own = data_dir.join("bin").join(exe);
    if own.is_file() {
        return Some(own);
    }
    for dir in ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin"] {
        let p = Path::new(dir).join(exe);
        if p.is_file() {
            return Some(p);
        }
    }
    std::env::var_os("PATH").and_then(|paths| {
        std::env::split_paths(&paths)
            .map(|d| d.join(exe))
            .find(|p| p.is_file())
    })
}

fn probe_duration_via_ffmpeg(ffmpeg: &Path, path: &Path) -> Option<f64> {
    let mut cmd = std::process::Command::new(ffmpeg);
    cmd.args(["-hide_banner", "-i"]).arg(path);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    let out = cmd.output().ok()?;
    let stderr = String::from_utf8_lossy(&out.stderr);
    parse_ffmpeg_duration(&stderr)
}

fn parse_ffmpeg_duration(stderr: &str) -> Option<f64> {
    let idx = stderr.find("Duration:")?;
    let rest = stderr[idx + "Duration:".len()..].trim_start();
    let token = rest.split([',', ' ', '\r', '\n']).next()?.trim();
    let mut parts = token.split(':');
    let h: f64 = parts.next()?.parse().ok()?;
    let m: f64 = parts.next()?.parse().ok()?;
    let s: f64 = parts.next()?.parse().ok()?;
    let total = h * 3600.0 + m * 60.0 + s;
    (total > 0.0 && total.is_finite()).then_some(total)
}

fn extract_video_thumb(ffmpeg: &Path, src: &Path, dest: &Path) -> bool {
    let mut cmd = std::process::Command::new(ffmpeg);
    cmd.args(["-hide_banner", "-loglevel", "error", "-ss", "1", "-i"])
        .arg(src)
        .args(["-frames:v", "1", "-vf", "scale=640:-2", "-q:v", "4", "-y"])
        .arg(dest);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    cmd.status().map(|s| s.success()).unwrap_or(false)
}

/// Re-links a referenced local episode to a new file path after the user moved it.
pub fn relocate_local_file(state: &SipState, id: &str, new_path: &str) -> Result<Value> {
    let canonical = fs::canonicalize(new_path.trim())
        .map_err(|_| anyhow!("找不到所选本地文件"))?;
    if !canonical.is_file() {
        return Err(anyhow!("请选择有效的本地音视频文件"));
    }
    let hash = compute_content_hash(&canonical)?;
    let conn = state.subcast.db.lock();
    let ep = db::get_episode_resolved(&conn, id)?
        .ok_or_else(|| anyhow!("找不到该本地条目"))?;
    let _ = db::set_blob(&conn, &ep.id, BLOB_SOURCE_PATH, &canonical.display().to_string());
    let _ = conn.execute(
        "UPDATE episodes SET content_hash=?2 WHERE id=?1",
        rusqlite::params![ep.id, hash],
    );
    Ok(json!({
        "ok": true,
        "sourcePath": canonical.display().to_string(),
    }))
}

/// Reveals the local media file in macOS Finder or Windows Explorer.
pub fn reveal_local_file(state: &SipState, id: &str) -> Result<Value> {
    let path = {
        let conn = state.subcast.db.lock();
        let ep = db::get_episode_resolved(&conn, id)?
            .ok_or_else(|| anyhow!("找不到该本地条目"))?;
        resolve_local_file_path(&conn, &state.subcast.data, &ep)
            .ok_or_else(|| anyhow!("本地文件不存在，请先重新定位"))?
    };
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open").arg("-R").arg(&path).spawn()?;
    }
    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("explorer")
            .arg(format!("/select,{}", path.display()))
            .spawn()?;
    }
    Ok(json!({ "ok": true, "path": path.display().to_string() }))
}

/// Opens the native OS file picker for local audio/video files and returns selected paths.
pub fn pick_local_media_files(multiple: bool) -> Result<Value> {
    #[cfg(target_os = "macos")]
    {
        let script = if multiple {
            r#"on run
activate
set picked to choose file with prompt "选择要导入的本地音视频文件" of type {"public.audio", "public.movie", "mp3", "m4a", "m4b", "wav", "aac", "flac", "ogg", "opus", "mp4", "m4v", "mov", "webm", "mkv"} with multiple selections allowed
set outLines to ""
repeat with f in picked
  set outLines to outLines & (POSIX path of f) & linefeed
end repeat
return outLines
end run"#
        } else {
            r#"on run
activate
set f to choose file with prompt "重新定位本地音视频文件" of type {"public.audio", "public.movie", "mp3", "m4a", "m4b", "wav", "aac", "flac", "ogg", "opus", "mp4", "m4v", "mov", "webm", "mkv"}
return POSIX path of f
end run"#
        };
        let out = std::process::Command::new("/usr/bin/osascript")
            .arg("-e")
            .arg(script)
            .output()?;
        if !out.status.success() {
            let stderr = String::from_utf8_lossy(&out.stderr);
            if stderr.contains("-128") || stderr.contains("canceled") || stderr.contains("cancelled") {
                return Ok(json!({ "paths": [] }));
            }
            return Err(anyhow!("打开文件选择器失败：{}", stderr.trim()));
        }
        let paths: Vec<String> = String::from_utf8_lossy(&out.stdout)
            .lines()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .collect();
        return Ok(json!({ "paths": paths }));
    }
    #[cfg(target_os = "windows")]
    {
        let picked = std::thread::spawn(move || {
            let dlg = rfd::FileDialog::new()
                .set_title(if multiple { "选择要导入的本地音视频文件" } else { "重新定位本地音视频文件" })
                .add_filter("音视频文件", &["mp3", "m4a", "m4b", "wav", "aac", "flac", "ogg", "opus", "mp4", "m4v", "mov", "webm", "mkv"]);
            if multiple {
                dlg.pick_files().unwrap_or_default()
            } else {
                dlg.pick_file().into_iter().collect()
            }
        })
        .join()
        .map_err(|_| anyhow!("文件选择器线程异常退出"))?;
        let paths: Vec<String> = picked.into_iter().map(|p| p.display().to_string()).collect();
        return Ok(json!({ "paths": paths }));
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let _ = multiple;
        Ok(json!({ "paths": [] }))
    }
}

/// Computes managed local-media disk usage and count for settings cleanup UI.
pub fn local_media_stats(state: &SipState) -> Result<Value> {
    let root = state.subcast.data.join("local-media");
    let mut total_bytes: u64 = 0;
    let mut file_count: u64 = 0;
    if root.is_dir() {
        for entry in fs::read_dir(&root)?.flatten() {
            let p = entry.path();
            if p.is_dir() {
                for sub in fs::read_dir(&p)?.flatten() {
                    if let Ok(meta) = sub.metadata() {
                        if meta.is_file() {
                            total_bytes += meta.len();
                            file_count += 1;
                        }
                    }
                }
            }
        }
    }
    let (_, local_count) = db::count_single_collections(&state.subcast.db.lock())?;
    Ok(json!({
        "localEpisodes": local_count,
        "managedFiles": file_count,
        "managedBytes": total_bytes,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_ffmpeg_duration_extracts_seconds() {
        let sample = "  Duration: 01:02:03.50, start: 0.000000, bitrate: 128 kb/s";
        let secs = parse_ffmpeg_duration(sample).unwrap();
        assert!((secs - 3723.5).abs() < 0.01);
    }

    #[test]
    fn content_hash_is_stable_and_detects_changes() -> Result<()> {
        let dir = std::env::temp_dir().join(format!("sip-local-hash-{}", now_ms()));
        fs::create_dir_all(&dir)?;
        let f1 = dir.join("a.mp3");
        let f2 = dir.join("b.mp3");
        fs::write(&f1, b"hello-audio-data")?;
        fs::write(&f2, b"hello-audio-data")?;
        assert_eq!(compute_content_hash(&f1)?, compute_content_hash(&f2)?);
        fs::write(&f2, b"hello-audio-data-changed")?;
        assert_ne!(compute_content_hash(&f1)?, compute_content_hash(&f2)?);
        let _ = fs::remove_dir_all(&dir);
        Ok(())
    }
}
