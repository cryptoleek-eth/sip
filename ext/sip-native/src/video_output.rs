/**
 * [INPUT]: video_pipeline 确定的分镜、素材、配音、画幅和渲染模式。
 * [OUTPUT]: VideoOutput 录制成片，检查画面与音轨，再交付字幕和文案。
 * [POS]: 自由舞台优先保留其他镜头。局部修复再失败才替换全片。原生分镜按镜复检。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use super::*;

pub(super) struct VideoOutput<'a> {
    pub job_id: &'a str,
    pub work_dir: &'a Path,
    pub ffmpeg: &'a Path,
    pub spec: &'a PersistedVideoSpec,
    pub audio: Option<&'a Path>,
    pub assets: &'a [VideoAssetMeta],
    pub studio: bool,
    pub cancel: &'a Arc<AtomicBool>,
}

impl VideoOutput<'_> {
    fn check_cancel(&self) -> Result<()> {
        anyhow::ensure!(!self.cancel.load(Ordering::Relaxed), "已取消视频生成");
        Ok(())
    }

    pub async fn render(&self, plan: &VideoDirectorPlan, notes: &mut Vec<String>) -> Result<()> {
        self.check_cancel()?;
        update_job(self.job_id, "rendering", "正在合成画面和音轨…", 0.50);
        #[cfg(target_os = "macos")]
        if self.studio {
            return self.native(plan, false).await;
        }
        let s = self.spec;
        let stage = self.work_dir.join("stage.html");
        let record = || {
            render_stage_to_mp4(
                self.ffmpeg.to_owned(),
                stage.clone(),
                self.work_dir.to_owned(),
                self.work_dir.join("poster.jpg"),
                self.audio.map(Path::to_owned),
                self.work_dir.join("video.mp4"),
                s.width,
                s.height,
                s.fps,
                s.total_duration,
                compute_hero_poster_time_sec(plan, s.total_duration),
                self.job_id.to_owned(),
                self.cancel.clone(),
            )
        };
        let preview = StagePreview {
            plan,
            assets: self.assets,
            dir: self.work_dir,
            path: &stage,
            width: s.width,
            height: s.height,
            duration: s.total_duration,
            subtitles: s.show_subtitles,
            bilingual: s.bilingual,
            font: s.has_wenkai,
            voiced: s.has_audio,
            cancel: self.cancel,
        };
        let raw_path = self.work_dir.join("raw_stage.html");
        let mut result = record().await;
        // 只有带帧号的脚本错误能定位到某一镜。文件、编码或取消错误原样返回。
        if let Err(error) = &result
            && let Some(fault) = error.downcast_ref::<SeekFailure>()
            && let Some(index) = plan
                .scenes
                .iter()
                .position(|s| s.start_sec <= fault.time && fault.time < s.end_sec)
            && let Ok(raw) = std::fs::read_to_string(&raw_path)
            && let Some((repaired, _)) = preview
                .repair_shots(&raw, &[index], Some(fault.time), None)
                .await?
        {
            self.check_cancel()?;
            let number = index + 1;
            update_job(
                self.job_id,
                "rendering",
                &format!("正在补画第 {number} 镜，保留其余画面…"),
                0.62,
            );
            std::fs::write(&raw_path, repaired)?;
            let note = format!("{error}，已单独补画第 {number} 镜，请复核抽帧");
            result = record().await;
            if result.is_ok() {
                notes.push(note);
            }
        }
        let adjusted = match result {
            Err(error) if error.to_string().starts_with("舞台脚本异常") => {
                self.check_cancel()?;
                update_job(
                    self.job_id,
                    "rendering",
                    "转场出现脚本错误，正在按原稿重新合成…",
                    0.62,
                );
                let raw = build_fallback_stage_html(plan, self.assets, s.width, s.height);
                preview.save(&raw)?;
                std::fs::write(raw_path, raw)?;
                notes.push(format!("{error}，已使用内置动态舞台"));
                record().await
            }
            result => result,
        }?;
        if adjusted > 0 {
            notes.push(format!(
                "已在同一镜头内修复 {adjusted} 帧画面，字幕与声音时间不变"
            ));
        }
        Ok(())
    }

    #[cfg(target_os = "macos")]
    async fn native(&self, plan: &VideoDirectorPlan, repair: bool) -> Result<()> {
        let id = self.job_id.to_owned();
        let s = self.spec;
        crate::video_studio::render(
            self.work_dir,
            self.ffmpeg,
            plan,
            self.assets,
            self.audio,
            s.width,
            s.height,
            s.fps,
            s.show_subtitles,
            s.bilingual,
            self.cancel.clone(),
            move |p| {
                if !repair {
                    update_job(&id, "rendering", "正在合成原生镜头…", 0.50 + 0.42 * p);
                }
            },
        )
        .await
    }

    pub async fn review(
        &self,
        plan: &mut VideoDirectorPlan,
        vision: Option<&settings::ResolvedProvider>,
        source_url: &str,
        notes: &mut Vec<String>,
    ) -> Result<()> {
        self.check_cancel()?;
        update_job(
            self.job_id,
            "review",
            "正在验收成片并整理字幕、来源和发布文案…",
            0.94,
        );
        let inspect = |p: &VideoDirectorPlan| {
            crate::video_delivery::inspect(self.work_dir, self.ffmpeg, p, self.spec.has_audio)
        };
        let mut defects = inspect(plan)?;
        if self.studio
            && let Some(provider) = vision
        {
            let concerns = critique_contact_sheet_with_vlm(
                provider,
                &self.work_dir.join("contact_sheet.jpg"),
                plan,
                &ReviewFrames::encoded(plan),
                self.spec.width,
                self.spec.height,
                self.spec.height / 5,
            )
            .await;
            for issue in concerns {
                let number = issue.split_once('#').and_then(|(_, s)| {
                    s.chars()
                        .take_while(char::is_ascii_digit)
                        .collect::<String>()
                        .parse::<usize>()
                        .ok()
                });
                if let Some(n) = number.filter(|&n| n > 0 && n <= plan.scenes.len()) {
                    defects.push(n - 1);
                } else {
                    notes.push(issue);
                }
            }
        }
        self.check_cancel()?;
        #[cfg(target_os = "macos")]
        if self.studio && !defects.is_empty() {
            defects.sort_unstable();
            defects.dedup();
            update_job(self.job_id, "review", "正在修复有问题的镜头…", 0.96);
            for &index in &defects {
                let shot = &mut plan.scenes[index];
                shot.art = Value::Null;
                shot.design = Value::Null;
                shot.shot = if shot.image_refs.is_empty() {
                    shot.design = json!({"layout":"type"});
                    "opener"
                } else {
                    "photo"
                }
                .into();
            }
            self.native(plan, true).await?;
            std::fs::write(
                self.work_dir.join("director_plan.json"),
                serde_json::to_vec_pretty(&plan)?,
            )?;
            notes.push(format!("已重新构图 {} 个镜头，请复核抽帧", defects.len()));
            defects = inspect(plan)?;
        }
        anyhow::ensure!(
            defects.is_empty(),
            "检测到空白画面，请重做对应分镜：{:?}",
            defects.iter().map(|i| i + 1).collect::<Vec<_>>()
        );
        self.check_cancel()?;
        crate::video_delivery::deliver(
            self.work_dir,
            self.ffmpeg,
            plan,
            self.assets,
            source_url,
            self.spec.has_audio,
            self.spec.bilingual,
            notes,
        )
    }
}
