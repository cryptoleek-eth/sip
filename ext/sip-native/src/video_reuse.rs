/**
 * [INPUT]: 旧任务的分镜、人声、混音与图片。video_alignment 按原人声重算时间点。
 * [OUTPUT]: reuse 在独立任务中重排画幅、重摄、重绘或应用编辑稿。
 * [POS]: 分离播放混音与对齐人声。检查素材，补录预览失败的配音。改稿时重新录音。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use super::*;
#[allow(clippy::too_many_arguments, clippy::type_complexity)]
pub(super) async fn reuse(
    state: &SipState,
    resolved: &settings::ResolvedProvider,
    job_id: &str,
    payload: &Value,
    root: &Path,
    work_dir: &Path,
    mode: &str,
    source_job_id: &str,
    refine_instruction: &str,
    source_url: &mut String,
    languages: &mut (String, String),
    primary: &str,
    secondary_lang: &str,
    sub: &Value,
    tts_voice_override: Option<&str>,
    width: u32,
    height: u32,
    aspect_ratio: &'static str,
    fps: u32,
    show_subtitles: bool,
    bilingual: bool,
    has_wenkai: bool,
    cancel: &Arc<AtomicBool>,
) -> Result<(
    VideoDirectorPlan,
    Vec<VideoAssetMeta>,
    Option<PathBuf>,
    f64,
    u32,
    u32,
    &'static str,
    u32,
    bool,
    bool,
    PathBuf,
    Option<String>,
)> {
    update_job(
        job_id,
        "ffmpeg",
        if mode == "refine" {
            "正在载入原视频舞台与音轨，准备精修…"
        } else {
            "正在复用原脚本与配音轨，准备换风格重绘…"
        },
        0.10,
    );
    let src_dir = root.join(&source_job_id);
    let plan_bytes = std::fs::read(src_dir.join("director_plan.json"))
        .context("未找到原视频导演脚本（旧版生成的视频暂不支持二次精修，请重新生成一次）")?;
    let mut loaded_plan: VideoDirectorPlan =
        serde_json::from_slice(&plan_bytes).context("解析原视频导演脚本失败")?;
    let loaded_assets: Vec<VideoAssetMeta> = std::fs::read(src_dir.join("assets.json"))
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default();
    let spec_data = std::fs::read(src_dir.join("job_spec.json"))
        .ok()
        .map(|b| serde_json::from_slice::<Value>(&b))
        .transpose()
        .context("原视频参数受损，请从原文重新生成")?;
    let pending = spec_data
        .as_ref()
        .and_then(|v| v["narrationPending"].as_bool());
    let spec: PersistedVideoSpec = spec_data
        .map(serde_json::from_value)
        .transpose()
        .context("原视频参数不完整，请从原文重新生成")?
        .unwrap_or(PersistedVideoSpec {
            aspect_ratio: aspect_ratio.to_string(),
            width,
            height,
            fps,
            total_duration: loaded_plan.scenes.last().map(|s| s.end_sec).unwrap_or(30.0),
            has_audio: false,
            audio_file_name: None,
            show_subtitles,
            bilingual,
            has_wenkai,
        });
    // 旧任务允许同时保存“隐藏字幕”和“双语”。隐藏时无需校验或导出副字幕。
    let bilingual = spec.show_subtitles && spec.bilingual;
    let mut retry_voice = pending.unwrap_or(false);
    if let Ok(meta) = std::fs::read(src_dir.join("meta.json"))
        .map(|b| serde_json::from_slice::<Value>(&b).unwrap_or_default())
    {
        anyhow::ensure!(
            meta["hasAudio"] != true || spec.has_audio,
            "原片配音参数丢失，请从原文重新生成"
        );
        // 旧版没有单独记录待补录标记，只有失败的预览会记录无声降级。
        if pending.is_none() && meta["productionMode"] == "preview" {
            retry_voice = meta["warning"]
                .as_str()
                .is_some_and(|w| w.contains("无声") || w.contains("TTS 未就绪"));
        }
        *languages = (
            meta["primaryLang"].as_str().unwrap_or(primary).to_owned(),
            meta["secondaryLang"]
                .as_str()
                .unwrap_or(secondary_lang)
                .to_owned(),
        );
    }
    *source_url =
        std::fs::read_to_string(src_dir.join("source.txt")).unwrap_or_else(|_| source_url.clone());
    for file in [
        "research.md",
        "source.txt",
        "images.txt",
        "fact_review.json",
        "reference_list.md",
        "briefing_meta.json",
    ] {
        if src_dir.join(file).is_file() {
            std::fs::copy(src_dir.join(file), work_dir.join(file))?;
        }
    }
    if mode == "reshoot" {
        let index = payload["sceneIndex"]
            .as_u64()
            .ok_or_else(|| anyhow!("请选择镜头"))? as usize;
        let scene = loaded_plan
            .scenes
            .get_mut(index)
            .context("没有找到该镜头")?;
        update_job(
            job_id,
            "director",
            "正在重绘选定镜头，保留原配音和时间轴…",
            0.16,
        );
        let instruction = format!(
            "只返回一个 JSON 对象，设计这一个镜头的新画面。只改 shot、labels、imageRefs、art、visualBeat、design。不得改事实、数字或时间。可选 opener/photo/footage/compare/process/timeline/orbit/finale。使用原片语言 {}。{}",
            languages.0,
            format!(
                "{}\n{}",
                crate::video_editor::CRAFT,
                crate::video_editor::ART
            )
        );
        let input = json!({"scene":scene,"instruction":refine_instruction,"assets":loaded_assets,"direction":loaded_plan.visual_direction,"colorScript":loaded_plan.color_script});
        let raw = run_video_llm(
            state,
            &resolved,
            job_id,
            "director",
            "正在重新构图",
            (0.16, 0.4),
            &format!("video-director:{job_id}"),
            &instruction,
            &input.to_string(),
            2400,
            true,
            &cancel,
        )
        .await?;
        let patch = extract_json_object(&raw).context("镜头设计格式错误")?;
        let mut data = serde_json::to_value(&*scene)?;
        for k in ["shot", "labels", "imageRefs", "art", "visualBeat", "design"] {
            if let Some(v) = patch.get(k) {
                data[k] = v.clone();
            }
        }
        let mut edited: VideoScene = serde_json::from_value(data)?;
        edited
            .image_refs
            .retain(|id| loaded_assets.iter().any(|a| a.id == *id));
        if !scene.values.is_empty() {
            edited.labels = scene.labels.clone();
        }
        *scene = edited;
    }
    if mode == "manuscript" {
        update_job(job_id, "director", "正在核对分镜稿和原始素材…", 0.18);
        let file = src_dir.join("kit/storyboard.json");
        anyhow::ensure!(file.metadata()?.len() <= 2_000_000, "分镜稿过大");
        let mut revised: VideoDirectorPlan =
            serde_json::from_slice(&std::fs::read(file)?).context("分镜稿格式有误")?;
        let mut ids = std::collections::HashSet::new();
        anyhow::ensure!(
            (1..=52).contains(&revised.scenes.len()),
            "需要 1 到 52 个镜头"
        );
        for s in &mut revised.scenes {
            anyhow::ensure!(
                !s.id.trim().is_empty()
                    && ids.insert(s.id.clone())
                    && !s.narration.trim().is_empty()
                    && s.narration.chars().count() <= 1000,
                "镜头编号重复或旁白无效"
            );
            anyhow::ensure!(
                s.image_refs
                    .iter()
                    .all(|id| loaded_assets.iter().any(|a| &a.id == id)),
                "镜头 {} 引用了不存在的素材",
                s.id
            );
            anyhow::ensure!(
                !bilingual || !s.subtitle_secondary.trim().is_empty(),
                "镜头 {} 缺少翻译字幕",
                s.id
            );
            anyhow::ensure!(
                s.values.is_empty() || s.values.len() == s.labels.len(),
                "镜头 {} 数值和标签未对齐",
                s.id
            );
            s.start_sec = 0.;
            s.end_sec = 0.;
        }
        loaded_plan = revised;
    }
    copy_dir_files(&src_dir.join("assets"), &work_dir.join("assets"))?;
    check_reused_assets(work_dir, &loaded_plan, &loaded_assets)?;
    let mut reused_audio = spec.audio_file_name.as_deref().and_then(|fname| {
        if Path::new(fname).file_name()?.to_str()? != fname {
            return None;
        }
        let src_audio = src_dir.join(fname);
        if src_audio.is_file() {
            let dst_audio = work_dir.join(fname);
            if std::fs::copy(&src_audio, &dst_audio).is_ok() {
                return Some(dst_audio);
            }
        }
        None
    });
    if spec.has_audio && reused_audio.is_none() {
        return Err(anyhow!("原视频配音文件丢失，无法复用"));
    }
    let prior_html = if mode == "refine" {
        std::fs::read_to_string(src_dir.join("raw_stage.html"))
            .or_else(|_| std::fs::read_to_string(src_dir.join("stage.html")))
            .ok()
    } else {
        None
    };
    let ffmpeg_bin = videoclip::ensure_ffmpeg(&state.subcast.data, &cancel, |got, total| {
        if let Some(t) = total.filter(|&t| t > 0) {
            let p = got as f64 / t as f64;
            update_job(job_id, "ffmpeg", "正在准备 FFmpeg…", 0.10 + p * 0.06);
        }
    })
    .await
    .context("无法准备 FFmpeg")?;
    let mut duration = spec.total_duration.max(4.0);
    let record_missing = retry_voice && !spec.has_audio && payload["enableTts"] != false;
    if mode == "manuscript" || record_missing {
        if spec.has_audio || record_missing {
            update_job(job_id, "tts", "正在更新录音和分镜时间…", 0.28);
            let (audio, secs, problem) = narrate(
                state,
                work_dir,
                &ffmpeg_bin,
                &mut loaded_plan.scenes,
                sub,
                &languages.0,
                tts_voice_override,
                cancel,
            )
            .await?;
            let audio = audio.context(if record_missing {
                "预览时配音未完成，本次补录仍失败。请检查音色或关闭配音后重试".to_owned()
            } else {
                problem.unwrap_or_else(|| "无法更新旁白".into())
            })?;
            duration = secs;
            alignment::prepare(state, job_id, &audio, &mut loaded_plan.scenes, cancel).await;
            compute_scene_sub_beats(&mut loaded_plan.scenes);
            reused_audio = Some(
                crate::video_audio::mix_narration_with_soundbed(
                    &ffmpeg_bin,
                    &audio,
                    &loaded_plan,
                    secs,
                    &work_dir,
                    Some(&state.subcast.data),
                )
                .unwrap_or(audio),
            );
        } else {
            duration = assign_silent_timings(&mut loaded_plan.scenes);
            compute_scene_sub_beats(&mut loaded_plan.scenes);
        }
    } else if let Some(audio) = &reused_audio {
        let voice = alignment_source(&src_dir, work_dir, audio);
        alignment::prepare(state, job_id, &voice, &mut loaded_plan.scenes, cancel).await;
        compute_scene_sub_beats(&mut loaded_plan.scenes);
    }
    let ratio_static: &'static str = match spec.aspect_ratio.as_str() {
        "3:4" => "3:4",
        "16:9" => "16:9",
        "1:1" => "1:1",
        _ => "9:16",
    };
    Ok((
        loaded_plan,
        loaded_assets,
        reused_audio,
        duration,
        if mode == "reframe" { width } else { spec.width },
        if mode == "reframe" {
            height
        } else {
            spec.height
        },
        if mode == "reframe" {
            aspect_ratio
        } else {
            ratio_static
        },
        if mode == "reframe" { fps } else { spec.fps },
        spec.show_subtitles,
        bilingual,
        ffmpeg_bin,
        prior_html,
    ))
}

// 配乐和音效会改变字的起音。保留干声供下次重绘，旧片缺少干声时仍可复用混音。
fn alignment_source(src: &Path, work: &Path, playback: &Path) -> PathBuf {
    let voice = src.join("narration.m4a");
    let copy = work.join("narration.m4a");
    if playback == work.join("master_audio.m4a")
        && voice
            .symlink_metadata()
            .is_ok_and(|m| m.is_file() && m.len() > 0)
        && std::fs::copy(&voice, &copy).is_ok()
    {
        return copy;
    }
    playback.to_owned()
}

// 分镜稿和原片都按素材 ID 校验。缺图时阻止出片，避免把替代图当作实拍。
fn check_reused_assets(
    work: &Path,
    plan: &VideoDirectorPlan,
    assets: &[VideoAssetMeta],
) -> Result<()> {
    let root = work.join("assets").canonicalize().ok();
    for (idx, scene) in plan.scenes.iter().enumerate() {
        for id in &scene.image_refs {
            let exists = assets
                .iter()
                .find(|a| &a.id == id)
                .and_then(|a| work.join(&a.rel_path).canonicalize().ok())
                .is_some_and(|p| {
                    root.as_ref().is_some_and(|r| p.starts_with(r))
                        && p.metadata().is_ok_and(|m| m.is_file() && m.len() > 0)
                });
            anyhow::ensure!(
                exists,
                "第 {} 镜的原始素材 {} 已丢失或为空，请恢复素材或从原文重新生成",
                idx + 1,
                id
            );
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn restyling_twice_keeps_voice_separate_from_the_mix() -> Result<()> {
        let root = tempfile::tempdir()?;
        let original = root.path();
        let voice = original.join("narration.m4a");
        let first = tempfile::tempdir()?;
        let next = tempfile::tempdir()?;
        let mix = first.path().join("master_audio.m4a");
        std::fs::write(&mix, b"music and speech")?;
        assert_eq!(alignment_source(original, first.path(), &mix), mix);
        std::fs::write(&voice, b"")?;
        assert_eq!(alignment_source(original, first.path(), &mix), mix);
        std::fs::write(&voice, b"speech")?;
        let dry = alignment_source(original, first.path(), &mix);
        assert_eq!(std::fs::read(&dry)?, b"speech");
        assert_eq!(std::fs::read(&mix)?, b"music and speech");
        let new_mix = next.path().join("master_audio.m4a");
        let second = alignment_source(first.path(), next.path(), &new_mix);
        assert_eq!(std::fs::read(second)?, b"speech");
        assert_eq!(alignment_source(original, first.path(), &dry), dry);
        Ok(())
    }
}
