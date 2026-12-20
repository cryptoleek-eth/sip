/**
 * [INPUT]: video_captions 的双语时间窗、video_prompt 的定时分镜和本地素材、video_stage_runtime 的色板、macos_video_studio.m 与 FFmpeg。
 * [OUTPUT]: render 导出 preview.mp4、poster.jpg、video.mp4 和分镜耗时。
 * [POS]: 原生分镜按完整取景意图、图层源码、字幕和帧数复用镜头。整片只混合一次音轨。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use crate::video_captions::cue;
use crate::video_prompt::{VideoAssetMeta, VideoDirectorPlan};
use anyhow::{Context, Result, anyhow, ensure};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    ffi::{CString, c_char, c_void},
    fs, io,
    path::{Path, PathBuf},
    process::Command,
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, AtomicUsize, Ordering::Relaxed},
    },
    time::Instant,
};

unsafe extern "C" {
    fn sip_studio_register_font(path_utf8: *const c_char) -> bool;
    fn sip_studio_clip(
        json: *const c_char,
        tick: extern "C" fn(*const c_void, usize) -> bool,
        ctx: *const c_void,
        error: *mut c_char,
        capacity: usize,
    ) -> bool;
}

fn ensure_studio_fonts(cache: &Path, work: &Path) {
    static REGISTERED: Mutex<bool> = Mutex::new(false);
    let mut done = match REGISTERED.lock() {
        Ok(g) => g,
        Err(_) => return,
    };
    if *done {
        return;
    }
    let wenkai_path = cache.join("wenkai.ttf");
    let raw = crate::font_assets::wenkai_ttf_bytes();
    if !raw.is_empty() {
        let need_write = wenkai_path
            .metadata()
            .map(|m| m.len() as usize != raw.len())
            .unwrap_or(true);
        if need_write {
            let _ = fs::write(&wenkai_path, raw);
        }
        if let Ok(c) = CString::new(wenkai_path.to_string_lossy().as_ref()) {
            unsafe {
                let _ = sip_studio_register_font(c.as_ptr());
            }
        }
    }
    if let Some(data_dir) = work.parent().and_then(Path::parent) {
        for sfnt in crate::font_assets::cached_sfnt_paths(data_dir) {
            if let Ok(c) = CString::new(sfnt.to_string_lossy().as_ref()) {
                unsafe {
                    let _ = sip_studio_register_font(c.as_ptr());
                }
            }
        }
    }
    *done = true;
}

struct Progress<'a> {
    cancel: &'a AtomicBool,
    completed: AtomicUsize,
    total: usize,
    callback: Mutex<&'a (dyn Fn(f64) + Send + Sync)>,
}

extern "C" fn tick(ctx: *const c_void, count: usize) -> bool {
    // 原生端只在 sip_studio_clip 调用期间同步使用该指针。
    let progress = unsafe { &*(ctx as *const Progress) };
    if progress.cancel.load(Relaxed) {
        return false;
    }
    let done = progress.completed.fetch_add(count, Relaxed) + count;
    if count > 0 && (count > 1 || done % 8 == 0 || done == progress.total) {
        if let Ok(notify) = progress.callback.lock() {
            let value = progress.completed.load(Relaxed) as f64 / progress.total as f64;
            if std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| notify(value))).is_err() {
                return false;
            }
        }
    }
    true
}

fn media_digest(path: &Path) -> Result<String> {
    let mut file = fs::File::open(path)?;
    let mut hash = Sha256::new();
    io::copy(&mut file, &mut hash)?;
    Ok(hex::encode(hash.finalize()))
}

fn prune(cache: &Path) {
    let Ok(dir) = fs::read_dir(cache) else { return };
    let mut files: Vec<_> = dir
        .flatten()
        .filter_map(|file| {
            let meta = file.metadata().ok()?;
            if !meta.is_file() || !matches!(file.path().extension()?.to_str()?, "mp4" | "jpg") {
                return None;
            }
            Some((meta.modified().ok()?, meta.len(), file.path()))
        })
        .collect();
    files.sort_unstable_by(|a, b| b.0.cmp(&a.0));
    let mut bytes = 0;
    for (time, size, path) in files {
        bytes += size;
        if bytes > 1_024 * 1_024 * 1_024 || time.elapsed().is_ok_and(|age| age.as_secs() > 604800) {
            let _ = fs::remove_file(path);
        }
    }
}

struct Clip {
    spec: Value,
    frames: usize,
    cache: PathBuf,
    path: PathBuf,
    media: Option<PathBuf>,
    poster: Option<PathBuf>,
}

impl Clip {
    fn encode(&self, progress: &Progress) -> Result<Value> {
        ensure!(!progress.cancel.load(Relaxed), "已取消视频生成");
        let started = Instant::now();
        let cached = self.cache.metadata().is_ok_and(|m| m.len() > 512)
            && fs::hard_link(&self.cache, &self.path).is_ok();
        if cached {
            tick((progress as *const Progress).cast(), self.frames);
            if let Some(poster) = &self.poster {
                if fs::copy(self.cache.with_extension("jpg"), poster).is_err() {
                    self.paint(progress, true)?;
                }
            }
        } else {
            self.paint(progress, false)?;
            ensure!(self.path.metadata()?.len() > 512, "原生镜头未生成视频帧");
            let _ = fs::hard_link(&self.path, &self.cache);
            if let Some(poster) = &self.poster {
                // 海报与镜头并发完成，缓存永远只暴露完整 JPEG。
                if let Some(dir) = self.cache.parent() {
                    if let Ok(temp) = tempfile::NamedTempFile::new_in(dir) {
                        if fs::copy(poster, temp.path()).is_ok() {
                            let _ = temp.persist_noclobber(self.cache.with_extension("jpg"));
                        }
                    }
                }
            }
        }
        Ok(json!({"cached":cached,"frames":self.frames,"ms":started.elapsed().as_millis()}))
    }

    fn paint(&self, progress: &Progress, poster_only: bool) -> Result<()> {
        let mut spec = self.spec.clone();
        spec["path"] = json!(self.path);
        spec["media"] = json!(self.media.as_deref().unwrap_or(Path::new("")));
        spec["poster"] = json!(self.poster.as_deref().unwrap_or(Path::new("")));
        spec["posterOnly"] = json!(poster_only);
        let input = CString::new(serde_json::to_string(&spec)?)?;
        let mut error = [0i8; 1024];
        let ok = unsafe {
            sip_studio_clip(
                input.as_ptr(),
                tick,
                (progress as *const Progress).cast(),
                error.as_mut_ptr(),
                error.len(),
            )
        };
        if !ok {
            let err = unsafe { std::ffi::CStr::from_ptr(error.as_ptr()) }.to_string_lossy();
            return Err(anyhow!("原生分镜合成失败 {err}"));
        }
        Ok(())
    }
}

fn mux(
    ffmpeg: &Path,
    input: &Path,
    output: &Path,
    audio: Option<&Path>,
    preview: bool,
    frames: usize,
    fps: u32,
) -> Result<()> {
    let mut cmd = Command::new(ffmpeg);
    cmd.args(["-nostdin", "-hide_banner", "-loglevel", "error", "-y"]);
    if !preview {
        cmd.args(["-f", "concat", "-safe", "1"]);
    }
    cmd.arg("-i").arg(input);
    if let Some(file) = audio {
        cmd.arg("-i")
            .arg(file)
            .args([
                "-map", "0:v:0", "-map", "1:a:0", "-c:a", "aac", "-b:a", "192k", "-af",
            ])
            .arg(crate::video_audio::fit_audio(frames, fps));
    }
    let result = cmd
        .args(["-c:v", "copy", "-movflags", "+faststart"])
        .arg(output)
        .output()?;
    ensure!(
        result.status.success(),
        "封装视频失败 {}",
        String::from_utf8_lossy(&result.stderr)
    );
    Ok(())
}

#[allow(clippy::too_many_arguments)]
pub async fn render(
    work: &Path,
    ffmpeg: &Path,
    plan: &VideoDirectorPlan,
    assets: &[VideoAssetMeta],
    audio: Option<&Path>,
    width: u32,
    height: u32,
    fps: u32,
    subtitles: bool,
    bilingual: bool,
    cancel: Arc<AtomicBool>,
    progress: impl Fn(f64) + Send + Sync + 'static,
) -> Result<()> {
    ensure!(
        !plan.scenes.is_empty()
            && (15..=60).contains(&fps)
            && (240..=4096).contains(&width)
            && (240..=4096).contains(&height),
        "分镜、帧率或尺寸无效"
    );
    let work = work.canonicalize()?;
    let ffmpeg = ffmpeg.to_owned();
    let audio = audio.map(Path::to_owned);
    let plan = plan.clone();
    let assets = assets.to_vec();
    tokio::task::spawn_blocking(move || {
        render_sync(
            work, ffmpeg, plan, assets, audio, width, height, fps, subtitles, bilingual, cancel,
            progress,
        )
    })
    .await?
}

#[allow(clippy::too_many_arguments)]
fn render_sync(
    work: PathBuf,
    ffmpeg: PathBuf,
    plan: VideoDirectorPlan,
    assets: Vec<VideoAssetMeta>,
    audio: Option<PathBuf>,
    width: u32,
    height: u32,
    fps: u32,
    subtitles: bool,
    bilingual: bool,
    cancel: Arc<AtomicBool>,
    progress: impl Fn(f64) + Send + Sync,
) -> Result<()> {
    let scratch = tempfile::Builder::new()
        .prefix(".frames")
        .tempdir_in(&work)?;
    let cache = work.parent().unwrap_or(&work).join(".studio-cache");
    let _ = fs::create_dir_all(&cache);
    ensure_studio_fonts(&cache, &work);
    let palette = crate::video_stage_runtime::resolve_palette_tokens(&plan);
    let hero = plan
        .scenes
        .iter()
        .position(|s| s.id == plan.hero_scene_id)
        .unwrap_or(0);
    let mut clips = vec![];
    let mut media_frames = std::collections::HashMap::<PathBuf, usize>::new();
    let mut cursor = 0;
    let mut list = String::new();
    let renderer = hex::encode(
        Sha256::new()
            .chain_update(include_bytes!("macos_video_studio.m"))
            .chain_update(include_bytes!("macos_video_canvas.h"))
            .chain_update(include_bytes!("macos_video_layers.h"))
            .chain_update(include_bytes!("macos_video_figure.h"))
            .finalize(),
    );
    for (idx, scene) in plan.scenes.iter().enumerate() {
        let selected = scene
            .image_refs
            .iter()
            .filter_map(|id| assets.iter().find(|a| &a.id == id))
            .filter_map(|asset| Some((work.join(&asset.rel_path).canonicalize().ok()?, asset)))
            .find(|(p, _)| p.is_file() && p.starts_with(work.join("assets")));
        ensure!(
            selected.is_some() || scene.image_refs.is_empty(),
            "第 {} 镜的图片或视频已丢失，请恢复素材或重新生成",
            idx + 1
        );
        let caption = selected.as_ref().map_or("", |(_, a)| a.caption.as_str());
        let media = selected.map(|(p, _)| p);
        let fingerprint = media.as_deref().map(media_digest).transpose()?;
        let end = (scene.end_sec * fps as f64).round() as usize;
        ensure!(
            end > cursor && end - cursor <= 300 * fps as usize,
            "第 {} 镜时间异常",
            idx + 1
        );
        let frames = end - cursor;
        cursor = end;
        // 同一视频在后续分镜继续播放，镜头时长不变时可直接复用缓存。
        let mut media_start = 0.;
        if let Some(file) = media
            .as_ref()
            .filter(|p| p.extension().is_some_and(|e| e.eq_ignore_ascii_case("mp4")))
        {
            let used = media_frames.entry(file.clone()).or_default();
            media_start = scene.design["mediaStart"]
                .as_f64()
                .filter(|v| v.is_finite() && *v >= 0.)
                .unwrap_or(*used as f64 / fps as f64);
            *used = ((media_start * fps as f64).round() as usize).saturating_add(frames);
        }
        let mut directed = scene.clone();
        directed.resolve_design(&plan.color_script);
        let keep_whole = directed.keep_whole();
        let mut s = serde_json::to_value(directed)?;
        for key in ["startSec", "endSec", "beats"] {
            s.as_object_mut().unwrap().remove(key);
        }
        let captions = cue(
            scene,
            audio.is_some(),
            idx + 1 == plan.scenes.len(),
            subtitles && bilingual,
        );
        let pause = (scene.end_sec - scene.start_sec - captions.speech).max(0.);
        let spec = json!({
            "version":renderer,"scene":s,"index":idx,"count":plan.scenes.len(),"frames":frames,
            "width":width,"height":height,"fps":fps,"pause":pause,
            "title":plan.title,"archetype":plan.archetype,"palette":palette.id,
            "colors":[palette.bg,palette.surface,palette.fg,palette.muted,palette.accent,palette.accent2],
            "captions":if subtitles{captions.parts}else{vec![]},
            "translations":captions.translation,"keepWhole":keep_whole,
            "digest":fingerprint,"caption":caption,"mediaStart":media_start,
            "issueTag":plan.issue_tag.as_deref().unwrap_or(""),
            "chapterLabel":scene.chapter_label.as_deref().unwrap_or(""),
            "sourceCredit":scene.source_credit.as_deref().unwrap_or(""),
        });
        let key = hex::encode(Sha256::digest(serde_json::to_vec(&spec)?));
        let file = format!("s{idx:03}.mp4");
        list.push_str(&format!(
            "file '{file}'\nduration {:.9}\n",
            frames as f64 / fps as f64
        ));
        clips.push(Clip {
            spec,
            frames,
            path: scratch.path().join(file),
            cache: cache.join(format!("{key}.mp4")),
            media,
            poster: (idx == hero).then(|| work.join("poster.jpg")),
        });
    }
    let stats = Mutex::new(vec![Value::Null; clips.len()]);
    let next = AtomicUsize::new(0);
    let reporter = Progress {
        cancel: &cancel,
        completed: AtomicUsize::new(0),
        total: cursor,
        callback: Mutex::new(&progress),
    };
    let errors = Mutex::new(None);
    let workers = std::thread::available_parallelism()
        .map(|n| n.get().clamp(3, 6))
        .unwrap_or(4)
        .min(clips.len());
    std::thread::scope(|scope| {
        for _ in 0..workers {
            scope.spawn(|| {
                while errors.lock().unwrap().is_none() && !cancel.load(Relaxed) {
                    let idx = next.fetch_add(1, Relaxed);
                    let Some(clip) = clips.get(idx) else { break };
                    match clip.encode(&reporter) {
                        Err(err) => {
                            *errors.lock().unwrap() =
                                Some(err.context(format!("第 {} 镜", idx + 1)));
                            break;
                        }
                        Ok(result) => stats.lock().unwrap()[idx] = result,
                    }
                    if idx == 0 {
                        let preview = scratch.path().join("preview.mp4");
                        if mux(
                            &ffmpeg,
                            &clip.path,
                            &preview,
                            audio.as_deref(),
                            true,
                            clip.frames,
                            fps,
                        )
                        .is_ok()
                        {
                            let _ = fs::rename(preview, work.join("preview.mp4"));
                        }
                    }
                }
            });
        }
    });
    if let Some(err) = errors.into_inner().unwrap() {
        return Err(err);
    }
    ensure!(!cancel.load(Relaxed), "已取消视频生成");
    let input = scratch.path().join("playlist.txt");
    fs::write(&input, list)?;
    let output = scratch.path().join("final.mp4");
    mux(
        &ffmpeg,
        &input,
        &output,
        audio.as_deref(),
        false,
        cursor,
        fps,
    )?;
    ensure!(!cancel.load(Relaxed), "已取消视频生成");
    fs::rename(output, work.join("video.mp4")).context("保存视频失败")?;
    fs::write(
        work.join("clip_metrics.json"),
        serde_json::to_vec_pretty(&stats.into_inner().unwrap())?,
    )?;
    prune(&cache);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    #[ignore = "需在 macOS 上显式传入 SIP_STUDIO_FFMPEG"]
    async fn keeps_portrait_edges_and_respects_deliberate_bleed() -> Result<()> {
        let ffmpeg = PathBuf::from(std::env::var("SIP_STUDIO_FFMPEG")?);
        let dir = tempfile::tempdir()?;
        let work = dir.path().canonicalize()?.join("portrait");
        fs::create_dir_all(work.join("assets"))?;
        // 顶端红条、底端绿条。中间蓝色区域在横屏铺满时占据整幅。
        let file = "assets/portrait.png";
        image::RgbImage::from_fn(300, 480, |_, y| {
            image::Rgb(match y {
                0..=64 => [240, 20, 20],
                415.. => [20, 235, 20],
                _ => [30, 30, 235],
            })
        })
        .save(work.join(file))?;
        let assets = [VideoAssetMeta {
            id: "p".into(),
            rel_path: file.into(),
            ..Default::default()
        }];
        let mut plan = VideoDirectorPlan::default();
        for (i, layout) in ["quiet", "bleed"].into_iter().enumerate() {
            plan.scenes.push(crate::video_prompt::VideoScene {
                id: format!("shot{i}"),
                shot: "photo".into(),
                headline: "竖幅照片".into(),
                design: json!({"layout":layout,"camera":"push"}),
                image_refs: vec!["p".into()],
                start_sec: i as f64,
                end_sec: i as f64 + 1.,
                ..Default::default()
            });
        }
        render(
            &work,
            &ffmpeg,
            &plan,
            &assets,
            None,
            960,
            540,
            24,
            false,
            false,
            Arc::default(),
            |_| {},
        )
        .await?;
        for (t, whole) in [("0.5", true), ("1.5", false)] {
            let frame = Command::new(&ffmpeg)
                .args(["-v", "error", "-ss", t, "-i"])
                .arg(work.join("video.mp4"))
                .args([
                    "-frames:v",
                    "1",
                    "-f",
                    "rawvideo",
                    "-pix_fmt",
                    "rgb24",
                    "pipe:1",
                ])
                .output()?;
            assert!(frame.status.success());
            assert_eq!(frame.stdout.len(), 960 * 540 * 3);
            let pixels = frame.stdout.chunks_exact(3);
            for channel in [0, 1] {
                let count = pixels
                    .clone()
                    .filter(|v| v[channel] > 150 && v[1 - channel] < 80 && v[2] < 80)
                    .count();
                assert_eq!(
                    count > 1200,
                    whole,
                    "t={t}, channel={channel}, count={count}"
                );
            }
        }
        Ok(())
    }

    #[tokio::test]
    #[ignore = "需在 macOS 上显式传入 SIP_STUDIO_FFMPEG"]
    async fn caches_unchanged_shots_and_exports_preview() -> Result<()> {
        let ffmpeg = PathBuf::from(std::env::var("SIP_STUDIO_FFMPEG")?);
        let dir = tempfile::tempdir()?;
        let mut plan = VideoDirectorPlan {
            title: "Test".into(),
            ..Default::default()
        };
        for i in 0..2 {
            plan.scenes.push(crate::video_prompt::VideoScene {
                id: format!("s{i}"),
                headline: "标题".into(),
                narration: "日本語の字幕と English captions".into(),
                start_sec: i as f64,
                end_sec: i as f64 + 1.,
                ..Default::default()
            });
        }
        for run in 0..2 {
            let work = dir.path().join(format!("run{run}"));
            fs::create_dir(&work)?;
            plan.scenes[1].headline = format!("改动 {run}");
            render(
                &work,
                &ffmpeg,
                &plan,
                &[],
                None,
                540,
                960,
                24,
                true,
                false,
                Arc::default(),
                |_| {},
            )
            .await?;
            let stats: Value = serde_json::from_slice(&fs::read(work.join("clip_metrics.json"))?)?;
            assert_eq!(stats[0]["cached"], run == 1);
            assert_eq!(stats[1]["cached"], false);
            for name in ["poster.jpg", "preview.mp4", "video.mp4"] {
                assert!(work.join(name).metadata()?.len() > 512);
            }
        }
        Ok(())
    }
}
