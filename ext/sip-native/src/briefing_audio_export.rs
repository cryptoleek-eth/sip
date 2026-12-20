/**
 * [INPUT]: depends on anyhow, chrono, dirs, serde_json, std::process::Command, tempfile::TempDir, subcast_core::videoclip::find_ffmpeg, and SipState
 * [OUTPUT]: exports export_briefing_audio(state, payload) — stitches multi-segment Daily Briefing TTS audio with natural section-aware silence padding, 2-pass EBU R128 (-16 LUFS / -1.5 dBTP) loudness normalization, embedded ID3v2.3 metadata & per-article chapter markers (MP3 with M4A fallback), zero-FFmpeg macOS CoreAudio afconvert fallback, and atomic save to ~/Downloads
 * [POS]: Native broadcast-grade audio mastering & export pipeline for Daily Briefing voice playback
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use std::fs::{self, File};
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::process::Command;

use anyhow::{anyhow, Context, Result};
use serde_json::{json, Value};
use tempfile::TempDir;

use crate::state::SipState;

const SAMPLE_RATE: u32 = 44_100;
const LEADING_SILENCE_MS: u32 = 150;

#[derive(Debug, Clone)]
struct BriefingAudioSegmentInput {
    path: PathBuf,
    label: String,
    section: String,
}

#[derive(Debug, Clone, PartialEq)]
struct LoudnormStats {
    input_i: f64,
    input_tp: f64,
    input_lra: f64,
    input_thresh: f64,
    target_offset: f64,
}

pub fn sanitize_audio_title(raw: &str, fallback: &str) -> String {
    let cleaned: String = raw
        .chars()
        .map(|c| match c {
            '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|' => ' ',
            _ if c.is_control() => ' ',
            _ => c,
        })
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .take(64)
        .collect();
    if cleaned.is_empty() {
        fallback.to_string()
    } else {
        cleaned
    }
}

pub fn unique_export_path(dir: &Path, base: &str, ext: &str) -> PathBuf {
    let first = dir.join(format!("{base}.{ext}"));
    if !first.exists() {
        return first;
    }
    for n in 2..1000 {
        let cand = dir.join(format!("{base} ({n}).{ext}"));
        if !cand.exists() {
            return cand;
        }
    }
    let ts = chrono::Utc::now().timestamp();
    dir.join(format!("{base}-{ts}.{ext}"))
}

pub fn segment_trailing_pause_ms(section: &str, next_section: Option<&str>) -> u32 {
    match (section, next_section) {
        (_, None) => 300,
        (_, Some("outro")) => 600,
        ("intro", _) | ("deep", _) => 550,
        ("brief", Some("brief")) => 400,
        _ => 450,
    }
}

pub fn escape_ffmetadata_value(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for c in s.chars() {
        match c {
            '\\' | '=' | ';' | '#' => {
                out.push('\\');
                out.push(c);
            }
            '\n' => {
                out.push_str("\\\n");
            }
            '\r' => {}
            _ => out.push(c),
        }
    }
    out
}

pub fn build_ffmetadata(
    title: &str,
    artist: &str,
    album: &str,
    date: &str,
    chapters: &[(u64, u64, String)],
) -> String {
    let mut out = String::from(";FFMETADATA1\n");
    out.push_str(&format!("title={}\n", escape_ffmetadata_value(title)));
    out.push_str(&format!("artist={}\n", escape_ffmetadata_value(artist)));
    out.push_str(&format!("album={}\n", escape_ffmetadata_value(album)));
    if !date.trim().is_empty() {
        out.push_str(&format!("date={}\n", escape_ffmetadata_value(date.trim())));
    }
    out.push_str("genre=Podcast\n");
    for (start_ms, end_ms, label) in chapters {
        let safe_end = (*end_ms).max(*start_ms + 1);
        out.push_str("\n[CHAPTER]\n");
        out.push_str("TIMEBASE=1/1000\n");
        out.push_str(&format!("START={start_ms}\n"));
        out.push_str(&format!("END={safe_end}\n"));
        out.push_str(&format!("title={}\n", escape_ffmetadata_value(label)));
    }
    out
}

fn parse_f64_field(obj: &Value, key: &str) -> Option<f64> {
    let v = obj.get(key)?;
    let parsed = match v {
        Value::Number(n) => n.as_f64(),
        Value::String(s) => s.trim().parse::<f64>().ok(),
        _ => None,
    }?;
    if parsed.is_finite() {
        Some(parsed)
    } else {
        None
    }
}

fn parse_loudnorm_json(stderr: &str) -> Option<LoudnormStats> {
    let end = stderr.rfind('}')?;
    let start = stderr[..end].rfind('{')?;
    let slice = &stderr[start..=end];
    let obj: Value = serde_json::from_str(slice).ok()?;
    let input_i = parse_f64_field(&obj, "input_i")?;
    let input_tp = parse_f64_field(&obj, "input_tp")?;
    let input_lra = parse_f64_field(&obj, "input_lra")?;
    let input_thresh = parse_f64_field(&obj, "input_thresh")?;
    let target_offset = parse_f64_field(&obj, "target_offset")?;
    if input_i <= -60.0 {
        return None;
    }
    Some(LoudnormStats {
        input_i,
        input_tp,
        input_lra,
        input_thresh,
        target_offset,
    })
}

fn find_wav_data_chunk(path: &Path) -> Result<(u64, u64)> {
    let mut f = File::open(path).with_context(|| format!("无法打开 WAV 文件：{}", path.display()))?;
    let file_len = f.metadata()?.len();
    let mut header = [0u8; 12];
    if f.read_exact(&mut header).is_ok() && &header[0..4] == b"RIFF" && &header[8..12] == b"WAVE" {
        let mut pos = 12u64;
        let mut chunk_hdr = [0u8; 8];
        while pos + 8 <= file_len {
            f.seek(SeekFrom::Start(pos))?;
            if f.read_exact(&mut chunk_hdr).is_err() {
                break;
            }
            let chunk_id = &chunk_hdr[0..4];
            let chunk_size = u32::from_le_bytes([
                chunk_hdr[4],
                chunk_hdr[5],
                chunk_hdr[6],
                chunk_hdr[7],
            ]) as u64;
            let data_offset = pos + 8;
            if chunk_id == b"data" {
                let avail = file_len.saturating_sub(data_offset);
                return Ok((data_offset, chunk_size.min(avail)));
            }
            let padded = chunk_size + (chunk_size & 1);
            pos = match data_offset.checked_add(padded) {
                Some(next) if next > pos => next,
                _ => break,
            };
        }
    }
    Ok((44.min(file_len), file_len.saturating_sub(44)))
}

fn wav_pcm16_mono_duration_ms(path: &Path, sample_rate: u32) -> Result<u64> {
    let (_, data_bytes) = find_wav_data_chunk(path)?;
    let bytes_per_sec = sample_rate as u64 * 2;
    if bytes_per_sec == 0 {
        return Ok(0);
    }
    Ok((data_bytes * 1000) / bytes_per_sec)
}

fn read_wav_pcm16_samples(path: &Path) -> Result<Vec<i16>> {
    let (offset, data_bytes) = find_wav_data_chunk(path)?;
    let mut f = File::open(path)?;
    f.seek(SeekFrom::Start(offset))?;
    let aligned = (data_bytes & !1) as usize;
    let mut raw = vec![0u8; aligned];
    f.read_exact(&mut raw)?;
    let mut samples = Vec::with_capacity(aligned / 2);
    for chunk in raw.chunks_exact(2) {
        samples.push(i16::from_le_bytes([chunk[0], chunk[1]]));
    }
    Ok(samples)
}

fn write_wav_pcm16_mono(path: &Path, samples: &[i16], sample_rate: u32) -> Result<()> {
    let data_bytes = (samples.len() as u32).saturating_mul(2);
    let byte_rate = sample_rate.saturating_mul(2);
    let mut f = File::create(path)?;
    f.write_all(b"RIFF")?;
    f.write_all(&(36u32.saturating_add(data_bytes)).to_le_bytes())?;
    f.write_all(b"WAVE")?;
    f.write_all(b"fmt ")?;
    f.write_all(&16u32.to_le_bytes())?;
    f.write_all(&1u16.to_le_bytes())?; // PCM
    f.write_all(&1u16.to_le_bytes())?; // Mono
    f.write_all(&sample_rate.to_le_bytes())?;
    f.write_all(&byte_rate.to_le_bytes())?;
    f.write_all(&2u16.to_le_bytes())?; // Block align
    f.write_all(&16u16.to_le_bytes())?; // Bits per sample
    f.write_all(b"data")?;
    f.write_all(&data_bytes.to_le_bytes())?;
    let mut buf = Vec::with_capacity(samples.len() * 2);
    for &s in samples {
        buf.extend_from_slice(&s.to_le_bytes());
    }
    f.write_all(&buf)?;
    Ok(())
}

fn stitch_pcm16_mono_wav(
    wav_paths: &[(PathBuf, u32)],
    leading_silence_ms: u32,
    out_path: &Path,
    sample_rate: u32,
) -> Result<Vec<(u64, u64)>> {
    let ms_to_samples = |ms: u32| -> usize { ((sample_rate as u64 * ms as u64) / 1000) as usize };
    let mut combined: Vec<i16> = Vec::new();
    let mut chapters: Vec<(u64, u64, )> = Vec::with_capacity(wav_paths.len());

    combined.resize(ms_to_samples(leading_silence_ms), 0);
    let mut cursor_samples = combined.len() as u64;

    for (idx, (wav_path, trailing_ms)) in wav_paths.iter().enumerate() {
        let seg_start_samples = if idx == 0 { 0 } else { cursor_samples };
        let seg_samples = read_wav_pcm16_samples(wav_path)?;
        combined.extend_from_slice(&seg_samples);
        let pad_samples = ms_to_samples(*trailing_ms);
        combined.resize(combined.len() + pad_samples, 0);
        cursor_samples = combined.len() as u64;
        let start_ms = (seg_start_samples * 1000) / sample_rate as u64;
        let end_ms = (cursor_samples * 1000) / sample_rate as u64;
        chapters.push((start_ms, end_ms));
    }

    // Gentle peak-safe RMS loudness normalization (target RMS -18 dBFS, peak cap -1.5 dBFS, max +12 dB)
    if !combined.is_empty() {
        let mut sum_sq = 0.0f64;
        let mut max_abs = 0.0f64;
        for &s in &combined {
            let v = s as f64 / 32768.0;
            sum_sq += v * v;
            let a = v.abs();
            if a > max_abs {
                max_abs = a;
            }
        }
        let rms = (sum_sq / combined.len() as f64).sqrt();
        if rms > 1e-4 && max_abs > 1e-4 {
            let target_rms = 10.0f64.powf(-18.0 / 20.0);
            let peak_cap = 10.0f64.powf(-1.5 / 20.0);
            let max_gain = 10.0f64.powf(12.0 / 20.0);
            let gain = (target_rms / rms).min(peak_cap / max_abs).min(max_gain);
            if (gain - 1.0).abs() > 0.02 {
                for s in &mut combined {
                    let scaled = (*s as f64 * gain).round().clamp(-32767.0, 32767.0);
                    *s = scaled as i16;
                }
            }
        }
    }

    write_wav_pcm16_mono(out_path, &combined, sample_rate)?;
    Ok(chapters)
}

fn concat_escape_path(path: &Path) -> String {
    path.to_string_lossy().replace('\'', "'\\''")
}

fn run_ffmpeg_master(
    ffmpeg: &Path,
    tmp_dir: &Path,
    segments: &[BriefingAudioSegmentInput],
    title: &str,
    artist: &str,
    album: &str,
    date: &str,
) -> Result<(PathBuf, &'static str, u64, bool)> {
    let mut concat_lines = Vec::with_capacity(segments.len());
    let mut chapters: Vec<(u64, u64, String)> = Vec::with_capacity(segments.len());
    let mut cursor_ms = 0u64;

    for (i, seg) in segments.iter().enumerate() {
        let next_section = segments.get(i + 1).map(|s| s.section.as_str());
        let pause_ms = segment_trailing_pause_ms(&seg.section, next_section);
        let pad_s = pause_ms as f64 / 1000.0;
        let af = if i == 0 {
            format!("adelay={LEADING_SILENCE_MS}:all=1,apad=pad_dur={pad_s:.3}")
        } else {
            format!("apad=pad_dur={pad_s:.3}")
        };
        let seg_wav = tmp_dir.join(format!("seg_{i:03}.wav"));
        let status = Command::new(ffmpeg)
            .args(["-y", "-hide_banner", "-loglevel", "error", "-i"])
            .arg(&seg.path)
            .args(["-af", &af, "-ar", &SAMPLE_RATE.to_string(), "-ac", "1", "-c:a", "pcm_s16le"])
            .arg(&seg_wav)
            .output()
            .with_context(|| format!("调用 FFmpeg 处理音频分段失败：{}", seg.path.display()))?;
        if !status.status.success() {
            let err = String::from_utf8_lossy(&status.stderr);
            return Err(anyhow!("音频分段转码失败：{err}"));
        }
        let dur_ms = wav_pcm16_mono_duration_ms(&seg_wav, SAMPLE_RATE)?;
        let label = if seg.label.trim().is_empty() {
            format!("第 {} 段", i + 1)
        } else {
            seg.label.trim().to_string()
        };
        chapters.push((cursor_ms, cursor_ms + dur_ms, label));
        cursor_ms += dur_ms;
        concat_lines.push(format!("file '{}'", concat_escape_path(&seg_wav)));
    }

    let concat_txt = tmp_dir.join("concat.txt");
    fs::write(&concat_txt, concat_lines.join("\n"))?;

    let master_raw = tmp_dir.join("master_raw.wav");
    let concat_out = Command::new(ffmpeg)
        .args(["-y", "-hide_banner", "-loglevel", "error", "-f", "concat", "-safe", "0", "-i"])
        .arg(&concat_txt)
        .args(["-c", "copy"])
        .arg(&master_raw)
        .output()
        .context("调用 FFmpeg 拼接音频失败")?;
    if !concat_out.status.success() {
        let err = String::from_utf8_lossy(&concat_out.stderr);
        return Err(anyhow!("音频拼接失败：{err}"));
    }

    let metadata_txt = tmp_dir.join("metadata.txt");
    fs::write(
        &metadata_txt,
        build_ffmetadata(title, artist, album, date, &chapters),
    )?;

    // Pass 1: measure integrated loudness across the full stitched episode.
    let pass1 = Command::new(ffmpeg)
        .args(["-hide_banner", "-i"])
        .arg(&master_raw)
        .args([
            "-af",
            "loudnorm=I=-16:TP=-1.5:LRA=11:print_format=json",
            "-f",
            "null",
            "-",
        ])
        .output();
    let loudnorm_af = match pass1 {
        Ok(out) => {
            let stderr = String::from_utf8_lossy(&out.stderr);
            if let Some(st) = parse_loudnorm_json(&stderr) {
                format!(
                    "loudnorm=I=-16:TP=-1.5:LRA=11:measured_I={:.2}:measured_TP={:.2}:measured_LRA={:.2}:measured_thresh={:.2}:offset={:.2}:linear=true:print_format=summary",
                    st.input_i, st.input_tp, st.input_lra, st.input_thresh, st.target_offset
                )
            } else {
                "loudnorm=I=-16:TP=-1.5:LRA=11".to_string()
            }
        }
        Err(_) => "loudnorm=I=-16:TP=-1.5:LRA=11".to_string(),
    };

    let encode = |out_path: &Path, codec_args: &[&str], with_af: Option<&str>| -> Result<()> {
        let mut cmd = Command::new(ffmpeg);
        cmd.args(["-y", "-hide_banner", "-loglevel", "error", "-i"])
            .arg(&master_raw)
            .arg("-i")
            .arg(&metadata_txt)
            .args(["-map", "0:a", "-map_metadata", "1"]);
        if let Some(af) = with_af {
            cmd.args(["-af", af]);
        }
        cmd.args(codec_args).arg(out_path);
        let out = cmd.output().context("调用 FFmpeg 编码最终音频失败")?;
        if !out.status.success() {
            let err = String::from_utf8_lossy(&out.stderr);
            return Err(anyhow!("{err}"));
        }
        Ok(())
    };

    let mp3_path = tmp_dir.join("out.mp3");
    let mp3_args = [
        "-c:a",
        "libmp3lame",
        "-b:a",
        "128k",
        "-ar",
        "44100",
        "-ac",
        "1",
        "-id3v2_version",
        "3",
    ];
    if encode(&mp3_path, &mp3_args, Some(&loudnorm_af)).is_ok() && mp3_path.is_file() {
        return Ok((mp3_path, "mp3", cursor_ms, true));
    }
    if encode(&mp3_path, &mp3_args, None).is_ok() && mp3_path.is_file() {
        return Ok((mp3_path, "mp3", cursor_ms, false));
    }

    let m4a_path = tmp_dir.join("out.m4a");
    let m4a_args = [
        "-c:a",
        "aac",
        "-b:a",
        "128k",
        "-ar",
        "44100",
        "-ac",
        "1",
        "-movflags",
        "+faststart",
    ];
    if encode(&m4a_path, &m4a_args, Some(&loudnorm_af)).is_ok() && m4a_path.is_file() {
        return Ok((m4a_path, "m4a", cursor_ms, true));
    }
    encode(&m4a_path, &m4a_args, None)
        .map_err(|e| anyhow!("FFmpeg 导出 MP3 与 M4A 均失败：{e}"))?;
    Ok((m4a_path, "m4a", cursor_ms, false))
}

#[cfg(target_os = "macos")]
fn run_macos_afconvert_fallback(
    tmp_dir: &Path,
    segments: &[BriefingAudioSegmentInput],
) -> Result<(PathBuf, &'static str, u64, bool)> {
    let mut wav_inputs: Vec<(PathBuf, u32)> = Vec::with_capacity(segments.len());
    for (i, seg) in segments.iter().enumerate() {
        let next_section = segments.get(i + 1).map(|s| s.section.as_str());
        let pause_ms = segment_trailing_pause_ms(&seg.section, next_section);
        let seg_wav = tmp_dir.join(format!("mac_seg_{i:03}.wav"));
        let out = Command::new("afconvert")
            .args(["-f", "WAVE", "-d", "LEI16@44100", "-c", "1"])
            .arg(&seg.path)
            .arg(&seg_wav)
            .output()
            .context("调用 macOS afconvert 解码音频失败")?;
        if !out.status.success() || !seg_wav.is_file() {
            let err = String::from_utf8_lossy(&out.stderr);
            return Err(anyhow!("afconvert 解码分段失败：{err}"));
        }
        wav_inputs.push((seg_wav, pause_ms));
    }

    let master_wav = tmp_dir.join("mac_master.wav");
    let chapters = stitch_pcm16_mono_wav(&wav_inputs, LEADING_SILENCE_MS, &master_wav, SAMPLE_RATE)?;
    let total_ms = chapters.last().map(|c| c.1).unwrap_or(0);

    let out_m4a = tmp_dir.join("mac_out.m4a");
    let enc = Command::new("afconvert")
        .args(["-f", "m4af", "-d", "aac", "-b", "128000"])
        .arg(&master_wav)
        .arg(&out_m4a)
        .output()
        .context("调用 macOS afconvert 编码 M4A 失败")?;
    if !enc.status.success() || !out_m4a.is_file() {
        let err = String::from_utf8_lossy(&enc.stderr);
        return Err(anyhow!("afconvert 编码 M4A 失败：{err}"));
    }
    Ok((out_m4a, "m4a", total_ms, true))
}

#[cfg(not(target_os = "macos"))]
fn run_non_macos_wav_fallback(
    tmp_dir: &Path,
    segments: &[BriefingAudioSegmentInput],
) -> Result<(PathBuf, &'static str, u64, bool)> {
    let all_wav = segments.iter().all(|s| {
        s.path
            .extension()
            .and_then(|e| e.to_str())
            .map(|e| e.eq_ignore_ascii_case("wav"))
            .unwrap_or(false)
    });
    if !all_wav {
        return Err(anyhow!("未检测到 FFmpeg，请安装 FFmpeg 后再导出完整音频"));
    }
    let mut wav_inputs: Vec<(PathBuf, u32)> = Vec::with_capacity(segments.len());
    for (i, seg) in segments.iter().enumerate() {
        let next_section = segments.get(i + 1).map(|s| s.section.as_str());
        let pause_ms = segment_trailing_pause_ms(&seg.section, next_section);
        wav_inputs.push((seg.path.clone(), pause_ms));
    }
    let out_wav = tmp_dir.join("out.wav");
    let chapters = stitch_pcm16_mono_wav(&wav_inputs, LEADING_SILENCE_MS, &out_wav, SAMPLE_RATE)?;
    let total_ms = chapters.last().map(|c| c.1).unwrap_or(0);
    Ok((out_wav, "wav", total_ms, true))
}

pub async fn export_briefing_audio(state: &SipState, payload: &Value) -> Result<Value> {
    let raw_title = payload
        .get("title")
        .and_then(Value::as_str)
        .unwrap_or("今日细品早报");
    let title = sanitize_audio_title(raw_title, "今日细品早报");
    let date = payload
        .get("date")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let artist = payload
        .get("artist")
        .and_then(Value::as_str)
        .filter(|s| !s.trim().is_empty())
        .unwrap_or("Sip · 细品")
        .to_string();
    let album = payload
        .get("album")
        .and_then(Value::as_str)
        .filter(|s| !s.trim().is_empty())
        .unwrap_or("今日早报")
        .to_string();

    let raw_segments = payload
        .get("segments")
        .and_then(Value::as_array)
        .filter(|a| !a.is_empty())
        .ok_or_else(|| anyhow!("缺少可导出的早报音频分段"))?;

    let mut segments = Vec::with_capacity(raw_segments.len());
    for (idx, item) in raw_segments.iter().enumerate() {
        let raw_path = item
            .get("path")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| anyhow!("第 {} 个音频分段缺少路径", idx + 1))?;
        let clean = raw_path.strip_prefix("file://").unwrap_or(raw_path);
        let p = PathBuf::from(clean);
        if !p.is_file() {
            return Err(anyhow!("音频分段文件不存在：{clean}"));
        }
        let label = item
            .get("label")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        let section = item
            .get("section")
            .and_then(Value::as_str)
            .unwrap_or("brief")
            .to_string();
        segments.push(BriefingAudioSegmentInput {
            path: p,
            label,
            section,
        });
    }

    let data_dir = state.subcast.data.clone();
    let chapters_count = segments.len();

    tokio::task::spawn_blocking(move || -> Result<Value> {
        let tmp = TempDir::new().context("无法创建临时音频处理目录")?;
        let ffmpeg = subcast_core::videoclip::find_ffmpeg(&data_dir);

        let (src_file, ext, total_ms, normalized) = match ffmpeg {
            Some(bin) => run_ffmpeg_master(&bin, tmp.path(), &segments, &title, &artist, &album, &date)?,
            None => {
                #[cfg(target_os = "macos")]
                {
                    run_macos_afconvert_fallback(tmp.path(), &segments)?
                }
                #[cfg(not(target_os = "macos"))]
                {
                    run_non_macos_wav_fallback(tmp.path(), &segments)?
                }
            }
        };

        let downloads = dirs::download_dir()
            .or_else(|| dirs::home_dir().map(|h| h.join("Downloads")))
            .ok_or_else(|| anyhow!("找不到下载文件夹"))?;
        if !downloads.exists() {
            fs::create_dir_all(&downloads)?;
        }
        let dest = unique_export_path(&downloads, &title, ext);
        let part_name = format!(
            ".{}.{}.part",
            dest.file_name().and_then(|n| n.to_str()).unwrap_or("sip-briefing"),
            std::process::id()
        );
        let part_path = downloads.join(part_name);
        if let Err(e) = fs::copy(&src_file, &part_path) {
            let _ = fs::remove_file(&part_path);
            return Err(anyhow!("保存导出音频失败：{e}"));
        }
        if let Err(e) = fs::rename(&part_path, &dest) {
            let _ = fs::remove_file(&part_path);
            return Err(anyhow!("写入下载文件夹失败：{e}"));
        }

        let bytes = fs::metadata(&dest).map(|m| m.len()).unwrap_or(0);
        let file_name = dest
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("briefing")
            .to_string();
        let duration_sec = (total_ms as f64 / 1000.0 * 10.0).round() / 10.0;

        Ok(json!({
            "path": dest.to_string_lossy(),
            "fileName": file_name,
            "bytes": bytes,
            "durationSec": duration_sec,
            "chaptersCount": chapters_count,
            "format": ext,
            "normalized": normalized,
        }))
    })
    .await
    .map_err(|e| anyhow!("导出任务异常中断：{e}"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sanitize_audio_title_strips_illegal_chars_and_falls_back() {
        assert_eq!(
            sanitize_audio_title("今日细品: 第 42 期 / 2026*12?18", "fallback"),
            "今日细品 第 42 期 2026 12 18"
        );
        assert_eq!(sanitize_audio_title("///:::", "今日细品早报"), "今日细品早报");
    }

    #[test]
    fn segment_trailing_pause_matches_editorial_pacing() {
        assert_eq!(segment_trailing_pause_ms("intro", Some("deep")), 550);
        assert_eq!(segment_trailing_pause_ms("deep", Some("deep")), 550);
        assert_eq!(segment_trailing_pause_ms("brief", Some("brief")), 400);
        assert_eq!(segment_trailing_pause_ms("brief", Some("outro")), 600);
        assert_eq!(segment_trailing_pause_ms("outro", None), 300);
        assert_eq!(segment_trailing_pause_ms("other", Some("deep")), 450);
    }

    #[test]
    fn ffmetadata_escapes_special_characters_and_builds_chapters() {
        assert_eq!(escape_ffmetadata_value("a=b;c#d\\e\nf"), "a\\=b\\;c\\#d\\\\e\\\nf");
        let meta = build_ffmetadata(
            "今日=早报",
            "Sip · 细品",
            "今日早报",
            "2026-12-18",
            &[
                (0, 12000, "开场; 测试".to_string()),
                (12000, 35000, "深度#1".to_string()),
            ],
        );
        assert!(meta.starts_with(";FFMETADATA1\n"));
        assert!(meta.contains("title=今日\\=早报\n"));
        assert!(meta.contains("genre=Podcast\n"));
        assert!(meta.contains("START=0\nEND=12000\ntitle=开场\\; 测试\n"));
        assert!(meta.contains("START=12000\nEND=35000\ntitle=深度\\#1\n"));
    }

    #[test]
    fn parse_loudnorm_json_extracts_valid_stats_and_rejects_silence() {
        let stderr = r#"
[Parsed_loudnorm_0 @ 0x123]
{
	"input_i" : "-19.50",
	"input_tp" : "-2.20",
	"input_lra" : "8.50",
	"input_thresh" : "-29.80",
	"output_i" : "-16.00",
	"target_offset" : "0.15"
}
"#;
        let parsed = parse_loudnorm_json(stderr).expect("should parse valid loudnorm json");
        assert!((parsed.input_i - (-19.5)).abs() < 1e-6);
        assert!((parsed.input_tp - (-2.2)).abs() < 1e-6);
        assert!((parsed.input_lra - 8.5).abs() < 1e-6);
        assert!((parsed.input_thresh - (-29.8)).abs() < 1e-6);
        assert!((parsed.target_offset - 0.15).abs() < 1e-6);

        let silent = r#"{ "input_i": "-inf", "input_tp": "-inf", "input_lra": "0.0", "input_thresh": "-70.0", "target_offset": "0.0" }"#;
        assert!(parse_loudnorm_json(silent).is_none());
    }

    #[test]
    fn stitch_pcm16_mono_wav_roundtrip_and_duration() {
        let tmp = TempDir::new().unwrap();
        let seg1 = tmp.path().join("s1.wav");
        let seg2 = tmp.path().join("s2.wav");
        let out = tmp.path().join("master.wav");

        let sr = 44_100u32;
        // 0.1s sine tone at low volume to exercise normalization
        let tone1: Vec<i16> = (0..4410)
            .map(|i| ((i as f64 * 0.06).sin() * 4000.0) as i16)
            .collect();
        let tone2: Vec<i16> = (0..8820)
            .map(|i| ((i as f64 * 0.09).sin() * 4000.0) as i16)
            .collect();
        write_wav_pcm16_mono(&seg1, &tone1, sr).unwrap();
        write_wav_pcm16_mono(&seg2, &tone2, sr).unwrap();

        let chapters = stitch_pcm16_mono_wav(
            &[(seg1, 200), (seg2, 100)],
            150,
            &out,
            sr,
        )
        .unwrap();
        assert_eq!(chapters.len(), 2);
        // 150 lead + 100 tone1 + 200 pause = 450 ms; + 200 tone2 + 100 pause = 750 ms
        assert_eq!(chapters[0], (0, 450));
        assert_eq!(chapters[1], (450, 750));
        assert_eq!(wav_pcm16_mono_duration_ms(&out, sr).unwrap(), 750);
    }
}
