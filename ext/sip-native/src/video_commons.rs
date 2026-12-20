/**
 * [INPUT]: video_research 提供经过授权的主题词、受限 HTTP 客户端和截止时间。Commons 提供许可与媒体。
 * [OUTPUT]: gather 并行筛选图片或视频，返回本地资产及署名记录。
 * [POS]: 视频研究的素材边界。只允许 Commons 受信域名和明确许可，转码时禁用网络。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use super::{bounded, clean, json, matches_topic, value};
use crate::video_prompt::VideoAssetMeta;
use anyhow::{Result, ensure};
use reqwest::{Client, Url};
use serde_json::Value;
use std::{
    path::Path,
    process::{Child, Command, Stdio},
    time::Duration,
};
use tokio::time::{Instant, sleep, timeout_at};
use urlencoding::encode;
const COMMONS: &str = "https://commons.wikimedia.org/w/api.php";
const MAX_VIDEO: usize = 4 * 1024 * 1024;
const SAMPLE_SIZE: usize = 64 * 36;

pub(super) struct Candidate {
    pub(super) name: String,
    pub(super) page: String,
    pub(super) author: String,
    pub(super) license: String,
    caption: String,
    media: Url,
    width: u32,
    height: u32,
    format: &'static str,
    score: u64,
}

fn media_url(raw: &str) -> Option<Url> {
    let url = Url::parse(raw).ok()?;
    (url.scheme() == "https"
        && url.port().is_none()
        && url.username().is_empty()
        && url.password().is_none()
        && matches!(
            url.host_str(),
            Some("upload.wikimedia.org" | "thumb.wikimedia.org")
        )
        && url.path().starts_with("/wikipedia/commons/"))
    .then_some(url)
}

fn license(meta: &Value) -> Option<&'static str> {
    let attr = |k: &str| value(&meta[k]["value"]);
    if !attr("Restrictions").trim().is_empty()
        || !attr("AttributionRequired").eq_ignore_ascii_case("false")
    {
        return None;
    }
    match (attr("License"), attr("LicenseShortName")) {
        ("cc0", "CC0") => Some("CC0 1.0"),
        ("pd", "Public domain") if attr("Copyrighted").eq_ignore_ascii_case("false") => {
            Some("Public domain")
        }
        _ => None,
    }
}

fn candidate(page: &Value, query: &str, video: bool) -> Option<Candidate> {
    let info = &page["videoinfo"][0];
    let meta = &info["extmetadata"];
    let license = license(meta)?;
    let attr = |k: &str| value(&meta[k]["value"]);
    let name = clean(value(&page["title"]).trim_start_matches("File:"), 180);
    let lower = name.to_lowercase();
    let raw_desc = clean(attr("ImageDescription"), 280);
    let haystack = format!("{name} {raw_desc}");
    if !(matches_topic(query, &name) || matches_topic(query, &haystack))
        || [
            "logo",
            "icon",
            "infographic",
            "poster",
            "wallpaper",
            "mollweide",
            "flag of",
            "selfie",
            "map of",
            "wordmark",
            "emblem",
        ]
        .iter()
        .any(|s| lower.contains(s))
    {
        return None;
    }
    let author = clean(attr("Artist"), 300);
    let page_url = format!(
        "https://commons.wikimedia.org/wiki/{}",
        encode(value(&page["title"]))
            .replace("%3A", ":")
            .replace("%20", "_")
    );
    let description = clean(&raw_desc, 240);
    let description = if description.contains("http") {
        String::new()
    } else {
        description
    };
    let caption = format!(
        "{} · {name} · {description}",
        if video { "视频" } else { "图片" }
    );
    let (url, w, h, format) = if video {
        let duration = info["duration"].as_f64()?;
        if duration < 2.0 {
            return None;
        }
        let transcode = info["derivatives"]
            .as_array()?
            .iter()
            .filter(|v| {
                value(&v["transcodekey"]).ends_with(".webm")
                    && (480..=1080).contains(&v["height"].as_u64().unwrap_or(0))
            })
            .max_by_key(|v| v["height"].as_u64());
        if let Some(derivative) = transcode {
            (
                &derivative["src"],
                &derivative["width"],
                &derivative["height"],
                "matroska",
            )
        } else {
            let format = match value(&info["mime"]) {
                "video/webm" => "matroska",
                "video/ogg" | "application/ogg" => "ogg",
                _ => return None,
            };
            (&info["url"], &info["width"], &info["height"], format)
        }
    } else {
        if !matches!(value(&info["mime"]), "image/jpeg" | "image/png" | "image/webp") {
            return None;
        }
        if info["thumburl"].is_string() && info["width"].as_u64()? > 1920 {
            (
                &info["thumburl"],
                &info["thumbwidth"],
                &info["thumbheight"],
                "image",
            )
        } else {
            (&info["url"], &info["width"], &info["height"], "image")
        }
    };
    let width = u32::try_from(w.as_u64()?).ok()?;
    let height = u32::try_from(h.as_u64()?).ok()?;
    if width.min(height) < 360
        || width.max(height) < 640
        || width.max(height) > 4096
        || width.max(height) > width.min(height) * 3
    {
        return None;
    }
    let score = page["index"].as_u64().unwrap_or(100).min(100)
        + if author.contains("NASA") || author.contains("NOAA") {
            0
        } else {
            7
        }
        + if width.max(height) >= 1080 { 0 } else { 4 }
        + if video && width.max(height) > 1920 {
            25
        } else {
            0
        }
        + if lower.contains("grid") { 5 } else { 0 }
        + if video && info["duration"].as_f64()? > 180. {
            12
        } else {
            0
        };
    Some(Candidate {
        name,
        page: page_url,
        author,
        license: license.to_string(),
        caption,
        media: media_url(value(url))?,
        width,
        height,
        format,
        score,
    })
}

async fn commons(client: &Client, query: &str, video: bool) -> Result<Vec<Candidate>> {
    let kind = if video { "video" } else { "bitmap" };
    let search = format!("{query} filetype:{kind} haswbstatement:P6216=Q19652|P275=Q6938433");
    let fields = "Artist|ImageDescription|Restrictions|License|LicenseShortName|Copyrighted|AttributionRequired";
    let request = || {
        client.get(COMMONS).query(&[
            ("action", "query"),
            ("format", "json"),
            ("formatversion", "2"),
            ("generator", "search"),
            ("gsrsearch", search.as_str()),
            ("gsrnamespace", "6"),
            ("gsrlimit", "20"),
            ("prop", "videoinfo"),
            ("viprop", "url|mime|size|extmetadata|derivatives"),
            ("viurlwidth", "1920"),
            ("viextmetadatafilter", fields),
        ])
    };
    let mut data = json(request()).await?;
    if data["error"]["code"] == "cirrussearch-too-busy-error" {
        sleep(Duration::from_millis(300)).await;
        data = json(request()).await?;
    }
    let mut results: Vec<_> = data["query"]["pages"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|p| candidate(p, query, video))
        .collect();
    // 多词检索命中不足时，回退到最核心的长词补足高分辨率 CC0/PD 素材并略降权重。
    let tokens: Vec<&str> = query.split_whitespace().collect();
    if results.len() < 2 && tokens.len() >= 2 {
        let mut head = tokens.clone();
        head.sort_by_key(|t| std::cmp::Reverse(t.len()));
        let fallback_q = head[0];
        if fallback_q.len() >= 3 {
            let kind = if video { "video" } else { "bitmap" };
            let fb_search = format!(
                "{fallback_q} filetype:{kind} haswbstatement:P6216=Q19652|P275=Q6938433"
            );
            if let Ok(fb_data) = json(client.get(COMMONS).query(&[
                ("action", "query"),
                ("format", "json"),
                ("formatversion", "2"),
                ("generator", "search"),
                ("gsrsearch", fb_search.as_str()),
                ("gsrnamespace", "6"),
                ("gsrlimit", "12"),
                ("prop", "videoinfo"),
                ("viprop", "url|mime|size|extmetadata|derivatives"),
                ("viurlwidth", "1920"),
                ("viextmetadatafilter", fields),
            ]))
            .await
            {
                for p in fb_data["query"]["pages"].as_array().into_iter().flatten() {
                    if let Some(mut c) = candidate(p, fallback_q, video) {
                        if !results.iter().any(|r| r.page == c.page) {
                            c.score += 12;
                            results.push(c);
                        }
                    }
                }
            }
        }
    }
    results.sort_by_key(|c| c.score);
    Ok(results)
}

// 每秒采两帧。排除静态片头与过短视频。允许慢速镜头逐渐偏离首帧。
fn contains_motion(samples: &[u8]) -> bool {
    let frames = samples.as_chunks::<SAMPLE_SIZE>().0.iter();
    let count = frames.len();
    if count < 4 {
        return false;
    }
    let first = &samples[..SAMPLE_SIZE];
    let active = frames
        .filter(|frame| {
            frame
                .iter()
                .zip(first)
                .filter(|(a, b)| a.abs_diff(**b) >= 8)
                .count()
                >= SAMPLE_SIZE / 32
        })
        .count();
    active * 2 >= count
}

// 取消任务或网络超时均终止本次转码。只允许本地 WebM/Ogg 输入，不执行清单或远端协议。
struct Clip(Child);
impl Drop for Clip {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

async fn download(
    client: &Client,
    ffmpeg: &Path,
    work: &Path,
    file: &Candidate,
    number: usize,
) -> Result<VideoAssetMeta> {
    let id = format!("web_{number}");
    let get = client.get(file.media.clone());
    let (ext, w, h) = if file.format == "image" {
        let bytes = bounded(get, 5 * 1024 * 1024).await?;
        let is_webp = bytes.len() >= 30 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP";
        let (ext, w, h) = if is_webp {
            let dims = match &bytes[12..16] {
                b"VP8X" if bytes.len() >= 30 => Some((
                    1 + u32::from_le_bytes([bytes[24], bytes[25], bytes[26], 0]),
                    1 + u32::from_le_bytes([bytes[27], bytes[28], bytes[29], 0]),
                )),
                b"VP8 " if bytes.len() >= 30 && &bytes[23..26] == b"\x9d\x01\x2a" => Some((
                    u32::from(u16::from_le_bytes([bytes[26], bytes[27]]) & 0x3FFF),
                    u32::from(u16::from_le_bytes([bytes[28], bytes[29]]) & 0x3FFF),
                )),
                b"VP8L" if bytes.len() >= 25 && bytes[20] == 0x2F => {
                    let b = u32::from_le_bytes([bytes[21], bytes[22], bytes[23], bytes[24]]);
                    Some(((b & 0x3FFF) + 1, ((b >> 14) & 0x3FFF) + 1))
                }
                _ => None,
            }
            .ok_or_else(|| anyhow::anyhow!("WebP 尺寸无法读取"))?;
            ("webp", dims.0, dims.1)
        } else {
            let reader =
                image::ImageReader::new(std::io::Cursor::new(&bytes)).with_guessed_format()?;
            let (w, h) = reader.into_dimensions()?;
            let ext = match image::guess_format(&bytes)? {
                image::ImageFormat::Jpeg => "jpg",
                image::ImageFormat::Png => "png",
                _ => anyhow::bail!("不支持的图片格式"),
            };
            (ext, w, h)
        };
        ensure!(w == file.width && h == file.height, "图片尺寸不符");
        std::fs::write(work.join(format!("assets/{id}.{ext}")), bytes)?;
        (ext, w, h)
    } else {
        let bytes = bounded(
            get.header("Range", format!("bytes=0-{}", MAX_VIDEO - 1)),
            MAX_VIDEO,
        )
        .await?;
        ensure!(
            bytes.starts_with(b"OggS") || bytes.starts_with(&[0x1a, 0x45, 0xdf, 0xa3]),
            "视频容器不符"
        );
        let dir = tempfile::tempdir_in(work)?;
        let original = dir.path().join("source");
        let target = dir.path().join("clip.mp4");
        let samples = dir.path().join("samples.gray");
        std::fs::write(&original, bytes)?;
        let scale =
            file.width.max(file.height).min(1920) as f64 / file.width.max(file.height) as f64;
        let w = (file.width as f64 * scale).round() as u32 & !1;
        let h = (file.height as f64 * scale).round() as u32 & !1;
        let mut clip = Clip(
            Command::new(ffmpeg)
                .args([
                    "-nostdin",
                    "-v",
                    "error",
                    "-protocol_whitelist",
                    "file",
                    "-threads",
                    "2",
                    "-max_pixels",
                    "10000000",
                    "-f",
                    file.format,
                    "-i",
                ])
                .arg(&original)
                .args([
                    "-map",
                    "0:v:0",
                    "-map_metadata",
                    "-1",
                    "-map_chapters",
                    "-1",
                    "-t",
                    "10",
                    "-an",
                    "-sn",
                    "-dn",
                    "-vf",
                    &format!("fps=24,scale={w}:{h},setsar=1"),
                    "-c:v",
                    "libx264",
                    "-preset",
                    "superfast",
                    "-crf",
                    "18",
                    "-threads",
                    "3",
                    "-pix_fmt",
                    "yuv420p",
                    "-movflags",
                    "+faststart",
                ])
                .arg(&target)
                .args([
                    "-map",
                    "0:v:0",
                    "-t",
                    "10",
                    "-vf",
                    "fps=2,scale=64:36,format=gray",
                    "-threads",
                    "1",
                    "-f",
                    "rawvideo",
                ])
                .arg(&samples)
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()?,
        );
        loop {
            if let Some(status) = clip.0.try_wait()? {
                ensure!(
                    status.success() && target.metadata()?.len() > 12_000,
                    "视频转码未完成"
                );
                break;
            }
            sleep(Duration::from_millis(40)).await;
        }
        ensure!(
            contains_motion(&std::fs::read(&samples)?),
            "视频缺少有效动态画面"
        );
        std::fs::rename(target, work.join(format!("assets/{id}.mp4")))?;
        ("mp4", w, h)
    };
    let orientation = if w > h + h / 7 {
        "landscape"
    } else if h > w + w / 7 {
        "portrait"
    } else {
        "square"
    };
    Ok(VideoAssetMeta {
        rel_path: format!("./assets/{id}.{ext}"),
        id,
        width: w,
        height: h,
        orientation: orientation.to_string(),
        caption: file.caption.clone(),
        item_id: None,
        source_name: None,
    })
}

pub(super) async fn gather(
    client: &Client,
    query: &str,
    deep: bool,
    video: bool,
    work: &Path,
    ffmpeg: &Path,
    end: Instant,
) -> Vec<(VideoAssetMeta, Candidate)> {
    let mut assets = vec![];
    let Ok(Ok(candidates)) = timeout_at(end, commons(client, query, video)).await else {
        return assets;
    };
    let total = if video {
        if deep { 3 } else { 2 }
    } else if deep {
        5
    } else {
        3
    };
    let mut index = if video { 10 } else { 1 };
    let mut candidates = candidates.into_iter().take(total + 2);
    while assets.len() < total {
        let Some(first) = candidates.next() else {
            break;
        };
        let second = if assets.len() + 1 < total {
            candidates.next()
        } else {
            None
        };

        let (a, b) = tokio::join!(
            timeout_at(end, download(client, ffmpeg, work, &first, index)),
            async {
                let next = second.as_ref()?;
                timeout_at(end, download(client, ffmpeg, work, next, index + 1))
                    .await
                    .ok()?
                    .ok()
            }
        );
        index += 1 + usize::from(second.is_some());
        if let Ok(Ok(a)) = a {
            assets.push((a, first))
        }
        if let (Some(b), Some(second)) = (b, second) {
            assets.push((b, second))
        }
        if Instant::now() >= end {
            break;
        }
    }
    assets
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn permit_only_explicit_public_domain_or_cc0() {
        let mut meta = serde_json::json!({
            "AttributionRequired":{"value":"false"},
            "Restrictions":{"value":""},
            "Copyrighted":{"value":"False"},
            "LicenseShortName":{"value":"Public domain"},
            "License":{"value":"pd"},
        });
        assert_eq!(license(&meta), Some("Public domain"));
        meta["License"]["value"] = "cc0".into();
        assert!(license(&meta).is_none());
        meta["LicenseShortName"]["value"] = "CC0".into();
        assert_eq!(license(&meta), Some("CC0 1.0"));
        meta["Restrictions"]["value"] = "personality rights".into();
        assert!(license(&meta).is_none());
        meta["Restrictions"]["value"] = "".into();
        meta["AttributionRequired"]["value"] = "true".into();
        assert!(license(&meta).is_none());
        assert!(license(&Value::Null).is_none());
    }

    #[test]
    fn allow_only_direct_commons_media() {
        assert!(media_url("https://thumb.wikimedia.org/wikipedia/commons/thumb/0/a.jpg").is_some());
        for url in [
            "https://127.0.0.1/wikipedia/commons/a",
            "http://upload.wikimedia.org/wikipedia/commons/a",
            "https://upload.wikimedia.org:8443/wikipedia/commons/a",
            "https://a@upload.wikimedia.org/wikipedia/commons/a",
            "https://upload.wikimedia.org.attacker.org/wikipedia/commons/a",
            "https://upload.wikimedia.org/wikipedia/commons/../private",
        ] {
            assert!(media_url(url).is_none(), "{url}");
        }
    }

    #[test]
    fn reject_short_and_static_credits_but_keep_slow_motion() {
        let mut samples = vec![100; SAMPLE_SIZE * 10];
        assert!(!contains_motion(&samples));
        for (i, row) in samples
            .as_chunks_mut::<SAMPLE_SIZE>()
            .0
            .iter_mut()
            .enumerate()
        {
            row[..SAMPLE_SIZE / 8].fill(100 + (i * 3) as u8)
        }
        assert!(!contains_motion(&samples[..SAMPLE_SIZE * 3]));
        assert!(contains_motion(&samples));
    }
}
