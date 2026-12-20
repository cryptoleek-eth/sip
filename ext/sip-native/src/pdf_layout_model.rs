/**
 * [INPUT]: depends on crate::http_client, sha2::Sha256, dirs::data_local_dir, serde_json
 * [OUTPUT]: exports status() and ensure() for on-demand downloading & SHA-256 verification of PP-DocLayoutV3-FP16-ONNX (67MB)
 * [POS]: On-demand offline PDF layout model manager in ext/sip-native/src/, keeping app installer lightweight
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use anyhow::{anyhow, Result};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::path::PathBuf;

pub const LAYOUT_MODEL_NAME: &str = "PP-DocLayoutV3-FP16";
pub const LAYOUT_MODEL_FILE: &str = "PP-DocLayoutV3-fp16.onnx";
pub const LAYOUT_MODEL_SHA256: &str =
    "8bb693ed3b5dcc1cf926b15d89dfe6abf62bc11cdd0afd33c8ffe039db6f8209";
pub const LAYOUT_MODEL_BYTES: u64 = 67_372_587;
pub const LAYOUT_MODEL_URL: &str =
    "https://huggingface.co/bu44er/PP-DocLayoutV3-FP16-ONNX/resolve/58dfa00ba1135e027817cbd5802f1f0df62aa5c0/PP-DocLayoutV3-fp16.onnx";

pub fn model_path() -> Result<PathBuf> {
    let base = dirs::data_local_dir()
        .or_else(dirs::home_dir)
        .ok_or_else(|| anyhow!("无法定位本地数据目录"))?;
    Ok(base
        .join("Sip")
        .join("models")
        .join("layout")
        .join(LAYOUT_MODEL_FILE))
}

pub fn model_status() -> Result<Value> {
    let path = model_path()?;
    let meta = std::fs::metadata(&path).ok();
    let installed = meta
        .as_ref()
        .map(|m| m.is_file() && m.len() == LAYOUT_MODEL_BYTES)
        .unwrap_or(false);
    Ok(json!({
        "name": LAYOUT_MODEL_NAME,
        "installed": installed,
        "bytes": LAYOUT_MODEL_BYTES,
        "sha256": LAYOUT_MODEL_SHA256,
        "path": path.to_string_lossy(),
    }))
}

pub async fn ensure_model() -> Result<Value> {
    let path = model_path()?;
    if let Ok(meta) = std::fs::metadata(&path) {
        if meta.is_file() && meta.len() == LAYOUT_MODEL_BYTES {
            return model_status();
        }
    }
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }

    let client = crate::http_client::build_with_proxy(
        reqwest::Client::builder().timeout(std::time::Duration::from_secs(300)),
    )?;
    let resp = client
        .get(LAYOUT_MODEL_URL)
        .send()
        .await
        .map_err(|e| anyhow!("下载版面模型失败：{e}"))?;
    if !resp.status().is_success() {
        return Err(anyhow!(
            "版面模型下载返回异常状态码：HTTP {}",
            resp.status().as_u16()
        ));
    }

    let bytes = resp
        .bytes()
        .await
        .map_err(|e| anyhow!("读取版面模型数据失败：{e}"))?;
    let mut hasher = Sha256::new();
    hasher.update(&bytes);
    let actual_sha = format!("{:x}", hasher.finalize());
    if actual_sha != LAYOUT_MODEL_SHA256 {
        return Err(anyhow!(
            "版面模型 SHA-256 校验失败（期望 {LAYOUT_MODEL_SHA256}，实际 {actual_sha}）"
        ));
    }

    let tmp = path.with_extension("onnx.tmp");
    std::fs::write(&tmp, &bytes)?;
    std::fs::rename(&tmp, &path)?;
    model_status()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn model_status_reports_metadata() {
        let v = model_status().unwrap();
        assert_eq!(v["name"], LAYOUT_MODEL_NAME);
        assert_eq!(v["bytes"], LAYOUT_MODEL_BYTES);
    }
}
