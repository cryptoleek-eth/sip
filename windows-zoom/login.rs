// Included inside NSH's Windows WebView module. Only the dedicated private
// sign-in view can complete a user-requested connection. No browser profile,
// page script, filesystem or generic cookie RPC is involved.
use super::*;
use nsh_core::{SIP_LOGIN, SipLoginReply};
use webview2_com::GetCookiesCompletedHandler;

thread_local! {
    static LOGIN: RefCell<Option<(String, std::rc::Weak<WebItem>)>> = RefCell::new(None);
}

pub(super) fn register(item: &Rc<WebItem>) {
    let props = item.props.borrow();
    let Some(p) = props.as_ref().filter(|p| p.incognito) else { return };
    let WebSource::Uri(uri) = &p.source else { return };
    let platform = match &**uri {
        "https://x.com/i/flow/login" => "x",
        "https://web.okjike.com" => "jike",
        "https://www.zhihu.com/signin" => "zhihu",
        "https://www.xiaohongshu.com/explore" => "xiaohongshu",
        s if s.starts_with("https://passport.weibo.com/sso/signin?") => "weibo",
        _ => return,
    };
    LOGIN.with(|l| l.replace(Some((platform.into(), Rc::downgrade(item)))));
    let ui = crate::window::UiThread::current();
    SIP_LOGIN.get_or_init(|| Box::new(move |platform, reply| {
        ui.invoke(move || {
            let item = LOGIN.with(|l| l.borrow().as_ref()
                .filter(|(p,_)| p == &platform).and_then(|(_,w)| w.upgrade()));
            let web = item.and_then(|i| i.webview.borrow().clone());
            if let Some(web) = web {
                if request(&web, &platform, reply.clone()).is_err() {
                    let _ = reply.send(Err("WebView2 无法确认登录，请更新 WebView2 后重试"));
                }
            } else {
                let _ = reply.send(Err("请重新打开登录窗口"));
            }
        });
    }));
}

fn request(web: &ICoreWebView2, platform: &str, reply: SipLoginReply) -> windows::core::Result<()> {
    let (origin, names): (&'static str, &'static [&'static str]) = match platform {
        "x" => ("https://x.com/", &["auth_token", "ct0"]),
        "weibo" => ("https://weibo.com/", &["SUB","SUBP","SCF","ALF","SSOLoginState","MLOGIN","XSRF-TOKEN","WBPSESS"]),
        "zhihu" => ("https://www.zhihu.com/", &["z_c0","d_c0","_xsrf","KLBRSID","SESSIONID","q_c1"]),
        "jike" => ("https://web.okjike.com/", &["x-jike-access-token","x-jike-refresh-token","jike_sess"]),
        "xiaohongshu" => ("https://www.xiaohongshu.com/", &["web_session","a1","webId","webBuild","gid","xsecappid"]),
        _ => return Ok(()),
    };
    if !navigation(web, false).url.starts_with(origin) {
        let _ = reply.send(Err("请先在上方完成登录并进入平台首页"));
        return Ok(());
    }
    let done = GetCookiesCompletedHandler::create(Box::new(move |status, list| {
        let mut session = Vec::new();
        if status.is_err() || list.is_none() {
            let _ = reply.send(Err("WebView2 登录确认失败，请重试"));
            return Ok(());
        }
        if let Some(list) = list {
            // SAFETY: callback runs on the owning UI thread. Each allocated
            // string is consumed exactly once by take_pwstr.
            unsafe {
                let mut count = 0;
                list.Count(&mut count)?;
                for index in 0..count {
                    let cookie = list.GetValueAtIndex(index)?;
                    let mut s = PWSTR::null();
                    cookie.Name(&mut s)?;
                    let name = take_pwstr(s);
                    if !names.contains(&name.as_str()) { continue; }
                    cookie.Domain(&mut s)?;
                    let domain = take_pwstr(s);
                    cookie.Value(&mut s)?;
                    session.push((name, take_pwstr(s), domain));
                }
            }
        }
        let _ = reply.send(Ok(session));
        Ok(())
    }));
    // SAFETY: restricted to this private controller on its UI thread.
    unsafe { web.cast::<ICoreWebView2_2>()?.CookieManager()?.GetCookies(&HSTRING::from(origin), &done) }
}
