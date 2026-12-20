/**
 * [INPUT]: macOS 的 Cookie、PDF、WebKit 视频捕获、原生分镜及图层头文件。
 * [OUTPUT]: 编译 libsip_macos_cookies.a，链接系统框架。
 * [POS]: 只在 macOS 目标编译 Objective-C。Rust 通过 C ABI 调用。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use std::env;
use std::path::PathBuf;
use std::process::Command;

fn main() {
    if env::var("CARGO_CFG_TARGET_OS").as_deref() != Ok("macos") {
        return;
    }
    let out_dir = PathBuf::from(env::var("OUT_DIR").expect("OUT_DIR missing"));
    let arch = match env::var("CARGO_CFG_TARGET_ARCH").as_deref() {
        Ok("x86_64") => "x86_64",
        _ => "arm64",
    };

    println!("cargo:rerun-if-changed=src/macos_video_canvas.h");
    println!("cargo:rerun-if-changed=src/macos_video_layers.h");
    println!("cargo:rerun-if-changed=src/macos_video_figure.h");
    let mut archive = Command::new("/usr/bin/ar");
    archive
        .arg("rcs")
        .arg(out_dir.join("libsip_macos_cookies.a"));
    for module in [
        "macos_cookies",
        "macos_pdf",
        "macos_video_render",
        "macos_video_studio",
    ] {
        let src = format!("src/{module}.m");
        let obj = out_dir.join(format!("{module}.o"));
        println!("cargo:rerun-if-changed={src}");
        let status = Command::new("/usr/bin/clang")
            .args(["-fobjc-arc", "-arch", arch, "-O2", "-c", &src, "-o"])
            .arg(&obj)
            .status()
            .expect("failed to invoke /usr/bin/clang");
        assert!(status.success(), "clang failed compiling {src}");
        archive.arg(obj);
    }
    let status = archive.status().expect("failed to invoke /usr/bin/ar");
    assert!(
        status.success(),
        "ar failed archiving libsip_macos_cookies.a"
    );

    println!("cargo:rustc-link-search=native={}", out_dir.display());
    println!("cargo:rustc-link-lib=static=sip_macos_cookies");
    for framework in [
        "WebKit",
        "AppKit",
        "CoreGraphics",
        "Foundation",
        "AVFoundation",
        "CoreVideo",
        "CoreMedia",
        "CoreText",
        "ImageIO",
    ] {
        println!("cargo:rustc-link-lib=framework={framework}");
    }
}
