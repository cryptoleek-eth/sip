/**
 * [INPUT]: 已合成的本机配音、分镜原话和 SubCast 已安装的强制对齐器。
 * [OUTPUT]: 给通过校验的镜头写入 spoken_at。每个字母或数字对应一个起音时间。
 * [POS]: 在混音前对齐字幕、音效和动效。复用片段时直接对齐原有音轨。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use super::{AtomicBool, Ordering, Path, SipState, VideoScene, ops, update_job};
use subcast_core::{
    asr,
    model::{Segment, WordTiming},
    wordalign,
};

pub(super) async fn prepare(
    state: &SipState,
    job_id: &str,
    audio: &Path,
    scenes: &mut [VideoScene],
    cancel: &AtomicBool,
) {
    if cancel.load(Ordering::Relaxed) {
        return;
    }
    let Some(aligner) = ops::aligner_for(&state.subcast) else {
        return;
    };
    update_job(job_id, "audio", "正在本机对齐旁白与镜头节奏…", 0.33);
    align(&aligner, audio, scenes, cancel).await;
}

pub(super) async fn align(
    aligner: &wordalign::Aligner,
    audio: &Path,
    scenes: &mut [VideoScene],
    cancel: &AtomicBool,
) {
    let audio = audio.to_owned();
    let Ok(Ok(pcm)) = tokio::task::spawn_blocking(move || asr::decode_16k_mono(&audio)).await
    else {
        return;
    };
    let segments: Vec<_> = scenes
        .iter()
        .map(|scene| Segment {
            start: scene.start_sec,
            end: scene.end_sec,
            text: scene.narration.trim().to_owned(),
            speaker: None,
            words: None,
        })
        .collect();
    let sample = |t: f64| ((t * 16_000.0).round() as usize).min(pcm.len());
    for (first, last) in
        wordalign::window_segments_for_alignment(&segments, wordalign::MAX_ALIGN_SECS)
    {
        if cancel.load(Ordering::Relaxed) {
            break;
        }
        let start = segments[first].start;
        let end = segments[last].end;
        let window = &segments[first..=last];
        if end - start > wordalign::MAX_ALIGN_SECS || window.iter().any(|s| s.text.is_empty()) {
            continue;
        }
        let Some(slice) = pcm
            .get(sample(start)..sample(end))
            .filter(|chunk| !chunk.is_empty())
        else {
            continue;
        };
        let text = window
            .iter()
            .map(|s| s.text.as_str())
            .collect::<Vec<_>>()
            .join(" ");
        if let Ok(words) = wordalign::align_text(aligner, slice, &text, start).await {
            attach(&mut scenes[first..=last], &words);
        }
    }
}

fn letters(text: &str) -> impl Iterator<Item = char> + '_ {
    text.chars()
        .filter(|c| c.is_alphanumeric())
        .map(|c| c.to_ascii_lowercase())
}

fn attach(scenes: &mut [VideoScene], words: &[WordTiming]) {
    // 对齐器可合并英文、年份和标点，不能替换原话。整窗校验防止漏字后逐镜错位。
    let source = scenes.iter().flat_map(|s| letters(&s.narration));
    if !source.eq(words.iter().flat_map(|word| letters(&word.w))) {
        return;
    }
    let mut times = words
        .iter()
        .flat_map(|word| letters(&word.w).map(move |_| word.s));
    for scene in scenes {
        let mut marks: Vec<_> = times
            .by_ref()
            .take(letters(&scene.narration).count())
            .collect();
        let (Some(&first), Some(&last)) = (marks.first(), marks.last()) else {
            continue;
        };
        // 模型以 80ms 为一档。允许镜头边界前后少量抖动，拒绝跨镜、倒序和时间塌缩。
        if !marks.iter().all(|s| s.is_finite())
            || marks.windows(2).any(|p| p[0] > p[1])
            || first < scene.start_sec - 0.16
            || last >= scene.end_sec
            || (marks.len() >= 6 && last - first < 0.16)
        {
            continue;
        }
        for t in &mut marks {
            *t = t.max(scene.start_sec);
        }
        scene.spoken_at = marks;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scene(text: &str) -> VideoScene {
        VideoScene {
            id: "s".into(),
            narration: text.into(),
            start_sec: 2.,
            end_sec: 6.,
            ..Default::default()
        }
    }
    fn word(s: f64, w: &str) -> WordTiming {
        WordTiming::new(s, s + 0.12, w.into())
    }

    #[test]
    fn uses_original_numbers_and_punctuation_for_spoken_beats() {
        let mut scenes = vec![scene("Sip，2015年。火星！")];
        let mut second = scene("蓝色。");
        second.start_sec = 6.;
        second.end_sec = 9.;
        scenes.push(second);
        attach(
            &mut scenes,
            &[
                word(1.96, "SIP"),
                word(2.48, "2015"),
                word(3.2, "年。"),
                word(4.64, "火"),
                word(4.92, "星！"),
                word(6.2, " 蓝"),
                word(6.4, "色。"),
            ],
        );
        assert_eq!(scenes[0].spoken_at[0], 2.);
        assert_eq!(scenes[0].spoken_at[8], 4.64);
        assert_eq!(scenes[1].spoken_at, [6.2, 6.4]);
        scenes[0].beats.push(crate::video_prompt::VideoSubBeat {
            phrase: "火星".into(),
            ..Default::default()
        });
        crate::video_prompt::compute_scene_sub_beats(&mut scenes);
        assert_eq!(scenes[0].beats[0].at_sec, 4.64);
        let raw = serde_json::to_value(&scenes[0]).unwrap();
        assert_eq!(raw["narration"], "Sip，2015年。火星！");
        assert!(raw.get("spokenAt").is_none());
    }

    #[test]
    fn rejects_rewrites_invalid_order_and_stale_marks() {
        for words in [
            vec![word(2.5, "地球")],
            vec![word(3.2, "火"), word(2.5, "星")],
            vec![word(1.5, "火星")],
            vec![word(6.1, "火星")],
            vec![word(f64::NAN, "火星")],
        ] {
            let mut plan = vec![scene("火星")];
            attach(&mut plan, &words);
            assert!(plan[0].spoken_at.is_empty());
        }
        let raw = serde_json::json!({"id":"s","spokenAt":[20.0]});
        assert!(
            serde_json::from_value::<VideoScene>(raw)
                .unwrap()
                .spoken_at
                .is_empty()
        );
    }
}
