/**
 * [INPUT]: RssDb 提供本地订阅与文章数据库连接。
 * [OUTPUT]: 本地退订记录同步删除时间。同步移除沿用远端时间。
 * [POS]: 集中定义退订清理边界。只移除缺少用户记录的普通缓存。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use crate::rss_db::RssDb;
use anyhow::Result;
use rusqlite::{OptionalExtension, Transaction};

// 保留用户留下的内容与其原文。已删除的划线不再占用原文缓存。
fn remove_feed(tx: &Transaction<'_>, id: &str) -> Result<()> {
    tx.execute(
        "DELETE FROM articles WHERE source_id = ?1 AND origin IN ('personal', 'social')
         AND NOT EXISTS (SELECT 1 FROM bookmarks WHERE article_id = articles.id)
         AND NOT EXISTS (SELECT 1 FROM highlights WHERE source_id = articles.id AND deleted_at IS NULL)
         AND NOT EXISTS (SELECT 1 FROM article_meta WHERE article_id = articles.id
                         AND (TRIM(doc_note) != '' OR labels_json != '[]' OR triage_status != ''))
         AND NOT EXISTS (SELECT 1 FROM kv_settings WHERE key = 'article_chat:' || articles.id AND value != '[]')",
        [id],
    )?;
    tx.execute("DELETE FROM personal_feeds WHERE id = ?1", [id])?;
    Ok(())
}

impl RssDb {
    pub fn delete_personal_feed(&self, id: &str) -> Result<()> {
        self.unsubscribe_local(&[id.to_owned()])
    }

    pub(crate) fn unsubscribe_local(&self, ids: &[String]) -> Result<()> {
        let now = chrono::Utc::now().timestamp_millis();
        let tx = self.conn().unchecked_transaction()?;
        for id in ids {
            let url_opt: Option<String> = tx
                .query_row("SELECT url FROM personal_feeds WHERE id = ?1", [id], |r| {
                    r.get(0)
                })
                .optional()?;
            remove_feed(&tx, id)?;
            // 两次写入复用开启该事务的连接。任一写入失败就回滚整批。
            self.record_sync_tombstone("feed", id, now)?;
            if let Some(url) = url_opt {
                self.record_sync_tombstone("feed_url", &url.trim().to_ascii_lowercase(), now)?;
            }
        }
        tx.commit()?;
        Ok(())
    }

    pub(crate) fn unsubscribe_synced(&self, id: &str, deleted_at: i64) -> Result<()> {
        let tx = self.conn().unchecked_transaction()?;
        remove_feed(&tx, id)?;
        // 同一 URL 在不同设备上的源 ID 可以不同。按本机 ID 隐藏保留的原文。
        self.record_sync_tombstone("feed", id, deleted_at)?;
        tx.commit()?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use crate::rss_db::{PersonalFeed, RssArticle, RssDb};
    use anyhow::Result;
    use std::path::Path;

    #[test]
    fn unsubscribe_preserves_annotated_articles_and_prunes_only_cache() -> Result<()> {
        for mode in ["single", "batch", "sync"] {
            let mut db = RssDb::open(Path::new(":memory:"))?;
            let feed = PersonalFeed {
                id: "user-feed".into(),
                title: "阅读清单".into(),
                url: "https://example.org/test.xml".into(),
                ..Default::default()
            };
            db.upsert_personal_feed(&feed)?;
            let protected = ["highlight", "note", "labels", "chat", "bookmark"];
            let rows: Vec<_> = protected
                .into_iter()
                .chain(["cache", "deleted"])
                .map(|id| RssArticle {
                    id: id.into(),
                    source_id: feed.id.clone(),
                    origin: if id == "highlight" {
                        "social"
                    } else {
                        "personal"
                    }
                    .into(),
                    title: id.into(),
                    content_html: Some(format!("<p>{id}</p>")),
                    ..Default::default()
                })
                .collect();
            db.upsert_articles(&rows)?;
            db.conn().execute_batch(
                "INSERT INTO highlights(id,source_kind,source_id,quote_orig,created_at,deleted_at)
                 VALUES ('h1','article','highlight','有效划线',1,NULL),
                        ('h2','article','deleted','已删划线',1,2);",
            )?;
            db.upsert_article_meta("note", None, None, Some("笔记"), None, None, None)?;
            db.upsert_article_meta(
                "labels",
                None,
                Some(&["标签".into()]),
                None,
                None,
                None,
                None,
            )?;
            db.save_article_chat(
                "chat",
                &[serde_json::json!({"role": "user", "content": "提问"})],
            )?;
            db.set_bookmark("bookmark", true)?;
            match mode {
                "batch" => db.batch_update_personal_feeds(&[feed.id.clone()], None, true)?,
                "sync" => db.unsubscribe_synced(&feed.id, 1234)?,
                _ => db.delete_personal_feed(&feed.id)?,
            }
            assert!(db.list_personal_feeds()?.is_empty());
            for id in protected {
                let row = db.get_article(id)?;
                assert!(row.is_some(), "{mode} 退订后缺少 {id} 的原文");
                assert_eq!(row.unwrap().content_html, Some(format!("<p>{id}</p>")));
            }
            assert!(db.get_article("cache")?.is_none());
            assert!(db.get_article("deleted")?.is_none());
            assert_eq!(
                db.list_article_doc_notes_as_highlights(None, None, 10)?
                    .len(),
                1
            );
            let removed = db.list_sync_tombstones("feed")[&feed.id];
            if mode == "sync" {
                assert_eq!(removed, 1234);
            } else {
                assert_eq!(removed, db.list_sync_tombstones("feed_url")[&feed.url]);
            }
            assert!(
                db.list_articles(Some("all"), None, None, None, false, false, None, 20)?
                    .is_empty()
            );
            assert_eq!(
                db.list_articles(None, None, None, None, true, false, None, 20)?
                    .len(),
                1
            );
            db.restore_personal_feeds(&[feed])?;
            assert_eq!(
                db.list_articles(Some("all"), None, None, None, false, false, None, 20)?
                    .len(),
                protected.len()
            );
        }
        Ok(())
    }

    #[test]
    fn unsubscribe_rolls_back_all_feeds_when_last_tombstone_fails() -> Result<()> {
        let db = RssDb::open(Path::new(":memory:"))?;
        let ids = ["first".to_owned(), "last".to_owned()];
        for id in &ids {
            db.upsert_personal_feed(&PersonalFeed {
                id: id.clone(),
                title: id.clone(),
                url: format!("https://example.org/{id}"),
                ..Default::default()
            })?;
        }
        db.conn().execute_batch(
            "CREATE TRIGGER simulate_failure BEFORE INSERT ON rss_sync_tombstones
             WHEN NEW.item_id = 'https://example.org/last'
             BEGIN SELECT RAISE(ABORT, '模拟写入失败'); END;",
        )?;
        assert!(db.unsubscribe_local(&ids).is_err());
        assert_eq!(db.list_personal_feeds()?.len(), 2);
        assert!(db.list_sync_tombstones("feed").is_empty());
        assert!(db.list_sync_tombstones("feed_url").is_empty());
        Ok(())
    }
}
