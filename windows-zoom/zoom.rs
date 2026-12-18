// Sip: control the content scale of one window without changing monitor DPI.
use std::path::PathBuf;

#[derive(Clone, Copy, Debug)]
pub(crate) struct Zoom {
    percent: i32,
    remainder: i32,
}

fn preference() -> Option<PathBuf> {
    let dir = std::env::var_os("SIP_DATA_DIR").filter(|v| !v.is_empty())
        .map(PathBuf::from)
        .or_else(|| std::env::var_os("LOCALAPPDATA").map(|p| PathBuf::from(p).join("SipDev")))?;
    Some(dir.join("window-zoom.txt"))
}

impl Zoom {
    fn new(percent: i32) -> Self {
        Self { percent: percent.clamp(80, 180), remainder: 0 }
    }

    pub(crate) fn load() -> Self {
        let value = preference()
            .and_then(|p| std::fs::read_to_string(p).ok())
            .and_then(|s| s.trim().parse().ok()).unwrap_or(100);
        Self::new(value)
    }

    pub(crate) fn save(self) {
        if let Some(path) = preference() {
            if let Some(parent) = path.parent() {
                let _ = std::fs::create_dir_all(parent);
            }
            let _ = std::fs::write(path, self.percent.to_string());
        }
    }

    pub(crate) fn factor(self) -> f32 { self.percent as f32 / 100.0 }

    pub(crate) fn wheel_message(self, wparam: usize, alt: bool) -> Option<Self> {
        // WM_MOUSEWHEEL carries MK_CONTROL in the low word and a signed
        // wheel delta in the high word. Leave normal scrolling untouched.
        (wparam & 0x0008 != 0 && !alt).then(|| self.wheel((wparam >> 16) as i16))
    }

    // Each complete WHEEL_DELTA, including accumulated trackpad motion, is 10%.
    fn wheel(self, delta: i16) -> Self {
        let total = self.remainder + i32::from(delta);
        let mut next = Self::new(self.percent + (total / 120) * 10);
        next.remainder = total % 120;
        next
    }

    pub(crate) fn key(self, vk: usize) -> Option<Self> {
        match vk {
            0x30 | 0x60 => Some(Self::new(100)),
            0xbb | 0x6b => Some(Self::new(self.percent + 10)),
            0xbd | 0x6d => Some(Self::new(self.percent - 10)),
            _ => None,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn windows_wheel_messages() {
        let z = Zoom::new(100);
        assert!(z.wheel_message(0x0078_0000, false).is_none());
        assert!(z.wheel_message(0x0078_0004, false).is_none());
        assert!(z.wheel_message(0x0078_0008, true).is_none());
        let up = z.wheel_message(0x0078_0008, false).unwrap();
        assert_eq!(up.percent, 110);
        assert_eq!(up.wheel_message(0xff88_0008, false).unwrap().percent, 100);
    }

    #[test]
    fn profile_round_trip() {
        if std::env::var_os("SIP_ZOOM_TEST").is_none() { return; }
        assert!(!preference().unwrap().exists());
        assert_eq!(Zoom::load().percent, 100);
        Zoom::new(120).save();
        assert_eq!(Zoom::load().percent, 120);
    }

    #[test]
    fn wheel_direction_and_limits() {
        let z = Zoom::new(100);
        assert_eq!(z.wheel(120).percent, 110);
        assert_eq!(z.wheel(-120).percent, 90);
        assert_eq!(z.wheel(240).percent, 120);
        assert_eq!(z.wheel(i16::MAX).percent, 180);
        assert_eq!(z.wheel(i16::MIN).percent, 80);
    }
    #[test]
    fn precise_wheel_and_reset() {
        let z = Zoom::new(100).wheel(60);
        assert_eq!(z.percent, 100);
        assert_eq!(z.wheel(60).percent, 110);
        assert_eq!(z.wheel(-60).remainder, 0);
        assert_eq!(z.key(0xbb).unwrap().factor(), 1.1);
        assert_eq!(z.key(0xbd).unwrap().factor(), 0.9);
        assert_eq!(z.key(0x30).unwrap().wheel(60).percent, 100);
        assert!(z.key(0x41).is_none());
    }
}
