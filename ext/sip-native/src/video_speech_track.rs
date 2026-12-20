/**
 * [INPUT]: subcast_core 配音与 FFmpeg 混音。
 * [OUTPUT]: narrate 匹配语言并保持全片音色一致。synthesize_scene_audio 并发合成，assign_silent_timings 计算无声时序。
 * [POS]: 按镜头顺序拼接音轨。按实测音长与停顿设置边界，拒绝用字数猜测配音时长。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use super::*;
// 用户指定音色优先。对非中文按语言选引擎，保持本机配音选择。
pub(super) async fn narrate(
    state: &SipState,
    work: &Path,
    ffmpeg: &Path,
    scenes: &mut [VideoScene],
    sub: &Value,
    lang: &str,
    selected: Option<&str>,
    cancel: &Arc<AtomicBool>,
) -> Result<(Option<PathBuf>, f64, Option<String>)> {
    let voice = crate::video_editor::voice(lang);
    if selected.is_some() || voice.is_none() || (lang == "English" && sub["ttsEngine"] == "doubao")
    {
        return synthesize_scene_audio(state, work, ffmpeg, scenes, None, selected, None, cancel)
            .await;
    }
    let voice = voice.unwrap();
    let local = matches!(sub["ttsEngine"].as_str(), Some("system" | "local"));
    if !local {
        let result = tokio::time::timeout(
            Duration::from_secs(12),
            synthesize_scene_audio(
                state,
                work,
                ffmpeg,
                scenes,
                Some("edge"),
                Some(voice),
                None,
                cancel,
            ),
        )
        .await;
        if let Ok(Ok(ok @ (Some(_), _, _))) = result {
            return Ok(ok);
        }
    }
    if cancel.load(Ordering::Relaxed) {
        return Err(anyhow!("已取消视频生成"));
    }
    let fallback = match &voice[..2] {
        "en" => "Samantha",
        "ja" => "Kyoko",
        "ko" => "Yuna",
        "de" => "Anna",
        "fr" => "Thomas",
        "es" => "Mónica",
        "pt" => "Luciana",
        "it" => "Alice",
        _ => return Err(anyhow!("系统没有对应语言的配音")),
    };
    let (file, seconds, mut warning) = synthesize_scene_audio(
        state,
        work,
        ffmpeg,
        scenes,
        Some("system"),
        Some(fallback),
        None,
        cancel,
    )
    .await?;
    if file.is_some() && !local {
        warning = Some(format!("网络配音未完成，已全片改用 {lang} 系统音色"));
    }
    Ok((file, seconds, warning))
}

async fn synthesize_scene_audio(
    state: &SipState,
    work_dir: &Path,
    ffmpeg_bin: &Path,
    scenes: &mut [VideoScene],
    tts_engine_override: Option<&str>,
    tts_voice_override: Option<&str>,
    tts_rate_override: Option<f64>,
    cancel: &Arc<AtomicBool>,
) -> Result<(Option<PathBuf>, f64, Option<String>)> {
    let pause_sec = 0.22_f64;

    // Resolve all per-scene TTS requests up front, then synthesize up to 4 scenes in parallel.
    let mut pending: Vec<(usize, speech::TtsRequest)> = Vec::new();
    for (idx, scene) in scenes.iter().enumerate() {
        if cancel.load(Ordering::Relaxed) {
            return Err(anyhow!("已取消视频生成"));
        }
        let spoken = if !scene.narration.trim().is_empty() {
            scene.narration.trim()
        } else if !scene.subtitle_primary.trim().is_empty() {
            scene.subtitle_primary.trim()
        } else {
            scene.headline.trim()
        };
        if spoken.is_empty() {
            continue;
        }
        let req = match settings::resolve_tts_request(
            &state.subcast,
            spoken,
            tts_engine_override,
            tts_voice_override,
            tts_rate_override,
            None,
        ) {
            Ok(r) => r,
            Err(e) => {
                return Ok((
                    None,
                    assign_silent_timings(scenes),
                    Some(format!("TTS 未就绪，已自动切为无声高密度排版模式：{e}")),
                ));
            }
        };
        pending.push((idx, req));
    }

    if pending.is_empty() {
        return Ok((None, assign_silent_timings(scenes), None));
    }

    let sem = Arc::new(tokio::sync::Semaphore::new(8));
    let mut join_set = tokio::task::JoinSet::new();
    for (idx, req) in pending {
        let sem_c = Arc::clone(&sem);
        let cancel_c = Arc::clone(cancel);
        let data_dir = state.subcast.data.clone();
        let require_edge = tts_engine_override == Some("edge");
        join_set.spawn(async move {
            let _permit = sem_c
                .acquire_owned()
                .await
                .map_err(|_| (idx, anyhow!("TTS 并发信号量异常")))?;
            if cancel_c.load(Ordering::Relaxed) {
                return Err((idx, anyhow!("已取消视频生成")));
            }
            let edge = req.protocol == "edge";
            match speech::synthesize(&data_dir, req).await {
                Ok(tts_res) => {
                    if edge
                        && Path::new(&tts_res.path)
                            .file_name()
                            .is_some_and(|n| n.to_string_lossy().starts_with("fb-"))
                        && tts_res.seconds > 0.
                        && !tts_res.path.is_empty()
                        && require_edge
                    {
                        return Err((idx, anyhow!("网络音色不可用")));
                    }
                    // 极短旁白也按真实时长拼接，否则后面每一镜都会提前开口。
                    let dur = tts_res.seconds;
                    if !dur.is_finite() || dur <= 0.0 {
                        return Err((idx, anyhow!("无法读取配音时长，请更换音色或重试")));
                    }
                    Ok((idx, PathBuf::from(tts_res.path), dur))
                }
                Err(e) => Err((idx, anyhow!("{e}"))),
            }
        });
    }

    let mut ordered: Vec<(usize, PathBuf, f64)> = Vec::new();
    while !join_set.is_empty() {
        let res = tokio::select! {
            Some(res)=join_set.join_next()=>res,
            _=tokio::time::sleep(Duration::from_millis(180))=>{
                if cancel.load(Ordering::Relaxed){return Err(anyhow!("已取消视频生成"))}
                continue
            }
        };
        if cancel.load(Ordering::Relaxed) {
            join_set.abort_all();
            return Err(anyhow!("已取消视频生成"));
        }
        match res {
            Ok(Ok((idx, path, dur))) => ordered.push((idx, path, dur)),
            Ok(Err((idx, e))) => {
                join_set.abort_all();
                let msg = if idx == 0 {
                    format!("配音合成失败，已降级为无声模式：{e}")
                } else {
                    format!("第 {} 镜配音失败，已切为无声模式：{e}", idx + 1)
                };
                return Ok((None, assign_silent_timings(scenes), Some(msg)));
            }
            Err(e) => {
                join_set.abort_all();
                return Ok((
                    None,
                    assign_silent_timings(scenes),
                    Some(format!("配音并发任务异常，已切为无声模式：{e}")),
                ));
            }
        }
    }
    ordered.sort_by_key(|x| x.0);
    let seg_files: Vec<(PathBuf, f64)> = ordered.into_iter().map(|(_, p, d)| (p, d)).collect();

    // Build filter_complex to normalize each segment to 44.1kHz stereo + dynamic breath gap and concat
    let audio_out = work_dir.join("narration.m4a");
    let mut cmd = Command::new(ffmpeg_bin);
    cmd.args(["-y", "-hide_banner", "-loglevel", "error"]);
    for (p, _) in &seg_files {
        cmd.arg("-i").arg(p);
    }
    let mut filter_parts = Vec::new();
    let mut concat_inputs = Vec::new();
    for (i, _) in seg_files.iter().enumerate() {
        let p_sec = scenes
            .get(i)
            .map(|s| resolve_scene_pause_sec(&s.pause_after))
            .unwrap_or(pause_sec);
        filter_parts.push(format!(
            "[{i}:a]aresample=44100,aformat=channel_layouts=stereo,apad=pad_dur={p_sec:.2}[a{i}]"
        ));
        concat_inputs.push(format!("[a{i}]"));
    }
    let filter_graph = format!(
        "{};{}concat=n={}:v=0:a=1[aout]",
        filter_parts.join(";"),
        concat_inputs.join(""),
        seg_files.len()
    );
    cmd.args([
        "-filter_complex",
        &filter_graph,
        "-map",
        "[aout]",
        "-c:a",
        "aac",
        "-b:a",
        "128k",
    ])
    .arg(&audio_out);

    let out = cmd.output().context("FFmpeg 拼接配音轨失败")?;
    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr);
        return Ok((
            None,
            assign_silent_timings(scenes),
            Some(format!("配音轨拼接失败，已切为无声模式：{}", stderr.trim())),
        ));
    }

    let mut cursor = 0.0_f64;
    for (scene, (_, dur)) in scenes.iter_mut().zip(seg_files.iter()) {
        let p_sec = resolve_scene_pause_sec(&scene.pause_after);
        let seg_total = *dur + p_sec;
        scene.start_sec = cursor;
        scene.end_sec = cursor + seg_total;
        cursor += seg_total;
    }
    // Tail hold so final frame settles cleanly
    let total = (cursor + 0.6).max(4.0);
    if let Some(last) = scenes.last_mut() {
        last.end_sec = total;
    }
    Ok((Some(audio_out), total, None))
}

pub(super) fn assign_silent_timings(scenes: &mut [VideoScene]) -> f64 {
    let mut cursor = 0.0_f64;
    for scene in scenes.iter_mut() {
        let chars = scene
            .narration
            .chars()
            .count()
            .max(scene.subtitle_primary.chars().count());
        let computed = (chars as f64 / 4.4).clamp(3.2, 12.0);
        let dur = if scene.est_sec >= 2.5 && scene.est_sec <= 16.0 {
            (scene.est_sec * 0.6 + computed * 0.4).clamp(3.0, 14.0)
        } else {
            computed
        };
        scene.start_sec = cursor;
        scene.end_sec = cursor + dur;
        cursor += dur;
    }
    if let Some(last) = scenes.last_mut() {
        last.end_sec = cursor.max(5.0);
    }
    cursor.max(5.0)
}
