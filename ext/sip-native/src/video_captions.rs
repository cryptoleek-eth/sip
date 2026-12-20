/**
 * [INPUT]: video_prompt 提供分镜、起音秒数和停顿长度。
 * [OUTPUT]: cue 按起音配对双语字幕。stage_cues 为未配对长单句保留完整译文和主字幕省略的句尾标点。
 * [POS]: 自由舞台和字幕文件共用切点判定。原生绘制与窄屏回退仍使用分段。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use crate::video_prompt::{VideoDirectorPlan, VideoScene, resolve_scene_pause_sec};
use serde::Serialize;

#[derive(Serialize)]
pub(crate) struct Phrase {
    pub at: f64,
    text: String,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    marks: Vec<f64>,
    #[serde(skip_serializing_if = "String::is_empty")]
    ending: String,
    #[serde(skip)]
    pub original: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Cue {
    id: String,
    start_sec: f64,
    end_sec: f64,
    pub speech: f64,
    pub parts: Vec<Phrase>,
    pub translation: Vec<Phrase>,
    #[serde(skip_serializing_if = "Option::is_none")]
    whole_translation: Option<String>,
}

impl Cue {
    // 整组起音都匹配才按主字幕切分。按字数估出的时间点不冒充真实停顿。
    pub fn translation_starts(&self) -> Option<Vec<usize>> {
        self.translation
            .iter()
            .map(|line| self.parts.iter().position(|part| part.at == line.at))
            .collect()
    }
}

fn caption_phrases(text: &str, speech: f64, marks: &[f64]) -> Vec<Phrase> {
    let chars: Vec<_> = text.chars().collect();
    let mut parts: Vec<Phrase> = vec![];
    let mut start = 0;
    let mut word = 0;
    while start < chars.len() {
        let rest = &chars[start..];
        let mut width = 0;
        let mut best = None;
        let mut end = rest.len();
        for (idx, &ch) in rest.iter().enumerate() {
            width += if ch.is_ascii() { 1 } else { 2 };
            let sentence = "。！？!?；;".contains(ch)
                || (ch == '.' && rest.get(idx + 1).is_none_or(|c| c.is_whitespace()));
            let number = matches!(ch, ',' | '，' | ':' | '：')
                && idx > 0
                && rest[idx - 1].is_ascii_digit()
                && rest.get(idx + 1).is_some_and(char::is_ascii_digit);
            let phrase = "、，,：:—".contains(ch) && !number;
            if (sentence || phrase || ch.is_whitespace()) && width >= 8 {
                let score = (width as i32 - 27).abs()
                    + if sentence {
                        -22
                    } else if phrase {
                        -15
                    } else {
                        0
                    };
                if best.is_none_or(|(old, _)| score < old) {
                    best = Some((score, idx + 1));
                }
                let breath = matches!(ch, '，' | '：') && !number;
                if (sentence || breath)
                    && width >= 12
                    && rest[idx + 1..]
                        .iter()
                        .filter(|c| c.is_alphanumeric())
                        .take(5)
                        .count()
                        == 5
                {
                    end = idx + 1;
                    break;
                }
            }
            // 允许完整地名、日期跨过理想行长。双行由 CoreText 在词边界重排。
            if width >= 41 && rest.len() > idx + 4 {
                end = best.map(|(_, pos)| pos).unwrap_or_else(|| {
                    let boundary = &rest[..idx + 1];
                    boundary
                        .iter()
                        .rposition(|ch| "的了与和而にがはを".contains(*ch))
                        .filter(|&k| k > idx / 2)
                        .map(|k| k + 1)
                        .unwrap_or(idx + 1)
                });
                while end < rest.len()
                    && ((rest[end - 1].is_ascii_alphanumeric()
                        && rest[end].is_ascii_alphanumeric())
                        || (rest[end - 1].is_ascii_digit() && "年月日%％".contains(rest[end]))
                        || ("年月".contains(rest[end - 1]) && rest[end].is_ascii_digit())
                        || (rest[end - 1].is_ascii_digit()
                            && ",.:".contains(rest[end])
                            && rest.get(end + 1).is_some_and(char::is_ascii_digit))
                        || (end > 1
                            && rest[end - 2].is_ascii_digit()
                            && ",.:".contains(rest[end - 1])
                            && rest[end].is_ascii_digit()))
                {
                    end += 1;
                }
                break;
            }
        }
        while end < rest.len() && "。！？，；、,.!?…’”」".contains(rest[end]) {
            end += 1;
        }
        let phrase: String = rest[..end].iter().collect();
        let clean = display(&phrase);
        let count = phrase.chars().filter(|c| c.is_alphanumeric()).count();
        let at = if parts.is_empty() {
            0.0
        } else {
            marks
                .get(word)
                .copied()
                .unwrap_or(start as f64 / chars.len() as f64)
        };
        let ticks = marks.get(word..word + count).unwrap_or_default();
        word += count;
        // 不让不足一次扫读的短尾或紧连的停顿触发闪切。
        if let Some(prev) = parts.last_mut()
            && ((at - prev.at) * speech < 0.68 || (1.0 - at) * speech < 0.68 || clean.is_empty())
        {
            prev.original.push_str(&phrase);
            prev.text = display(&prev.original).to_owned();
            prev.marks.extend_from_slice(ticks);
        } else if !clean.is_empty() {
            parts.push(Phrase {
                at,
                text: clean.to_owned(),
                marks: ticks.to_vec(),
                ending: String::new(),
                original: phrase,
            });
        }
        start += end;
    }
    parts
}

fn display(text: &str) -> &str {
    text.trim()
        .trim_end_matches(['，', '。', ',', '；', '、', '：', '—'])
}

fn last_mark(s: &str) -> Option<char> {
    s.trim_end_matches(|c: char| c.is_whitespace() || "’”」』）)]\"".contains(c))
        .chars()
        .next_back()
}

fn is_question(s: &str) -> bool {
    matches!(last_mark(s), Some('?' | '？'))
}

// 导演按句换行。旧稿没有换行时，按句末标点解析，保留引号和小数点。
fn translated_sentences(text: &str) -> Vec<&str> {
    let explicit: Vec<_> = text
        .lines()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .collect();
    if explicit.len() > 1 {
        return explicit;
    }
    let mut sentences = vec![];
    let mut start = 0;
    for (i, c) in text.char_indices() {
        if i == start || c.is_whitespace() || "。！？!?…’”」』）)]\"".contains(c) {
            continue;
        }
        let prefix = &text[start..i];
        let end = match last_mark(prefix) {
            Some('。' | '！' | '？' | '!' | '?') => true,
            Some('.') if prefix.ends_with(char::is_whitespace) => {
                let word = prefix.split_whitespace().next_back().unwrap_or_default();
                !matches!(
                    word,
                    "Dr." | "Mr." | "Ms." | "Mrs." | "Prof." | "e.g." | "i.e."
                ) && word.matches('.').count() == 1
            }
            _ => false,
        };
        if end {
            sentences.push(prefix.trim());
            start = i;
        }
    }
    if start < text.len() {
        sentences.push(text[start..].trim());
    }
    sentences
}

// 旧稿主字幕是摘要。只在原话中有且仅有一个可靠落点时，才收窄对应译文的时间窗。
fn summary_anchor(primary: &str, parts: &[Phrase]) -> Option<usize> {
    let clean = |s: &str| {
        s.chars()
            .filter(|c| c.is_alphanumeric())
            .collect::<Vec<_>>()
    };
    let key = clean(primary);
    if key.len() < 6 || parts.len() < 2 {
        return None;
    }
    let mut found = None;
    for (index, part) in parts.iter().enumerate() {
        for slice in clean(&part.original).windows(key.len()) {
            let same = |(a, b): (&char, &char)| a.eq_ignore_ascii_case(b);
            // 允许长短语中间改一个字。数量和否定词必须相同，首尾三字必须相同。
            let critical = |c: &char| {
                c.is_numeric() || "零一二三四五六七八九十百千万亿两不无非没未否".contains(*c)
            };
            let mut changed = slice
                .iter()
                .zip(&key)
                .enumerate()
                .filter(|(_, p)| !same(*p));
            if let Some((i, (a, b))) = changed.next()
                && (key.len() < 8
                    || i < 3
                    || i + 3 >= key.len()
                    || critical(a)
                    || critical(b)
                    || changed.next().is_some())
            {
                continue;
            }
            if found.replace(index).is_some() {
                return None;
            }
        }
    }
    found
}

// 长译文两侧都有自然停顿时，沿用主字幕的实测起音。千位分隔符与小数逗号不算停顿。
fn paired_clauses<'a>(text: &'a str, parts: &[Phrase], speech: f64) -> Option<Vec<&'a str>> {
    let comma = |c| matches!(c, ',' | '，' | '；' | ';');
    if parts.len() < 2
        || !parts[..parts.len() - 1]
            .iter()
            .all(|p| last_mark(&p.original).is_some_and(comma))
    {
        return None;
    }
    let mut start = 0;
    let mut clauses = vec![];
    for (i, c) in text.match_indices(comma) {
        let end = i + c.len();
        if text[..i].ends_with(|ch: char| ch.is_ascii_digit())
            && text[end..].starts_with(|ch: char| ch.is_ascii_digit())
        {
            continue;
        }
        clauses.push(text[start..end].trim());
        start = end;
    }
    clauses.push(text[start..].trim());
    if clauses.len() != parts.len() {
        return None;
    }
    for (i, clause) in clauses.iter().enumerate() {
        let until = parts.get(i + 1).map_or(1., |p| p.at);
        let letters = clause.chars().filter(|c| c.is_alphanumeric()).count();
        if letters < 3 || (until - parts[i].at) * speech < (letters as f64 / 22.).max(0.9) {
            return None;
        }
    }
    Some(clauses)
}

fn translate(scene: &VideoScene, parts: &[Phrase], speech: f64) -> Vec<Phrase> {
    let summary = scene.subtitle_secondary.trim();
    if summary.is_empty() || parts.is_empty() {
        return vec![];
    }
    // 以实际显示的主字幕切点为准。长句里的逗号和自动折行不改变句子配对。
    let mut sentences = vec![];
    let mut start = 0;
    for (i, part) in parts.iter().enumerate() {
        if i + 1 == parts.len()
            || matches!(
                last_mark(&part.original),
                Some('。' | '？' | '！' | '.' | '?' | '!')
            )
        {
            sentences.push((parts[start].at, is_question(&part.original)));
            start = i + 1;
        }
    }
    let lines = translated_sentences(summary);
    let short = |s: &str| {
        s.chars()
            .map(|c| if c.is_ascii() { 1 } else { 2 })
            .sum::<usize>()
            <= 88
    };
    let line = |at: f64, s: &str| Phrase {
        at,
        text: display(s).to_owned(),
        original: s.to_owned(),
        marks: vec![],
        ending: String::new(),
    };
    // 优先遵守逐句译稿。没有明确分隔的旧稿先核对原话，避免碰巧同为两句却错配。
    if !summary.contains('\n')
        && short(summary)
        && let Some(i) = summary_anchor(&scene.subtitle_primary, parts)
    {
        let until = parts.get(i + 1).map_or(1., |p| p.at);
        let length = summary.chars().filter(|c| c.is_alphanumeric()).count();
        if (until - parts[i].at) * speech >= (length as f64 / 20.).max(1.2) {
            return parts
                .iter()
                .enumerate()
                .map(|(j, p)| line(p.at, if i == j { summary } else { "" }))
                .collect();
        }
    }
    if sentences.len() == lines.len()
        && sentences
            .iter()
            .zip(&lines)
            .all(|((_, q), s)| *q == is_question(s) && short(s))
    {
        return sentences
            .iter()
            .zip(lines)
            .map(|((at, _), s)| line(*at, s))
            .collect();
    }
    // 旧版只翻译核心问句。两种摘要都是问句且旁白只有一个问句时，
    // 把译文限定在提问期间。没有翻译的答句保留全部主字幕。
    if lines.len() == 1
        && short(summary)
        && is_question(summary)
        && is_question(&scene.subtitle_primary)
        && sentences.len() > 1
        && sentences.iter().filter(|(_, q)| *q).count() == 1
    {
        return sentences
            .into_iter()
            .map(|(at, q)| line(at, if q { summary } else { "" }))
            .collect();
    }
    // 无法可靠配对的旧稿，保留可读的整句摘要。
    if short(summary) {
        return vec![line(0., summary)];
    }
    if sentences.len() == 1
        && lines.len() == 1
        && sentences[0].1 == is_question(summary)
        && let Some(clauses) = paired_clauses(summary, parts, speech)
        && clauses.iter().all(|s| short(s))
    {
        return parts
            .iter()
            .zip(clauses)
            .map(|(p, s)| line(p.at, s))
            .collect();
    }
    caption_phrases(summary, speech, &[])
}

pub(crate) fn cue(scene: &VideoScene, voiced: bool, last: bool, bilingual: bool) -> Cue {
    let text = [&scene.narration, &scene.subtitle_primary, &scene.headline]
        .into_iter()
        .find(|t| !t.trim().is_empty())
        .map_or("", |t| t.as_str());
    let pause = if voiced {
        resolve_scene_pause_sec(&scene.pause_after) + if last { 0.6 } else { 0. }
    } else {
        0.
    };
    let speech = (scene.end_sec - scene.start_sec - pause).max(0.1);
    let mut marks = vec![];
    if voiced
        && !scene.spoken_at.is_empty()
        && scene.spoken_at.len() == text.chars().filter(|c| c.is_alphanumeric()).count()
    {
        marks.extend(
            scene
                .spoken_at
                .iter()
                .map(|&t| ((t - scene.start_sec) / speech).clamp(0., 1.)),
        );
    }
    let parts = caption_phrases(text, speech, &marks);
    let translation = if bilingual {
        translate(scene, &parts, speech)
    } else {
        vec![]
    };
    Cue {
        id: scene.id.clone(),
        start_sec: scene.start_sec,
        end_sec: scene.end_sec,
        speech,
        parts,
        translation,
        whole_translation: None,
    }
}

pub(crate) fn stage_cues(plan: &VideoDirectorPlan, voiced: bool, bilingual: bool) -> String {
    let cues: Vec<_> = plan
        .scenes
        .iter()
        .enumerate()
        .map(|(i, s)| {
            let mut c = cue(s, voiced, i + 1 == plan.scenes.len(), bilingual);
            let summary = s.subtitle_secondary.trim();
            // SRT 对未配对的长译文保留整镜。单句可在舞台实测排版后沿用该窗口。
            if c.translation.len() > 1
                && c.translation_starts().is_none()
                && translated_sentences(summary).len() == 1
                && translated_sentences(&s.narration).len() == 1
                && is_question(summary) == is_question(&s.narration)
            {
                c.whole_translation = Some(display(summary).to_owned());
                // 显示时省掉的冒号、破折号等仍是停顿。漏算会把后面的停顿误当成唯一切点。
                for part in &mut c.parts {
                    if let Some(ending) = part.original.trim().strip_prefix(&part.text) {
                        part.ending = ending.to_owned();
                    }
                }
            }
            c
        })
        .collect();
    serde_json::to_string(&cues)
        .unwrap_or_else(|_| "[]".into())
        .replace('<', r"\u003c")
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;
    fn parts_of(text: &str) -> Vec<Value> {
        super::caption_phrases(text, 10., &[])
            .into_iter()
            .map(|p| serde_json::to_value(p).unwrap())
            .collect()
    }
    #[test]
    fn follows_measured_clause_starts_instead_of_the_end_of_the_previous_word() {
        let text = "尘埃颗粒很细，蓝光更容易穿过去，红光却散得更开。";
        let mut plan = VideoDirectorPlan::default();
        plan.scenes.push(crate::video_prompt::VideoScene {
            start_sec: 10.307458,
            end_sec: 15.21,
            pause_after: "tight".into(),
            narration: text.into(),
            spoken_at: vec![
                10.48, 10.56, 10.72, 10.88, 11.04, 11.20, 11.68, 11.84, 12.08, 12.24, 12.32, 12.48,
                12.64, 12.72, 13.20, 13.36, 13.60, 13.68, 13.84, 13.92, 14.08,
            ],
            ..Default::default()
        });
        let cues: Value = serde_json::from_str(&stage_cues(&plan, true, false)).unwrap();
        let parts = &cues[0]["parts"];
        assert_eq!(parts.as_array().unwrap().len(), 3);
        for (i, at) in [(1, 11.68), (2, 13.20)] {
            let t = cues[0]["startSec"].as_f64().unwrap()
                + cues[0]["speech"].as_f64().unwrap() * parts[i]["at"].as_f64().unwrap();
            assert!((t - at).abs() < 0.001);
        }
        assert_eq!(parts[1]["text"], "蓝光更容易穿过去");
        assert_eq!(parts[2]["marks"].as_array().unwrap().len(), 7);
    }

    #[test]
    fn a_question_summary_does_not_follow_the_speaker_into_the_answer() {
        let mut scene = VideoScene {
            narration: "可股票跌了，客户就不用软件了吗？这次对谈，找到了订单来了的创始人爱翔。"
                .into(),
            subtitle_primary: "估值跌了，客户还需要软件吗？".into(),
            subtitle_secondary: "If valuations fall, do customers still need the software?".into(),
            start_sec: 36.84,
            end_sec: 44.88,
            ..Default::default()
        };
        let c = cue(&scene, false, false, true);
        assert_eq!(c.translation.len(), 2);
        assert_eq!(c.translation[0].text, scene.subtitle_secondary);
        assert_eq!(c.translation[1].at, c.parts[2].at);
        assert_eq!(c.translation[1].text, "");
        scene.narration = "先来听创始人的故事。客户就不用软件了吗？".into();
        let reversed = cue(&scene, false, false, true);
        assert_eq!(reversed.translation[0].text, "");
        assert_eq!(reversed.translation[1].at, reversed.parts[1].at);
        assert_eq!(reversed.translation[1].text, scene.subtitle_secondary);
        scene.narration = "客户就不用软件了吗？订单又该由谁确认呢？".into();
        assert_eq!(cue(&scene, false, false, true).translation.len(), 1);
    }

    #[test]
    fn long_translation_keeps_place_names_and_uses_measured_clause_starts() {
        let mut scene = VideoScene {
            narration: "暖水从墨西哥湾出发，沿美国东海岸北上，流向北大西洋。".into(),
            subtitle_secondary: "Warm water leaves the Gulf of Mexico, heads north along the U.S. East Coast, then flows into the North Atlantic.".into(),
            end_sec: 7.2,
            ..Default::default()
        };
        scene.spoken_at = (0..23).map(|i| 0.285 * i as f64).collect();
        scene.spoken_at[9] = 2.72;
        let c = cue(&scene, true, false, true);
        assert_eq!(c.translation.len(), 3);
        assert_eq!(
            c.translation[1].text,
            "heads north along the U.S. East Coast"
        );
        assert_eq!(c.translation[2].text, "then flows into the North Atlantic.");
        assert!((c.translation[1].at * c.speech - 2.72).abs() < 1e-6);
        assert_eq!(c.translation[2].at, c.parts[2].at);
        assert_eq!(
            c.translation
                .iter()
                .map(|s| s.original.as_str())
                .collect::<Vec<_>>()
                .join(" "),
            scene.subtitle_secondary
        );
    }

    #[test]
    fn long_translation_does_not_split_thousands_or_flash_short_fragments() {
        let scene = VideoScene {
            narration: "多颗卫星从天上看，数千个浮动传感器在海里测。".into(),
            subtitle_secondary: "Several satellites observe from above, while 3,000 floating sensors take measurements at sea.".into(),
            end_sec: 5.8,
            ..Default::default()
        };
        let c = cue(&scene, false, false, true);
        assert_eq!(c.translation.len(), 2);
        assert_eq!(c.translation[1].at, c.parts[1].at);
        assert_eq!(
            c.translation[1].text,
            "while 3,000 floating sensors take measurements at sea."
        );
        assert!(paired_clauses(&scene.subtitle_secondary, &c.parts, 1.4).is_none());
        assert!(paired_clauses("Use 3,000 sensors on the sea surface.", &c.parts, 6.).is_none());
    }

    #[test]
    fn stage_only_offers_whole_text_for_an_unpaired_single_translation() {
        let source = "Trains require more space to stop when heavy rain reduces friction between the rails and the wheels.";
        let mut plan = VideoDirectorPlan::default();
        let shot = VideoScene {
            narration: "雨水减小了车轮与铁轨之间的摩擦，列车的刹车距离就会增加。".into(),
            subtitle_secondary: source.into(),
            end_sec: 7.,
            ..Default::default()
        };
        plan.scenes.push(shot);
        let read = |plan: &VideoDirectorPlan, bilingual| -> Value {
            serde_json::from_str(&stage_cues(plan, false, bilingual)).unwrap()
        };
        let c = read(&plan, true);
        assert_eq!(c[0]["wholeTranslation"], source);
        assert!(c[0]["translation"].as_array().unwrap().len() > 1);
        assert!(read(&plan, false)[0].get("wholeTranslation").is_none());
        // 换行指定的译稿与独立的句子不在屏幕上合并。
        plan.scenes[0].subtitle_secondary = source.replace(" when", "\nwhen");
        assert!(read(&plan, true)[0].get("wholeTranslation").is_none());
        plan.scenes[0].subtitle_secondary = source.replace(" when", ". Heavy rain falls.");
        assert!(read(&plan, true)[0].get("wholeTranslation").is_none());
        // 逗号与主字幕停顿相符时，优先保留已有起音。
        plan.scenes[0].subtitle_secondary = source.replace(" when", ", when");
        let paired = read(&plan, true);
        assert!(paired[0].get("wholeTranslation").is_none());
        assert_eq!(
            paired[0]["translation"][1]["at"],
            paired[0]["parts"][1]["at"]
        );
    }

    #[test]
    fn stage_keeps_hidden_pauses_outside_the_visible_text() {
        let mut plan = VideoDirectorPlan::default();
        plan.scenes.push(VideoScene {
            narration: "车站公布消息：上午十一点，提醒：到站以后要换乘公交车。".into(),
            subtitle_secondary: "The announcement on the station platform: when the train arrives in the morning you will need to change to a bus.".into(),
            end_sec: 10.,
            ..Default::default()
        });
        let stage: Value = serde_json::from_str(&stage_cues(&plan, false, true)).unwrap();
        let parts = &stage[0]["parts"];
        assert_eq!(parts[0]["text"], "车站公布消息");
        assert_eq!(parts[0]["ending"], "：");
        assert_eq!(parts[2]["text"], "提醒：到站以后要换乘公交车");
        let native = serde_json::to_value(cue(&plan.scenes[0], false, true, true)).unwrap();
        assert!(native["parts"][0].get("ending").is_none());
        assert_eq!(native["translation"], stage[0]["translation"]);
    }

    #[test]
    fn translated_sentences_share_spoken_starts_across_different_line_breaks() {
        let mut scene = VideoScene {
            narration: "看这颗行星，光能穿过去吗？蓝光能穿过尘埃。".into(),
            subtitle_secondary: "Can light pass through this planet's dust? Blue light can.".into(),
            spoken_at: (0..18).map(|i| 10.0 + i as f64 * 0.32).collect(),
            start_sec: 10.0,
            end_sec: 16.24,
            ..Default::default()
        };
        let c = cue(&scene, true, false, true);
        assert_eq!(c.translation.len(), 2);
        assert_eq!(c.parts.len(), 3);
        assert_eq!(c.translation[1].text, "Blue light can.");
        assert!((c.translation[1].at * c.speech - 3.52).abs() < 1e-6);
        scene.subtitle_secondary = "Can 1.5 μm grains let light pass?\nBlue light can.".into();
        let c = cue(&scene, true, false, true);
        assert_eq!(c.translation[0].text, "Can 1.5 μm grains let light pass?");
        assert_eq!(c.translation[1].at, c.parts[2].at);
    }

    #[test]
    fn a_unique_legacy_summary_follows_the_spoken_phrase_instead_of_the_scene_start() {
        let mut scene = VideoScene {
            narration: "第一招，拍下冰箱里的番茄、鸡蛋和剩饭。别光问能做什么，再加两个条件：十五分钟，只洗一个锅。".into(),
            subtitle_primary: "十五分钟，只用一个锅".into(),
            subtitle_secondary: "Fifteen minutes. Just one pan.".into(),
            end_sec: 11.32,
            ..Default::default()
        };
        let c = cue(&scene, false, false, true);
        let (last, earlier) = c.translation.split_last().unwrap();
        assert_eq!(earlier.len(), 3);
        assert!(earlier.iter().all(|p| p.text.is_empty()));
        assert_eq!(last.text, scene.subtitle_secondary);
        assert_eq!(last.at, c.parts.last().unwrap().at);
        scene.narration = "十五分钟，只用一个锅。第一步怎么做呢？十五分钟，只用一个锅。".into();
        assert_eq!(cue(&scene, false, false, true).translation.len(), 1);
        scene.narration = "先准备食材和餐具。十五分钟，只用两个锅。".into();
        assert!(
            !cue(&scene, false, false, true).translation[0]
                .text
                .is_empty()
        );
    }

    #[test]
    fn short_bilingual_summary_remains_complete_during_unmatched_clauses() {
        let scene = VideoScene {
            narration: "十年前买断一套软件。后来客户每年续费。现在按月结算。".into(),
            subtitle_secondary: "Sell software once, or earn recurring subscriptions?".into(),
            end_sec: 9.5,
            ..Default::default()
        };
        let c = cue(&scene, false, true, true);
        assert_eq!(c.parts.len(), 3);
        assert_eq!(c.translation.len(), 1);
        assert_eq!(c.translation[0].text, scene.subtitle_secondary);
        assert!(cue(&scene, false, true, false).translation.is_empty());
    }

    #[test]
    fn timeline_excludes_pause_and_tail_only_with_audio() {
        let mut plan = VideoDirectorPlan::default();
        plan.scenes.push(crate::video_prompt::VideoScene {
            narration: "原话</script>".into(),
            subtitle_primary: "摘要".into(),
            subtitle_secondary: "Translation".into(),
            end_sec: 5.,
            ..Default::default()
        });
        let raw = stage_cues(&plan, true, false);
        assert!(
            !raw.contains("</script>") && !raw.contains("摘要") && !raw.contains("Translation")
        );
        let cues: Value = serde_json::from_str(&raw).unwrap();
        assert_eq!(cues[0]["parts"][0]["text"], "原话</script>");
        assert!((cues[0]["speech"].as_f64().unwrap() - 4.16).abs() < 1e-6);
        plan.scenes[0].narration.clear();
        let silent: Value = serde_json::from_str(&stage_cues(&plan, false, true)).unwrap();
        assert_eq!(silent[0]["speech"], 5.);
        assert_eq!(silent[0]["parts"][0]["text"], "摘要");
        assert_eq!(silent[0]["translation"][0]["text"], "Translation");
    }
    #[test]
    fn caption_segments_preserve_speech_order() {
        let original = "一个问题，能不能把读完一本书的时间，缩短到十分钟？这个结论有前提。";
        let parts = parts_of(original);
        assert!(parts.len() > 1);
        assert!(
            parts
                .windows(2)
                .all(|pair| pair[0]["at"].as_f64() < pair[1]["at"].as_f64())
        );
        assert_eq!(parts[0]["at"], 0.0);
        assert!(
            parts
                .iter()
                .all(|p| p["text"].as_str().unwrap().chars().count() <= 22)
        );
    }
    #[test]
    fn captions_keep_latin_words_and_japanese_punctuation() {
        let zh = parts_of("别混：勇气号2005年在古谢夫陨石坑也拍过日落，那是另一台车、另一个地点。");
        assert!(
            zh.iter()
                .any(|p| p["text"].as_str().unwrap().contains("古谢夫陨石坑"))
        );
        let text = "A supermassive black hole distorts the incoming light.";
        let rebuilt = parts_of(text)
            .iter()
            .map(|p| p["text"].as_str().unwrap())
            .collect::<Vec<_>>()
            .join(" ");
        assert_eq!(rebuilt, text);
        assert!(
            parts_of("ブラックホールの周りを光が進むとき、いったい何が起こるのでしょうか。")
                .iter()
                .all(|p| !p["text"].as_str().unwrap().starts_with(['、', '。']))
        );
    }
}
