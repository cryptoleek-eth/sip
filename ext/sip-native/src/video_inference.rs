/**
 * [INPUT]: 模型设置、任务状态、流式推理接口和实际抽帧清单。
 * [OUTPUT]: run_video_llm 调用导演。critique_contact_sheet_with_vlm 返回画面问题。
 * [POS]: 区分流式超时、取消和非视觉服务。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use super::*;
/// 预检只看九格选帧，成片拼图包含全部镜头。
/// Silently returns empty Vec if provider is CLI-only, non-vision, or times out.
pub(super) async fn critique_contact_sheet_with_vlm(
    resolved: &settings::ResolvedProvider,
    sheet_path: &Path,
    plan: &VideoDirectorPlan,
    frames: &ReviewFrames,
    width: u32,
    height: u32,
    bottom_safe_px: u32,
) -> Vec<String> {
    let proto = resolved.provider.protocol.trim().to_ascii_lowercase();
    if matches!(proto.as_str(), "cli" | "chatgpt-siwc")
        || resolved.provider.base_url.trim().is_empty()
    {
        return Vec::new();
    }
    let Ok(bytes) = std::fs::read(sheet_path) else {
        return Vec::new();
    };
    if bytes.is_empty() || bytes.len() > 6 * 1024 * 1024 {
        return Vec::new();
    }
    let b64 = base64::engine::general_purpose::STANDARD.encode(&bytes);
    let rubric = build_vlm_critique_prompt(plan, frames, width, height, bottom_safe_px);
    let base = resolved.provider.base_url.trim_end_matches('/');
    let api_key_owned = llm::get_key(&resolved.provider.id).unwrap_or_default();
    let api_key = api_key_owned.trim();
    let model = resolved.provider.model.trim();
    if model.is_empty() {
        return Vec::new();
    }

    let client = crate::http_client::client();
    let req = if proto == "anthropic" {
        let url = if base.ends_with("/v1") {
            format!("{base}/messages")
        } else {
            format!("{base}/v1/messages")
        };
        let body = json!({
            "model": model,
            "max_tokens": 700,
            "temperature": 0.1,
            "messages": [{
                "role": "user",
                "content": [
                    {
                        "type": "image",
                        "source": { "type": "base64", "media_type": "image/jpeg", "data": b64 }
                    },
                    { "type": "text", "text": rubric }
                ]
            }]
        });
        let mut r = client
            .post(url)
            .header("anthropic-version", "2023-06-01")
            .header("content-type", "application/json")
            .timeout(Duration::from_secs(9))
            .json(&body);
        if !api_key.is_empty() {
            r = r.header("x-api-key", api_key);
        }
        r
    } else {
        let url = if base.ends_with("/chat/completions") {
            base.to_string()
        } else if base.ends_with("/v1") {
            format!("{base}/chat/completions")
        } else {
            format!("{base}/v1/chat/completions")
        };
        let data_uri = format!("data:image/jpeg;base64,{b64}");
        let body = json!({
            "model": model,
            "max_tokens": 700,
            "temperature": 0.1,
            "messages": [{
                "role": "user",
                "content": [
                    { "type": "text", "text": rubric },
                    { "type": "image_url", "image_url": { "url": data_uri, "detail": "low" } }
                ]
            }]
        });
        let mut r = client
            .post(url)
            .header("content-type", "application/json")
            .timeout(Duration::from_secs(9))
            .json(&body);
        if !api_key.is_empty() {
            r = r.header("authorization", format!("Bearer {api_key}"));
        }
        r
    };

    let Ok(resp) = req.send().await else {
        return Vec::new();
    };
    if !resp.status().is_success() {
        return Vec::new();
    }
    let Ok(v) = resp.json::<Value>().await else {
        return Vec::new();
    };

    let raw_text = if proto == "anthropic" {
        v["content"]
            .as_array()
            .and_then(|arr| arr.iter().find_map(|c| c["text"].as_str()))
            .unwrap_or("")
    } else {
        v["choices"][0]["message"]["content"].as_str().unwrap_or("")
    };
    let Some(parsed) = extract_json_object(raw_text) else {
        return Vec::new();
    };
    if parsed["ok"].as_bool() == Some(true) {
        return Vec::new();
    }
    parsed["issues"]
        .as_array()
        .map(|arr| {
            arr.iter()
                .filter_map(|x| x.as_str().map(str::trim).filter(|s| !s.is_empty()))
                .take(4)
                .map(|s| format!("[视觉审稿] {s}"))
                .collect()
        })
        .unwrap_or_default()
}

pub(super) async fn run_video_llm(
    state: &SipState,
    resolved: &settings::ResolvedProvider,
    job_id: &str,
    stage_name: &str,
    stage_label: &str,
    progress_range: (f64, f64),
    req_id: &str,
    system: &str,
    user: &str,
    max_tokens: u32,
    json_mode: bool,
    cancel: &Arc<AtomicBool>,
) -> Result<String> {
    if cancel.load(Ordering::Relaxed) {
        return Err(anyhow!("已取消视频生成"));
    }
    let is_cli = resolved.provider.protocol == "cli";
    // Streaming idle timeout: never kill a model that is actively streaming tokens.
    let first_token_timeout_secs: u64 = if is_cli { 180 } else { 150 };
    let idle_timeout_secs: u64 = if is_cli { 120 } else { 90 };
    let max_total_secs: u64 = 600;

    // Cap extreme reasoning efforts (xhigh/max/persistent) to medium for high-throughput script/HTML synthesis
    let mut effective_provider = resolved.provider.clone();
    if let Some(ref eff) = effective_provider.effort {
        if matches!(
            eff.trim().to_ascii_lowercase().as_str(),
            "xhigh" | "max" | "persistent"
        ) {
            effective_provider.effort = Some("medium".to_string());
        }
    }

    let msgs = [llm::Message {
        role: "user".to_string(),
        content: user.to_string(),
    }];
    let sink = state.stream_sink(Some(req_id));
    let subcast_ctx = Arc::clone(&state.subcast);
    let streams_ref = Arc::clone(&state.streams);
    let rid = req_id.to_string();
    let jid = job_id.to_string();
    let stg = stage_name.to_string();
    let lbl = stage_label.to_string();
    let cancel_watch = Arc::clone(cancel);
    let timed_out = Arc::new(AtomicBool::new(false));
    let timed_out_watch = Arc::clone(&timed_out);
    let expected_chars = ((max_tokens as f64) * 2.2).max(1200.0);

    let watchdog = tokio::spawn(async move {
        let started = Instant::now();
        let mut last_activity = Instant::now();
        let mut last_bytes: usize = 0;
        let mut last_reported_chars: usize = 0;
        while started.elapsed() < Duration::from_secs(max_total_secs) {
            if cancel_watch.load(Ordering::Relaxed) {
                subcast_ctx.cancel(&rid);
                return;
            }
            let (cur_bytes, cur_chars) = {
                let guard = streams_ref.lock();
                guard
                    .get(&rid)
                    .map(|s| (s.len(), s.chars().count()))
                    .unwrap_or((0, 0))
            };
            if cur_bytes > last_bytes {
                last_bytes = cur_bytes;
                last_activity = Instant::now();
                if cur_chars >= last_reported_chars + 120
                    || (last_reported_chars == 0 && cur_chars > 0)
                {
                    last_reported_chars = cur_chars;
                    let ratio = (cur_chars as f64 / expected_chars).clamp(0.0, 0.94);
                    let prog = progress_range.0 + (progress_range.1 - progress_range.0) * ratio;
                    let count_str = if cur_chars >= 1000 {
                        format!("{:.1}k 字", cur_chars as f64 / 1000.0)
                    } else {
                        format!("{cur_chars} 字")
                    };
                    update_job(&jid, &stg, &format!("{lbl}（已生成 {count_str}）…"), prog);
                }
            }
            let limit = if last_bytes == 0 {
                first_token_timeout_secs
            } else {
                idle_timeout_secs
            };
            if last_activity.elapsed() >= Duration::from_secs(limit) {
                timed_out_watch.store(true, Ordering::Relaxed);
                subcast_ctx.cancel(&rid);
                return;
            }
            tokio::time::sleep(Duration::from_millis(350)).await;
        }
        timed_out_watch.store(true, Ordering::Relaxed);
        subcast_ctx.cancel(&rid);
    });

    let res = tokio::time::timeout(
        Duration::from_secs(max_total_secs + 10),
        ops::llm_chat(
            &state.subcast,
            req_id,
            &effective_provider,
            system,
            &msgs,
            Some(max_tokens),
            Some(json_mode),
            Some(stage_name == "director" && effective_provider.id == "deepseek"),
            &sink,
        ),
    )
    .await;
    watchdog.abort();
    state.streams.lock().remove(req_id);

    if cancel.load(Ordering::Relaxed) {
        return Err(anyhow!("已取消视频生成"));
    }
    if timed_out.load(Ordering::Relaxed) {
        return Err(anyhow!(
            "模型长时间无新输出（空闲超时），建议稍后重试或切换响应更快的模型"
        ));
    }
    match res {
        Ok(Ok(text)) => Ok(text),
        Ok(Err(e)) => Err(anyhow!("模型调用失败：{e}")),
        Err(_) => Err(anyhow!(
            "模型生成耗时超过上限（>{max_total_secs}s），建议切换更快的模型后重试"
        )),
    }
}
