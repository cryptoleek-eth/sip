//! Optional live smoke test for the Windows fork. No account or persistent library needed.
use subcast_core::feeds::{channel_feed, fetch_show};

#[tokio::test]
#[ignore = "requires internet access and a public channel with recent Shorts"]
async fn live_youtube_uploads_include_shorts() {
    let key = channel_feed("UCX6OQ3DkcsbYNE6H8uQQuVA");
    let (show, videos) = fetch_show(&key, "youtube").await.expect("YouTube channel feed");
    assert_eq!(show.feed_url, key);
    let shorts = videos.iter().filter(|video| {
        video.link.as_deref().is_some_and(|link| link.contains("/shorts/"))
            && video.video_id.is_some()
    }).count();
    println!("{} uploads, {shorts} Shorts with video IDs", videos.len());
    assert!(shorts > 0, "Check whether the test channel still has Shorts among its recent uploads");
}
