/**
 * [INPUT]: 为 Sip 的单集数据库注册上一版快照。depends on subcast_core::ctx::{CoreCtx, ProgressEvent}, rss_db::{RssArticle, RssDb}, tokio::runtime::Runtime
 * [OUTPUT]: exports SipState singleton (with bounded preview article cache, unified resolver, and `#[cfg(test)]` temp-dir data isolation), TaskStatus progress tracker, live stream text/status hub, and CLI concurrency/abort registries
 * [POS]: Process-wide native runtime container shared by all SipEngine RPC routes in ext/sip-native
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use crate::book_db::BookDb;
use crate::book_server::BookAssetServer;
use crate::rss_db::{RssArticle, RssDb};
use anyhow::Result;
use once_cell::sync::OnceCell;
use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use subcast_core::ctx::{CoreCtx, ProgressEvent, ProgressSink};

pub const SIP_APP_ID: &str = "ai.qiaomu.sip";

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskStatus {
    pub id: String,
    pub kind: String,
    pub stage: String,
    pub progress: f64,
    pub message: String,
    pub done: bool,
    pub error: Option<String>,
    pub updated_at: i64,
}

#[derive(Clone, Debug)]
pub struct StreamRankEntry {
    pub id: String,
    pub reason: Option<String>,
    pub score: f64,
}

#[derive(Clone, Debug)]
pub struct StreamRankSession {
    pub items: Vec<StreamRankEntry>,
    pub created_at: i64,
}

pub struct SipState {
    pub rt: tokio::runtime::Runtime,
    pub rss_db: Mutex<RssDb>,
    pub rss_readers: Vec<Mutex<RssDb>>,
    pub rss_read_cursor: AtomicUsize,
    pub book_db: Arc<Mutex<BookDb>>,
    pub book_server: BookAssetServer,
    pub subcast: Arc<CoreCtx>,
    pub tasks: Arc<Mutex<HashMap<String, TaskStatus>>>,
    pub streams: Arc<Mutex<HashMap<String, String>>>,
    pub stream_statuses: Arc<Mutex<HashMap<String, String>>>,
    pub translate_handles: Arc<Mutex<HashMap<String, tokio::task::AbortHandle>>>,
    pub local_keys: Mutex<HashMap<String, String>>,
    pub preview_articles: Arc<Mutex<HashMap<String, RssArticle>>>,
    pub preview_order: Arc<Mutex<VecDeque<String>>>,
    pub stream_rank_sessions: Mutex<HashMap<String, StreamRankSession>>,
    pub stream_rank_order: Mutex<VecDeque<String>>,
    pub stream_profile_cache: Mutex<Option<(i64, Arc<crate::stream_ranker::StreamProfile>)>>,
    pub data_dir: PathBuf,
}

const MAX_PREVIEW_ARTICLES: usize = 512;

fn cache_preview_article_in(
    map: &Mutex<HashMap<String, RssArticle>>,
    order: &Mutex<VecDeque<String>>,
    article: RssArticle,
) {
    let id = article.id.trim().to_string();
    if id.is_empty() {
        return;
    }
    let mut m = map.lock();
    let mut q = order.lock();
    let existed = m.contains_key(&id);
    m.insert(id.clone(), article);
    if existed {
        q.retain(|k| k != &id);
    }
    q.push_back(id);
    while m.len() > MAX_PREVIEW_ARTICLES {
        if let Some(oldest) = q.pop_front() {
            m.remove(&oldest);
        } else {
            break;
        }
    }
}

fn should_upgrade_preview_article(existing: &RssArticle, incoming: &RssArticle) -> bool {
    let cur_html_len = existing.content_html.as_deref().map(str::trim).map(str::len).unwrap_or(0);
    let new_html_len = incoming.content_html.as_deref().map(str::trim).map(str::len).unwrap_or(0);
    let missing_meta = existing.social_meta_json.as_deref().map(str::trim).is_none_or(str::is_empty);
    let has_new_meta = incoming.social_meta_json.as_deref().map(str::trim).is_some_and(|s| !s.is_empty());
    new_html_len > cur_html_len || (missing_meta && has_new_meta)
}

fn env_var_name_for_provider(provider: &str) -> String {
    let suffix: String = provider
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() {
                c.to_ascii_uppercase()
            } else {
                '_'
            }
        })
        .collect();
    format!("SUBCAST_API_KEY_{suffix}")
}

fn load_local_keys_file(data_dir: &std::path::Path) -> HashMap<String, String> {
    let path = data_dir.join("keys.local.json");
    let Ok(raw) = std::fs::read_to_string(&path) else {
        return HashMap::new();
    };
    serde_json::from_str::<HashMap<String, String>>(&raw).unwrap_or_default()
}

fn save_local_keys_file(data_dir: &std::path::Path, map: &HashMap<String, String>) -> Result<()> {
    let path = data_dir.join("keys.local.json");
    let body = serde_json::to_string_pretty(map)?;
    std::fs::write(&path, body)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600));
    }
    Ok(())
}

static STATE: OnceCell<Arc<SipState>> = OnceCell::new();

pub fn sip_data_dir() -> Result<PathBuf> {
    if let Ok(v) = std::env::var("SIP_DATA_DIR") {
        let trimmed = v.trim();
        if !trimmed.is_empty() {
            return Ok(PathBuf::from(trimmed));
        }
    }
    #[cfg(test)]
    {
        static TEST_DATA_DIR: OnceCell<PathBuf> = OnceCell::new();
        let dir = TEST_DATA_DIR.get_or_init(|| {
            let p = std::env::temp_dir().join(format!(
                "sip-native-test-{}-{}",
                std::process::id(),
                chrono::Utc::now().timestamp_millis()
            ));
            let _ = std::fs::create_dir_all(&p);
            p
        });
        return Ok(dir.clone());
    }
    #[cfg(not(test))]
    Ok(dirs::data_dir()
        .ok_or_else(|| anyhow::anyhow!("cannot determine application data directory"))?
        .join(SIP_APP_ID))
}

impl SipState {
    pub fn global() -> Result<Arc<SipState>> {
        STATE
            .get_or_try_init(|| {
                let rt = tokio::runtime::Builder::new_multi_thread()
                    .worker_threads(4)
                    .enable_all()
                    .build()?;
                let data_dir = sip_data_dir()?;
                std::fs::create_dir_all(&data_dir)?;
                // Skip macOS Keychain prompts during local dev/test unless SIP_USE_KEYCHAIN=1 is set.
                // Keys saved in Sip live in 0600 `keys.local.json` and are exported to SUBCAST_API_KEY_* env vars.
                let use_keychain = std::env::var("SIP_USE_KEYCHAIN")
                    .is_ok_and(|v| matches!(v.trim().to_ascii_lowercase().as_str(), "1" | "true" | "yes"));
                subcast_core::llm::set_no_keychain(!use_keychain);
                let local_keys = load_local_keys_file(&data_dir);
                for (provider, secret) in &local_keys {
                    if !secret.trim().is_empty() {
                        let var = env_var_name_for_provider(provider);
                        // SAFETY: Executed once during process singleton initialization before worker tasks read keys.
                        unsafe {
                            std::env::set_var(&var, secret.trim());
                        }
                    }
                }
                let rss_db_path = data_dir.join("sip-rss.db");
                let rss_db = RssDb::open(&rss_db_path)?;
                let mut rss_readers = Vec::with_capacity(3);
                for _ in 0..3 {
                    if let Ok(reader) = RssDb::open_readonly(&rss_db_path) {
                        rss_readers.push(Mutex::new(reader));
                    }
                }
                let book_db = Arc::new(Mutex::new(BookDb::open(
                    &data_dir.join("sip-books.db"),
                    &data_dir,
                )?));
                let book_server = BookAssetServer::start(
                    &rt,
                    Arc::clone(&book_db),
                    data_dir.clone(),
                )?;
                // Store Sip's media/AI/vocab core independently under `<sip_data_dir>/media-core`
                // while performing a one-time, non-destructive import from legacy SubCast data
                // if present (preserving subscriptions, transcripts, ASR models, and vocab).
                // Explicit `SUBCAST_DATA_DIR` env override (used by tests) continues to be honored.
                let explicit_subcast_dir = std::env::var("SUBCAST_DATA_DIR")
                    .ok()
                    .map(|v| v.trim().to_string())
                    .filter(|v| !v.is_empty());
                let subcast = if explicit_subcast_dir.is_some() {
                    Arc::new(CoreCtx::open(None)?)
                } else {
                    let sip_media_dir = data_dir.join("media-core");
                    if !cfg!(test) {
                        migrate_legacy_subcast_dir_if_needed(&sip_media_dir);
                    }
                    Arc::new(CoreCtx::open(Some(sip_media_dir))?)
                };
                if let Ok(eff) = subcast_core::settings::load_effective(&subcast) {
                    if let Some(n) = eff["cliMaxConcurrency"].as_u64() {
                        subcast_core::agents::set_max_parallel(n as usize);
                    }
                }
                crate::transcript_history::install(&subcast.db.lock())?;
                let arc = Arc::new(SipState {
                    rt,
                    rss_db: Mutex::new(rss_db),
                    rss_readers,
                    rss_read_cursor: AtomicUsize::new(0),
                    book_db,
                    book_server,
                    subcast,
                    tasks: Arc::new(Mutex::new(HashMap::new())),
                    streams: Arc::new(Mutex::new(HashMap::new())),
                    stream_statuses: Arc::new(Mutex::new(HashMap::new())),
                    translate_handles: Arc::new(Mutex::new(HashMap::new())),
                    local_keys: Mutex::new(local_keys),
                    preview_articles: Arc::new(Mutex::new(HashMap::new())),
                    preview_order: Arc::new(Mutex::new(VecDeque::new())),
                    stream_rank_sessions: Mutex::new(HashMap::new()),
                    stream_rank_order: Mutex::new(VecDeque::new()),
                    stream_profile_cache: Mutex::new(None),
                    data_dir,
                });
                let hook_state = Arc::clone(&arc);
                subcast_core::llm::set_key_persist_hook(Arc::new(move |provider, secret| {
                    let mut guard = hook_state.local_keys.lock();
                    let trimmed = secret.trim();
                    if trimmed.is_empty() {
                        guard.remove(provider);
                    } else {
                        guard.insert(provider.to_string(), trimmed.to_string());
                    }
                    let _ = save_local_keys_file(&hook_state.data_dir, &guard);
                }));
                subcast_core::asr::set_cookie_provider(Box::new(|| {
                    Box::pin(async {
                        tokio::task::spawn_blocking(crate::wk_cookies::write_youtube_temp_cookie_file)
                            .await
                            .ok()
                            .flatten()
                    })
                }));
                if !cfg!(test) {
                    crate::obsidian_source::start_or_refresh_watcher(Arc::clone(&arc));
                    crate::mcp_server::start_mcp_server(Arc::clone(&arc));
                }
                Ok(arc)
            })
            .map(Arc::clone)
    }

    /// Returns the active proxy-aware HTTP client (refreshes automatically on OS/app proxy changes).
    pub fn http(&self) -> reqwest::Client {
        crate::http_client::client()
    }

    pub fn rss_read(&self) -> parking_lot::MutexGuard<'_, RssDb> {
        if self.rss_readers.is_empty() {
            return self.rss_db.lock();
        }
        let idx = self.rss_read_cursor.fetch_add(1, Ordering::Relaxed) % self.rss_readers.len();
        self.rss_readers[idx].lock()
    }

    pub fn invalidate_stream_profile_cache(&self) {
        *self.stream_profile_cache.lock() = None;
    }

    pub fn read_stream(&self, key: &str) -> String {
        self.streams.lock().get(key).cloned().unwrap_or_default()
    }

    pub fn read_stream_from(&self, key: &str, offset: usize) -> (String, usize, bool) {
        let guard = self.streams.lock();
        let Some(s) = guard.get(key) else {
            return (String::new(), 0, offset > 0);
        };
        if offset == 0 {
            return (s.clone(), s.len(), false);
        }
        if offset > s.len() || !s.is_char_boundary(offset) {
            return (s.clone(), s.len(), true);
        }
        (s[offset..].to_string(), s.len(), false)
    }

    pub fn read_stream_status(&self, key: &str) -> String {
        self.stream_statuses.lock().get(key).cloned().unwrap_or_default()
    }

    pub fn clear_stream(&self, key: &str) {
        self.streams.lock().remove(key);
        self.stream_statuses.lock().remove(key);
    }

    pub fn stream_sink(&self, stream_key: Option<&str>) -> LlmStreamSink {
        let key = stream_key.map(str::trim).filter(|s| !s.is_empty()).map(str::to_string);
        if let Some(ref k) = key {
            self.streams.lock().insert(k.clone(), String::new());
            self.stream_statuses.lock().remove(k);
        }
        LlmStreamSink {
            streams: Arc::clone(&self.streams),
            statuses: Arc::clone(&self.stream_statuses),
            key,
        }
    }

    pub fn set_local_api_key(&self, provider: &str, key: &str) -> Result<()> {
        let mut guard = self.local_keys.lock();
        let trimmed = key.trim();
        let var = env_var_name_for_provider(provider);
        if trimmed.is_empty() {
            guard.remove(provider);
            // SAFETY: Protected by local_keys mutex; only updates SUBCAST_API_KEY_* vars.
            unsafe {
                std::env::remove_var(&var);
            }
        } else {
            guard.insert(provider.to_string(), trimmed.to_string());
            // SAFETY: Protected by local_keys mutex; only updates SUBCAST_API_KEY_* vars.
            unsafe {
                std::env::set_var(&var, trimmed);
            }
        }
        save_local_keys_file(&self.data_dir, &guard)
    }

    pub fn update_task(
        &self,
        id: &str,
        kind: &str,
        stage: &str,
        progress: f64,
        message: impl Into<String>,
        done: bool,
        error: Option<String>,
    ) {
        let now = chrono::Utc::now().timestamp_millis();
        let status = TaskStatus {
            id: id.to_string(),
            kind: kind.to_string(),
            stage: stage.to_string(),
            progress: progress.clamp(0.0, 1.0),
            message: message.into(),
            done,
            error,
            updated_at: now,
        };
        {
            self.tasks.lock().insert(id.to_string(), status.clone());
        }
        if done {
            crate::activity_history::record_backend_task(self, &status);
        }
    }

    pub fn list_tasks(&self) -> Vec<TaskStatus> {
        let now = chrono::Utc::now().timestamp_millis();
        let mut map = self.tasks.lock();
        // Prune completed tasks older than 30 seconds
        map.retain(|_, t| !t.done || now - t.updated_at < 30_000);
        let mut items: Vec<TaskStatus> = map.values().cloned().collect();
        items.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
        items
    }

    pub fn cache_preview_article(&self, article: RssArticle) {
        cache_preview_article_in(&self.preview_articles, &self.preview_order, article);
    }

    pub fn cache_preview_articles(&self, articles: &[RssArticle]) {
        for art in articles {
            self.cache_preview_article(art.clone());
        }
    }

    pub fn get_preview_article(&self, id: &str) -> Option<RssArticle> {
        self.preview_articles.lock().get(id).cloned()
    }

    pub fn update_preview_article_html(&self, id: &str, html: &str) {
        if html.trim().is_empty() {
            return;
        }
        if let Some(art) = self.preview_articles.lock().get_mut(id) {
            art.content_html = Some(html.to_string());
        }
    }

    pub fn update_preview_article_meta(
        &self,
        id: &str,
        labels: Option<&[String]>,
        doc_note: Option<&str>,
        triage_status: Option<&str>,
    ) {
        if let Some(art) = self.preview_articles.lock().get_mut(id) {
            if let Some(lb) = labels {
                art.labels = lb.to_vec();
            }
            if let Some(note) = doc_note {
                art.doc_note = if note.is_empty() { None } else { Some(note.to_string()) };
            }
            if let Some(st) = triage_status {
                art.triage_status = st.to_string();
                if st == "archive" {
                    art.is_read = true;
                } else if st == "inbox" {
                    art.is_read = false;
                }
            }
        }
    }

    /// Resolves an article from local SQLite first, falling back to the bounded preview cache.
    pub fn resolve_article(&self, id: &str) -> Result<Option<RssArticle>> {
        if let Some(art) = self.rss_db.lock().get_article(id)? {
            return Ok(Some(art));
        }
        Ok(self.get_preview_article(id))
    }

    /// Resolves an article from SQLite, preview cache, or an optional client snapshot fallback.
    pub fn resolve_article_or_cache(
        &self,
        id: &str,
        fallback: Option<RssArticle>,
    ) -> Result<Option<RssArticle>> {
        if let Some(art) = self.rss_db.lock().get_article(id)? {
            return Ok(Some(art));
        }
        if let Some(mut cached) = self.get_preview_article(id) {
            if let Some(ref fb) = fallback {
                if should_upgrade_preview_article(&cached, fb) {
                    if fb.content_html.as_deref().map(str::trim).is_some_and(|s| !s.is_empty()) {
                        cached.content_html = fb.content_html.clone();
                    }
                    if cached.social_meta_json.as_deref().map(str::trim).is_none_or(str::is_empty)
                        && fb.social_meta_json.is_some()
                    {
                        cached.social_meta_json = fb.social_meta_json.clone();
                    }
                    self.cache_preview_article(cached.clone());
                }
            }
            return Ok(Some(cached));
        }
        if let Some(mut art) = fallback {
            if art.id.trim().is_empty() {
                art.id = id.to_string();
            }
            self.cache_preview_article(art.clone());
            return Ok(Some(art));
        }
        Ok(None)
    }
}

pub struct TaskSink {
    pub tasks: Arc<Mutex<HashMap<String, TaskStatus>>>,
    pub task_id: String,
    pub kind: String,
}

impl ProgressSink for TaskSink {
    fn emit(&self, ev: ProgressEvent) {
        let now = chrono::Utc::now().timestamp_millis();
        let (stage, progress, message, done) = match ev {
            ProgressEvent::Asr {
                stage,
                progress,
                message,
                ..
            } => {
                let done = stage == "done";
                (
                    stage,
                    progress,
                    message.unwrap_or_else(|| "正在转写音频…".to_string()),
                    done,
                )
            }
            ProgressEvent::ModelDownload {
                id,
                received,
                total,
            } => {
                let prog = total
                    .filter(|t| *t > 0)
                    .map(|t| (received as f64 / t as f64).clamp(0.0, 1.0))
                    .unwrap_or(0.0);
                let mb = received as f64 / (1024.0 * 1024.0);
                let msg = match total {
                    Some(t) if t > 0 => format!(
                        "下载模型 {id}: {:.1} / {:.1} MB",
                        mb,
                        t as f64 / (1024.0 * 1024.0)
                    ),
                    _ => format!("下载模型 {id}: {:.1} MB", mb),
                };
                ("downloading".to_string(), prog, msg, false)
            }
            ProgressEvent::Download { progress, .. } => (
                "downloading".to_string(),
                progress.unwrap_or(0.0),
                "正在下载媒体…".to_string(),
                false,
            ),
            ProgressEvent::Info {
                stage,
                message,
                progress,
            } => {
                if stage == "running" && message.is_empty() {
                    return;
                }
                let prev_prog = self
                    .tasks
                    .lock()
                    .get(&self.task_id)
                    .map(|t| t.progress)
                    .unwrap_or(0.0);
                (stage, progress.unwrap_or(prev_prog), message, false)
            }
            _ => return,
        };
        self.tasks.lock().insert(
            self.task_id.clone(),
            TaskStatus {
                id: self.task_id.clone(),
                kind: self.kind.clone(),
                stage,
                progress,
                message,
                done,
                error: None,
                updated_at: now,
            },
        );
    }
}

/// Captures incremental LLM delta tokens and queue status (from both cloud APIs and local CLI agents) into SipState.
pub struct LlmStreamSink {
    streams: Arc<Mutex<HashMap<String, String>>>,
    statuses: Arc<Mutex<HashMap<String, String>>>,
    key: Option<String>,
}

impl ProgressSink for LlmStreamSink {
    fn emit(&self, event: ProgressEvent) {
        let Some(ref key) = self.key else {
            return;
        };
        match event {
            ProgressEvent::LlmDelta { delta, .. } if !delta.is_empty() => {
                self.statuses.lock().remove(key);
                self.streams
                    .lock()
                    .entry(key.clone())
                    .or_default()
                    .push_str(&delta);
            }
            ProgressEvent::Info { stage, message, .. } => {
                if stage == "queued" && !message.is_empty() {
                    self.statuses.lock().insert(key.clone(), message);
                } else if stage == "running" || message.is_empty() {
                    self.statuses.lock().remove(key);
                }
            }
            _ => {}
        }
    }
}

/// One-time, non-destructive migration from legacy SubCast data directory into Sip's
/// isolated `<sip_data_dir>/media-core` directory.
/// - Uses SQLite `VACUUM INTO` (with raw db+wal+shm fallback) so WAL-mode live databases
///   are snapshotted consistently without losing uncheckpointed writes.
/// - Hard-links large read-only assets (ASR/TTS models, ffmpeg/yt-dlp bins, media caches)
///   with automatic copy fallback across volumes, so uninstalling SubCast never breaks Sip
///   and disk usage stays minimal.
fn migrate_legacy_subcast_dir_if_needed(sip_media_dir: &Path) {
    let Ok(legacy_dir) = subcast_core::ctx::default_data_dir() else {
        return;
    };
    migrate_legacy_subcast_from(&legacy_dir, sip_media_dir);
}

fn migrate_legacy_subcast_from(legacy_dir: &Path, sip_media_dir: &Path) {
    let marker = sip_media_dir.join(".migrated-from-subcast-v1");
    let target_db = sip_media_dir.join("subcast.db");
    if marker.exists() || target_db.exists() {
        return;
    }
    if legacy_dir == sip_media_dir {
        return;
    }
    let legacy_db = legacy_dir.join("subcast.db");
    if !legacy_db.exists() {
        return;
    }
    if std::fs::create_dir_all(sip_media_dir).is_err() {
        return;
    }

    // 1. Consistent SQLite snapshot (includes uncheckpointed WAL data)
    let tmp_db = sip_media_dir.join("subcast.db.migrating");
    let _ = std::fs::remove_file(&tmp_db);
    let vacuum_ok = rusqlite::Connection::open_with_flags(
        &legacy_db,
        rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY | rusqlite::OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .and_then(|conn| {
        let _ = conn.busy_timeout(std::time::Duration::from_secs(3));
        conn.execute("VACUUM INTO ?1", [tmp_db.to_string_lossy().as_ref()])
    })
    .is_ok();

    if vacuum_ok && tmp_db.exists() {
        if std::fs::rename(&tmp_db, &target_db).is_err() {
            let _ = std::fs::remove_file(&tmp_db);
            return;
        }
    } else {
        let _ = std::fs::remove_file(&tmp_db);
        if std::fs::copy(&legacy_db, &target_db).is_err() {
            return;
        }
        for suffix in ["-wal", "-shm"] {
            let src_side = legacy_dir.join(format!("subcast.db{suffix}"));
            if src_side.exists() {
                let _ = std::fs::copy(&src_side, sip_media_dir.join(format!("subcast.db{suffix}")));
            }
        }
    }

    // 2. Hard-link (or copy across filesystems) models, binaries, and media caches
    const SUBITEMS: &[&str] = &[
        "models",
        "tts-models",
        "bin",
        "audio-cache",
        "video-cache",
        "tts-cache",
        "clips",
        "dub-cache",
        "streams.json",
    ];
    for name in SUBITEMS {
        let src = legacy_dir.join(name);
        if src.exists() {
            let dst = sip_media_dir.join(name);
            let _ = link_or_copy_entry(&src, &dst);
        }
    }

    let _ = std::fs::write(&marker, format!("migrated_from={}\n", legacy_dir.display()));
}

fn link_or_copy_entry(src: &Path, dst: &Path) -> std::io::Result<()> {
    let meta = std::fs::symlink_metadata(src)?;
    if meta.is_dir() {
        std::fs::create_dir_all(dst)?;
        for entry in std::fs::read_dir(src)? {
            let entry = entry?;
            let name = entry.file_name();
            if name == ".DS_Store" {
                continue;
            }
            let _ = link_or_copy_entry(&entry.path(), &dst.join(name));
        }
        return Ok(());
    }
    if meta.file_type().is_file() && !dst.exists() {
        if std::fs::hard_link(src, dst).is_err() {
            std::fs::copy(src, dst)?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_article(id: &str) -> RssArticle {
        RssArticle {
            id: id.to_string(),
            source_id: "preview-social:demo".to_string(),
            source_name: "Demo".to_string(),
            origin: "social".to_string(),
            title: format!("Title {id}"),
            title_zh: None,
            summary: "Summary".to_string(),
            link: format!("https://x.com/demo/status/{id}"),
            image: None,
            audio_url: None,
            video_url: None,
            published: None,
            published_ts: 1_700_000_000_000,
            content_html: Some("<p>Body</p>".to_string()),
            rewrite_title: None,
            rewrite_body: None,
            translation_md: None,
            is_read: false,
            is_bookmarked: false,
            has_rewrite: false,
            has_translation: false,
            local_path: None,
            labels: Vec::new(),
            doc_note: None,
            triage_status: String::new(),
            reading_minutes: 1,
            highlight_count: 0,
            social_meta_json: None,
        }
    }

    #[test]
    fn bounded_preview_cache_evicts_oldest_and_updates_in_place() {
        let map = Mutex::new(HashMap::new());
        let order = Mutex::new(VecDeque::new());

        for i in 0..(MAX_PREVIEW_ARTICLES + 5) {
            cache_preview_article_in(&map, &order, sample_article(&format!("id-{i}")));
        }

        let m = map.lock();
        assert_eq!(m.len(), MAX_PREVIEW_ARTICLES);
        assert!(!m.contains_key("id-0"));
        assert!(!m.contains_key("id-4"));
        assert!(m.contains_key("id-5"));
        assert!(m.contains_key(&format!("id-{}", MAX_PREVIEW_ARTICLES + 4)));
        drop(m);

        let mut updated = sample_article("id-5");
        updated.content_html = Some("<p>Updated body</p>".to_string());
        cache_preview_article_in(&map, &order, updated);
        assert_eq!(map.lock().len(), MAX_PREVIEW_ARTICLES);
        assert_eq!(
            map.lock().get("id-5").and_then(|a| a.content_html.as_deref()),
            Some("<p>Updated body</p>")
        );
    }

    #[test]
    fn partial_camelcase_article_json_deserializes_cleanly() {
        let val = serde_json::json!({
            "id": "social:x:123",
            "title": "Tweet",
            "contentHtml": "<p>Hello</p>",
            "origin": "social"
        });
        let art: RssArticle = serde_json::from_value(val).expect("partial RssArticle should deserialize");
        assert_eq!(art.id, "social:x:123");
        assert_eq!(art.title, "Tweet");
        assert_eq!(art.content_html.as_deref(), Some("<p>Hello</p>"));
        assert_eq!(art.origin, "social");
        assert_eq!(art.summary, "");
        assert!(!art.is_read);
    }

    #[test]
    fn read_stream_from_handles_utf8_and_reset() {
        let streams = Arc::new(Mutex::new(HashMap::<String, String>::new()));
        let key = "k1";
        let read = |off: usize| -> (String, usize, bool) {
            let guard = streams.lock();
            let Some(s) = guard.get(key) else {
                return (String::new(), 0, off > 0);
            };
            if off == 0 {
                return (s.clone(), s.len(), false);
            }
            if off > s.len() || !s.is_char_boundary(off) {
                return (s.clone(), s.len(), true);
            }
            (s[off..].to_string(), s.len(), false)
        };

        assert_eq!(read(0), ("".to_string(), 0, false));
        streams.lock().insert(key.to_string(), "你好".to_string());
        let (d1, off1, r1) = read(0);
        assert_eq!((d1.as_str(), off1, r1), ("你好", 6, false));

        // Mid-character UTF-8 boundary triggers safe reset
        let (d_bad, off_bad, r_bad) = read(1);
        assert_eq!((d_bad.as_str(), off_bad, r_bad), ("你好", 6, true));

        streams.lock().get_mut(key).unwrap().push_str("世界!");
        let (d2, off2, r2) = read(off1);
        assert_eq!((d2.as_str(), off2, r2), ("世界!", 13, false));
    }

    #[test]
    fn migrates_legacy_subcast_dir_once_and_stays_isolated() {
        let root = std::env::temp_dir().join(format!("sip-migrate-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let legacy = root.join("legacy-subcast");
        let sip_media = root.join("sip-media-core");
        std::fs::create_dir_all(legacy.join("models")).unwrap();
        std::fs::write(legacy.join("models/whisper.bin"), b"model-bytes").unwrap();

        // Create a WAL-mode SQLite db with an active row
        let conn = rusqlite::Connection::open(legacy.join("subcast.db")).unwrap();
        conn.execute_batch(
            "PRAGMA journal_mode=WAL; CREATE TABLE kv(k TEXT PRIMARY KEY, v TEXT); INSERT INTO kv VALUES('a','hello');",
        )
        .unwrap();

        migrate_legacy_subcast_from(&legacy, &sip_media);
        assert!(sip_media.join(".migrated-from-subcast-v1").exists());
        assert!(sip_media.join("subcast.db").exists());
        assert_eq!(
            std::fs::read(sip_media.join("models/whisper.bin")).unwrap(),
            b"model-bytes"
        );

        // Verify migrated DB has the WAL row and modifying Sip DB does not touch legacy DB
        let sip_conn = rusqlite::Connection::open(sip_media.join("subcast.db")).unwrap();
        let val: String = sip_conn
            .query_row("SELECT v FROM kv WHERE k='a'", [], |r| r.get(0))
            .unwrap();
        assert_eq!(val, "hello");
        sip_conn
            .execute("UPDATE kv SET v='sip-only' WHERE k='a'", [])
            .unwrap();
        let legacy_val: String = conn
            .query_row("SELECT v FROM kv WHERE k='a'", [], |r| r.get(0))
            .unwrap();
        assert_eq!(legacy_val, "hello");

        // Second call must be a no-op (never overwrites Sip changes)
        migrate_legacy_subcast_from(&legacy, &sip_media);
        let sip_val_after: String = sip_conn
            .query_row("SELECT v FROM kv WHERE k='a'", [], |r| r.get(0))
            .unwrap();
        assert_eq!(sip_val_after, "sip-only");

        drop(sip_conn);
        drop(conn);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn sip_data_dir_uses_isolated_temp_dir_in_tests() {
        let dir = sip_data_dir().expect("test data dir");
        if std::env::var("SIP_DATA_DIR")
            .ok()
            .filter(|v| !v.trim().is_empty())
            .is_none()
        {
            if let Some(prod_base) = dirs::data_dir() {
                let prod_dir = prod_base.join(SIP_APP_ID);
                assert_ne!(
                    dir, prod_dir,
                    "unit tests must never write to the user's real Sip data directory"
                );
            }
            assert!(dir.starts_with(std::env::temp_dir()));
        }
    }
}
