//! [INPUT]: test_state 提供临时数据库，Tokio 提供本机模型服务。
//! [OUTPUT]: 核对问答参数、历史记录与长段落译文的完整性。
//! [POS]: 通过真实原生入口验证媒体请求。数据仅在回环地址传输。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use crate::{media, test_state::make_test_state, walk_translation};
use serde_json::{Value, json};
use std::time::Duration;
use subcast_core::{
    db,
    model::{Episode, short_hash},
    translate::LineParts,
};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    net::TcpListener,
};

async fn capture_chat(server: TcpListener) -> Value {
    let (stream, _) = server.accept().await.unwrap();
    let mut reader = BufReader::new(stream);
    let mut length = None;
    loop {
        let mut line = String::new();
        assert!(reader.read_line(&mut line).await.unwrap() > 0);
        if line.trim().is_empty() {
            break;
        }
        if let Some((name, value)) = line.split_once(':') {
            if name.eq_ignore_ascii_case("content-length") {
                length = Some(value.trim().parse::<usize>().unwrap());
            }
        }
    }
    let mut body = vec![0; length.unwrap()];
    reader.read_exact(&mut body).await.unwrap();
    let answer =
        json!({"choices":[{"message":{"content":"节目说九点开馆。"},"finish_reason":"stop"}]})
            .to_string();
    let http = format!(
        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{answer}",
        answer.len()
    );
    reader.get_mut().write_all(http.as_bytes()).await.unwrap();
    serde_json::from_slice(&body).unwrap()
}

#[test]
fn podcast_question_uses_selected_model_and_keeps_user_instruction() {
    let dir = tempfile::tempdir().unwrap();
    let state = make_test_state(dir.path());
    state.rt.block_on(async {
        let server = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let cfg = json!({
            "providers": {"ollama": {"baseUrl":format!("http://{}/v1",server.local_addr().unwrap()),"model":"unused-default"}},
            "chatPrompt":"先给出时间，再解释。", "chatPromptOn":true, "uiLang":"en"
        });
        {
            let mut conn = state.subcast.db.lock();
            db::set_setting(&conn, "app", &cfg.to_string()).unwrap();
            db::upsert_episodes(&mut conn, &[Episode {
                id:"episode-fixture".into(), guid:"episode-fixture".into(), show_id:"single".into(),
                title:"图书馆".into(), notes:Some("本期提到图书馆九点开馆。".into()),
                ..Default::default()
            }]).unwrap();
        }
        let request = tokio::spawn(capture_chat(server));
        let call = media::ask_episode(&state, "episode-fixture", "几点开馆？", true,
            Some("ollama"), Some("selected-model"), None, true);
        let result = tokio::time::timeout(Duration::from_secs(8), call).await.unwrap().unwrap();
        let sent = request.await.unwrap();
        assert_eq!(sent["model"], "selected-model");
        let system = sent["messages"][0]["content"].as_str().unwrap();
        assert!(system.contains("先给出时间，再解释。"));
        assert!(system.contains("本期提到图书馆九点开馆。"));
        assert_eq!(sent["messages"][1]["content"], "几点开馆？");
        assert_eq!(result["answer"], "节目说九点开馆。");
        assert_eq!(result["chat"].as_array().unwrap().len(), 2);
    });
}

#[test]
fn long_cached_paragraph_keeps_every_fragment_and_original_slot() {
    let dir = tempfile::tempdir().unwrap();
    let state = make_test_state(dir.path());
    let input = vec![
        "".into(),
        "The library opens at nine. ".repeat(205),
        "Last paragraph".into(),
    ];
    let split = LineParts::new(&input, 2400);
    assert!(split.texts.len() > 3);
    {
        let conn = state.subcast.db.lock();
        db::set_setting(&conn, "app", r#"{"bilingualTranslateMode":"google"}"#).unwrap();
        for text in &split.texts {
            let key = short_hash(&format!("zh-CN|{text}"), 24);
            let translated = if text == "Last paragraph" {
                "末段"
            } else {
                "开馆。"
            };
            db::tr_put(&conn, &key, translated).unwrap();
        }
    }
    let (out, source) = state.rt.block_on(walk_translation::translate_lines_batch(
        &state, "", "", &input, false,
    ));
    assert_eq!(source, "cache");
    assert_eq!(
        out,
        [
            None,
            Some("开馆。".repeat(split.texts.len() - 1)),
            Some("末段".into())
        ]
    );
}
