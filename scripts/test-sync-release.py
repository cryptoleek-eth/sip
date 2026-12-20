"""
[INPUT]: 本地 README 和模拟的 GitHub Release。
[OUTPUT]: 校验版本、清单原文、文件大小、下载链接、查询重试和等待超时。
[POS]: 发版后同步脚本的离线回归测试。
[PROTOCOL]: Update this header on change, then check AGENTS.md
"""
import io
import json
import tempfile

from release_api import verify_live
import runpy
import subprocess
import unittest
from pathlib import Path
from unittest.mock import Mock, call, patch

sync = runpy.run_path(str(Path(__file__).with_name("sync-release.py")))
metadata = sync["metadata"]
readme = sync["readme"]
current_release = sync["current_release"]
source = (sync["ROOT"]/"README.md").read_text()


def fixture(ota=False):
    files = ["latest.json","latest.json.sig",f"ai.qiaomu.sip-{22 if ota else 21}.nshpkg"]
    if not ota:
        files.append("Sip-1.2.3-macos-aarch64.tar.gz")
        for arch in ["arm64","x86_64"]:
            files.extend([f"Sip-1.2.3-macos-{arch}.dmg",f"Sip-macos-{arch}.dmg"])
    return dict(tag_name="v1.2.3-ota.22" if ota else "v1.2.3",draft=False,prerelease=False,
                published_at="2026-12-15T00:00:00Z",
                assets=[dict(name=n,state="uploaded",digest="sha256:"+"a"*64,size=18000000) for n in files])


class SyncTests(unittest.TestCase):
    def test_github_transient_read_recovers(self):
        errors = [subprocess.CalledProcessError(1, "gh", stderr=msg)
                  for msg in (b'Get "https://api.github.com/repos/joeseesun/sip/releases/latest": EOF',
                              b"gh: Bad Gateway (HTTP 502)")]
        with patch("subprocess.check_output", side_effect=errors + [b'{"tag_name":"v1.2.3"}']) as get, \
                patch("time.sleep") as wait:
            self.assertEqual(sync["github"]("releases/latest")["tag_name"], "v1.2.3")
        self.assertEqual(wait.call_args_list, [call(1), call(2)])
        self.assertEqual(get.call_count, 3)
        self.assertEqual(get.call_args.args[0], ("gh", "api", "repos/joeseesun/sip/releases/latest"))

    def test_github_timeout_has_a_limit(self):
        with patch("subprocess.check_output", side_effect=subprocess.TimeoutExpired("gh", 30)) as get, \
                patch("time.sleep") as wait, self.assertRaises(subprocess.TimeoutExpired):
            sync["github"]("readme")
        self.assertEqual(wait.call_args_list, [call(1), call(2), call(4)])
        self.assertEqual(get.call_count, 4)
        self.assertEqual(get.call_args.kwargs["timeout"], 30)

    def test_github_rejects_forbidden_and_invalid_response_without_retry(self):
        forbidden = subprocess.CalledProcessError(1, "gh", stderr=b"gh: Forbidden (HTTP 403)")
        for result, error in [(forbidden, subprocess.CalledProcessError), (b"{", json.JSONDecodeError)]:
            with self.subTest(error=error), patch("subprocess.check_output", side_effect=[result]), \
                    patch("time.sleep") as wait, self.assertRaises(error):
                sync["github"]("readme")
            wait.assert_not_called()

    def test_wait_for_uploaded_archives_and_checksums(self):
        partial, full = fixture(), fixture()
        for suffix in ("linux-x86_64.tar.gz", "windows-x86_64.zip"):
            for ext in ("", ".sha256"):
                file = dict(full["assets"][0], name="Sip-1.2.3-" + suffix + ext)
                full["assets"].append(file)
                partial["assets"].append(dict(file))
        partial["assets"][-1]["state"] = "new"
        api = Mock(side_effect=[fixture(), partial, full])
        with patch.dict(current_release.__globals__, github=api), patch("time.sleep") as wait:
            self.assertIs(current_release("v1.2.3", True), full)
            self.assertEqual(wait.call_count, 2)

    def test_wait_stops_for_newer_release_or_timeout(self):
        api = Mock(side_effect=[fixture(), fixture(True), fixture()])
        with patch.dict(current_release.__globals__, github=api), patch("time.sleep"):
            with self.assertRaisesRegex(ValueError, "当前正式版"):
                current_release("v1.2.3", True)
            with patch("time.monotonic", side_effect=[0, 75 * 60]):
                with self.assertRaisesRegex(ValueError, "超时"):
                    current_release("v1.2.3", True)

    def test_normal_sync_and_ota_do_not_wait(self):
        api = Mock(side_effect=[fixture(), fixture(True)])
        with patch.dict(current_release.__globals__, github=api), patch("time.sleep") as wait:
            self.assertEqual(current_release("v1.2.3"), fixture())
            self.assertEqual(current_release("v1.2.3-ota.22", True), fixture(True))
            wait.assert_not_called()

    def test_app(self):
        d = metadata(fixture(),fixture(),False)
        result = readme(source,d)
        self.assertEqual(result.count("/download/v1.2.3/"),6)
        self.assertEqual(readme(result,d),result)
        self.assertEqual(d["dmgSize"],"18.0 MB")

    def test_ota(self):
        d = metadata(fixture(True),fixture(),False)
        result = readme(source,d)
        self.assertEqual((d["installerBuild"],d["build"]),(21,22))
        self.assertIn("tag/v1.2.3-ota.22", result)
        self.assertEqual(result.count("/download/v1.2.3/"),6)
        self.assertNotIn("/download/v1.2.3-ota",result)

    def test_desktop_archives(self):
        full = fixture()
        for suffix in ("linux-x86_64.tar.gz", "windows-x86_64.zip"):
            full["assets"].append(dict(full["assets"][0],name="Sip-1.2.3-"+suffix))
        for current in (full,fixture(True)):
            data = metadata(current,full,False)
            self.assertEqual(data["linuxSha"], "a"*64)
            self.assertEqual(data["winSize"], "18.0 MB")
        self.assertNotIn("linuxSha",metadata(fixture(),fixture(),False))
        full["assets"][-1]["digest"] = ""
        with self.assertRaises(ValueError):
            metadata(full,full,False)

    def test_missing_signature(self):
        r = fixture(True)
        del r["assets"][1]
        with self.assertRaises(KeyError):
            metadata(r,fixture(),False)

    def test_wrong_installer(self):
        r = fixture()
        r["assets"][-1]["digest"] = "sha256:"+"b"*64
        with self.assertRaises(ValueError):
            metadata(r,r,False)

    def test_missing_marker(self):
        with self.assertRaises(ValueError):
            readme(source.replace("sip:version","other"),metadata(fixture(),fixture(),False))


class LiveChecks(unittest.TestCase):
    def test_manifest_bytes_and_content_length_required(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            url = "https://github.com/joeseesun/sip/releases/download/beta/demo.nshpkg"
            raw = json.dumps(dict(version="1.2.3", package=dict(url=url, size=3))).encode()
            (root/"latest.json").write_bytes(raw)
            (root/"latest.json.sig").write_bytes(b"sig")
            (root/"demo.nshpkg").write_bytes(b"pkg")

            def response(request, timeout):
                body = {"latest.json": raw, "latest.json.sig": sig}.get(request.full_url.split("/")[-1], b"")
                stream = io.BytesIO(body)
                stream.status = 200
                stream.getheader = lambda key: length
                return stream

            for sig, length, error in ((b"sig", "3", None), (b"bad", "3", "线上内容"),
                                       (b"sig", None, "线上大小"), (b"sig", "2", "线上大小")):
                with self.subTest(sig=sig, length=length), patch("urllib.request.urlopen", side_effect=response):
                    if error:
                        with self.assertRaisesRegex(ValueError, error):
                            verify_live("ota", "1", "joeseesun/sip", "", root)
                    else:
                        verify_live("ota", "1", "joeseesun/sip", "", root)


if __name__ == "__main__":
    unittest.main()
