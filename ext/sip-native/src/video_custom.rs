/**
 * [INPUT]: StageBrief 绑定画幅、配音、字幕和创意偏好。WebKit 提供可见文字。
 * [OUTPUT]: design_stage 生成、检查并修复离线 HTML。重绘只给成片写入本次风格名。
 * [POS]: StagePreview 复检补画和故障时刻。只将所选稿的角标配色写入录制页。原稿保持可编辑。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use super::*;

pub(super) struct StagePreview<'a> {
    pub plan: &'a VideoDirectorPlan,
    pub assets: &'a [VideoAssetMeta],
    pub dir: &'a Path,
    pub path: &'a Path,
    pub width: u32,
    pub height: u32,
    pub duration: f64,
    pub subtitles: bool,
    pub bilingual: bool,
    pub font: bool,
    pub voiced: bool,
    pub cancel: &'a AtomicBool,
}

impl StagePreview<'_> {
    fn safe(&self) -> u32 {
        crate::video_stage_runtime::bottom_safe_px(
            self.width,
            self.height,
            self.subtitles,
            self.bilingual,
        )
    }

    pub fn save(&self, raw: &str) -> Result<()> {
        self.save_with_inks(raw, &[])
    }

    pub fn save_with_inks(&self, raw: &str, inks: &[Value]) -> Result<()> {
        if self.cancel.load(Ordering::Relaxed) {
            return Err(anyhow!("已取消视频生成"));
        }
        let html = wrap_stage_html_with_runtime(
            raw,
            self.plan,
            self.assets,
            self.width,
            self.height,
            self.duration,
            self.subtitles,
            self.bilingual,
            self.font,
            self.voiced,
            inks,
        );
        std::fs::write(self.path, html).context("写入视频舞台 HTML 失败")
    }

    pub async fn check(
        &self,
        raw: &str,
        frames: &ReviewFrames,
        sheet: Option<PathBuf>,
    ) -> Result<Option<StageAudit>> {
        self.save(raw)?;
        let mut report = audit_stage_html(
            self.path.to_owned(),
            self.dir.to_owned(),
            self.width,
            self.height,
            frames,
            self.safe(),
            sheet,
        )
        .await;
        if let Some(audit) = &mut report {
            audit.compare(self.plan);
        }
        Ok(report)
    }

    // 只能在完整原稿上合并补画镜号。避免多次补画叠加画布或丢失上次修复。
    pub async fn repair_shots(
        &self,
        raw: &str,
        failed: &[usize],
        fault_time: Option<f64>,
        compare_to: Option<&StageAudit>,
    ) -> Result<Option<(String, StageAudit)>> {
        let before = self.dir.join("stage_before_local.html");
        let count = self.plan.scenes.len();
        let Some((indices, prior)) = merge_repairs(raw, failed, count) else {
            return Ok(None);
        };
        if indices.len() == count && compare_to.is_none() {
            return Ok(None);
        }
        let draw = |original: &str, shots: &[usize]| {
            crate::video_stage_runtime::illustrate(
                original,
                self.plan,
                self.assets,
                self.width,
                self.height,
                Some(shots),
            )
        };
        let saved;
        let original = if prior.is_empty() {
            raw
        } else {
            let Ok(original) = std::fs::read_to_string(&before) else {
                return Ok(None);
            };
            if draw(&original, &prior) != raw {
                return Ok(None);
            }
            saved = original;
            &saved
        };
        let candidate = draw(original, &indices);
        let mut frames = ReviewFrames::stage(self.plan);
        frames.times.extend(fault_time);
        if let Some(checked) = self.check(&candidate, &frames, None).await?
            && !checked.fatal
            && compare_to.is_none_or(|original| original.accepts(&checked, false))
        {
            if prior.is_empty() {
                std::fs::write(before, original).context("保留补画前舞台失败")?;
            }
            // 录制中途补画通过后，下一步会直接重录当前页面。
            if fault_time.is_some() && !checked.inks.is_empty() {
                self.save_with_inks(&candidate, &checked.inks)?;
            }
            return Ok(Some((candidate, checked)));
        }
        self.save(raw)?;
        Ok(None)
    }

    // 只在新建任务的原稿存在疑点时补采。没有新增模型调用。
    pub async fn verify_shots(
        &self,
        raw: &mut String,
        audit: &mut StageAudit,
        evidence: (&str, &str, &str),
    ) -> Result<Option<String>> {
        if audit.fatal || audit.questions.is_empty() {
            return Ok(None);
        }
        let samples = ReviewFrames {
            times: self
                .plan
                .scenes
                .iter()
                .flat_map(|s| {
                    [0.30, 0.87].map(|phase| s.start_sec + (s.end_sec - s.start_sec) * phase)
                })
                .collect(),
            indices: vec![],
        };
        // 上一版修订可能被否决。重新写入已选定的原稿。
        self.save(raw)?;
        let Some(probes) = audit_stage_html(
            self.path.to_owned(),
            self.dir.to_owned(),
            self.width,
            self.height,
            &samples,
            self.safe(),
            None,
        )
        .await
        else {
            return Ok(None);
        };
        let (text, html, prompt) = evidence;
        let selected = audit.confirmed(&probes, self.plan, &format!("{text}\n{html}\n{prompt}"));
        if let Some((candidate, checked)) =
            self.repair_shots(raw, &selected, None, Some(audit)).await?
        {
            *raw = candidate;
            *audit = checked;
            let numbers = selected
                .iter()
                .map(|i| (i + 1).to_string())
                .collect::<Vec<_>>()
                .join("、");
            Ok(Some(format!("已按分镜补画第 {numbers} 镜，请复核标注")))
        } else {
            Ok(None)
        }
    }
}

// data-shots 仅属于本机绘制层。旧稿没有镜号或整片已在用内置舞台时不再叠加。
fn merge_repairs(raw: &str, failed: &[usize], count: usize) -> Option<(Vec<usize>, Vec<usize>)> {
    if failed.is_empty() || failed.len() > count {
        return None;
    }
    let prior: Vec<usize> = if raw.contains("sip-local-illustration") {
        let (_, attrs) = raw.split_once(r#"<script id="sip-local-illustration" data-shots=""#)?;
        serde_json::from_str(attrs.split_once('"')?.0).ok()?
    } else {
        Vec::new()
    };
    if failed.iter().any(|i| prior.contains(i)) {
        return None;
    }
    let mut all = prior.clone();
    all.extend_from_slice(failed);
    all.sort_unstable();
    all.dedup();
    all.iter().all(|&i| i < count).then_some((all, prior))
}

#[allow(clippy::too_many_arguments)]
pub(super) async fn design_stage(
    state: &SipState,
    resolved: &settings::ResolvedProvider,
    job_id: &str,
    plan: &mut VideoDirectorPlan,
    assets: &[VideoAssetMeta],
    work_dir: &Path,
    stage_html_path: &Path,
    brief: StageBrief<'_>,
    mode: &str,
    prior_raw_html: Option<String>,
    refine_instruction: &str,
    prompt: &str,
    source: (&str, &str),
    creative_hint: &str,
    enable_vlm_critique: bool,
    cancel: &Arc<AtomicBool>,
    warning: Option<String>,
) -> Result<Option<String>> {
    let (width, height, total_duration) = (brief.width, brief.height, brief.duration);
    let bottom_safe_px = brief.safe();
    let (stage_system, stage_user, stage_label) = if mode == "refine"
        && let Some(existing) = prior_raw_html.as_deref()
    {
        let instr = match (refine_instruction.is_empty(), prompt.is_empty()) {
            (false, _) => refine_instruction,
            (true, false) => prompt,
            (true, true) => "优化排版层次、放大核心字号并增强动效节奏",
        };
        update_job(job_id, "stage", "正在按你的精修指令微调视觉舞台…", 0.36);
        let (s, u) = build_stage_refine_prompts(
            existing,
            instr,
            plan,
            width,
            height,
            total_duration,
            bottom_safe_px,
        );
        (s, u, "正在按精修指令微调动态舞台代码".to_string())
    } else {
        let restyle = mode == "restyle";
        if restyle {
            StageBrief::record_restyle(plan, creative_hint);
        }
        let message = if restyle {
            "正在复用配音轨，换一套全新视觉风格重绘舞台…"
        } else {
            "正在设计画面与镜头衔接…"
        };
        update_job(job_id, "stage", message, 0.38);
        let (s, u) = brief.prompts(plan, assets, creative_hint, restyle);
        (s, u, "正在编写动态舞台代码".to_string())
    };

    let stage_user = if mode == "refine" && prior_raw_html.is_none() {
        format!("{stage_user}\n用户的精修要求：{refine_instruction}")
    } else {
        stage_user
    };
    let stage_raw = run_video_llm(
        state,
        &resolved,
        job_id,
        "stage",
        &stage_label,
        (0.38, 0.58),
        &format!("video-stage:{job_id}"),
        &stage_system,
        &stage_user,
        12000,
        false,
        &cancel,
    )
    .await;

    let mut notes: Vec<_> = warning.into_iter().collect();
    let proposed = match stage_raw {
        Ok(raw) => extract_html_document(&raw),
        Err(e) if !cancel.load(Ordering::Relaxed) => {
            notes.push(format!("定制舞台生成中断（{e}）"));
            None
        }
        Err(e) => return Err(e),
    };
    let preview = StagePreview {
        plan,
        assets,
        dir: work_dir,
        path: stage_html_path,
        width,
        height,
        duration: total_duration,
        subtitles: brief.subtitles,
        bilingual: brief.bilingual,
        font: brief.font,
        voiced: brief.voiced,
        cancel,
    };
    let frames = ReviewFrames::stage(plan);
    let mut selected = None;
    if let Some(mut raw) = proposed {
        let sheet = enable_vlm_critique.then(|| work_dir.join("contact_sheet.jpg"));
        if let Some(mut audit) = preview.check(&raw, &frames, sheet.clone()).await? {
            let mut vision = vec![];
            if !audit.fatal
                && !cancel.load(Ordering::Relaxed)
                && let Some(path) = sheet.filter(|p| p.is_file())
            {
                update_job(job_id, "stage", "正在对照旁白检查镜头画面…", 0.58);
                vision = critique_contact_sheet_with_vlm(
                    resolved,
                    &path,
                    plan,
                    &frames,
                    width,
                    height,
                    bottom_safe_px,
                )
                .await;
            }
            // 只复用已有的单次修订。单帧疑点不能单独触发额外推理。
            if (!audit.issues.is_empty() || !vision.is_empty()) && !cancel.load(Ordering::Relaxed) {
                let issues: Vec<_> = audit
                    .issues
                    .iter()
                    .chain(&vision)
                    .chain(&audit.questions)
                    .cloned()
                    .collect();
                update_job(job_id, "stage", "正在修订舞台并复检各镜头…", 0.59);
                let (system, user) =
                    build_stage_repair_prompts(&raw, &issues, plan, width, height, bottom_safe_px);
                let response = run_video_llm(
                    state,
                    resolved,
                    job_id,
                    "stage",
                    "正在修订舞台画面",
                    (0.59, 0.62),
                    &format!("video-stage:{job_id}"),
                    &system,
                    &user,
                    12000,
                    false,
                    cancel,
                )
                .await;
                if let Some(candidate) = response.ok().and_then(|s| extract_html_document(&s))
                    && let Some(review) = preview.check(&candidate, &frames, None).await?
                    && audit.accepts(&review, !vision.is_empty())
                {
                    raw = candidate;
                    audit = review;
                } else if !audit.fatal {
                    notes.push("舞台修订未通过复检，已保留原稿".into());
                    notes.extend(vision.into_iter().take(1));
                }
            }
            if audit.fatal
                && let Some((repaired, checked)) = preview
                    .repair_shots(&raw, &audit.failed, None, None)
                    .await?
            {
                let ids = audit
                    .failed
                    .iter()
                    .map(|i| (i + 1).to_string())
                    .collect::<Vec<_>>()
                    .join("、");
                notes.push(format!("已单独补画无法显示的第 {ids} 镜，请复核抽帧"));
                raw = repaired;
                audit = checked;
            }
            if !audit.fatal {
                if mode == "create"
                    && let Some(note) = preview
                        .verify_shots(&mut raw, &mut audit, (source.0, source.1, prompt))
                        .await?
                {
                    notes.push(note);
                }
                notes.extend(audit.issues.into_iter().chain(audit.questions).take(3));
                selected = Some((raw, audit.inks));
            } else {
                notes.push(format!("定制舞台无法播放（{}）", audit.issues.join("、")));
            }
        } else {
            // 预检超时不代表原稿损坏。录制仍会逐帧检查脚本异常。
            notes.push("未完成舞台预检".into());
            selected = Some((raw, vec![]));
        }
    } else if notes.is_empty() {
        notes.push("定制舞台代码不完整".into());
    }

    if selected.is_none()
        && let Some(prior) = prior_raw_html
        && let Some(audit) = preview.check(&prior, &frames, None).await?
        && !audit.fatal
    {
        notes.push("已保留上次可播放的舞台".into());
        selected = Some((prior, audit.inks));
    }
    if cancel.load(Ordering::Relaxed) {
        return Err(anyhow!("已取消视频生成"));
    }
    let (raw, inks) = selected.unwrap_or_else(|| {
        notes.push("已改用内置动态舞台".into());
        (
            build_fallback_stage_html(plan, assets, width, height),
            vec![],
        )
    });
    preview.save_with_inks(&raw, &inks)?;
    std::fs::write(work_dir.join("raw_stage.html"), raw).context("保存可精修的舞台原稿失败")?;
    Ok((!notes.is_empty()).then(|| notes.join("；")))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn local_recovery_keeps_existing_corrections_and_never_stacks_fallbacks() {
        let raw = crate::video_stage_runtime::illustrate(
            "<body></body>",
            &VideoDirectorPlan::default(),
            &[],
            1080,
            1920,
            Some(&[1, 2]),
        );
        assert_eq!(
            merge_repairs(&raw, &[4, 0], 6),
            Some((vec![0, 1, 2, 4], vec![1, 2]))
        );
        assert_eq!(merge_repairs("clean", &[2], 3), Some((vec![2], vec![])));
        assert!(merge_repairs(&raw, &[1], 6).is_none());
        assert!(merge_repairs(&raw, &[6], 6).is_none());
        assert_eq!(merge_repairs("clean", &[0], 1), Some((vec![0], vec![])));
        assert!(merge_repairs("sip-local-illustration", &[0], 3).is_none());
        assert!(merge_repairs("clean", &[], 3).is_none());
    }
}
