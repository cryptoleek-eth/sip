/**
 * [INPUT]: NSH 原生图片缓存与微信读书的公开书籍资料、目录、热门划线。
 * [OUTPUT]: 按账户、书和章节读取。过期后台更新。设置可查看占用并分类清理。
 * [POS]: 与书架、个人笔记、下载和模型分开。缓存损坏或不可写时仍能在线读取。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use crate::{
    state::{SIP_APP_ID, SipState},
    weread_sync as wr,
};
use anyhow::{Context, Result, ensure};
use nsh_core::image::{DEFAULT_DISK_CACHE_SIZE, DiskCache};
use parking_lot::Mutex;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    fs,
    path::{Path, PathBuf},
    sync::{Arc, LazyLock},
    time::Duration,
};
const DAY: u64 = 86400;
const MAX_BYTES: u64 = 32 * 1024 * 1024;
static LOCKS: LazyLock<Vec<tokio::sync::Mutex<()>>> =
    LazyLock::new(|| (0..128).map(|_| tokio::sync::Mutex::new(())).collect());
static GENERATION: Mutex<u64> = Mutex::new(0);

fn root(s: &SipState) -> PathBuf {
    if cfg!(test) || std::env::var("SIP_DATA_DIR").is_ok_and(|v| !v.trim().is_empty()) {
        return s.data_dir.join("cache");
    }
    dirs::cache_dir()
        .map(|p| p.join(SIP_APP_ID))
        .unwrap_or_else(|| s.data_dir.join("cache"))
}
fn files(dir: &Path) -> impl Iterator<Item = (PathBuf, u64, Duration)> {
    fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| {
            if !e.file_type().ok()?.is_file() {
                return None;
            }
            let meta = e.metadata().ok()?;
            Some((
                e.path(),
                meta.len(),
                meta.modified().ok()?.elapsed().unwrap_or_default(),
            ))
        })
}
fn trim(dir: &Path) {
    let mut entries: Vec<_> = files(dir).collect();
    let mut n: u64 = entries.iter().map(|e| e.1).sum();
    if n <= MAX_BYTES {
        return;
    }
    entries.sort_by_key(|e| std::cmp::Reverse(e.2));
    for (p, size, _) in entries {
        if n <= MAX_BYTES * 3 / 4 {
            break;
        }
        if fs::remove_file(p).is_ok() {
            n = n.saturating_sub(size)
        }
    }
}
pub fn manage(s: &SipState, clear: &str) -> Result<Value> {
    let base = root(s);
    let images = base.join("images");
    let books = base.join("weread-v1");
    match clear {
        "images" if images.exists() => {
            ensure!(!images.is_symlink(), "无法清理图片目录");
            DiskCache::open(&images, DEFAULT_DISK_CACHE_SIZE)
                .context("无法打开图片缓存")?
                .clear();
        }
        "books" => {
            let mut g = GENERATION.lock();
            *g += 1;
            ensure!(!books.is_symlink(), "无法清理书籍缓存");
            for (p, _, _) in files(&books) {
                if p.extension().is_some_and(|v| v == "json") {
                    fs::remove_file(p)?;
                }
            }
        }
        "" | "images" => {}
        _ => anyhow::bail!("未知缓存类型"),
    }
    let size = |dir: &Path| files(dir).map(|v| v.1).sum::<u64>();
    Ok(json!({"images":size(&images),"books":size(&books)}))
}
fn read(path: &Path, ttl: u64) -> Option<(Value, bool)> {
    let age = path
        .metadata()
        .ok()?
        .modified()
        .ok()?
        .elapsed()
        .ok()?
        .as_secs();
    if age > ttl + 7 * DAY {
        return None;
    }
    let data: Value = serde_json::from_slice(&fs::read(path).ok()?).ok()?;
    data.is_object().then_some((data, age >= ttl))
}
fn write(path: &Path, v: &Value, g: u64) -> Result<()> {
    let generation = GENERATION.lock();
    if *generation != g {
        return Ok(());
    }
    let dir = path.parent().context("缺少目录")?;
    ensure!(!dir.is_symlink(), "缓存目录不可用");
    fs::create_dir_all(dir)?;
    let file = tempfile::NamedTempFile::new_in(dir)?;
    serde_json::to_writer(file.as_file(), v)?;
    file.persist(path)?;
    trim(dir);
    Ok(())
}
fn key(account: &str, route: &str, book: &str, uid: u64) -> String {
    hex::encode(Sha256::digest(format!("{account}\0{route}\0{book}\0{uid}")))
}
pub async fn fetch(s: Arc<SipState>, route: &str, book: &str, uid: u64) -> Result<Value> {
    let (account, _) = wr::resolve_weread_api_key(&s).context("请先配置微信读书")?;
    let digest = key(&account, route, book, uid);
    let path = root(&s).join("weread-v1").join(format!("{digest}.json"));
    let ttl = if route == "/weread/popular" {
        3 * DAY
    } else {
        7 * DAY
    };
    let lock = &LOCKS[usize::from_str_radix(&digest[..2], 16)? % LOCKS.len()];
    let g = *GENERATION.lock();
    let load = {
        let (route, book, path) = (route.to_owned(), book.to_owned(), path.clone());
        async move {
            let v = match route.as_str() {
                "/weread/info" => wr::fetch_weread_info(&s, &book).await?,
                "/weread/chapters" => wr::fetch_weread_chapters(&s, &book).await?,
                _ => wr::fetch_weread_popular_highlights(&s, &book, uid).await?,
            };
            let valid = match route.as_str() {
                "/weread/info" => ["cover", "intro", "publisher"]
                    .iter()
                    .any(|k| v[*k].as_str().is_some_and(|s| !s.is_empty())),
                "/weread/chapters" => v["chapters"].as_array().is_some_and(|a| !a.is_empty()),
                _ => v["items"].as_array().is_some_and(|a| !a.is_empty()) || v["totalCount"] == 0,
            };
            if valid && wr::resolve_weread_api_key(&s).is_some_and(|(a, _)| a == account) {
                let _ = write(&path, &v, g);
            }
            Ok::<Value, anyhow::Error>(v)
        }
    };
    if let Some((v, stale)) = read(&path, ttl) {
        if stale && let Ok(guard) = lock.try_lock() {
            tokio::spawn(async move {
                let _guard = guard;
                let _ = load.await;
            });
        }
        return Ok(v);
    }
    let _guard = lock.lock().await;
    if let Some((v, _)) = read(&path, ttl) {
        return Ok(v);
    }
    load.await
}

#[test]
fn age_scope_and_clear_barrier() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let p = dir.path().join("info.json");
    let g = *GENERATION.lock();
    assert_ne!(key("a", "hot", "b", 1), key("a", "hot", "b", 0));
    assert_ne!(key("a", "hot", "b", 1), key("c", "hot", "b", 1));
    write(&p, &json!({"intro":"旧"}), g)?;
    write(&p, &json!({"intro":"晚到"}), g.wrapping_sub(1))?;
    assert_eq!(read(&p, 3 * DAY), Some((json!({"intro":"旧"}), false)));
    let age = |days| {
        fs::File::options()
            .write(true)
            .open(&p)?
            .set_modified(std::time::SystemTime::now() - Duration::from_secs(days * DAY))
    };
    age(4)?;
    assert!(read(&p, 3 * DAY).unwrap().1);
    assert!(!read(&p, 7 * DAY).unwrap().1);
    age(11)?;
    assert!(read(&p, 3 * DAY).is_none());
    fs::write(&p, b"bad")?;
    assert!(read(&p, DAY).is_none());
    Ok(())
}
