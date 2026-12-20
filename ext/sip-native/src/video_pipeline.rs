/**
 * [INPUT]: video_gen 提供任务与创意偏好。video_alignment 在配音完成后提供起音时间。
 * [OUTPUT]: 调用 video_output 导出和复检。返回成片、配套文件及分阶段耗时。
 * [POS]: 新建默认走自由舞台。分镜和舞台共用创意偏好。显式快制与预览走原生渲染。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use super::*;
use crate::video_editor::apply_briefing_post_rules;

pub(super) async fn run_video_pipeline(
    state: &SipState,
    job_id: &str,
    payload: Value,
    cancel: Arc<AtomicBool>,
) -> Result<VideoJobResult> {
    let started = Instant::now();
    let mut timings = std::collections::BTreeMap::new();
    let mut cursor = started;
    let mut mark = |name: &str| {
        timings.insert(name.to_owned(), cursor.elapsed().as_millis() as u64);
        cursor = Instant::now();
    };
    let mut notes = Vec::<String>::new();

    let sub =
        settings::load_effective(&state.subcast).unwrap_or_else(|_| settings::defaults_json());

    let primary = crate::video_editor::language(
        payload["primaryLang"]
            .as_str()
            .or(sub["videoPrimaryLang"].as_str())
            .unwrap_or("zh"),
    );
    let prompt = payload["prompt"].as_str().unwrap_or("").trim().to_string();
    let title = payload["title"].as_str().unwrap_or("").trim().to_string();
    let source_text = payload["sourceText"]
        .as_str()
        .unwrap_or("")
        .trim()
        .to_string();
    let source_html = payload["sourceHtml"].as_str().unwrap_or("").to_string();
    let content_kind = payload["contentKind"].as_str().unwrap_or("article");
    let is_briefing = content_kind == "daily_briefing";
    let briefing_meta = if payload["briefingMeta"].is_object() {
        Some(payload["briefingMeta"].clone())
    } else {
        None
    };
    let option = |field: &str, key: &str| {
        payload[field]
            .as_str()
            .filter(|v| !v.is_empty())
            .or_else(|| sub[key].as_str().filter(|v| !v.is_empty()))
    };
    let enabled = |field: &str, key: &str| {
        payload[field]
            .as_bool()
            .or_else(|| sub[key].as_bool())
            .unwrap_or(true)
    };
    let number = |field: &str, key: &str| payload[field].as_u64().or_else(|| sub[key].as_u64());
    let production = option("productionMode", "videoProductionMode");
    let preview = production == Some("preview");
    let aspect_ratio_raw = option("aspectRatio", "videoAspectRatio").unwrap_or("9:16");
    let quality = option("quality", "videoQuality").unwrap_or("1080p");
    let (width, height, aspect_ratio) = map_video_dimensions(aspect_ratio_raw, quality);

    let fps = number("fps", "videoFps").unwrap_or(24).clamp(15, 30) as u32;
    let (width, height, fps) = if preview {
        let (w, h, _) = map_video_dimensions(aspect_ratio, "1080p");
        (w / 2, h / 2, 15)
    } else {
        (width, height, fps)
    };
    let raw_target_secs = number("durationSec", "videoDurationSec").unwrap_or(0);
    let target_secs = if raw_target_secs == 0 {
        0
    } else {
        raw_target_secs.clamp(20, if is_briefing { 240 } else { 120 }) as u32
    };
    let enable_tts = enabled("enableTts", "videoEnableTts");
    let show_subtitles = enabled("showSubtitles", "videoShowSubtitles");
    let bilingual = show_subtitles && enabled("bilingualSubtitles", "videoBilingualSubtitles");
    let secondary_lang = option("secondaryLang", "videoSecondaryLang").unwrap_or("English");
    let secondary_lang = crate::video_editor::language(secondary_lang);
    let secondary_lang = if secondary_lang == primary {
        if primary == "简体中文" {
            "English"
        } else {
            "简体中文"
        }
    } else {
        secondary_lang
    };
    let creative_hint = option("creativeHint", "videoCreativeStyle").unwrap_or("auto");
    let exploration = payload["exploration"].as_str().unwrap_or("auto");
    let enable_key_art = !preview && enabled("enableKeyArt", "videoEnableKeyArt");
    let enable_vlm_critique = !preview && enabled("enableVlmCritique", "videoEnableVlmCritique");
    let mode = payload["mode"]
        .as_str()
        .unwrap_or("create")
        .trim()
        .to_ascii_lowercase();
    let source_job_id = payload["sourceJobId"]
        .as_str()
        .unwrap_or("")
        .trim()
        .to_string();
    let refine_instruction = payload["refineInstruction"]
        .as_str()
        .unwrap_or("")
        .trim()
        .to_string();
    let provider_override = payload["providerId"]
        .as_str()
        .filter(|s| !s.trim().is_empty());
    let model_override = payload["model"].as_str().filter(|s| !s.trim().is_empty());
    let tts_voice_override = option("ttsVoice", "videoTtsVoice");
    let resolved = crate::media::resolve_scenario_provider(
        &state.subcast,
        "videoProvider",
        "videoModel",
        provider_override,
        model_override,
    )
    .map_err(|e| anyhow!("未找到可用的视频生成大模型，请先在「设置 → AI 模型」配置：{e}"))?;
    if !matches!(mode.as_str(), "manuscript" | "reframe") && !settings::provider_ready(&resolved) {
        return Err(anyhow!(
            "当前视频生成模型尚未就绪，请检查 API Key 或本机 Agent CLI 配置"
        ));
    }

    let root = generated_videos_root(state)?;
    let work_dir = root.join(job_id);
    std::fs::create_dir(&work_dir).context("创建视频工作目录失败")?;
    std::fs::write(work_dir.join(".pending"), b"")?;

    let mut warning: Option<String> = None;
    let is_reuse_mode = matches!(
        mode.as_str(),
        "restyle" | "refine" | "reshoot" | "reframe" | "manuscript"
    );
    if is_reuse_mode
        && (!source_job_id.starts_with("vid-")
            || !source_job_id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-'))
    {
        return Err(anyhow!("原视频任务编号无效"));
    }
    let studio = cfg!(target_os = "macos")
        && (matches!(mode.as_str(), "reshoot" | "reframe" | "manuscript")
            || (mode == "create" && matches!(production, Some("studio" | "preview"))));
    let has_wenkai = !studio && prepare_local_font(&work_dir);
    let mut source_url = payload["sourceUrl"].as_str().unwrap_or("").to_owned();
    let mut languages = (primary.to_string(), secondary_lang.to_string());

    let (
        mut plan,
        assets,
        audio_path,
        total_duration,
        width,
        height,
        aspect_ratio,
        fps,
        show_subtitles,
        bilingual,
        ffmpeg_bin,
        prior_raw_html,
    ) = if is_reuse_mode {
        reuse(
            state,
            &resolved,
            job_id,
            &payload,
            &root,
            &work_dir,
            &mode,
            &source_job_id,
            &refine_instruction,
            &mut source_url,
            &mut languages,
            primary,
            secondary_lang,
            &sub,
            tts_voice_override,
            width,
            height,
            aspect_ratio,
            fps,
            show_subtitles,
            bilingual,
            has_wenkai,
            &cancel,
        )
        .await?
    } else {
        let assets_dir = work_dir.join("assets");
        let explicit_images = source_images(&payload);
        update_job(job_id, "ffmpeg", "正在准备画面与渲染引擎…", 0.08);
        let research_mode = payload["researchMode"].as_str().unwrap_or("off");
        let query = payload["researchQuery"].as_str().unwrap_or("").trim();
        let online = matches!(research_mode, "auto" | "deep") && !query.is_empty();
        let (mut assets, prepared) = tokio::join!(
            async {
                if payload["useSourceImages"] == true {
                    localize_source_images(&assets_dir, &explicit_images, &source_html, is_briefing)
                        .await
                } else {
                    Vec::new()
                }
            },
            async {
                let bin = videoclip::ensure_ffmpeg(&state.subcast.data, &cancel, |_, _| {})
                    .await
                    .context("无法准备 FFmpeg")?;
                let extra = if online {
                    update_job(job_id, "research", "正在核对补充资料与素材授权…", 0.1);
                    crate::video_research::research(query, research_mode, &work_dir, &bin)
                        .await
                        .unwrap_or_default()
                } else {
                    Default::default()
                };
                Ok::<_, anyhow::Error>((bin, extra))
            }
        );
        let (ffmpeg_bin, (research, mut web_assets)) = prepared?;
        if cancel.load(Ordering::Relaxed) {
            return Err(anyhow!("已取消视频生成"));
        }
        if online && research.is_empty() {
            notes.push("未取得可引用的联网资料，已使用原文".into())
        }
        assets.append(&mut web_assets);
        if !studio {
            assets.retain(|a| !a.rel_path.ends_with(".mp4"));
        }
        std::fs::write(work_dir.join("source.txt"), &source_url)?;
        if let Some(ref bm) = briefing_meta {
            let _ = std::fs::write(
                work_dir.join("briefing_meta.json"),
                serde_json::to_vec_pretty(bm).unwrap_or_default(),
            );
            if let Some(ref_list) = bm["referenceList"].as_str() {
                if !ref_list.trim().is_empty() {
                    let _ = std::fs::write(work_dir.join("reference_list.md"), ref_list);
                }
            }
        }
        mark("prepare");
        // 3. Pass 1: Creative Director Plan (with sectioned generation for full_edition Daily Briefings)
        update_job(job_id, "director", "正在构思专属创意结构与分镜脚本…", 0.14);
        let recent_styles = load_style_history(&root);
        let dir_guidance =
            build_director_guidance(content_kind, aspect_ratio, creative_hint, &recent_styles);

        let dir_system = crate::video_editor::brief(
            primary,
            secondary_lang,
            exploration,
            bilingual,
            studio,
            target_secs,
            enable_key_art,
        );
        let clipped_source =
            crate::video_editor::context(&source_text, &source_html, &format!("{title} {prompt}"));
        let assets_summary = if assets.is_empty() {
            "无实拍素材，自主设计动效或图解".to_string()
        } else {
            serde_json::to_string_pretty(&assets).unwrap_or_default()
        };

        let sections_opt = briefing_meta
            .as_ref()
            .filter(|bm| bm["format"] == "full_edition")
            .and_then(|bm| bm["sections"].as_array())
            .filter(|arr| arr.len() >= 2)
            .cloned();

        let mut plan: VideoDirectorPlan = if let Some(sections) = sections_opt {
            let p1_text = sections[0]["sourceText"].as_str().unwrap_or("").to_string();
            let p1_label = sections[0]["label"]
                .as_str()
                .unwrap_or("开场与必精读")
                .to_string();
            let p1_secs = sections[0]["durationSec"].as_u64().unwrap_or(100) as u32;
            let p2_text = sections[1]["sourceText"].as_str().unwrap_or("").to_string();
            let p2_label = sections[1]["label"]
                .as_str()
                .unwrap_or("行业速览与收束")
                .to_string();
            let p2_secs = sections[1]["durationSec"].as_u64().unwrap_or(80) as u32;

            let p1_system = crate::video_editor::brief(
                primary,
                secondary_lang,
                exploration,
                bilingual,
                studio,
                p1_secs,
                enable_key_art,
            );
            let p1_user = format!(
                "{dir_guidance}\n\n【章节 1/2：{p1_label}】\n{}\n\n【本期标题】\n{}\n\n【本章节核心素材】\n{}\n\n【可用素材】\n{}\n\n请只负责本章节（开场钩子 + 必精读文章），输出纯 JSON 导演方案。",
                if prompt.is_empty() {
                    "请制作今日细品完整期刊上半场"
                } else {
                    &prompt
                },
                if title.is_empty() {
                    "今日细品"
                } else {
                    &title
                },
                p1_text,
                assets_summary
            );
            let raw1 = run_video_llm(
                state,
                &resolved,
                job_id,
                "director",
                "正在编排上半场（开场与必精读）…",
                (0.10, 0.19),
                &format!("video-director:{job_id}"),
                &p1_system,
                &p1_user,
                7600,
                true,
                &cancel,
            )
            .await?;
            let val1 = extract_json_object(&raw1)
                .ok_or_else(|| anyhow!("上半场导演分镜 JSON 解析失败，请重试"))?;
            let mut plan1: VideoDirectorPlan =
                serde_json::from_value(val1).context("上半场导演方案缺少必要字段")?;

            let p2_system = crate::video_editor::brief(
                primary,
                secondary_lang,
                exploration,
                bilingual,
                studio,
                p2_secs,
                enable_key_art,
            );
            let style_lock = serde_json::json!({
                "colorScript": plan1.color_script,
                "visualDirection": plan1.visual_direction,
                "colorMood": plan1.color_mood,
                "layoutMetaphor": plan1.layout_metaphor,
            });
            let p2_user = format!(
                "{dir_guidance}\n\n【章节 2/2：{p2_label}】\n必须严格延续上半场统一的视觉系统：{style_lock}\n禁止重复开场寒暄，直接顺接上半场节奏进入速览并在结尾收束全期主题。\n\n【本章节核心素材】\n{}\n\n【可用素材】\n{}\n\n请输出纯 JSON 导演方案。",
                p2_text, assets_summary
            );
            let raw2 = run_video_llm(
                state,
                &resolved,
                job_id,
                "director",
                "正在编排下半场（行业速览与收束）…",
                (0.19, 0.27),
                &format!("video-director:{job_id}"),
                &p2_system,
                &p2_user,
                7600,
                true,
                &cancel,
            )
            .await?;
            if let Some(val2) = extract_json_object(&raw2) {
                if let Ok(mut plan2) = serde_json::from_value::<VideoDirectorPlan>(val2) {
                    for (idx, s) in plan1.scenes.iter_mut().enumerate() {
                        s.id = format!("p1_s{}", idx + 1);
                    }
                    for (idx, s) in plan2.scenes.iter_mut().enumerate() {
                        s.id = format!("p2_s{}", idx + 1);
                    }
                    plan1.scenes.append(&mut plan2.scenes);
                    if plan1.social.is_null() && !plan2.social.is_null() {
                        plan1.social = plan2.social;
                    }
                }
            }
            plan1
        } else {
            let dir_user = format!(
                "{dir_guidance}\n\n【用户指令/学习焦点】\n{}\n\n【原文标题】\n{}\n\n【原文核心素材】\n{}\n\n【研究资料】\n{research}\n【可用素材】\n{}\n\n请直接输出纯 JSON 导演方案。",
                if prompt.is_empty() {
                    "请将这份内容提炼为一条极具感染力与洞见的知识讲解短视频"
                } else {
                    &prompt
                },
                if title.is_empty() {
                    "知识精讲"
                } else {
                    &title
                },
                if clipped_source.is_empty() {
                    &prompt
                } else {
                    &clipped_source
                },
                assets_summary
            );

            let dir_raw = run_video_llm(
                state,
                &resolved,
                job_id,
                "director",
                "正在构思视频分镜与解说脚本",
                (0.10, 0.27),
                &format!("video-director:{job_id}"),
                &dir_system,
                &dir_user,
                if target_secs > 65 { 10000 } else { 6600 },
                true,
                &cancel,
            )
            .await?;

            let dir_val = extract_json_object(&dir_raw)
                .ok_or_else(|| anyhow!("导演分镜 JSON 解析失败，请重试"))?;
            serde_json::from_value(dir_val).context("导演方案缺少必要字段")?
        };
        if plan.scenes.is_empty() {
            return Err(anyhow!("导演方案未生成有效分镜"));
        }
        if plan.title.trim().is_empty() {
            plan.title = if !title.is_empty() {
                title.clone()
            } else {
                "AI 知识讲解".to_string()
            };
        }

        let norm_notes =
            crate::video_editor::normalize(&mut plan, &assets, &clipped_source, &research)?;
        let force_reconcile = research_mode == "deep" || exploration == "faithful";
        if !preview
            && crate::video_editor::needs_reconcile(&plan, &assets, &norm_notes, force_reconcile)
        {
            update_job(job_id, "director", "正在复核数字、因果和图文对应…", 0.27);
            if review::reconcile(
                state,
                &resolved,
                job_id,
                &mut plan,
                &clipped_source,
                &research,
                &assets,
                primary,
                bilingual.then_some(secondary_lang),
                &work_dir,
                &cancel,
            )
            .await
            .is_err()
            {
                notes.push("未完成逐句事实复核，发布前请对照原文".into());
            }
            notes.extend(crate::video_editor::normalize(
                &mut plan,
                &assets,
                &clipped_source,
                &research,
            )?);
        } else {
            notes.extend(norm_notes);
        }
        if is_briefing {
            apply_briefing_post_rules(&mut plan, &assets, briefing_meta.as_ref());
        }
        review::align_language(
            state,
            &resolved,
            job_id,
            &mut plan,
            primary,
            bilingual.then_some(secondary_lang),
            &cancel,
        )
        .await?;
        mark("director");
        let mut art_plan = plan.clone();
        let captions_plan = plan.clone();
        let translation_future = review::complete_captions(
            state,
            &resolved,
            job_id,
            &captions_plan,
            bilingual,
            secondary_lang,
            &cancel,
        );
        let art_future = async {
            if enable_key_art
                && !cancel.load(Ordering::Relaxed)
                && art_plan
                    .scenes
                    .iter()
                    .any(|s| !s.visual_prompt.trim().is_empty())
            {
                update_job(job_id, "keyart", "正在生成核心镜原创主视觉插画…", 0.27);
                generate_key_art_assets(
                    state,
                    &mut art_plan,
                    &mut assets,
                    &assets_dir,
                    aspect_ratio,
                    job_id,
                    &cancel,
                )
                .await;
            }
            if studio && !preview {
                complete_art(
                    state,
                    &resolved,
                    job_id,
                    &mut art_plan,
                    primary,
                    aspect_ratio,
                    &cancel,
                )
                .await
            } else {
                None
            }
        };
        let sound_future = async {
            if !enable_tts {
                return Ok::<_, anyhow::Error>((
                    None,
                    assign_silent_timings(&mut plan.scenes),
                    None,
                ));
            }
            update_job(job_id, "tts", "正在并行合成配音和准备画面…", 0.30);
            let track = narrate(
                state,
                &work_dir,
                &ffmpeg_bin,
                &mut plan.scenes,
                &sub,
                primary,
                tts_voice_override,
                &cancel,
            )
            .await?;
            if !preview && let Some(path) = &track.0 {
                alignment::prepare(state, job_id, path, &mut plan.scenes, &cancel).await;
            }
            Ok(track)
        };
        let (art_note, sound, translations) =
            tokio::join!(art_future, sound_future, translation_future);
        notes.extend(art_note);
        if let Some(translated) = translations? {
            for (s, t) in plan.scenes.iter_mut().zip(translated) {
                s.subtitle_secondary = t;
                s.subtitle_primary = s.narration.clone();
            }
        }
        for (s, art) in plan.scenes.iter_mut().zip(art_plan.scenes) {
            s.image_refs = art.image_refs;
            s.art = art.art;
        }
        if is_briefing {
            apply_briefing_post_rules(&mut plan, &assets, briefing_meta.as_ref());
        }
        let (ap, dur, warn) = sound?;
        if enable_tts && ap.is_none() && !preview {
            anyhow::bail!(
                "未能完成所选配音，请检查音色或重试。{}",
                warn.as_deref()
                    .unwrap_or("")
                    .split('，')
                    .next()
                    .unwrap_or("")
            );
        }
        let (audio_path, total_duration) = {
            warning = warn;
            compute_scene_sub_beats(&mut plan.scenes);
            let mastered = if let Some(ref narration_file) = ap {
                update_job(
                    job_id,
                    "audio",
                    "正在混音氛围配乐并执行 -14 LUFS 响度母带…",
                    0.34,
                );
                match crate::video_audio::mix_narration_with_soundbed(
                    &ffmpeg_bin,
                    narration_file,
                    &plan,
                    dur,
                    &work_dir,
                    Some(&state.subcast.data),
                ) {
                    Ok(mixed) => Some(mixed),
                    Err(_) => ap,
                }
            } else {
                ap
            };
            (mastered, dur)
        };

        (
            plan,
            assets,
            audio_path,
            total_duration,
            width,
            height,
            aspect_ratio,
            fps,
            show_subtitles,
            bilingual,
            ffmpeg_bin,
            None,
        )
    };

    mark(if is_reuse_mode {
        "prepare"
    } else {
        "production"
    });
    if cancel.load(Ordering::Relaxed) {
        return Err(anyhow!("已取消视频生成"));
    }
    let stage_html_path = work_dir.join("stage.html");
    if !studio {
        warning = design_stage(
            state,
            &resolved,
            job_id,
            &mut plan,
            &assets,
            &work_dir,
            &stage_html_path,
            StageBrief {
                width,
                height,
                duration: total_duration,
                aspect: aspect_ratio,
                voiced: audio_path.is_some(),
                subtitles: show_subtitles,
                bilingual,
                font: has_wenkai,
                exploration,
            },
            &mode,
            prior_raw_html,
            &refine_instruction,
            &prompt,
            (&source_text, &source_html),
            creative_hint,
            enable_vlm_critique,
            &cancel,
            warning,
        )
        .await?;
    }
    mark("stage");
    std::fs::write(
        work_dir.join("director_plan.json"),
        serde_json::to_vec_pretty(&plan)?,
    )?;
    std::fs::write(
        work_dir.join("assets.json"),
        serde_json::to_vec_pretty(&assets)?,
    )?;
    let spec_out = PersistedVideoSpec {
        aspect_ratio: aspect_ratio.to_string(),
        width,
        height,
        fps,
        total_duration,
        has_audio: audio_path.is_some(),
        audio_file_name: audio_path
            .as_ref()
            .and_then(|p| p.file_name())
            .and_then(|n| n.to_str())
            .map(String::from),
        show_subtitles,
        bilingual,
        has_wenkai,
    };
    // 区分主动静音与配音失败的预览。后者转高清时必须补录。
    let mut saved_spec = serde_json::to_value(&spec_out)?;
    saved_spec["narrationPending"] = json!(preview && enable_tts && audio_path.is_none());
    std::fs::write(
        work_dir.join("job_spec.json"),
        serde_json::to_vec_pretty(&saved_spec)?,
    )
    .context("无法保存视频参数，请检查磁盘空间")?;

    let output = output::VideoOutput {
        job_id,
        work_dir: &work_dir,
        ffmpeg: &ffmpeg_bin,
        spec: &spec_out,
        audio: audio_path.as_deref(),
        assets: &assets,
        studio,
        cancel: &cancel,
    };
    notes.extend(warning.take());
    output.render(&plan, &mut notes).await?;
    mark("render");
    let vision = enable_vlm_critique
        && resolved.provider.id != "deepseek"
        && !matches!(mode.as_str(), "manuscript" | "reframe");
    output
        .review(
            &mut plan,
            vision.then_some(&resolved),
            &source_url,
            &mut notes,
        )
        .await?;
    mark("review");
    if !notes.is_empty() {
        warning = Some(notes.join("；"));
    }
    // 成片验收后记录本次构图，供下一条片选型。
    append_style_history(
        &root,
        VideoStyleRecord {
            id: job_id.to_string(),
            title: plan.title.clone(),
            archetype: plan.archetype.clone(),
            color_mood: plan.color_mood.clone(),
            layout_metaphor: plan.layout_metaphor.clone(),
            created_at: chrono::Utc::now().timestamp(),
        },
    );

    let mp4_str = work_dir.join("video.mp4").to_string_lossy().into_owned();
    let poster_str = work_dir.join("poster.jpg").to_string_lossy().into_owned();
    let result = VideoJobResult {
        id: job_id.to_string(),
        title: plan.title.clone(),
        archetype: plan.archetype.clone(),
        color_mood: plan.color_mood.clone(),
        layout_metaphor: plan.layout_metaphor.clone(),
        mp4_path: mp4_str.clone(),
        mp4_url: format!("file://{mp4_str}"),
        poster_path: poster_str.clone(),
        poster_url: format!("file://{poster_str}"),
        stage_html_path: if studio {
            String::new()
        } else {
            stage_html_path.to_string_lossy().into_owned()
        },
        timings_ms: timings,
        kit_path: work_dir.join("kit").to_string_lossy().into_owned(),
        scenes: plan.scenes.iter().map(|s| s.headline.clone()).collect(),
        production_mode: if preview {
            "preview"
        } else if studio {
            "studio"
        } else {
            "custom"
        }
        .into(),
        primary_lang: languages.0,
        secondary_lang: languages.1,
        aspect_ratio: aspect_ratio.to_string(),
        width,
        height,
        fps,
        duration_sec: (total_duration * 10.0).round() / 10.0,
        has_audio: audio_path.is_some(),
        bilingual,
        provider: resolved.provider.id.clone(),
        model: resolved.provider.model.clone(),
        elapsed_ms: started.elapsed().as_millis() as u64,
        warning,
    };

    std::fs::write(
        work_dir.join("meta.json"),
        serde_json::to_vec_pretty(&result)?,
    )?;
    std::fs::remove_file(work_dir.join(".pending"))?;

    Ok(result)
}
