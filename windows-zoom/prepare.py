"""Prepare a project-only Cargo source override for NSH 0.9.0 on Windows."""
import hashlib
import os
from pathlib import Path
import shutil
import tarfile
import urllib.request

ROOT = Path(__file__).resolve().parents[1]
NAME = 'nsh-platform-windows-0.9.0'
SHA = 'cc4854f4c7d23fa6d0633adafcb60abbeeb3c626470ae142f008a3dc2018c999'
work = ROOT / '.nsh' / 'zoom'
work.mkdir(parents=True, exist_ok=True)
cargo = Path(os.getenv('CARGO_HOME', Path.home() / '.cargo'))
archive = next((cargo / 'registry/cache').glob('*/'+NAME+'.crate'), work / (NAME+'.crate'))
if not archive.exists():
    urllib.request.urlretrieve('https://static.crates.io/crates/nsh-platform-windows/'+NAME+'.crate',archive)
if hashlib.sha256(archive.read_bytes()).hexdigest() != SHA:
    raise SystemExit('Unexpected NSH Windows archive checksum')
with tarfile.open(archive) as contents:
    contents.extractall(work, filter='data')
src = work / NAME / 'src'
shutil.copyfile(ROOT / 'windows-zoom/zoom.rs', src / 'sip_zoom.rs')

def edit(file, *changes):
    path = src / file
    body = path.read_text(encoding='utf8')
    for before, after, count in changes:
        if body.count(before) != count:
            raise SystemExit(f'Unexpected NSH source in {file}: {before}')
        body = body.replace(before, after)
    path.write_text('// Modified by the Sip Windows fork for content zoom, login and narration.\n'+body,encoding='utf8',newline='\n')

# Keep OS frame geometry, saved window bounds and OS scaling unchanged.
edit('window.rs',
     ('struct WindowData {','struct WindowData {\n    sip_zoom: Cell<sip_zoom::Zoom>,',1),
     ('let data = Rc::new(WindowData {','let data = Rc::new(WindowData {\n        sip_zoom: Cell::new(sip_zoom::Zoom::load()),',2),
     ('/// The window\'s DPI (96 at 100%).','''#[path = "sip_zoom.rs"]
mod sip_zoom;

pub(crate) fn content_scale(hwnd: HWND) -> f32 {
    let zoom = data(hwnd).map_or(1.0, |d| d.sip_zoom.get().factor());
    dpi(hwnd) as f32 / 96.0 * zoom
}

/// The window's DPI (96 at 100%).''',1),
     ('surface.resized(pixels, dpi(hwnd) as f32 / 96.0);','surface.resized(pixels, content_scale(hwnd));',1),
     ('Some(_) => dpi(hwnd) as f32 / 96.0,','Some(_) => content_scale(hwnd),',1),
     ('_ => dpi(main) as f32 / 96.0,','_ => content_scale(main),',1),
     ('    // A captured key down, as the thread\'s hook left it:', '''    // Sip consumes Ctrl+wheel before native scrolling and transcript follow logic.
    if matches!(msg, WM_MOUSEWHEEL | WM_KEYDOWN | WM_NSH_KEYDOWN) {
        let mods = modifiers();
        let previous = data.sip_zoom.get();
        let next = if msg == WM_MOUSEWHEEL {
            previous.wheel_message(wparam.0, mods.alt)
        } else if mods.ctrl && !mods.alt && !mods.meta {
            previous.key(wparam.0)
        } else {
            None
        };
        if let Some(next) = next {
            data.sip_zoom.set(next);
            if previous.factor() != next.factor() {
                next.save();
                if let Some(id) = data.window {
                    crate::app_window::sip_rescale(surface, id);
                } else {
                    sync_size(surface, hwnd);
                }
            }
            return Some(LRESULT(0));
        }
    }
    // A captured key down, as the thread's hook left it:''',1))
edit('app_window.rs',
     ('crate::window::dpi(window.hwnd) as f32 / 96.0','crate::window::content_scale(window.hwnd)',1),
     ('crate::window::dpi(hwnd) as f32 / 96.0','crate::window::content_scale(hwnd)',1),
     ('fn client_pixels(hwnd: HWND)', '''pub(crate) fn sip_rescale(surface: &Rc<Surface>, id: NodeId) {
    if let Some(window) = get(surface, id) {
        resized(surface, &window);
    }
}

fn client_pixels(hwnd: HWND)''',1))
# Coordinate conversion must agree with drawing for caret, hover, menus and drop targets.
for file, keys in {
    'access/uia.rs':['hwnd'], 'box_none.rs':['hwnd'], 'chrome.rs':['hwnd','hwnd'],
    'file_drop.rs':['place.hwnd'], 'native.rs':['owner'], 'native/web.rs':['hwnd'],
    'popup.rs':['hwnd'], 'presenting.rs':['window'], 'text_input.rs':['shown','hwnd'],
}.items():
    edit(file,*[(f'crate::window::dpi({key}) as f32 / 96.0',f'crate::window::content_scale({key})',keys.count(key)) for key in set(keys)])

shutil.copyfile(ROOT / 'windows-zoom/login.rs', src / 'native/sip_login.rs')
edit('native/web.rs', ('        self.listen(&webview);','        sip_login::register(self);\n        self.listen(&webview);',1))
with (src / 'native/web.rs').open('a',encoding='utf8') as f:
    f.write('\n#[path = "sip_login.rs"] mod sip_login;\n')

# Sip uses the streaming AudioPlayer, which has a separate rate guard.
core = 'nsh-core-0.9.0'
core_archive = next((cargo / 'registry/cache').glob('*/'+core+'.crate'), work / (core+'.crate'))
if not core_archive.exists():
    urllib.request.urlretrieve('https://static.crates.io/crates/nsh-core/'+core+'.crate', core_archive)
if hashlib.sha256(core_archive.read_bytes()).hexdigest() != 'd347b52ef47ca3de1bbc95f616f3409116e7bc710b8ad2bd2f6865f7e12d599f':
    raise SystemExit('Unexpected NSH core archive checksum')
with tarfile.open(core_archive) as contents:
    contents.extractall(work, filter='data')
src = work / core / 'src'
edit('element/audio.rs', ('settings.rate.clamp(0.5, 2.0)', 'settings.rate.clamp(0.5, 2.5)', 1))
edit('audio.rs', ('0.5..=2.0','0.5..=2.5',1), ('from 0.5 to 2,','from 0.5 to 2.5,',1))
with (src / 'lib.rs').open('a',encoding='utf8') as lib:
    lib.write("""
#[cfg(windows)]
/// Native reply for the private login dialog.
pub type SipLoginReply = std::sync::mpsc::Sender<Result<Vec<(String,String,String)>, &'static str>>;
#[cfg(windows)]
/// Dispatcher registered by Sip's Windows WebView host.
pub static SIP_LOGIN: std::sync::OnceLock<Box<dyn Fn(String,SipLoginReply) + Send + Sync>> = std::sync::OnceLock::new();
""")

config = ROOT / '.cargo/config.toml'
config.parent.mkdir(exist_ok=True)
marker = '# Generated by windows-zoom/prepare.py'
if config.exists() and not config.read_text(encoding='utf8').startswith(marker):
    raise SystemExit('Preserving existing .cargo/config.toml. Add .nsh/zoom/'+NAME+' to Cargo paths manually.')
config.write_text(marker+'\npaths = [".nsh/zoom/'+NAME+'", ".nsh/zoom/'+core+'"]\n[env]\nSIP_WINDOWS_LOGIN = "1"\n',encoding='utf8')
