# Windows development branch

This branch tracks our changes to Sip v0.4.3. The fork's main branch is a mirror. Review incoming changes before merging main into dev. The upstream download buttons in README lead to the original publisher's binaries.

## Manual book import

Choose 电子书架 → 导入本地书架 ▾ → 扫描文件夹导入新书, or click 立即检查 in book settings. Startup, idle time and adding a folder do not trigger scans.

## Windows zoom

Hold Ctrl and roll the wheel over the article or sidebar to resize the entire interface. Ctrl+plus, Ctrl+minus and Ctrl+0 enlarge, shrink and reset. Zoom ranges from 80% to 180% and is saved in window-zoom.txt under SIP_DATA_DIR or the local SipDev application folder. Embedded web content may consume its own wheel events.

The preparation script below verifies the NSH 0.10.1 Windows and core crates, extracts project-local copies and generates a Cargo path override for this checkout. It leaves the shared Cargo registry intact. Use Python 3.12 or newer. Run the script again after changing the zoom implementation.

## Windows narration and social sign-in

The reader and speech settings support up to 2.5× with the patched Windows AudioPlayer. The reader generates each sentence at normal speed and changes playback speed locally. Run the preparation script again after editing the Windows patches.

For X, Weibo, Zhihu, Xiaohongshu and Jike, sign in inside the dedicated WebView2 window and press 我已登录，立即读取. The Windows login window uses a separate Sip browser profile. Confirm in Sip to save the connection. YouTube continues to use the embedded channel picker. Sip stores the confirmed session with its existing local keys. Keep the profile private. Signing out in Sip removes the saved connection. If the site still has an active session, revoke it in the site's account settings.

Run the offline session parsing tests with `cargo test --locked --manifest-path ext/sip-native/Cargo.toml --lib wk_cookies::tests`. These use synthetic data and do not exercise a live service.

## Try a subscription

- In the media subscription screen, paste a public YouTube channel URL. The fork requests all recent uploads, including Shorts. Existing subscription identifiers stay the same. If the channel feed fails, Sip can fall back to the long-form playlist.
- In social subscriptions, paste a creator URL such as https://www.tiktok.com/@creator or https://www.douyin.com/user/SEC_UID. This converts the creator path to an RSSHub route. A working RSSHub server is required. Existing RSSHub server settings are honored. The default server rsshub.app receives the creator identifier when no custom server was configured. A 403 response means the server refused the request. Open the original platform for videos that require sign-in or do not play inline.
- This does not implement a general TikTok or Douyin player or guarantee historical Shorts backfill.

## Privacy for a first run

Community uploads default to off in dev. A pre-existing shareTranscripts value still takes precedence. Community lookups, feed refreshes and cloud providers can still access the network. Use separate SIP_DATA_DIR and SUBCAST_DATA_DIR folders, and try a public channel before entering credentials. Some API keys are stored locally as plain JSON.

## Rebuild

Use the Windows prerequisites in README, NSH 0.10.1, MSVC, CMake, Python, Rust 1.99.1 and libclang 18. Set LIBCLANG_PATH to the folder containing libclang.dll.

~~~powershell
python windows-zoom/prepare.py
python scripts/pack-hackerbooks.py --sample
nsh check
~~~

~~~powershell
cargo test --locked --manifest-path ext/subcast-core/Cargo.toml --lib -- feeds:: community_uploads_default_off
cargo test --locked --manifest-path ext/sip-native/Cargo.toml --lib creator_profiles_only
nsh package --target windows
~~~

The package is created in .nsh/out. Keep the executable and its companion files together. The optional live test below contacts a public YouTube channel and expects recent Shorts to be present.

~~~powershell
cargo test --locked --manifest-path ext/sip-native/Cargo.toml --test live_shorts -- --ignored --nocapture
~~~
