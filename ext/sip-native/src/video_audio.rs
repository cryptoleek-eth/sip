/**
 * [INPUT]: video_prompt 提供分镜和音效时刻。FFmpeg 读取配音和本地音乐。
 * [OUTPUT]: 合成音效、混音和响度归一化。按最终帧数给旁白补静音。
 * [POS]: 原生和自由模式共用混音与音轨终点规则。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use crate::video_prompt::{VideoDirectorPlan, VideoScene};
use anyhow::{Context, Result, anyhow};
use std::f64::consts::PI;
use std::fs::File;
use std::io::{BufWriter, Write};
use std::path::{Path, PathBuf};
use std::process::Command;

const SAMPLE_RATE: u32 = 44_100;

/// 用画面帧数决定终点。以编码队列先结束的流为准会丢掉停顿或多出一帧静音。
#[cfg(target_os = "macos")]
pub(crate) fn fit_audio(frames: usize, fps: u32) -> String {
    format!("apad,atrim=end={:.9}", frames as f64 / fps as f64)
}

const BGM_WARM_AMBIENT: &[u8] = include_bytes!("../assets/video-bgm/warm-ambient.m4a");
const BGM_EDITORIAL_PULSE: &[u8] = include_bytes!("../assets/video-bgm/editorial-pulse.m4a");
const BGM_CINEMATIC_DEEP: &[u8] = include_bytes!("../assets/video-bgm/cinematic-deep.m4a");
const BGM_CRISP_TECH: &[u8] = include_bytes!("../assets/video-bgm/crisp-tech.m4a");

fn bundled_bgm_for_mood(mood: &str) -> Option<(&'static str, &'static [u8])> {
    let norm = mood.trim().to_ascii_lowercase();
    if norm == "none" || norm == "silent" {
        return None;
    }
    match norm.as_str() {
        "editorial-pulse" => Some(("editorial-pulse", BGM_EDITORIAL_PULSE)),
        "cinematic-deep" => Some(("cinematic-deep", BGM_CINEMATIC_DEEP)),
        "crisp-tech" => Some(("crisp-tech", BGM_CRISP_TECH)),
        _ => Some(("warm-ambient", BGM_WARM_AMBIENT)),
    }
}

fn resolve_bgm_track(data_dir: Option<&Path>, mood: &str, work_dir: &Path) -> Option<PathBuf> {
    if let Some(custom) = find_custom_bgm_file(data_dir, mood) {
        return Some(custom);
    }
    let (key, bytes) = bundled_bgm_for_mood(mood)?;
    let out = work_dir.join(format!("bgm_{key}.m4a"));
    if std::fs::write(&out, bytes).is_ok() {
        Some(out)
    } else {
        None
    }
}

/// Deterministic lightweight PRNG (SplitMix64) so sound synthesis is reproducible and fast.
struct Rng(u64);

impl Rng {
    fn new(seed: u64) -> Self {
        Self(seed.wrapping_add(0x9E37_79B9_7F4A_7C15))
    }

    fn next_f64(&mut self) -> f64 {
        self.0 = self.0.wrapping_add(0x9E37_79B9_7F4A_7C15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        z ^= z >> 31;
        ((z >> 11) as f64) / ((1_u64 << 53) as f64) * 2.0 - 1.0
    }
}

fn add_sample(buf_l: &mut [f32], buf_r: &mut [f32], idx: usize, l: f64, r: f64) {
    if idx < buf_l.len() {
        buf_l[idx] += l as f32;
        buf_r[idx] += r as f32;
    }
}

/// Renders a warm, unobtrusive 4-bar chord-progression ambient bed matched to `audio_mood`.
fn render_ambient_bed(buf_l: &mut [f32], buf_r: &mut [f32], total_sec: f64, mood: &str) {
    let mood_norm = mood.trim().to_ascii_lowercase();
    if mood_norm == "none" || mood_norm == "silent" {
        return;
    }

    // 4-bar chord progressions (root, fifth, ninth/third) for podcast/documentary warmth
    let (chords, bar_sec, base_gain, pulse_bpm): ([[f64; 3]; 4], f64, f64, f64) =
        match mood_norm.as_str() {
            "cinematic-deep" => (
                [
                    [65.41, 98.00, 146.83], // Csus2
                    [55.00, 82.41, 130.81], // Am7
                    [58.27, 87.31, 130.81], // Bbmaj7
                    [65.41, 98.00, 123.47], // Cmaj7
                ],
                4.2,
                0.030,
                0.0,
            ),
            "crisp-tech" => (
                [
                    [110.00, 164.81, 246.94], // Asus2
                    [98.00, 146.83, 220.00],  // Gsus2
                    [87.31, 130.81, 196.00],  // Fmaj9
                    [98.00, 146.83, 246.94],  // G6
                ],
                3.2,
                0.022,
                92.0,
            ),
            "editorial-pulse" => (
                [
                    [98.00, 146.83, 220.00],  // Gsus2
                    [82.41, 123.47, 196.00],  // Em7
                    [130.81, 196.00, 293.66], // Csus2
                    [110.00, 164.81, 246.94], // Asus2
                ],
                3.6,
                0.024,
                84.0,
            ),
            _ => (
                [
                    [87.31, 130.81, 196.00],  // Fmaj9
                    [98.00, 146.83, 220.00],  // Gsus2
                    [110.00, 164.81, 261.63], // Am7
                    [130.81, 196.00, 246.94], // Cmaj7
                ],
                4.0,
                0.026,
                0.0,
            ),
        };

    let n = buf_l.len();
    let sr = SAMPLE_RATE as f64;
    let fade_in = (1.1_f64).min(total_sec * 0.25);
    let fade_out = (1.4_f64).min(total_sec * 0.25);
    let mut lp_l = 0.0_f64;
    let mut lp_r = 0.0_f64;

    for i in 0..n {
        let t = i as f64 / sr;
        let env_in = if fade_in > 0.0 {
            (t / fade_in).clamp(0.0, 1.0)
        } else {
            1.0
        };
        let env_out = if fade_out > 0.0 {
            ((total_sec - t) / fade_out).clamp(0.0, 1.0)
        } else {
            1.0
        };

        // Smooth crossfade between 4-bar chords (0.45s blend at bar boundary)
        let bar_pos = t / bar_sec;
        let cur_idx = (bar_pos.floor() as usize) % 4;
        let next_idx = (cur_idx + 1) % 4;
        let frac = bar_pos - bar_pos.floor();
        let xfade_win = (0.45 / bar_sec).clamp(0.05, 0.25);
        let blend = if frac > 1.0 - xfade_win {
            ((frac - (1.0 - xfade_win)) / xfade_win).clamp(0.0, 1.0)
        } else {
            0.0
        };
        let f0 = chords[cur_idx][0] * (1.0 - blend) + chords[next_idx][0] * blend;
        let f1 = chords[cur_idx][1] * (1.0 - blend) + chords[next_idx][1] * blend;
        let f2 = chords[cur_idx][2] * (1.0 - blend) + chords[next_idx][2] * blend;

        // Warm electric-piano / pad harmonic blend + subtle breathing LFO
        let lfo = 0.84 + 0.16 * (2.0 * PI * 0.22 * t).sin();
        let pulse_env = if pulse_bpm > 1.0 {
            let beat_phase = (t * pulse_bpm / 60.0).fract();
            0.88 + 0.12 * (-beat_phase * 5.5).exp()
        } else {
            1.0
        };
        let env = env_in * env_out * lfo * pulse_env * base_gain;

        let s0 = (2.0 * PI * f0 * t).sin() * 0.48 + (2.0 * PI * f0 * 2.0 * t).sin() * 0.10;
        let s1_l =
            (2.0 * PI * (f1 - 0.16) * t).sin() * 0.30 + (2.0 * PI * f1 * 2.0 * t).sin() * 0.06;
        let s1_r =
            (2.0 * PI * (f1 + 0.16) * t).sin() * 0.30 + (2.0 * PI * f1 * 2.0 * t).sin() * 0.06;
        let s2_l = (2.0 * PI * (f2 + 0.22) * t).sin() * 0.18;
        let s2_r = (2.0 * PI * (f2 - 0.22) * t).sin() * 0.18;

        // Gentle one-pole low-pass for analog warmth
        let raw_l = (s0 + s1_l + s2_l) * env;
        let raw_r = (s0 + s1_r + s2_r) * env;
        lp_l = lp_l * 0.86 + raw_l * 0.14;
        lp_r = lp_r * 0.86 + raw_r * 0.14;

        buf_l[i] += lp_l as f32;
        buf_r[i] += lp_r as f32;
    }
}

/// Renders a single procedural SFX cue at `start_sec`.
fn render_sfx_cue(buf_l: &mut [f32], buf_r: &mut [f32], start_sec: f64, cue: &str, seed: u64) {
    let norm = cue.trim().to_ascii_lowercase();
    if norm.is_empty() || norm == "none" {
        return;
    }
    let start_idx = ((start_sec.max(0.0)) * SAMPLE_RATE as f64) as usize;
    let sr = SAMPLE_RATE as f64;
    let mut rng = Rng::new(seed);

    match norm.as_str() {
        "pop" => {
            let dur = 0.11;
            let len = (dur * sr) as usize;
            let mut phase = 0.0;
            for k in 0..len {
                let u = k as f64 / len as f64;
                let freq = 260.0 * (-3.6 * u).exp() + 92.0;
                phase += 2.0 * PI * freq / sr;
                let env = (u * 12.0).min(1.0) * (1.0 - u).powf(2.4) * 0.055;
                let v = phase.sin() * env;
                add_sample(buf_l, buf_r, start_idx + k, v, v);
            }
        }
        "chime" => {
            let dur = 0.55;
            let len = (dur * sr) as usize;
            for k in 0..len {
                let t = k as f64 / sr;
                let u = k as f64 / len as f64;
                let env = (t / 0.018).min(1.0) * (-5.8 * u).exp() * 0.048;
                let v1 = (2.0 * PI * 440.00 * t).sin() * 0.60;
                let v2 = (2.0 * PI * 659.25 * t).sin() * 0.28;
                let v3 = (2.0 * PI * 880.00 * t).sin() * 0.12;
                add_sample(
                    buf_l,
                    buf_r,
                    start_idx + k,
                    (v1 + v2 * 0.9 + v3) * env,
                    (v1 + v2 + v3 * 0.9) * env,
                );
            }
        }
        "impact" | "boom" => {
            let dur = if norm == "boom" { 0.48 } else { 0.36 };
            let len = (dur * sr) as usize;
            let mut phase = 0.0;
            let mut sub_gain = if norm == "boom" { 0.145 } else { 0.10 };
            for k in 0..len {
                let u = k as f64 / len as f64;
                let freq = if norm == "boom" {
                    98.0 * (-4.6 * u).exp() + 34.0
                } else {
                    82.0 * (-4.2 * u).exp() + 36.0
                };
                phase += 2.0 * PI * freq / sr;
                let sub = phase.sin() * (u * 20.0).min(1.0) * (1.0 - u).powf(2.4) * sub_gain;
                sub_gain = sub_gain.max(0.0);
                add_sample(buf_l, buf_r, start_idx + k, sub, sub);
            }
        }
        "boing" | "spring" => {
            // Classic playful variety-show spring bounce
            let dur = 0.34;
            let len = (dur * sr) as usize;
            let mut phase = 0.0;
            for k in 0..len {
                let t = k as f64 / sr;
                let u = k as f64 / len as f64;
                let freq = 240.0
                    + 185.0 * (2.0 * PI * 11.5 * t).sin() * (-4.2 * u).exp()
                    + 90.0 * (1.0 - u);
                phase += 2.0 * PI * freq / sr;
                let env = (u * 22.0).min(1.0) * (-3.8 * u).exp() * 0.068;
                let v = phase.sin() * env;
                add_sample(buf_l, buf_r, start_idx + k, v, v * 0.96);
            }
        }
        "ding" | "spark" => {
            // Crisp high-clarity comedy / insight ding
            let dur = 0.42;
            let len = (dur * sr) as usize;
            for k in 0..len {
                let t = k as f64 / sr;
                let u = k as f64 / len as f64;
                let env = (t / 0.004).min(1.0) * (-7.2 * u).exp() * 0.062;
                let v1 = (2.0 * PI * 1567.98 * t).sin() * 0.62;
                let v2 = (2.0 * PI * 2349.32 * t).sin() * 0.28;
                let v3 = (2.0 * PI * 3135.96 * t).sin() * 0.14;
                let s = (v1 + v2 + v3) * env;
                add_sample(buf_l, buf_r, start_idx + k, s * 0.94, s);
            }
        }
        "shutter" | "snap" => {
            // Freeze-frame camera shutter click for comedic reaction holds
            let dur = 0.095;
            let len = (dur * sr) as usize;
            for k in 0..len {
                let u = k as f64 / len as f64;
                let click1 = (-(u - 0.10).powi(2) / 0.0016).exp();
                let click2 = (-(u - 0.56).powi(2) / 0.0024).exp() * 0.72;
                let noise = rng.next_f64();
                let v = noise * (click1 + click2) * 0.11;
                add_sample(buf_l, buf_r, start_idx + k, v, v);
            }
        }
        "whip" => {
            // Fast whip-pan air cut
            let dur = 0.16;
            let len = (dur * sr) as usize;
            let mut lp = 0.0;
            let mut lp_prev = 0.0;
            for k in 0..len {
                let u = k as f64 / len as f64;
                let env = (PI * u).sin().powf(1.3) * 0.078;
                let alpha = 0.05 + 0.22 * (PI * u).sin();
                let n = rng.next_f64();
                lp = lp + alpha * (n - lp);
                let hp = lp - lp_prev * 0.85;
                lp_prev = lp;
                add_sample(buf_l, buf_r, start_idx + k, hp * env, hp * env);
            }
        }
        "highlight" | "page-turn" => {
            let dur = 0.26;
            let len = (dur * sr) as usize;
            let mut lp1 = 0.0;
            let mut lp2 = 0.0;
            for k in 0..len {
                let u = k as f64 / len as f64;
                let env = (PI * u).sin().powf(1.5) * 0.048;
                let n = rng.next_f64();
                lp1 = lp1 * 0.72 + n * 0.28;
                lp2 = lp2 * 0.93 + lp1 * 0.07;
                let bp = lp1 - lp2;
                add_sample(buf_l, buf_r, start_idx + k, bp * env, bp * env);
            }
        }
        "whoosh" => {
            let dur = 0.28;
            let len = (dur * sr) as usize;
            let mut lp = 0.0;
            let mut lp_prev = 0.0;
            for k in 0..len {
                let u = k as f64 / len as f64;
                let env = (PI * u).sin().powf(1.8) * 0.055;
                let alpha = 0.03 + 0.14 * (PI * u).sin();
                let n = rng.next_f64();
                lp = lp + alpha * (n - lp);
                let hp = lp - lp_prev * 0.90;
                lp_prev = lp;
                add_sample(buf_l, buf_r, start_idx + k, hp * env, hp * env);
            }
        }
        _ => {}
    }
}

fn pick_scene_cue(scene: &VideoScene) -> &str {
    let raw = scene.sfx_cue.trim();
    if raw.is_empty() || raw.eq_ignore_ascii_case("none") {
        ""
    } else {
        raw
    }
}

fn write_stereo_wav(path: &Path, buf_l: &[f32], buf_r: &[f32]) -> Result<()> {
    let num_samples = buf_l.len().min(buf_r.len());
    let data_bytes = (num_samples * 4) as u32;
    let riff_size = 36u32.saturating_add(data_bytes);

    let file = File::create(path).context("创建音效 WAV 文件失败")?;
    let mut w = BufWriter::new(file);
    w.write_all(b"RIFF")?;
    w.write_all(&riff_size.to_le_bytes())?;
    w.write_all(b"WAVE")?;
    w.write_all(b"fmt ")?;
    w.write_all(&16u32.to_le_bytes())?; // PCM fmt chunk size
    w.write_all(&1u16.to_le_bytes())?; // PCM format
    w.write_all(&2u16.to_le_bytes())?; // Stereo
    w.write_all(&SAMPLE_RATE.to_le_bytes())?;
    w.write_all(&(SAMPLE_RATE * 4).to_le_bytes())?; // byte rate
    w.write_all(&4u16.to_le_bytes())?; // block align
    w.write_all(&16u16.to_le_bytes())?; // bits per sample
    w.write_all(b"data")?;
    w.write_all(&data_bytes.to_le_bytes())?;

    for i in 0..num_samples {
        // Soft limiter to guarantee zero clipping
        let sl = (buf_l[i].clamp(-0.95, 0.95) * 32767.0).round() as i16;
        let sr = (buf_r[i].clamp(-0.95, 0.95) * 32767.0).round() as i16;
        w.write_all(&sl.to_le_bytes())?;
        w.write_all(&sr.to_le_bytes())?;
    }
    w.flush()?;
    Ok(())
}

/// Generates a full-length stereo WAV combining subtle ambient underscore and scene-synced SFX cues.
pub fn synthesize_soundbed_wav(
    plan: &VideoDirectorPlan,
    total_duration: f64,
    out_wav: &Path,
) -> Result<()> {
    let clamped_dur = total_duration.clamp(1.0, 180.0);
    let total_samples = (clamped_dur * SAMPLE_RATE as f64).ceil() as usize;
    let mut buf_l = vec![0.0_f32; total_samples];
    let mut buf_r = vec![0.0_f32; total_samples];

    let mood = if plan.audio_mood.trim().is_empty() {
        "warm-ambient"
    } else {
        plan.audio_mood.trim()
    };
    render_ambient_bed(&mut buf_l, &mut buf_r, clamped_dur, mood);

    let finish_hint = plan.color_script["finish"]
        .as_str()
        .unwrap_or("")
        .to_ascii_lowercase();
    let style_blob = format!(
        "{finish_hint} {} {}",
        plan.visual_direction.to_lowercase(),
        plan.archetype.to_lowercase()
    );
    let energetic = ["variety", "viral", "综艺", "抖音", "tiktok", "爆款"]
        .iter()
        .any(|k| style_blob.contains(k));
    let (max_sfx, min_gap, beat_gap) = if energetic {
        (10usize, 1.8_f64, 2.2_f64)
    } else {
        (6usize, 2.6_f64, 3.6_f64)
    };
    let mut sfx_used = 0usize;
    let mut last_sfx_sec = -100.0_f64;
    for (idx, scene) in plan.scenes.iter().enumerate() {
        if sfx_used >= max_sfx {
            break;
        }
        let cue = pick_scene_cue(scene);
        if !cue.is_empty() {
            let hit_sec = if idx == 0 {
                0.06
            } else {
                (scene.start_sec - 0.06).max(0.0)
            };
            if hit_sec - last_sfx_sec >= min_gap {
                render_sfx_cue(
                    &mut buf_l,
                    &mut buf_r,
                    hit_sec,
                    cue,
                    (idx as u64 + 1) * 7919,
                );
                sfx_used += 1;
                last_sfx_sec = hit_sec;
            }
        }
        // Optional subtle sub-beat micro-SFX on key data/highlight moments
        if sfx_used < max_sfx {
            for (bi, beat) in scene.beats.iter().enumerate() {
                if sfx_used >= max_sfx || beat.at_sec - last_sfx_sec < beat_gap {
                    continue;
                }
                let mapped = match beat.cue.trim().to_ascii_lowercase().as_str() {
                    "counter-pop" | "pop" | "stat" => "pop",
                    "highlight" | "quote" => "highlight",
                    "flip" | "reveal" | "impact" | "boom" => "boom",
                    "boing" | "spring" => "boing",
                    "ding" | "spark" => "ding",
                    "shutter" | "snap" => "shutter",
                    "whip" => "whip",
                    _ => "",
                };
                if !mapped.is_empty() && beat.at_sec > 0.2 {
                    render_sfx_cue(
                        &mut buf_l,
                        &mut buf_r,
                        beat.at_sec,
                        mapped,
                        ((idx as u64 + 1) * 3571) + bi as u64,
                    );
                    sfx_used += 1;
                    last_sfx_sec = beat.at_sec;
                    break;
                }
            }
        }
    }

    write_stereo_wav(out_wav, &buf_l, &buf_r)
}

fn find_custom_bgm_file(data_dir: Option<&Path>, mood: &str) -> Option<PathBuf> {
    let dir = data_dir?.join("video-bgm");
    if !dir.is_dir() {
        return None;
    }
    let norm = mood.trim().to_ascii_lowercase();
    if norm.is_empty() || norm == "none" || norm == "silent" {
        return None;
    }
    for ext in ["opus", "m4a", "mp3", "wav"] {
        let p = dir.join(format!("{norm}.{ext}"));
        if p.is_file() {
            return Some(p);
        }
    }
    None
}

/// Mixes TTS narration with real bundled/custom BGM loop + procedural SFX cues using FFmpeg
/// auto-ducking and broadcast loudness normalization (`-14 LUFS`, `-1.5 dBTP`).
/// Falls back cleanly to procedural ambient + `alimiter` if needed.
pub fn mix_narration_with_soundbed(
    ffmpeg_bin: &Path,
    narration_path: &Path,
    plan: &VideoDirectorPlan,
    total_duration: f64,
    work_dir: &Path,
    data_dir: Option<&Path>,
) -> Result<PathBuf> {
    let mood = if plan.audio_mood.trim().is_empty() {
        "warm-ambient"
    } else {
        plan.audio_mood.trim()
    };
    let bgm_file = resolve_bgm_track(data_dir, mood, work_dir);

    // If real BGM is used, synthesize SFX-only WAV (suppress procedural drone so real music shines)
    let mut sfx_plan = plan.clone();
    if bgm_file.is_some() {
        sfx_plan.audio_mood = "none".to_string();
    }
    let soundbed_wav = work_dir.join("soundbed.wav");
    synthesize_soundbed_wav(&sfx_plan, total_duration, &soundbed_wav)?;

    let master_out = work_dir.join("master_audio.m4a");
    let fade_out_start = (total_duration - 1.4).max(0.2);

    let run_mix = |use_loudnorm: bool| -> Result<std::process::Output> {
        let post_stage = if use_loudnorm {
            "loudnorm=I=-14:TP=-1.5:LRA=11"
        } else {
            "alimiter=limit=0.95"
        };
        let mut cmd = Command::new(ffmpeg_bin);
        cmd.args(["-y", "-hide_banner", "-loglevel", "error"])
            .arg("-i")
            .arg(narration_path);

        let filter = if let Some(ref bgm_path) = bgm_file {
            cmd.args(["-stream_loop", "-1", "-i"])
                .arg(bgm_path)
                .arg("-i")
                .arg(&soundbed_wav);
            format!(
                "[0:a]aresample=44100,aformat=channel_layouts=stereo,asplit=2[voice][sc];\
                 [1:a]aresample=44100,aformat=channel_layouts=stereo,volume=0.22,afade=t=in:st=0:d=0.9,afade=t=out:st={fade_out_start:.2}:d=1.3[bgm];\
                 [bgm][sc]sidechaincompress=threshold=0.025:ratio=4.5:attack=35:release=340:makeup=1[ducked];\
                 [2:a]aresample=44100,aformat=channel_layouts=stereo[sfx];\
                 [voice][ducked][sfx]amix=inputs=3:duration=first:dropout_transition=0.4:normalize=0,{post_stage}[aout]"
            )
        } else {
            cmd.arg("-i").arg(&soundbed_wav);
            format!(
                "[0:a]aresample=44100,aformat=channel_layouts=stereo,asplit=2[voice][sc];\
                 [1:a]aresample=44100,aformat=channel_layouts=stereo[bed];\
                 [bed][sc]sidechaincompress=threshold=0.03:ratio=4:attack=35:release=320:makeup=1[ducked];\
                 [voice][ducked]amix=inputs=2:duration=first:dropout_transition=0.4:normalize=0,{post_stage}[aout]"
            )
        };

        cmd.args([
            "-filter_complex",
            &filter,
            "-map",
            "[aout]",
            "-c:a",
            "aac",
            "-b:a",
            "160k",
        ])
        .arg(&master_out)
        .output()
        .context("FFmpeg 混音失败")
    };

    let out = run_mix(true)?;
    if !out.status.success() {
        let fallback = run_mix(false)?;
        if !fallback.status.success() {
            let stderr = String::from_utf8_lossy(&fallback.stderr);
            return Err(anyhow!("声音工程混音失败：{}", stderr.trim()));
        }
    }
    Ok(master_out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn synthesizes_non_empty_soundbed_wav() {
        let plan = VideoDirectorPlan {
            insight: String::new(),
            concepts: vec![],
            social: Default::default(),
            title: "测试视频".into(),
            archetype: "动态机制图解型".into(),
            palette_preset: "warm-editorial".into(),
            color_mood: "暖纸墨黑".into(),
            color_script: Default::default(),
            layout_metaphor: "三层视差".into(),
            visual_direction: "清晰灵动".into(),
            hero_scene_id: "s2".into(),
            audio_mood: "warm-ambient".into(),
            issue_tag: None,
            scenes: vec![
                VideoScene {
                    id: "s1".into(),
                    headline: "开场".into(),
                    narration: "你好".into(),
                    subtitle_primary: "你好".into(),
                    subtitle_secondary: "".into(),
                    visual_beat: "".into(),
                    image_refs: vec![],
                    transition_to_next: "zoom-through".into(),
                    sfx_cue: "whoosh".into(),
                    pause_after: "normal".into(),
                    visual_prompt: "".into(),
                    beats: vec![],
                    quote_excerpt: "".into(),
                    highlight_phrase: "".into(),
                    est_sec: 3.0,
                    start_sec: 0.0,
                    end_sec: 3.0,
                    ..Default::default()
                },
                VideoScene {
                    id: "s2".into(),
                    headline: "原文".into(),
                    narration: "重点".into(),
                    subtitle_primary: "重点".into(),
                    subtitle_secondary: "".into(),
                    visual_beat: "".into(),
                    image_refs: vec![],
                    transition_to_next: "match-cut".into(),
                    sfx_cue: "pop".into(),
                    pause_after: "dramatic".into(),
                    visual_prompt: "".into(),
                    beats: vec![],
                    quote_excerpt: "真正重要的不是速度，而是方向。".into(),
                    highlight_phrase: "方向".into(),
                    est_sec: 3.0,
                    start_sec: 3.0,
                    end_sec: 6.0,
                    ..Default::default()
                },
            ],
        };
        let tmp = std::env::temp_dir().join("sip_test_soundbed.wav");
        synthesize_soundbed_wav(&plan, 6.0, &tmp).expect("wav synth should succeed");
        let meta = std::fs::metadata(&tmp).expect("wav file should exist");
        // 6s * 44100 * 4 bytes + 44 header = 1,058,444 bytes
        assert!(meta.len() > 1_058_000);
        let _ = std::fs::remove_file(&tmp);
    }

    #[test]
    fn bundles_four_real_bgm_tracks() {
        for mood in [
            "warm-ambient",
            "editorial-pulse",
            "cinematic-deep",
            "crisp-tech",
        ] {
            let (k, bytes) = bundled_bgm_for_mood(mood).expect("bundled bgm should exist");
            assert_eq!(k, mood);
            assert!(bytes.len() > 100_000, "{mood} bgm should be real audio");
        }
        assert!(bundled_bgm_for_mood("none").is_none());
    }

    #[test]
    fn renders_variety_sfx_cues_with_audible_energy() {
        for cue in ["boing", "ding", "shutter", "boom", "whip"] {
            let mut l = vec![0.0_f32; SAMPLE_RATE as usize];
            let mut r = vec![0.0_f32; SAMPLE_RATE as usize];
            render_sfx_cue(&mut l, &mut r, 0.1, cue, 42);
            let peak = l
                .iter()
                .chain(r.iter())
                .fold(0.0_f32, |m, v| m.max(v.abs()));
            assert!(peak > 0.005, "{cue} peak was too quiet: {peak}");
        }
    }
}
