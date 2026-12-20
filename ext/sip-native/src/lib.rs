#![recursion_limit = "256"]
/**
 * [INPUT]: 测试构建注入 test_state 和 media_request_tests。rss_unsubscribe 统一订阅移除与保留规则。epub_digest 提供跨栏目/音视频混编 EPUB 3 电子书与极简排印封面打包。library_transfer 提供 16 格式稍后阅读自动识别迁移与全库主权 ZIP 备份。video_gen 编排导演、素材研究、原生渲染和交付。briefing_audio_export 提供每日早报多段音频拼接、静音留白、EBU R128 响度均衡、章节元数据与 MP3/M4A 导出。card_ai 提供卡片 AI 提炼与容错解析。system_fonts 扫描并缓存本机已安装字体供原生界面与电子书安全加载。study 接入精听。shadow_rpc 接入跟读打分。pdf_export 提供原生 A4 PDF 导出。http_client 提供动态代理客户端。transcript_history 保存上一版。cohere_worker 读取暂停标记。SubCast worker_main 解码音频并执行 Whisper。social_filter 提供非 AI NSFW 与垃圾小号过滤。weibo 提供微博登录校验、长文展开、超话、关注导入、搜索与单条剪藏。zhihu 提供知乎登录校验、懒图/外链归一、答主与专栏混排、关注与专栏导入、全站搜索及单篇剪藏。xiaohongshu 提供小红书 WKWebView 串行限流引擎、15 分钟风控熔断、xsec_token 缓存、博主搜索、主页笔记流与单篇按需水合。depends on nsh_core::prelude::*, router::dispatch
 * [OUTPUT]: 转写子进程在窗口创建前退出。exports SipEngine NSH native module (`request(route, body)`) to TSX
 * [POS]: Crate root of ext/sip-native registered via #[native_module("sip-native")]
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
#[cfg(test)]
mod test_state;
#[cfg(test)]
mod media_request_tests;
mod activity_history;
mod ai_memory;
mod ambient_brain;
mod app_sync;
mod bilibili;
mod ted;
mod book_ai;
mod book_db;
mod book_discovery;
mod book_extract;
mod book_meta;
mod book_read_along;
mod book_server;
mod book_tools;
mod book_webdav;
#[cfg(all(target_os = "macos", target_arch = "aarch64"))]
mod cohere_worker;
mod cohere;
mod http_client;
mod image_gen;
mod pdf_export;
mod pdf_layout_model;
mod shadow_rpc;
mod video_audio;
mod video_gen;
mod video_editor;
mod video_research;
#[cfg(target_os="macos")]
mod video_studio;
mod video_delivery;
mod video_captions;
mod video_prompt;
mod video_stage_runtime;
mod transcript_history;
mod study;
mod transcription;
mod reading_cache;
mod card_ai;
mod card_art;
mod cards;
mod capabilities;
mod diagnostics;
mod quote_poster;
mod discovery;
mod english_study;
mod epub_digest;
mod font_assets;
mod generic_media;
mod hackerbooks;
mod hn;
mod hn_discussion;
mod kindle_sync;
mod knowledge;
mod library_transfer;
mod local_media;
mod mcp_server;
mod media;
mod models_catalog;
mod obsidian_db;
mod obsidian_source;
mod query_dsl;
mod readability;
mod recommend_pool;
mod recommender;
mod stream_ranker;
mod daily_briefing;
mod briefing_audio_export;
mod briefing_video;
mod router;
mod rss_api;
mod rss_db;
mod rss_unsubscribe;
mod social;
mod social_discover;
mod social_filter;
mod stats;
mod weibo;
mod wechat_mp;
mod weread_policy;
mod state;
mod system_fonts;
mod walk_translation;
mod web_archive;
mod web_clipper;
mod webdav_client;
mod weread_sync;
mod youtube;
#[cfg(target_os = "windows")]
mod windows_cookies;
mod wk_cookies;
mod word_atlas;
mod x_bookmarks;
mod x_client;
mod x_sync_sources;
mod xiaohongshu;
mod zhihu;

use nsh_core::prelude::*;

/// Unified native Rust backend for Sip (细品): RSS, SubCast Video/Podcast, ASR Transcription, and AI Learning.
#[module]
pub struct SipEngine;

#[module]
impl SipEngine {
    /// Dispatches a JSON-RPC request off the UI thread and returns the JSON response string.
    pub async fn request(route: String, body: String) -> Result<String, String> {
        blocking(move || router::dispatch(&route, &body).map_err(|e| format!("{e:#}")))
            .await
            .map_err(|e| e.to_string())?
    }
}

#[native_module("sip-native")]
fn native(registry: &mut Registry) {
    // SubCast 用当前可执行文件隔离解码和 Whisper。子进程不启动 UI。
    let mut args = std::env::args_os().skip(1);
    if args.next().as_deref() == Some(std::ffi::OsStr::new("--asr-worker")) {
        let params: Vec<_> = args.map(|v| v.to_string_lossy().into_owned()).collect();
        #[cfg(all(target_os = "macos", target_arch = "aarch64"))]
        if let [audio, model, lang, marker] = params.as_slice() {
            if std::path::Path::new(model).file_name()==Some(std::ffi::OsStr::new(cohere::FILE)) {
                std::process::exit(cohere_worker::main(audio, model, lang, marker));
            }
        }
        std::process::exit(subcast_core::asr::worker_main(&params));
    }
    registry.module::<SipEngine>();
}
