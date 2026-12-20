/**
 * [INPUT]: WebKit 后台队列借出一帧 RGBA 和全片序号。
 * [OUTPUT]: FramePipe 只向 FFmpeg 顺序写入一次。首尾和整秒帧逐字节核对。
 * [POS]: 只在编码队列等候。共享帧不一致时停止整轮并让上层单窗口重录。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use std::{
    io::Write,
    sync::{Condvar, Mutex},
    time::Duration,
};

struct State<W> {
    writer: W,
    next: i32,
    witnesses: i32,
    reference: Vec<u8>,
    error: Option<String>,
}

pub(super) struct FramePipe<W> {
    state: Mutex<State<W>>,
    ready: Condvar,
    lanes: i32,
    fps: i32,
}

impl<W: Write> FramePipe<W> {
    pub fn new(writer: W, lanes: i32, fps: i32) -> Self {
        Self {
            state: Mutex::new(State {
                writer,
                next: 0,
                witnesses: 0,
                reference: vec![],
                error: None,
            }),
            ready: Condvar::new(),
            lanes,
            fps,
        }
    }

    pub fn abort(&self, error: String) {
        if let Ok(mut state) = self.state.lock() {
            state.error.get_or_insert(error);
        }
        self.ready.notify_all();
    }

    // 返回该帧是否由本次回调写入，重复的校验帧不计入进度。
    pub fn submit(&self, index: i32, total: i32, rgba: &[u8]) -> Result<bool, ()> {
        let state = self.state.lock().map_err(|_| ())?;
        let (mut state, _) = self
            .ready
            .wait_timeout_while(state, Duration::from_secs(60), |s| {
                s.error.is_none() && index > s.next
            })
            .map_err(|_| ())?;
        if state.error.is_some() {
            return Err(());
        }
        let error = if index != state.next || index >= total {
            Some(format!("视频帧顺序异常，等待第 {} 帧", state.next))
        } else if self.lanes > 1 && (index % self.fps == 0 || index + 1 == total) {
            if state.witnesses == 0 {
                state.reference.clear();
                state.reference.extend_from_slice(rgba);
            }
            if state.reference != rgba {
                Some(format!("第 {index} 帧在不同窗口的画面不一致"))
            } else {
                state.witnesses += 1;
                if state.witnesses < self.lanes {
                    return Ok(false);
                }
                state.witnesses = 0;
                None
            }
        } else {
            None
        };
        let error = error.or_else(|| {
            state
                .writer
                .write_all(rgba)
                .err()
                .map(|e| format!("视频编码管道写入失败：{e}"))
        });
        if let Some(error) = error {
            state.error = Some(error);
        } else {
            state.next += 1;
        }
        self.ready.notify_all();
        if state.error.is_some() {
            Err(())
        } else {
            Ok(true)
        }
    }

    pub fn finish(self, expected: i32) -> Result<W, String> {
        let state = self.state.into_inner().map_err(|_| "视频编码线程中断")?;
        if let Some(error) = state.error {
            return Err(error);
        }
        if state.next != expected || state.witnesses != 0 {
            return Err(format!(
                "视频帧不完整，已写入 {} / {expected} 帧",
                state.next
            ));
        }
        Ok(state.writer)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn orders_parallel_frames_and_emits_shared_frames_only_once() {
        for lanes in 1..=4 {
            for total in [1, 2, 17, 24, 25, 73] {
                let pipe = FramePipe::new(Vec::new(), lanes, 24);
                std::thread::scope(|group| {
                    let pipe = &pipe;
                    for lane in (0..lanes).rev() {
                        group.spawn(move || {
                            for n in 0..total {
                                if n % lanes == lane || n % 24 == 0 || n + 1 == total {
                                    pipe.submit(n, total, &[n as u8]).unwrap();
                                }
                            }
                        });
                    }
                });
                assert_eq!(
                    pipe.finish(total).unwrap(),
                    (0..total as u8).collect::<Vec<_>>()
                );
            }
        }
    }

    #[test]
    fn disagreement_unblocks_other_windows_and_incomplete_frames_are_rejected() {
        let pipe = FramePipe::new(Vec::new(), 3, 24);
        std::thread::scope(|group| {
            group.spawn(|| assert!(pipe.submit(1, 20, &[9]).is_err()));
            assert_eq!(pipe.submit(0, 20, &[2]), Ok(false));
            assert!(pipe.submit(0, 20, &[1]).is_err());
        });
        assert!(pipe.finish(20).unwrap_err().contains("不一致"));
        let pipe = FramePipe::new(Vec::new(), 1, 24);
        assert!(pipe.finish(1).is_err());
    }

    #[test]
    fn a_failed_window_preserves_the_first_error() {
        let pipe = FramePipe::new(Vec::new(), 2, 24);
        pipe.abort("舞台脚本异常".into());
        pipe.abort("视频编码管道写入失败".into());
        assert!(pipe.submit(3, 12, &[1]).is_err());
        assert_eq!(pipe.finish(12).unwrap_err(), "舞台脚本异常");
    }
}
