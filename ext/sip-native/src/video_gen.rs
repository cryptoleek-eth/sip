/**
 * [INPUT]: SipState 提供任务环境。StageBrief 约定画面。video_pipeline 调用配音对齐、舞台预检与渲染。
 * [OUTPUT]: 向 router 提供启动、查询、取消、导出和定位接口。
 * [POS]: 按任务编号记录进度、预览路径、成片和阶段耗时。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
#[path = "video_review.rs"]
mod review;
#[path = "video_stage_audit.rs"]
mod stage_audit;
use stage_audit::StageAudit;
#[path = "video_webkit.rs"]
mod webkit;
use webkit::*;
#[path = "video_inference.rs"]
mod inference;
use inference::*;
#[path = "video_assets.rs"]
pub(crate) mod assets;
use assets::*;
#[path = "video_speech_track.rs"]
mod speech_track;
use speech_track::*;
#[path = "video_alignment.rs"]
mod alignment;
#[path = "video_custom.rs"]
mod custom;
use custom::*;
#[path = "video_reuse.rs"]
mod reuse;
use reuse::*;
#[path = "video_output.rs"]
mod output;
#[path = "video_pipeline.rs"]
mod pipeline;
use crate::font_assets;
use crate::state::SipState;
use crate::video_prompt::{
    ReviewFrames, StageBrief, VideoAssetMeta, VideoDirectorPlan, VideoScene, VideoStyleRecord,
    build_director_guidance, build_fallback_stage_html, build_stage_refine_prompts,
    build_stage_repair_prompts, build_vlm_critique_prompt, compute_hero_poster_time_sec,
    compute_scene_sub_beats, extract_html_document, extract_json_object, resolve_scene_pause_sec,
    wrap_stage_html_with_runtime,
};
use anyhow::{Context, Result, anyhow};
use base64::Engine;
use once_cell::sync::Lazy;
use pipeline::*;
use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex as StdMutex};
use std::time::{Duration, Instant};
use subcast_core::{llm, ops, settings, speech, videoclip};
use tokio::sync::Mutex as AsyncMutex;

static RENDER_LOCK: Lazy<AsyncMutex<()>> = Lazy::new(|| AsyncMutex::new(()));
static VIDEO_JOBS: Lazy<StdMutex<HashMap<String, VideoJobState>>> =
    Lazy::new(|| StdMutex::new(HashMap::new()));

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VideoJobResult {
    pub id: String,
    pub title: String,
    pub archetype: String,
    pub color_mood: String,
    pub layout_metaphor: String,
    pub mp4_path: String,
    pub mp4_url: String,
    pub poster_path: String,
    pub poster_url: String,
    pub stage_html_path: String,
    pub aspect_ratio: String,
    pub width: u32,
    pub height: u32,
    pub fps: u32,
    pub duration_sec: f64,
    pub has_audio: bool,
    pub bilingual: bool,
    pub provider: String,
    pub model: String,
    pub elapsed_ms: u64,
    pub timings_ms: std::collections::BTreeMap<String, u64>,
    pub kit_path: String,
    pub scenes: Vec<String>,
    pub production_mode: String,
    pub primary_lang: String,
    pub secondary_lang: String,
    pub warning: Option<String>,
}

#[derive(Clone, Debug)]
struct VideoJobState {
    pub job_id: String,
    pub status: String, // "running" | "done" | "error" | "cancelled"
    pub stage: String,
    pub message: String,
    pub progress: f64, // 0.0 .. 1.0
    pub cancel: Arc<AtomicBool>,
    pub result: Option<VideoJobResult>,
    pub error: Option<String>,
    pub updated_at: i64,
    pub preview: PathBuf,
}

impl VideoJobState {
    fn to_json(&self) -> Value {
        json!({
            "jobId": self.job_id,
            "previewPath": self.preview.is_file().then_some(&self.preview),
            "status": self.status,
            "stage": self.stage,
            "message": self.message,
            "progress": self.progress,
            "result": self.result,
            "error": self.error,
        })
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PersistedVideoSpec {
    aspect_ratio: String,
    width: u32,
    height: u32,
    fps: u32,
    total_duration: f64,
    has_audio: bool,
    audio_file_name: Option<String>,
    show_subtitles: bool,
    bilingual: bool,
    has_wenkai: bool,
}

fn copy_dir_files(src: &Path, dst: &Path) -> Result<()> {
    if !src.try_exists()? {
        return Ok(());
    }
    std::fs::create_dir_all(dst).context("无法创建素材目录，请检查磁盘空间")?;
    for entry in std::fs::read_dir(src).context("无法读取原视频素材目录")? {
        let entry = entry.context("无法读取原视频素材")?;
        if entry.file_type()?.is_file() {
            std::fs::copy(entry.path(), dst.join(entry.file_name())).with_context(|| {
                format!(
                    "无法复制素材 {}，请检查磁盘空间和文件权限",
                    entry.file_name().to_string_lossy()
                )
            })?;
        }
    }
    Ok(())
}

pub fn map_video_dimensions(ratio: &str, quality: &str) -> (u32, u32, &'static str) {
    let high =
        quality.trim().eq_ignore_ascii_case("1080p") || quality.trim().eq_ignore_ascii_case("high");
    match ratio.trim() {
        "3:4" => {
            if high {
                (1080, 1440, "3:4")
            } else {
                (720, 960, "3:4")
            }
        }
        "16:9" => {
            if high {
                (1920, 1080, "16:9")
            } else {
                (1280, 720, "16:9")
            }
        }
        "1:1" => {
            if high {
                (1080, 1080, "1:1")
            } else {
                (960, 960, "1:1")
            }
        }
        _ => {
            if high {
                (1080, 1920, "9:16")
            } else {
                (720, 1280, "9:16")
            }
        }
    }
}

fn update_job(job_id: &str, stage: &str, message: &str, progress: f64) {
    if let Ok(mut map) = VIDEO_JOBS.lock() {
        if let Some(j) = map.get_mut(job_id) {
            if j.status == "running" {
                j.stage = stage.to_string();
                j.message = message.to_string();
                j.progress = progress.clamp(j.progress, 1.0);
                j.updated_at = chrono::Utc::now().timestamp();
            }
        }
    }
}

fn finish_job_ok(job_id: &str, result: VideoJobResult) {
    if let Ok(mut map) = VIDEO_JOBS.lock() {
        if let Some(j) = map.get_mut(job_id) {
            j.status = "done".to_string();
            j.stage = "done".to_string();
            j.message = "视频已生成".to_string();
            j.progress = 1.0;
            j.result = Some(result);
            j.updated_at = chrono::Utc::now().timestamp();
        }
    }
}

fn finish_job_err(job_id: &str, err: String, cancelled: bool) {
    if let Ok(mut map) = VIDEO_JOBS.lock() {
        if let Some(j) = map.get_mut(job_id) {
            j.status = if cancelled { "cancelled" } else { "error" }.to_string();
            j.stage = j.status.clone();
            j.message = err.clone();
            j.error = Some(err);
            j.updated_at = chrono::Utc::now().timestamp();
        }
    }
}

fn generated_videos_root(state: &SipState) -> Result<PathBuf> {
    let dir = state.data_dir.join("generated-videos");
    std::fs::create_dir_all(&dir).context("无法创建视频缓存目录")?;
    Ok(dir)
}

fn load_style_history(root: &Path) -> Vec<VideoStyleRecord> {
    let path = root.join("style-history.json");
    let Ok(raw) = std::fs::read_to_string(&path) else {
        return Vec::new();
    };
    serde_json::from_str::<Vec<VideoStyleRecord>>(&raw).unwrap_or_default()
}

fn append_style_history(root: &Path, rec: VideoStyleRecord) {
    let mut list = load_style_history(root);
    list.insert(0, rec);
    list.truncate(8);
    if let Ok(bytes) = serde_json::to_vec_pretty(&list) {
        let _ = std::fs::write(root.join("style-history.json"), bytes);
    }
}

pub fn start_video_job(state: &Arc<SipState>, payload: Value) -> Result<Value> {
    anyhow::ensure!(cfg!(target_os = "macos"), "当前平台暂不支持生成视频");
    let ts = chrono::Utc::now().format("%Y%m%d-%H%M%S");
    static SERIAL: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    let suffix = format!(
        "{:x}-{:x}-{:x}",
        chrono::Utc::now().timestamp_micros(),
        std::process::id(),
        SERIAL.fetch_add(1, Ordering::Relaxed)
    );
    let job_id = format!("vid-{ts}-{suffix}");
    let cancel = Arc::new(AtomicBool::new(false));

    {
        let mut map = VIDEO_JOBS.lock().map_err(|_| anyhow!("任务状态锁异常"))?;
        // Prune old finished jobs (> 20)
        if map.len() > 24 {
            let mut old_keys: Vec<(String, i64)> = map
                .iter()
                .filter(|(_, v)| v.status != "running")
                .map(|(k, v)| (k.clone(), v.updated_at))
                .collect();
            old_keys.sort_by_key(|x| x.1);
            for (k, _) in old_keys.into_iter().take(12) {
                map.remove(&k);
            }
        }
        map.insert(
            job_id.clone(),
            VideoJobState {
                preview: state
                    .data_dir
                    .join("generated-videos")
                    .join(&job_id)
                    .join("preview.mp4"),
                job_id: job_id.clone(),
                status: "running".to_string(),
                stage: "prepare".to_string(),
                message: "正在准备原文素材与原图…".to_string(),
                progress: 0.04,
                cancel: Arc::clone(&cancel),
                result: None,
                error: None,
                updated_at: chrono::Utc::now().timestamp(),
            },
        );
    }

    let state_bg = Arc::clone(state);
    let job_id_bg = job_id.clone();
    let cancel_bg = Arc::clone(&cancel);
    let payload_for_record = payload.clone();

    state.rt.spawn(async move {
        match run_video_pipeline(&state_bg, &job_id_bg, payload, Arc::clone(&cancel_bg)).await {
            Ok(res) => {
                if payload_for_record["contentKind"] == "daily_briefing" {
                    let _ = crate::briefing_video::record_completed_variant(
                        &state_bg,
                        &payload_for_record,
                        &res,
                    );
                }
                finish_job_ok(&job_id_bg, res);
            }
            Err(e) => {
                let cancelled = cancel_bg.load(Ordering::Relaxed) || e.to_string().contains("取消");
                if payload_for_record["contentKind"] == "daily_briefing" {
                    let _ = crate::briefing_video::record_job_stopped(
                        &state_bg,
                        &payload_for_record,
                        &job_id_bg,
                    );
                }
                finish_job_err(&job_id_bg, format!("{e:#}"), cancelled);
            }
        }
    });

    Ok(json!({ "jobId": job_id }))
}

pub fn get_video_job_status(job_id: &str) -> Result<Value> {
    let map = VIDEO_JOBS.lock().map_err(|_| anyhow!("任务状态锁异常"))?;
    let job = map
        .get(job_id)
        .ok_or_else(|| anyhow!("未找到视频任务：{job_id}"))?;
    Ok(job.to_json())
}

pub fn cancel_video_job(state: &SipState, job_id: &str) -> Result<Value> {
    if let Ok(map) = VIDEO_JOBS.lock() {
        if let Some(j) = map.get(job_id) {
            j.cancel.store(true, Ordering::Relaxed);
        }
    }
    state.subcast.cancel(&format!("video-director:{job_id}"));
    state.subcast.cancel(&format!("video-stage:{job_id}"));
    Ok(json!({ "ok": true, "jobId": job_id }))
}

pub fn export_video_to_downloads(payload: &Value) -> Result<Value> {
    let raw_path = payload["path"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| anyhow!("缺少视频文件路径"))?;
    let clean_src = raw_path.strip_prefix("file://").unwrap_or(raw_path);
    let src = Path::new(clean_src);
    if !src.is_file() {
        return Err(anyhow!("视频文件不存在：{clean_src}"));
    }
    let title = payload["title"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("Sip-AI-Video");
    let safe_base: String = title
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
        "Sip-AI-Video".to_string()
    } else {
        safe_base
    };
    let downloads = dirs::download_dir()
        .or_else(|| dirs::home_dir().map(|h| h.join("Downloads")))
        .ok_or_else(|| anyhow!("找不到下载文件夹"))?;
    let mut dest = downloads.join(format!("{base}.mp4"));
    if dest.exists() {
        for n in 2..1000 {
            let cand = downloads.join(format!("{base} ({n}).mp4"));
            if !cand.exists() {
                dest = cand;
                break;
            }
        }
    }
    std::fs::copy(src, &dest).context("导出 MP4 到下载文件夹失败")?;
    Ok(json!({ "path": dest.to_string_lossy() }))
}

pub fn reveal_video_in_finder(payload: &Value) -> Result<Value> {
    let raw_path = payload["path"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| anyhow!("缺少视频文件路径"))?;
    let clean_src = raw_path.strip_prefix("file://").unwrap_or(raw_path);
    let kit = Path::new(clean_src)
        .parent()
        .unwrap_or(Path::new(""))
        .join("kit");
    let clean_src = if payload["showKit"] == true {
        kit.to_str().context("配套资料路径无效")?
    } else {
        clean_src
    };
    if !Path::new(clean_src).exists() {
        return Err(anyhow!("文件不存在：{clean_src}"));
    }
    #[cfg(target_os = "macos")]
    {
        let mut cmd = Command::new("open");
        if payload["showKit"] != true {
            cmd.arg("-R");
        }
        cmd.arg(clean_src)
            .spawn()
            .context("无法在 Finder 中打开文件")?;
    }
    Ok(json!({ "ok": true, "path": clean_src }))
}

#[cfg(test)]
pub(crate) fn apply_test_briefing_rules(
    plan: &mut VideoDirectorPlan,
    assets: &[VideoAssetMeta],
    briefing_meta: Option<&Value>,
) {
    crate::video_editor::apply_briefing_post_rules(plan, assets, briefing_meta);
}

#[cfg(test)]
mod tests {
    #[test]
    #[ignore = "需明确设置隔离目录、真实文章和模型"]
    fn real_article() -> anyhow::Result<()> {
        let path = std::env::var("SIP_BENCH_INPUT")?;
        let state = crate::state::SipState::global()?;
        let job = super::start_video_job(&state, serde_json::from_slice(&std::fs::read(path)?)?)?;
        let mut previous = String::new();
        let started = std::time::Instant::now();
        loop {
            let value = super::get_video_job_status(job["jobId"].as_str().unwrap())?;
            let stage = format!("{} {}", value["stage"], !value["previewPath"].is_null());
            if previous != stage {
                eprintln!(
                    "{} {:.2} {stage}",
                    job["jobId"],
                    started.elapsed().as_secs_f64()
                );
                previous = stage;
            }
            if value["status"] == "done" {
                println!("{}", value["result"]);
                return Ok(());
            }
            anyhow::ensure!(value["status"] == "running", "{}", value["error"]);
            anyhow::ensure!(started.elapsed().as_secs() < 900, "超时");
            std::thread::sleep(std::time::Duration::from_millis(150));
        }
    }

    use super::*;

    #[test]
    fn maps_video_dimensions_for_all_ratios() {
        assert_eq!(map_video_dimensions("9:16", "720p"), (720, 1280, "9:16"));
        assert_eq!(map_video_dimensions("9:16", "1080p"), (1080, 1920, "9:16"));
        assert_eq!(map_video_dimensions("3:4", "720p"), (720, 960, "3:4"));
        assert_eq!(map_video_dimensions("16:9", "720p"), (1280, 720, "16:9"));
        assert_eq!(map_video_dimensions("1:1", "720p"), (960, 960, "1:1"));
    }

    #[test]
    fn extracts_images_and_filters_trackers() {
        let html = r#"<p><img src="https://example.com/a.jpg" alt="chart"><img src="https://example.com/favicon.svg"><img data-src="https://example.com/b.png" alt="diagram"></p>"#;
        let imgs = extract_img_urls_from_html(html);
        assert_eq!(imgs.len(), 2);
        assert_eq!(imgs[0].0, "https://example.com/a.jpg");
        assert_eq!(imgs[0].1, "chart");
        assert_eq!(imgs[1].0, "https://example.com/b.png");
    }
}
