/**
 * [INPUT]: video_stage_audit.js 提取舞台文字。video_prompt 给出原稿。
 * [OUTPUT]: StageAudit 区分失败采样、布局问题与待核实的日期和计量标注。角标配色独立交给画布。
 * [POS]: video_custom 对疑点补采两帧。原文支持或仅一帧缺字时保留原作。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use super::{Lazy, Regex, VideoDirectorPlan, VideoScene};
use serde::Deserialize;

#[derive(Debug, Default, Deserialize)]
pub(super) struct StageAudit {
    pub fatal: bool,
    pub issues: Vec<String>,
    #[serde(default)]
    pub failed: Vec<usize>,
    // 配色只在本稿的预检和录制脚本之间传递，不触发修订请求。
    #[serde(default)]
    pub inks: Vec<serde_json::Value>,
    labels: Vec<Vec<String>>,
    #[serde(skip)]
    pub questions: Vec<String>,
}

impl StageAudit {
    pub fn parse(json: &str, count: usize) -> Option<Self> {
        let report = serde_json::from_str::<Self>(json).ok()?;
        // 缺少 seek 时检查会直接结束。其他报告必须覆盖全部镜头。
        (report.labels.len() == count || (report.fatal && !report.issues.is_empty()))
            .then_some(report)
    }

    pub fn compare(&mut self, plan: &VideoDirectorPlan) {
        self.questions = plan
            .scenes
            .iter()
            .zip(&self.labels)
            .enumerate()
            .filter_map(|(i, (scene, labels))| {
                check_annotations(scene, labels).map(|note| format!("第 {} 镜{note}", i + 1))
            })
            .take(6)
            .collect();
    }

    // 多帧佐证后只补画明确要求的日期，或多项缺乏原稿依据的固定计量值。
    // 插图、对照、引语和数据图表有独立语境，不凭画面文字改写。
    pub fn confirmed(&self, probes: &Self, plan: &VideoDirectorPlan, source: &str) -> Vec<usize> {
        if self.fatal || probes.fatal || probes.labels.len() != plan.scenes.len() * 2 {
            return vec![];
        }
        let source = source.to_lowercase();
        plan.scenes
            .iter()
            .zip(&self.labels)
            .zip(probes.labels.chunks_exact(2))
            .enumerate()
            .filter_map(|(index, ((scene, mid), pair))| {
                if scene.narration.is_empty()
                    || scene.headline.is_empty()
                    || !scene.values.is_empty()
                    || !scene.image_refs.is_empty()
                    || !scene.quote_excerpt.is_empty()
                    || matches!(scene.shot.as_str(), "compare" | "chart" | "quote")
                    || ["对比", "对照", "并列", "比较", "参考线", "刻度轴"]
                        .iter()
                        .any(|k| scene.visual_beat.contains(k))
                {
                    return None;
                }
                let frames = [&pair[0], mid, &pair[1]];
                let all = frames
                    .iter()
                    .map(|v| v.join(" "))
                    .collect::<Vec<_>>()
                    .join(" ");
                if let Some(year) = expected_year(scene)
                    && scene.subtitle_primary.contains(year)
                    && frames.iter().all(|labels| labels.len() >= 3)
                    && !all.contains(year)
                    && !scene
                        .headline
                        .chars()
                        .collect::<Vec<_>>()
                        .windows(2)
                        .any(|pair| all.contains(&pair.iter().collect::<String>()))
                {
                    return Some(index);
                }
                let unsupported = extra_measures(scene, &mid.join(" "), &source);
                let repeated = unsupported
                    .iter()
                    .filter(|amount| {
                        pair.iter()
                            .all(|labels| labels.iter().any(|s| s.contains(amount.as_str())))
                    })
                    .count();
                (repeated >= 2).then_some(index)
            })
            .collect()
    }

    pub fn accepts(&self, revision: &Self, visual_issues: bool) -> bool {
        if revision.fatal {
            return false;
        }
        if self.fatal {
            return true;
        }
        // 视觉审稿可要求调整纯构图。仍须确保没有新增本机可测的问题。
        revision.issues.iter().all(|v| self.issues.contains(v))
            && revision
                .questions
                .iter()
                .all(|v| self.questions.contains(v))
            && (visual_issues
                || revision.issues.len() < self.issues.len()
                || revision.questions.len() < self.questions.len())
    }
}

fn expected_year(scene: &VideoScene) -> Option<&str> {
    static YEAR: Lazy<Regex> =
        Lazy::new(|| Regex::new(r"(?:^|[^0-9])([12][0-9]{3})\s*年").unwrap());
    (scene.visual_beat.contains("日期") || scene.visual_beat.contains("年份"))
        .then(|| YEAR.captures(&scene.narration))??
        .get(1)
        .map(|m| m.as_str())
}

fn check_annotations(scene: &VideoScene, labels: &[String]) -> Option<String> {
    let shown = labels.join(" ");
    if labels.len() >= 2
        && shown.chars().count() >= 8
        && let Some(year) = expected_year(scene)
        && !shown.contains(year)
    {
        let excerpt: String = shown.chars().take(50).collect();
        return Some(format!(
            "计划标出{year}年的日期，抽帧只读到「{excerpt}」。请核对本镜主体和日期"
        ));
    }
    let extra = extra_measures(scene, &shown, "");
    (!extra.is_empty()).then(|| {
        format!(
            "画面标注「{}」，本镜原稿未给出对应单位，请核对依据",
            extra.join("、")
        )
    })
}

fn extra_measures(scene: &VideoScene, shown: &str, evidence: &str) -> Vec<String> {
    static MEASURE: Lazy<Regex> = Lazy::new(|| {
        Regex::new(
        r"(?i)[0-9]+(?:[.,][0-9]+)?\s*(%|％|微米|毫米|纳米|公里|千米|千克|摄氏度|℃|[μµ]m\b|km\b|mm\b|nm\b|kg\b|°c\b)"
    ).unwrap()
    });
    // 有同单位依据时允许动态计数、图表刻度与单位换算。
    let source = format!(
        "{} {} {} {} {} {} {} {}",
        scene.narration,
        scene.headline,
        scene.visual_beat,
        scene.subtitle_primary,
        scene.subtitle_secondary,
        scene.labels.join(" "),
        scene.unit,
        scene.art
    )
    .to_lowercase();
    let mut extra = MEASURE
        .captures_iter(shown)
        .filter_map(|c| {
            let units: &[&str] = match c[1].to_lowercase().as_str() {
                "％" | "%" => &["%", "％", "百分之", "percent"],
                "千米" | "公里" | "km" => &["千米", "公里", "km", "kilomet"],
                "微米" | "µm" | "μm" => &["微米", "µm", "μm", "micromet"],
                "毫米" | "mm" => &["毫米", "mm", "millimet"],
                "纳米" | "nm" => &["纳米", "nm", "nanomet"],
                "千克" | "kg" => &["千克", "公斤", "kg", "kilogram"],
                _ => &["摄氏", "°c", "℃", "celsius"],
            };
            (!units
                .iter()
                .any(|unit| source.contains(unit) || evidence.contains(unit)))
            .then(|| c[0].to_string())
        })
        .take(12)
        .collect::<Vec<_>>();
    extra.sort();
    extra.dedup();
    extra.truncate(3);
    extra
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shot_text_checks_distinguish_comparisons_from_unplanned_numbers() {
        let mut scene = VideoScene {
            narration: "这是好奇号在2015年4月15日拍下的火星日落".into(),
            visual_beat: "用刻度标出日期".into(),
            ..Default::default()
        };
        let words = ["地球 · 日落".into(), "直射的阳光只剩红橙".into()];
        let note = check_annotations(&scene, &words).unwrap();
        assert!(note.contains("2015") && note.contains("地球"));
        assert!(check_annotations(&scene, &["2015.04.15".into(), "好奇号".into()]).is_none());
        assert!(check_annotations(&scene, &[]).is_none());
        scene.visual_beat = "对照地球和火星日落".into();
        assert!(check_annotations(&scene, &words).is_none());
        let labels = ["大气只有地球的 1%".into(), "1.5 微米的尘埃".into()];
        let note = check_annotations(&scene, &labels).unwrap();
        assert!(note.contains("1%") && note.contains("1.5 微米"));
        scene.labels = vec!["粒径 (μm)".into()];
        scene.unit = "％".into();
        assert!(check_annotations(&scene, &labels).is_none());
    }

    #[test]
    fn one_frame_or_source_supported_annotations_never_replace_the_stage() {
        let mut plan = VideoDirectorPlan::default();
        plan.scenes.push(VideoScene {
            headline: "探测器升空".into(),
            narration: "探测器在2015年升空".into(),
            subtitle_primary: "2015年升空".into(),
            visual_beat: "标出日期".into(),
            ..Default::default()
        });
        let words = vec![
            "海浪".to_owned(),
            "从海上升起".to_owned(),
            "浪花".to_owned(),
        ];
        let mut mid = StageAudit {
            labels: vec![words.clone()],
            ..Default::default()
        };
        let mut probe = StageAudit {
            labels: vec![words.clone(), words],
            ..Default::default()
        };
        assert_eq!(mid.confirmed(&probe, &plan, ""), [0]);
        probe.labels[1].push("2015".into());
        assert!(mid.confirmed(&probe, &plan, "").is_empty());
        probe.labels[1].pop();
        probe.labels[0].push("探测器".into());
        assert!(mid.confirmed(&probe, &plan, "").is_empty());
        plan.scenes[0].visual_beat = "演示机制".into();
        let values = vec!["只有 1%".into(), "直径为1.5 微米".into()];
        mid.labels[0] = values.clone();
        probe.labels[0] = values.clone();
        assert!(mid.confirmed(&probe, &plan, "").is_empty());
        probe.labels[1] = values;
        assert_eq!(mid.confirmed(&probe, &plan, ""), [0]);
        assert!(mid.confirmed(&probe, &plan, "占比百分之一").is_empty());
        plan.scenes[0].shot = "compare".into();
        assert!(mid.confirmed(&probe, &plan, "").is_empty());
    }

    #[test]
    fn reject_unchecked_broken_or_regressive_repairs() {
        assert!(StageAudit::parse("null", 1).is_none());
        assert!(StageAudit::parse(r#"{"fatal":false,"issues":[],"labels":[[]]}"#, 2).is_none());
        let fatal =
            StageAudit::parse(r#"{"fatal":true,"issues":["缺少 seek"],"labels":[]}"#, 2).unwrap();
        let clean = StageAudit::default();
        let layout = StageAudit {
            issues: vec!["横向溢出".into()],
            ..Default::default()
        };
        let wrong = StageAudit {
            questions: vec!["证据不足".into()],
            ..Default::default()
        };
        assert!(fatal.accepts(&clean, false));
        assert!(layout.accepts(&clean, false));
        assert!(clean.accepts(&clean, true));
        assert!(!layout.accepts(&fatal, true));
        assert!(!layout.accepts(&layout, false));
        assert!(!layout.accepts(&wrong, true));
        assert!(!clean.accepts(&layout, true));
    }
}
