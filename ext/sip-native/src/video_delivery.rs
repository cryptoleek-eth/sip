/**
 * [INPUT]: video_gen 提供成片和分镜。video_captions 提供字幕原文与整组译文的配对结果。
 * [OUTPUT]: deliver 导出单片 DESIGN.md、带时间的分镜脚本和发布材料，检查音视频流。
 * [POS]: 成片落盘后统一验收与交付，覆盖两种渲染器。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use crate::video_prompt::{ReviewFrames, VideoAssetMeta, VideoDirectorPlan};
use anyhow::{Result, ensure};
use std::{fs, path::Path, process::Command};
fn time(t: f64) -> String {
    let n = (t * 1000.).round() as u64;
    format!(
        "{:02}:{:02}:{:02},{:03}",
        n / 3600000,
        n / 60000 % 60,
        n / 1000 % 60,
        n % 1000
    )
}
// 从实际分镜生成创作记录，复用与换画幅不另调模型。
fn production_notes(plan: &VideoDirectorPlan) -> (String, String) {
    use std::fmt::Write;
    let mut design = format!("# {}\n\n{}\n\n", plan.title, plan.insight);
    for (name, value) in [
        ("叙事", &plan.archetype),
        ("视觉母题", &plan.layout_metaphor),
        ("美术与镜头", &plan.visual_direction),
        ("色彩剧本", &plan.color_mood),
        ("声音", &plan.audio_mood),
        ("封面镜头", &plan.hero_scene_id),
    ] {
        if !value.trim().is_empty() {
            let _ = writeln!(design, "## {name}\n\n{value}\n");
        }
    }
    if !plan.concepts.is_empty() {
        let _ = writeln!(design, "## 入选方案与备选\n");
        for c in &plan.concepts {
            let _ = writeln!(design, "- {c}");
        }
    }
    let mut board = format!("# {} · 分镜脚本\n\n", plan.title);
    design.push_str("\n## 分镜用色与调度\n\n");
    for original in &plan.scenes {
        let mut shot = original.clone();
        shot.resolve_design(&plan.color_script);
        let _ = writeln!(
            design,
            "### {} · {}\n\n{}\n",
            shot.id, shot.headline, shot.visual_beat
        );
        if let Some(obj) = shot.design.as_object() {
            for (key, label) in [
                ("bg", "底色"),
                ("fg", "文字"),
                ("accent", "主色"),
                ("second", "辅色"),
                ("finish", "质感"),
                ("font", "字体"),
                ("layout", "构图"),
                ("camera", "运镜"),
            ] {
                if let Some(v) = obj.get(key).and_then(serde_json::Value::as_str) {
                    let _ = writeln!(design, "- {label} `{v}`");
                }
            }
        }
        let _ = writeln!(
            board,
            "## {} – {} · {}\n\n{}\n\n{}\n",
            time(shot.start_sec),
            time(shot.end_sec),
            shot.headline,
            shot.visual_beat,
            shot.narration
        );
        if !shot.subtitle_secondary.is_empty() {
            let _ = writeln!(board, "{}\n", shot.subtitle_secondary);
        }
        let _ = writeln!(
            board,
            "依据与素材  {}\n",
            shot.sources
                .iter()
                .chain(&shot.image_refs)
                .cloned()
                .collect::<Vec<_>>()
                .join(" · ")
        );
        design.push('\n');
    }
    (design, board)
}

fn subtitles(plan: &VideoDirectorPlan, voiced: bool, bilingual: bool) -> String {
    use std::fmt::Write;
    let mut srt = String::new();
    let mut number = 0;
    for (i, scene) in plan.scenes.iter().enumerate() {
        let cue = crate::video_captions::cue(scene, voiced, i + 1 == plan.scenes.len(), bilingual);
        let mut append = |start: f64, end: f64, primary: &str, translation: &str| {
            number += 1;
            let _ = writeln!(
                srt,
                "{number}\n{} --> {}\n{}",
                time(start),
                time(end),
                primary.trim()
            );
            if !translation.trim().is_empty() {
                let _ = writeln!(srt, "{}", translation.trim());
            }
            srt.push('\n');
        };
        // 双语按整句合并主字幕。同一问句的译文只出现一次。
        // 旧稿的长译文若没有对应主语句切点，保留原镜区间。
        if !cue.translation.is_empty() {
            let Some(mut indices) = cue.translation_starts() else {
                append(
                    scene.start_sec,
                    scene.end_sec,
                    &scene.narration,
                    &scene.subtitle_secondary,
                );
                continue;
            };
            indices.push(cue.parts.len());
            for (range, line) in indices.windows(2).zip(&cue.translation) {
                let text = cue.parts[range[0]..range[1]]
                    .iter()
                    .map(|p| p.original.as_str())
                    .collect::<String>();
                let end = cue
                    .parts
                    .get(range[1])
                    .map_or(scene.end_sec, |p| scene.start_sec + p.at * cue.speech);
                append(
                    scene.start_sec + line.at * cue.speech,
                    end,
                    &text,
                    &line.original,
                );
            }
        } else {
            for (j, part) in cue.parts.iter().enumerate() {
                let end = cue
                    .parts
                    .get(j + 1)
                    .map_or(scene.end_sec, |p| scene.start_sec + p.at * cue.speech);
                append(
                    scene.start_sec + part.at * cue.speech,
                    end,
                    &part.original,
                    "",
                );
            }
        }
    }
    srt
}

pub fn deliver(
    work: &Path,
    ffmpeg: &Path,
    plan: &VideoDirectorPlan,
    assets: &[VideoAssetMeta],
    source: &str,
    has_audio: bool,
    bilingual: bool,
    notes: &mut Vec<String>,
) -> Result<()> {
    let kit = work.join("kit");
    fs::create_dir_all(&kit)?;
    let (design, script) = production_notes(plan);
    fs::write(kit.join("DESIGN.md"), design)?;
    fs::write(kit.join("script.md"), script)?;
    let video = work.join("video.mp4");
    let srt = subtitles(plan, has_audio, bilingual);
    let mut credits = format!("# {}\n\n[S] {source}\n\n", plan.title);
    let mut narration = String::new();
    for (i, s) in plan.scenes.iter().enumerate() {
        credits.push_str(&format!(
            "{}. {} · {} · {}\n\n",
            i + 1,
            s.headline,
            s.sources.join(", "),
            s.image_refs.join(", ")
        ));
        narration.push_str(&format!("{}\n\n", s.narration));
    }
    for a in assets {
        if plan.scenes.iter().any(|s| s.image_refs.contains(&a.id)) {
            credits.push_str(&format!("{} · {}\n\n", a.id, a.caption));
            if a.id.starts_with("img_") {
                notes.push(format!("请核对原文配图 {} 的转载许可", a.id));
            }
        }
    }
    for name in ["images.txt", "research.md"] {
        if let Ok(extra) = fs::read_to_string(work.join(name)) {
            credits.push_str(&extra);
        }
    }
    if let Ok(ref_list) = fs::read_to_string(work.join("reference_list.md")) {
        if !ref_list.trim().is_empty() {
            let _ = fs::write(kit.join("reference_list.md"), &ref_list);
        }
    }
    fs::write(kit.join("sources.md"), credits)?;
    fs::write(kit.join("narration.txt"), narration)?;
    fs::write(kit.join("subtitles.srt"), srt)?;
    let mut copy = format!("# {}\n\n{}\n\n", plan.title, plan.insight);
    for (key, title) in [
        ("xhs", "小红书"),
        ("douyin", "抖音"),
        ("channels", "视频号"),
        ("x", "X / Twitter"),
        ("bilibili", "B站 / YouTube"),
    ] {
        if let Some(c) = plan.social[key].as_str() {
            copy.push_str(&format!("## {title}\n\n{c}\n\n"));
        }
    }
    if let Some(tags) = plan.social["tags"].as_array() {
        for t in tags.iter().filter_map(|t| t.as_str()) {
            copy.push_str(&format!("#{} ", t.trim_start_matches('#')));
        }
    }
    fs::write(kit.join("social.md"), copy)?;
    let mut report = fs::read_to_string(work.join("review.md"))?;
    report.push_str("分镜来源标记与画面抽检不等于事实和权利审核。发布前请核对原始材料。\n\n");
    for note in notes.iter() {
        report.push_str(&format!("- {note}\n"));
    }
    report.push_str(
        "\n## 修改旁白和字幕\n\n打开 `storyboard.json`，找到要修改的镜头。\n\n\
         - 原生视频的主字幕和导出的 SRT 主字幕跟随旁白。请修改 `narration`，单改 `subtitlePrimary` 不会更新它们。\n\
         - 如果使用双语字幕，请同时更新 `subtitleSecondary`，让译文与旁白一致。\n\n\
         保存文件后，在原视频卡片中选择「应用分镜稿」。\n",
    );
    fs::write(kit.join("review.md"), report)?;
    fs::copy(work.join("contact_sheet.jpg"), kit.join("frames.jpg"))?;
    fs::copy(work.join("poster.jpg"), kit.join("cover.jpg"))?;
    fs::copy(work.join("director_plan.json"), kit.join("storyboard.json"))?;
    let mut cmd = Command::new(ffmpeg);
    cmd.args(["-hide_banner", "-v", "error", "-xerror", "-i"])
        .arg(&video)
        .args(["-map", "0:v:0"]);
    if has_audio {
        cmd.args(["-map", "0:a:0"]);
    }
    let out = cmd.args(["-c", "copy", "-f", "null", "-"]).output()?;
    ensure!(
        out.status.success(),
        "音视频流验收失败：{}",
        String::from_utf8_lossy(&out.stderr)
    );
    Ok(())
}

// 从最终编码流取样，片头片尾与镜头中点使用同一时间轴。
pub fn inspect(
    work: &Path,
    ffmpeg: &Path,
    plan: &VideoDirectorPlan,
    has_audio: bool,
) -> Result<Vec<usize>> {
    let n = plan.scenes.len();
    ensure!(n > 0, "无法审阅空影片");
    let cols = n.min(4);
    let rows = n.div_ceil(cols);
    let mut expr = String::new();
    for (i, at) in ReviewFrames::encoded(plan).times.into_iter().enumerate() {
        if i > 0 {
            expr.push('+')
        }
        expr.push_str(&format!("eq(selected_n,{i})*gte(t,{at:.4})"));
    }
    let path = work.join("contact_sheet.jpg");
    let mut cmd = Command::new(ffmpeg);
    cmd.args(["-hide_banner", "-nostdin", "-xerror", "-y"]);
    #[cfg(target_os = "macos")]
    cmd.args(["-hwaccel", "videotoolbox"]);
    cmd.arg("-i")
        .arg(work.join("video.mp4"))
        .args([
            "-an",
            "-vf",
            &format!("select='{expr}',scale=288:-2,tile={cols}x{rows}"),
            "-frames:v",
            "1",
            "-q:v",
            "3",
        ])
        .arg(&path);
    if has_audio {
        cmd.args(["-vn", "-af", "volumedetect", "-f", "null", "-"]);
    }
    let out = cmd.output()?;
    ensure!(
        out.status.success() && path.is_file(),
        "成片解码或画面抽检失败"
    );
    let sheet = image::open(path)?.to_luma8();
    let (w, h) = (sheet.width() / cols as u32, sheet.height() / rows as u32);
    let mut bad = Vec::new();
    for i in 0..n {
        let x = (i % cols) as u32 * w;
        let y = (i / cols) as u32 * h;
        let mut min = 255;
        let mut max = 0;
        for row in y..y + h {
            for col in (x..x + w).step_by(3) {
                let p = sheet.get_pixel(col, row)[0];
                min = min.min(p);
                max = max.max(p);
            }
        }
        if max - min < 9 {
            bad.push(i)
        }
    }
    let log = String::from_utf8_lossy(&out.stderr);
    let mut report = format!("# 成片检查\n\n已解码，按时间顺序抽查 {n} 个镜头中点。\n\n");
    if has_audio {
        let peak = log
            .split("max_volume: ")
            .nth(1)
            .and_then(|s| s.split_whitespace().next())
            .and_then(|x| x.parse::<f64>().ok());
        if let Some(db) = peak {
            ensure!(db > -60., "音轨接近静音，请检查配音服务");
            report.push_str(&format!("音轨峰值 {db:.1} dBFS。\n\n"));
        }
    }
    fs::write(work.join("review.md"), report)?;
    Ok(bad)
}

#[cfg(test)]
mod tests {
    #[test]
    fn notes_follow_the_shot_instead_of_the_default() {
        let plan = serde_json::from_value(serde_json::json!({
            "title":"日落", "colorScript":{"bg":"#123456","font":"hand"},
            "scenes":[{"id":"a", "design":{"bg":"#abcdef"},"narration":"看太阳。","endSec":1.25,"sources":["S"]}]
        })).unwrap();
        let (design, script) = super::production_notes(&plan);
        assert!(design.contains("#abcdef") && design.contains("hand"));
        assert!(script.contains("00:00:01,250") && script.contains("看太阳。"));
    }
    #[test]
    fn srt_preserves_punctuation_and_respects_measured_starts() {
        let mut plan = super::VideoDirectorPlan::default();
        plan.scenes.push(crate::video_prompt::VideoScene {
            narration: "先别急着说这是滤镜。火星的太阳落下时，周围真的会泛蓝。".into(),
            spoken_at: vec![
                0., 0.16, 0.32, 0.4, 0.48, 0.64, 0.72, 0.8, 0.96, 1.68, 1.76, 1.92, 2., 2.08, 2.24,
                2.32, 2.48, 3.04, 3.2, 3.28, 3.36, 3.44, 3.52, 3.76,
            ],
            end_sec: 5.02,
            subtitle_secondary: "A blue sunset.".into(),
            ..Default::default()
        });
        let single = super::subtitles(&plan, true, false);
        assert!(single.contains("00:00:01,680 --> 00:00:03,040\n火星的太阳落下时，"));
        assert!(single.ends_with("00:00:05,020\n周围真的会泛蓝。\n\n"));
        let dual = super::subtitles(&plan, true, true);
        assert_eq!(dual.matches("-->").count(), 1);
        assert!(dual.ends_with("周围真的会泛蓝。\nA blue sunset.\n\n"));
    }

    #[test]
    fn srt_releases_translated_question_at_the_turn_in_narration() {
        let mut plan = super::VideoDirectorPlan::default();
        plan.scenes.push(crate::video_prompt::VideoScene {
            narration: "可股票跌了，客户就不用软件了吗？这次对谈，找到了订单来了的创始人爱翔。"
                .into(),
            subtitle_primary: "估值跌了，客户还需要软件吗？".into(),
            subtitle_secondary: "If valuations fall, do customers still need the software?".into(),
            start_sec: 36.84,
            end_sec: 44.88,
            ..Default::default()
        });
        let srt = super::subtitles(&plan, false, true);
        assert!(srt.contains("00:00:36,840 --> 00:00:40,515\n可股票跌了，客户就不用软件了吗？\nIf valuations fall, do customers still need the software?"));
        assert!(srt.ends_with(
            "00:00:40,515 --> 00:00:44,880\n这次对谈，找到了订单来了的创始人爱翔。\n\n"
        ));
    }

    #[test]
    fn srt_carry() {
        assert_eq!(super::time(59.9999), "00:01:00,000");
    }
}
