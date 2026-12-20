# ext/subcast-core/
> L2 | Parent: ../../AGENTS.md

Member list
Cargo.toml: Independent core crate (`subcast-core` 0.3.3) vendored from SubCast commit `0622138` so Sip compiles standalone without external sibling repositories.
assets/logo.png: Bundled PNG watermark used by `src/render.rs` when rendering media cards.
src/ai.rs: 生成播客导读、问答和译文。按模型限制字幕批次并保留原编号。
src/translate.rs: 调度免费翻译。按直连或中转的长度限制拆分长句。
src/translate_bilibili.rs: 对齐官方翻译结果。免费入口校验 JSON，2B 模型校验逐行编号。
src/translation_parts.rs: 沿句界切分长文本。按条数和字符数组批，译文齐全后还原行序。
src/llm.rs: 只限制官方三款 Index 翻译模型的输出。重试遵守同一上限，截断时返回错误。
src/: Full Rust core modules (`agents`, `ctx`, `db`, `ai`, `asr`, `cloud`, `edge_tts`, `local_tts`, `llm`, `media`, `net`, `ops`, `picks`, `render`, `settings`, `shadow`, `subs`, `sync`, `videoclip`, `vocab`, `youtube`, `yt_tools`) backing Sip's podcast/YouTube playback (with QuickJS-ng & Rust BgUtil PO-Token fallback), local CLI Agent ACP/RPC warm pool & ready-default provider fallback, transcripts, cloud/local shadowing scoring, AI workflows, ASR/TTS, dynamic system proxy refresh, and offline dictionary.

[PROTOCOL]: Update this header on change, then check AGENTS.md
