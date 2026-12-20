//! [INPUT]: 原文、每段字符上限和请求条数上限。
//! [OUTPUT]: LineParts 记录每段对应的片段。request_groups 组合请求。
//! [POS]: 文章与字幕共用。缺失任一片段时保留该段的空位。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use anyhow::{Result, ensure};

pub struct LineParts {
    pub texts: Vec<String>,
    ends: Vec<usize>,
}

// 优先在句末或词间切分。找不到分隔符时沿 UTF-8 字符边界切分。
fn boundary(text: &str, limit: usize) -> usize {
    let Some((end, _)) = text.char_indices().nth(limit) else {
        return text.len();
    };
    let mut space = None;
    for (offset, ch) in text[..end].char_indices().rev() {
        if offset < end / 2 {
            break;
        }
        let next = offset + ch.len_utf8();
        if matches!(ch, '。' | '！' | '？' | '\n')
            || matches!(ch, '.' | '?' | '!') && text[next..].starts_with(char::is_whitespace)
        {
            return next;
        }
        if space.is_none() && ch.is_whitespace() {
            space = Some(next);
        }
    }
    if let Some(offset) = space {
        return offset;
    }
    // 连续无空格的文本若只超出少数字符，则平分最后两段。
    let extra = text[end..].chars().take(limit / 4 + 1).count();
    if extra <= limit / 4 {
        return text
            .char_indices()
            .nth((limit + extra) / 2)
            .map_or(end, |(i, _)| i);
    }
    end
}

impl LineParts {
    pub fn new(lines: &[String], limit: usize) -> Self {
        assert!(limit > 0);
        let mut texts = Vec::with_capacity(lines.len());
        let mut ends = Vec::with_capacity(lines.len());
        for line in lines {
            let mut rest = line.trim();
            while !rest.is_empty() {
                let (head, tail) = rest.split_at(boundary(rest, limit));
                texts.push(head.trim_end().to_string());
                rest = tail.trim_start();
            }
            ends.push(texts.len());
        }
        Self { texts, ends }
    }

    pub fn restore(&self, parts: &[Option<String>], target: &str) -> Vec<Option<String>> {
        let joiner = if target.starts_with("zh") || target.starts_with("ja") {
            ""
        } else {
            " "
        };
        let mut start = 0;
        self.ends
            .iter()
            .map(|&end| {
                let range = start..end;
                start = end;
                if range.is_empty() {
                    return None;
                }
                let words: Option<Vec<_>> = parts
                    .get(range)?
                    .iter()
                    .map(|word| word.as_deref().map(str::trim).filter(|s| !s.is_empty()))
                    .collect();
                Some(words?.join(joiner))
            })
            .collect()
    }

    pub(super) fn complete(&self, parts: Vec<String>, target: &str) -> Result<Vec<String>> {
        ensure!(parts.len() == self.texts.len(), "翻译结果数量不匹配");
        ensure!(parts.iter().all(|s| !s.trim().is_empty()), "译文不完整");
        let translated: Vec<_> = parts.into_iter().map(Some).collect();
        Ok(self
            .restore(&translated, target)
            .into_iter()
            .map(Option::unwrap_or_default)
            .collect())
    }
}

pub fn request_groups(lines: &[String], max_items: usize, max_chars: usize) -> Vec<&[String]> {
    let mut groups = Vec::new();
    let mut start = 0;
    let mut chars = 0;
    for (index, text) in lines.iter().enumerate() {
        let len = text.chars().count();
        if index > start && (index - start >= max_items || chars + len > max_chars) {
            groups.push(&lines[start..index]);
            start = index;
            chars = 0;
        }
        chars += len;
    }
    if start < lines.len() {
        groups.push(&lines[start..]);
    }
    groups
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn long_paragraphs_preserve_all_characters_and_fail_as_one_unit() {
        let source = ["前文".into(), "あ🪶文".repeat(2_003), "末段".into()];
        let split = LineParts::new(&source, 2_400);
        assert_eq!(split.texts.concat(), source.concat());
        assert!(split.texts.iter().all(|text| text.chars().count() <= 2_400));
        assert_eq!(
            split.complete(split.texts.clone(), "zh-CN").unwrap(),
            source
        );
        let mut out: Vec<_> = split.texts.iter().cloned().map(Some).collect();
        out[2] = None;
        assert_eq!(
            split.restore(&out, "zh-CN"),
            [Some("前文".into()), None, Some("末段".into())]
        );
    }

    #[test]
    fn breaks_between_sentences_and_restores_blank_subtitle_positions() {
        let src = [
            "".into(),
            "The river flows. We walk.".into(),
            "".into(),
            "End".into(),
        ];
        let split = LineParts::new(&src, 20);
        assert_eq!(split.texts, ["The river flows.", "We walk.", "End"]);
        assert_eq!(split.complete(split.texts.clone(), "en").unwrap(), src);
        assert!(split.complete(vec!["河流".into()], "zh").is_err());
    }

    #[test]
    fn balances_small_unbroken_tails_and_rejects_empty_translations() {
        let split = LineParts::new(&["海".repeat(701)], 700);
        assert_eq!(split.texts[0].chars().count(), 350);
        assert_eq!(split.texts[1].chars().count(), 351);
        assert!(
            split
                .complete(vec!["首段".into(), "  ".into()], "zh")
                .is_err()
        );
    }

    #[test]
    fn dense_subtitle_batches_respect_both_limits_and_keep_order() {
        let lines = (0..120)
            .map(|i| format!("第{i}句{}", "海".repeat(i % 33)))
            .collect::<Vec<_>>();
        let groups = request_groups(&lines, 10, 180);
        assert!(groups.iter().all(|g| g.len() <= 10 && g.iter().map(|s| s.chars().count()).sum::<usize>() <= 180));
        assert_eq!(groups.concat(), lines);
    }
}
