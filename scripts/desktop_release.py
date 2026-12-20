#!/usr/bin/env python3
"""
[INPUT]: main 上的已验证提交、候选版本与构建号、两条只读 CI 构建任务。
[OUTPUT]: 在 .nsh 下保存任务编号和校验通过的候选包。按任务的运行次数隔离重跑结果。
[POS]: Windows 打包后先临时下载。检查通过且来源复核一致后才接收文件。此模块不发布 Release。
[PROTOCOL]: Update this header on change, then check AGENTS.md
"""
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import tarfile
import tempfile
import time
import zipfile
from concurrent.futures import Future, ThreadPoolExecutor
from typing import NamedTuple
from pathlib import Path

from release_api import DESKTOP_ARCHIVES, REPO, ROOT, github, read_github, require

WORKFLOWS = {"win": "build-windows.yml", "linux": "build-linux.yml"}


def git(*args):
    return subprocess.check_output(("git", *args), cwd=ROOT, text=True).strip()


def versioned(config, version, build):
    data = dict(config, version=version, build=int(build))
    return json.dumps(data, ensure_ascii=False, indent=2) + "\n"


def target(candidate):
    match = re.fullmatch(r"(\d+\.\d+\.\d+)\+([1-9]\d*)", candidate)
    require(match, "候选版本格式应为 0.4.3+23")
    version, build = match.groups()
    base = json.loads(git("show", "HEAD:nsh.json"))
    require(int(build) == base["build"] + (version != base["version"]), "候选构建号与源码不符")
    return versioned(base, version, build)


def stage(candidate):
    require(not os.environ.get("RELEASE_TAG"), "候选构建不能上传到已有版本")
    (ROOT / "nsh.json").write_text(target(candidate), encoding="utf-8")


def preflight(source, candidate, preparing=False):
    require(git("rev-parse", "HEAD") == source, "打包期间切换了提交")
    expected = target(candidate)
    clean = preparing and not git("status", "--porcelain", "--", "nsh.json")
    require(clean or (ROOT / "nsh.json").read_text(encoding="utf-8") == expected,
            "候选版本与本地 nsh.json 不一致")
    require(not git("status", "--porcelain", "--", ".", ":(exclude)nsh.json"),
            "源码有未提交改动，请从干净提交构建")
    require(github("git/ref/heads/main")["object"]["sha"] == source, "远端 main 已变化，请先核对源码")


def check_run(platform, source, run_id):
    require(run_id.isdecimal(), "构建编号无效")
    row = github(f"actions/runs/{run_id}")
    require(row["id"] == int(run_id) and row["head_sha"] == source and
            row["head_branch"] == "main" and row["event"] == "workflow_dispatch" and
            row["head_repository"]["full_name"] == REPO and
            row["path"] == ".github/workflows/" + WORKFLOWS[platform],
            f"{platform} 构建任务与目标提交或工作流不符")
    return row


def receipt(source, candidate, platform):
    return ROOT / ".nsh/desktop-runs" / source / candidate / platform


def start(platform, source, candidate):
    record = receipt(source, candidate, platform)
    if record.is_file():
        run_id = record.read_text().strip()
        row = check_run(platform, source, run_id)
        reusable = row["conclusion"] is None
        if row["conclusion"] == "success":
            artifacts = github(f"actions/runs/{run_id}/artifacts")["artifacts"]
            reusable = any(a["name"] == f"Sip-{platform}-{candidate}" and not a["expired"]
                           for a in artifacts)
        if reusable:
            print(f"复用 {platform} 构建 {row['html_url']}", flush=True)
            return
    record.parent.mkdir(parents=True, exist_ok=True)
    # 派发只执行一次。禁止用「最近一条任务」猜测构建来源。
    response = subprocess.check_output(
        ["gh", "workflow", "run", WORKFLOWS[platform], "--repo", REPO, "--ref", "main",
         "-f", "release_tag=", "-f", "candidate=" + candidate], cwd=ROOT, text=True)
    found = re.search(rf"https://github.com/{re.escape(REPO)}/actions/runs/(\d+)\b", response)
    require(found, "gh 未返回本次任务地址。请核对 Actions，不要重复派发。")
    record.write_text(found[1] + "\n")
    print(f"{platform} 开始构建 {found[0]}", flush=True)


def verify(folder, platform, version):
    name = f"Sip-{version}-{DESKTOP_ARCHIVES[platform]}"
    file, checksum = folder / name, folder / (name + ".sha256")
    require(set(folder.iterdir()) == {file, checksum} and
            all(p.is_file() and not p.is_symlink() for p in (file, checksum)), "候选包文件不符")
    digest = hashlib.sha256(file.read_bytes()).hexdigest()
    require(checksum.read_text().split() == [digest, name], f"{name} 校验失败")
    if platform == "win":
        with zipfile.ZipFile(file) as archive:
            require(archive.testzip() is None, "Windows ZIP 损坏")
            require(archive.getinfo("Sip/Sip.exe").file_size > 0, "Windows 程序为空")
            meta = json.loads(archive.read("Sip/nsh/app.json"))
    else:
        with tarfile.open(file, "r:gz") as archive:
            binary = archive.getmember("Sip/Sip")
            require(binary.isfile() and binary.mode & 0o111, "Linux 程序不可执行")
            meta = json.load(archive.extractfile("Sip/nsh/app.json"))
    require(meta["version"] == version and meta["id"] == "ai.qiaomu.sip", "安装包版本或应用标识不符")
    return file, checksum


class StagedDownload(NamedTuple):
    run_id: str
    asset_id: int
    download: Future


def windows_artifact(source, candidate, run_id):
    rows = github(f"actions/runs/{run_id}/artifacts")["artifacts"]
    matches = [a for a in rows if a["name"] == f"Sip-win-{candidate}" and not a["expired"]]
    if not matches:
        return None
    require(len(matches) == 1, "Windows 候选包出现重名")
    task = matches[0]["workflow_run"]
    require(task["id"] == int(run_id) and task["head_sha"] == source and task["head_branch"] == "main",
            "Windows 候选包来源不符")
    return matches[0]["id"]


def wait_for_builds(source, candidate, prefetch):
    pending = {p: receipt(source, candidate, p).read_text().strip() for p in WORKFLOWS}
    deadline = time.monotonic() + 75 * 60
    next_probe = 0
    while pending:
        early = None
        for platform, run_id in list(pending.items()):
            row = check_run(platform, source, run_id)
            if row["status"] == "completed":
                require(row["conclusion"] == "success", f"桌面构建失败 {row['html_url']}")
                yield platform, (pending.pop(platform), int(row["run_attempt"]))
            elif platform == "win" and row["status"] == "in_progress" and row["run_attempt"] == 1:
                early = run_id
        # Windows 打包和检查分开执行。重跑任务的文件名不变，因此只提前取第一次。
        if early and time.monotonic() >= next_probe:
            next_probe = time.monotonic() + 25
            try:
                asset = windows_artifact(source, candidate, early)
            except (subprocess.CalledProcessError, subprocess.TimeoutExpired):
                asset = None
            if asset:
                prefetch(early, asset)
                next_probe = deadline
        if pending:
            require(time.monotonic() < deadline, f"等待构建超时 {pending}")
            time.sleep(8)


def collect(platform, run_id, candidate, dest):
    name = f"Sip-{platform}-{candidate}"

    def download():
        # 每次下载使用空目录，不会把上次中断的文件当成完整构建。
        folder = Path(tempfile.mkdtemp(prefix=platform, dir=dest))
        subprocess.run(["gh", "run", "download", run_id, "--repo", REPO, "--name", name,
                        "--dir", folder], cwd=ROOT, stderr=subprocess.PIPE, check=True, timeout=360)
        return folder

    paths = verify(read_github(download), platform, candidate.split("+")[0])
    print(f"{platform} 文件校验通过，构建编号 {run_id}", flush=True)
    return paths


def checked_candidate(platform, source, candidate, task, dest, staged=None):
    run_id, attempt = task
    # GitHub 的重新运行沿用任务编号。重新运行后必须下载新产物。
    folder = receipt(source, candidate, platform).parent
    cache = folder / f"{platform}-{run_id}-{attempt}"
    fingerprint = cache.with_suffix(".sha256")
    version = candidate.split("+")[0]
    if cache.is_dir() and not cache.is_symlink() and fingerprint.is_file() and not fingerprint.is_symlink():
        try:
            paths = verify(cache, platform, version)
            require(paths[1].read_text().split()[0] == fingerprint.read_text(), "下载记录不符")
            print(f"复验通过，复用 {platform} 任务 {run_id} 第 {attempt} 次的安装包", flush=True)
            return paths
        except (OSError, ValueError, KeyError, zipfile.BadZipFile, tarfile.TarError):
            print(f"{platform} 本地文件失效，从本次任务重新下载", flush=True)
    paths = None
    if staged and platform == "win" and (run_id, attempt) == (staged.run_id, 1):
        try:
            downloaded = staged.download.result()
            require(windows_artifact(source, candidate, run_id) == staged.asset_id, "Windows 临时包已被替换")
            paths = downloaded
            print("Windows 工作流通过，已复核并接收临时包", flush=True)
        except (subprocess.CalledProcessError, subprocess.TimeoutExpired):
            print("临时下载未完成，改从成功任务下载", flush=True)
    if paths is None:
        paths = collect(platform, run_id, candidate, dest)
    # 整组替换，防止残留文件使后续重试一直重新下载。记录最后写入。
    folder.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=folder) as working:
        staged = Path(working)/"new"
        staged.mkdir()
        for file in paths:
            shutil.copy2(file, staged/file.name)
        proof = Path(working)/"checksum"
        proof.write_text(paths[1].read_text().split()[0])
        if cache.exists() or cache.is_symlink():
            cache.rename(Path(working)/"rejected")
        staged.rename(cache)
        proof.replace(fingerprint)
    return paths


def run(mode, source, candidate, option=None):
    require(option in (None, "--prepare"), "未知构建选项")
    preparing = option == "--prepare"
    if mode == "prepare":
        preflight(source, candidate, preparing=True)
        return
    preflight(source, candidate, preparing=preparing)
    if mode == "confirm":
        return
    if mode == "start":
        with ThreadPoolExecutor(max_workers=2) as pool:
            list(pool.map(lambda key: start(key, source, candidate), WORKFLOWS))
        return
    require(mode == "collect", "未知操作")
    out = ROOT / ".nsh/release-out"
    with tempfile.TemporaryDirectory(dir=ROOT / ".nsh") as tmp:
        with ThreadPoolExecutor(max_workers=2) as pool:
            staged = None

            def prefetch(run_id, asset):
                nonlocal staged
                print(f"Windows 安装包 {asset} 已生成，检查期间仅下载到临时目录", flush=True)
                staged = StagedDownload(run_id, asset, pool.submit(collect, "win", run_id, candidate, Path(tmp)))

            # 先完成的平台立即下载。只在两个任务都通过后，才将文件交给发布目录。
            jobs = [pool.submit(checked_candidate, key, source, candidate, task, Path(tmp), staged)
                    for key, task in wait_for_builds(source, candidate, prefetch)]
            pairs = [job.result() for job in jobs]
        preflight(source, candidate, preparing=preparing)
        # 两端均通过后才把安装包放进上传目录。
        out.mkdir(exist_ok=True)
        for pair in pairs:
            for file in pair:
                shutil.copy2(file, out / file.name)


if __name__ == "__main__":
    if sys.argv[1] == "stage":
        stage(os.environ["SIP_CANDIDATE"])
    elif sys.argv[1] == "stamp":
        version, build, path = sys.argv[2:]
        config = json.loads((ROOT / "nsh.json").read_text(encoding="utf-8"))
        Path(path).write_text(versioned(config, version, build), encoding="utf-8")
    else:
        run(*sys.argv[1:])
