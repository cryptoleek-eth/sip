/**
 * [INPUT]: SubCast ops、单集数据库、时间轴与 Sip 转写互斥。
 * [OUTPUT]: 单集章节、字幕轨、时间校准、原声、片段识别和安全导出。
 * [POS]: 播放器通过 router 调用。所有媒体来源由单集 ID 解析。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use crate::{state::SipState, transcription::Job};
use anyhow::{Context, Result, bail, ensure};
use rusqlite::Connection;
use serde_json::{Value, json};
use std::io::Write;
use subcast_core::{align::TimeMap, clip, ctx::NoopSink, db, offline, ops};

fn blob(conn: &Connection, id: &str, k: &str) -> Result<Value> {
    Ok(db::get_blob(conn, id, k)?
        .and_then(|v| serde_json::from_str(&v).ok())
        .unwrap_or_default())
}
pub fn info(conn: &Connection, id: &str, video: bool) -> Result<Value> {
    let timing = blob(conn, id, if video { "tmap-video" } else { "tmap" })?;
    Ok(json!({"chapters":blob(conn,id,"ai-chapters")?,"map":timing,
        "offset":blob(conn,id,"sip-offset")?,"revision":revision(conn,id)?}))
}
pub fn revision(conn: &Connection, id: &str) -> Result<String> {
    Ok(conn.query_row("SELECT coalesce((SELECT created_at FROM transcripts WHERE episode_id=?1),0) || ':' || coalesce((SELECT token FROM sip_previous_transcript WHERE episode_id=?1),'')",[id],|r|r.get(0))?)
}

fn export(title: &str, format: &str, text: &str) -> Result<Value> {
    ensure!(
        matches!(format, "txt" | "srt" | "vtt" | "md") && !text.trim().is_empty(),
        "没有可导出的字幕"
    );
    let dir = dirs::download_dir().context("找不到下载文件夹")?;
    let name: String = title
        .chars()
        .filter(|c| !c.is_control() && !"/:".contains(*c))
        .take(52)
        .collect();
    for n in 0..1000 {
        let suffix = if n == 0 {
            String::new()
        } else {
            format!(" ({n})")
        };
        let path = dir.join(format!("Sip - {name}{suffix}.{format}"));
        let mut file = match std::fs::File::create_new(&path) {
            Ok(f) => f,
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(e.into()),
        };
        if let Err(e) = file
            .write_all(text.as_bytes())
            .and_then(|_| file.sync_all())
        {
            let _ = std::fs::remove_file(&path);
            return Err(e.into());
        }
        return Ok(json!({"path":path}));
    }
    bail!("同名文件太多")
}

// 片段校订保留原句时间与其他译文。用同一事务保留旧字幕及其导读、精读。
fn replace_line(
    conn: &mut Connection,
    id: &str,
    index: usize,
    text: &str,
    version: &str,
) -> Result<()> {
    ensure!(
        !text.trim().is_empty() && text.len() <= 16000,
        "请检查字幕内容"
    );
    let tx = conn.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
    ensure!(revision(&tx, id)? == version, "字幕已更新，请重新选句");
    let mut t = db::get_transcript(&tx, id)?.context("未找到字幕")?;
    let row = t.segments.get_mut(index).context("找不到这句字幕")?;
    ensure!(row.text != text, "这句字幕没有变化");
    row.text = text.trim().into();
    row.words = None;
    let mut zh = blob(&tx, id, "zh")?;
    if let Some(z) = zh.get_mut(index) {
        *z = Value::Null;
    }
    tx.execute("INSERT OR REPLACE INTO transcripts(episode_id,source,language,segments,created_at) VALUES(?1,?2,?3,?4,?5)",
        rusqlite::params![id,t.source,t.language,serde_json::to_string(&t.segments)?,chrono::Utc::now().timestamp_millis()])?;
    if zh.is_array() {
        db::set_blob(&tx, id, "zh", &zh.to_string())?;
    }
    tx.execute("DELETE FROM blobs WHERE episode_id=?1 AND kind IN ('summary','article','deep-read','qiaomu-deep','ai-quotes')",[id])?;
    tx.commit()?;
    Ok(())
}
pub async fn action(state: &SipState, p: &Value) -> Result<Value> {
    let field = |k: &str| p[k].as_str().unwrap_or_default();
    let id = field("id");
    let ctx = &state.subcast;
    let ep = db::get_episode_resolved(&ctx.db.lock(), id)?.context("未找到节目")?;
    let id = ep.id.as_str();
    let index = p["index"].as_u64().unwrap_or(u64::MAX) as usize;
    let op = field("action");
    match op {
        "translations" => {
            let conn = ctx.db.lock();
            return Ok(
                json!({"zh":blob(&conn,id,"zh")?,"engine":db::get_blob(&conn,id,"zh-engine")?,"revision":revision(&conn,id)?}),
            );
        }
        "export" => return export(&ep.title, field("format"), field("text")),
        "tracks" => return Ok(json!({"tracks":ops::youtube_tracks(ctx,id).await?})),
        "chapters" => {
            let mut chapters = blob(&ctx.db.lock(), id, "ai-chapters")?;
            if chapters.as_array().is_none_or(Vec::is_empty) {
                chapters = ops::shared_chapters(ctx, id, Some("zh-CN"))
                    .await?
                    .and_then(|s| serde_json::from_str(&s).ok())
                    .unwrap_or_default();
            }
            return Ok(json!({"chapters":chapters}));
        }
        "download" => {
            if let Some(vid) = ep.video_id.as_deref().filter(|v| crate::ted::strip_ted_video_id(v).is_some()) {
                let path = crate::ted::ensure_local_audio(state, id, vid).await?;
                return Ok(json!({"path": path.to_string_lossy()}));
            }
            return Ok(json!({"path":ops::download_episode(ctx,id,&NoopSink).await?.path}));
        }
        "clip" => {
            let a = p["start"].as_f64().context("缺少开始时间")?;
            let b = p["end"].as_f64().context("缺少结束时间")?;
            ensure!(a >= 0. && b > a && b - a <= 120., "原声片段需在两分钟内");
            let video = ep.video_id.is_some();
            let cfg = info(&ctx.db.lock(), id, video)?;
            let offset = cfg["offset"].as_f64().unwrap_or(0.);
            let map = serde_json::from_value::<TimeMap>(cfg["map"].clone()).ok();
            let time = |v| (map.as_ref().map_or(v, |m| m.to_play(v)) + offset).max(0.);
            let (a, b) = (time(a), time(b));
            ensure!(b > a && b - a <= 40., "请选择 40 秒以内的原声");
            // 已转换到播放时间。直接切本地文件，避免核心再次应用时间映射。
            let path = if let Some(saved) =
                offline::find(&ctx.data, id).or_else(|| offline::cached(&ctx.data, id))
            {
                clip::make(&ctx.data, clip::Source::File(saved.path.into()), id, a, b)
                    .await?
                    .to_string_lossy()
                    .into_owned()
            } else if let Some(vid) = ep.video_id.as_deref().filter(|v| crate::ted::strip_ted_video_id(v).is_some()) {
                let local = crate::ted::ensure_local_audio(state, id, vid).await?;
                clip::make(&ctx.data, clip::Source::File(local), id, a, b)
                    .await?
                    .to_string_lossy()
                    .into_owned()
            } else {
                ops::learn_clip(ctx, id, a, b).await?
            };
            return Ok(json!({"path":path}));
        }
        _ => {}
    }
    let _guard = Job::start(id)?;
    ensure!(
        !state
            .list_tasks()
            .iter()
            .any(|t| t.id == format!("translate:{id}") && !t.done),
        "请等待本集翻译完成"
    );
    ensure!(
        revision(&ctx.db.lock(), id)? == field("revision"),
        "字幕已更新，请重新打开"
    );
    match op {
        "repair" => {
            return crate::media::translate_selected(
                state,
                id,
                serde_json::from_value(p["ids"].clone())?,
            )
            .await;
        }
        "track" => {
            ops::use_youtube_track(ctx, id, field("language"), p["auto"] == true, Some("zh-CN"))
                .await?;
        }
        "offset" => {
            let offset = p["offset"].as_f64().context("无效的时间差")?;
            ensure!(offset.abs() <= 86400., "时间差超出范围");
            db::set_blob(&ctx.db.lock(), id, "sip-offset", &offset.to_string())?;
        }
        "align" => {
            let is_ted = ep
                .video_id
                .as_deref()
                .is_some_and(|v| crate::ted::strip_ted_video_id(v).is_some());
            let r = if is_ted {
                if let Some(vid) = ep.video_id.as_deref() {
                    let _ = crate::ted::ensure_local_audio(state, id, vid).await?;
                }
                ops::align_audio(ctx, id, true, None, p["at"].as_f64(), &NoopSink).await?
            } else if ep.video_id.is_some() {
                ops::align_video(ctx, id, true).await?
            } else {
                ops::align_audio(ctx, id, true, None, p["at"].as_f64(), &NoopSink).await?
            };
            ensure!(
                matches!(r.status, "same" | "aligned"),
                "无法自动校准，请选择正在听的那句话"
            );
            let conn = ctx.db.lock();
            let k = if ep.video_id.is_some() && !is_ted {
                "tmap-video"
            } else {
                "tmap"
            };
            if let Some(map) = r.map {
                db::set_blob(&conn, id, k, &serde_json::to_string(&map)?)?;
            } else {
                db::delete_blob(&conn, id, k)?;
            }
            db::delete_blob(&conn, id, "sip-offset")?;
        }
        "reset" => {
            let conn = ctx.db.lock();
            db::delete_blob(&conn, id, "sip-offset")?;
            db::delete_blob(
                &conn,
                id,
                if ep.video_id.is_some() {
                    "tmap-video"
                } else {
                    "tmap"
                },
            )?;
        }
        "edit" => replace_line(
            &mut ctx.db.lock(),
            id,
            index,
            field("text"),
            field("revision"),
        )?,
        "preview" => {
            let (a, b, lang) = {
                let conn = ctx.db.lock();
                let t = db::get_transcript(&conn, id)?.context("尚无字幕")?;
                let row = t.segments.get(index).context("未找到这句字幕")?;
                let cfg = info(&conn, id, ep.video_id.is_some())?;
                let map = serde_json::from_value::<TimeMap>(cfg["map"].clone()).ok();
                let time = |v| {
                    (map.as_ref().map_or(v, |m| m.to_play(v))
                        + cfg["offset"].as_f64().unwrap_or(0.))
                    .max(0.)
                };
                (time(row.start), time(row.end), t.language)
            };
            ensure!(b > a && b - a <= 120., "请选择两分钟内的字幕");
            // 先检查本机模型，避免用户等待整集下载后才发现无法试转。
            let model = ["qwen3-asr", "large-v3-turbo", "small", "base"]
                .into_iter()
                .find(|name| {
                    subcast_core::asr::resolve(&ctx.data, name).is_some_and(|m| m.path.is_file())
                })
                .context("请先在设置中下载 Qwen3-ASR 或 Whisper 模型")?;
            let path = if ep.show_id == "single" && ep.guid.starts_with("local:") {
                ep.guid[6..].to_owned()
            } else if let Some(saved) =
                offline::find(&ctx.data, id).or_else(|| offline::cached(&ctx.data, id))
            {
                saved.path
            } else {
                ops::download_episode(ctx, id, &NoopSink).await?.path
            };
            let result = ops::retranscribe_clip(
                ctx,
                &format!("sip-line:{id}"),
                &path,
                a,
                b - a,
                0.,
                model,
                &lang,
                Some(id),
                None,
                &NoopSink,
            )
            .await?;
            let text = result
                .iter()
                .map(|r| r.text.trim())
                .collect::<Vec<_>>()
                .join(if lang.starts_with("zh") { "" } else { " " });
            ensure!(!text.trim().is_empty(), "没有识别出语音");
            return Ok(json!({"text":text}));
        }
        _ => bail!("不支持这个操作"),
    }
    crate::media::get_episode_detail(state, id)
}

#[test]
fn edit_and_restore() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let mut c = db::open(&dir.path().join("study.db"))?;
    crate::transcript_history::install(&c)?;
    c.execute(
        "INSERT INTO transcripts VALUES('x','native','zh',?1,1)",
        [r#"[{"text":"一","start":0,"end":2},{"text":"二","start":3,"end":4}]"#],
    )?;
    db::set_blob(&c, "x", "zh", r#"["a","b"]"#)?;
    db::set_blob(&c, "x", "sip-offset", "-0.5")?;
    let version = revision(&c, "x")?;
    replace_line(&mut c, "x", 1, "三", &version)?;
    assert!(replace_line(&mut c, "x", 0, "四", &version).is_err());
    assert_eq!(blob(&c, "x", "zh")?, json!(["a", null]));
    let token = crate::transcript_history::token(&c, "x")?.unwrap();
    crate::transcript_history::swap(&mut c, "x", &token)?;
    assert_eq!(blob(&c, "x", "zh")?, json!(["a", "b"]));
    assert_eq!(blob(&c, "x", "sip-offset")?, json!(-0.5));
    assert_eq!(db::get_transcript(&c, "x")?.unwrap().segments[1].text, "二");
    Ok(())
}
