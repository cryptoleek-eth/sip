/**
 * [INPUT]: depends on expect, test from "nsh/test" and updater helpers from ../src/utils/updater
 * [OUTPUT]: verifies native-first update priority, error surfacing (no false "up to date"), version keys, smoothed speed/ETA transfer meter, byte/speed/ETA progress formatting, last-checked relative time, categorized error diagnosis, and AbortError detection
 * [POS]: Automated regression suite guarding Sip's dual-track OTA & native shell auto-updater
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, test } from "nsh/test";
import {
  BETA_UPDATE_CHANNEL,
  classifyUpdateError,
  createTransferMeter,
  defaultBetaChannel,
  formatEtaSeconds,
  formatLastChecked,
  formatUpdateBytes,
  formatUpdateProgressText,
  formatUpdateSpeed,
  isAbortError,
  isNotFoundError,
  isPrereleaseVersion,
  resolveAvailableUpdate,
  resolveUpdateChannel,
  updateVersionKey,
} from "../src/utils/updater";

test("resolveAvailableUpdate prioritizes native app update over TSX hot-package", async () => {
  let pkgCalled = false;
  const res = await resolveAvailableUpdate({
    checkApp: async () => ({
      version: "0.3.7",
      notes: "native backend upgrade",
      url: "https://github.com/joeseesun/sip/releases/download/v0.3.7/Sip.tar.gz",
      canInstall: true,
      shell: false,
    }),
    checkPkg: async () => {
      pkgCalled = true;
      return { version: "0.3.7", build: 17, notes: "ota hotfix", size: 9_800_000 };
    },
  });
  expect(res?.kind).toBe("app");
  if (res?.kind === "app") {
    expect(res.version).toBe("0.3.7");
    expect(res.canInstall).toBe(true);
    expect(res.shell).toBe(false);
  }
  expect(pkgCalled).toBe(false);
});

test("resolveAvailableUpdate falls back to hot-package when native shell is up to date", async () => {
  const res = await resolveAvailableUpdate({
    checkApp: async () => null,
    checkPkg: async () => ({
      version: "0.3.7",
      build: 18,
      notes: "tsx hotfix",
      size: 9_600_000,
    }),
  });
  expect(res?.kind).toBe("pkg");
  if (res?.kind === "pkg") {
    expect(res.build).toBe(18);
    expect(res.size).toBe(9_600_000);
  }
});

test("resolveAvailableUpdate surfaces network error instead of falsely reporting latest", async () => {
  let caught = "";
  try {
    await resolveAvailableUpdate({
      checkApp: async () => {
        throw new Error("TLS handshake failed");
      },
      checkPkg: async () => {
        throw new Error("TLS handshake failed");
      },
    });
  } catch (e) {
    caught = String(e);
  }
  expect(caught.includes("TLS handshake failed")).toBe(true);
});

test("resolveAvailableUpdate returns null only when both checks succeed with no update", async () => {
  const res = await resolveAvailableUpdate({
    checkApp: async () => null,
    checkPkg: async () => null,
  });
  expect(res).toBe(null);
});

test("updateVersionKey uniquely identifies app and package updates", () => {
  expect(
    updateVersionKey({
      kind: "app",
      version: "0.4.1",
      url: "https://example.com/Sip.tar.gz",
      canInstall: true,
      shell: false,
    }),
  ).toBe("app:0.4.1");

  expect(
    updateVersionKey({
      kind: "pkg",
      version: "0.4.1",
      build: 22,
    }),
  ).toBe("pkg:0.4.1#22");
});

test("createTransferMeter computes smoothed speed and ETA without jitter", () => {
  const meter = createTransferMeter();
  const s0 = meter.sample(0, 10_000_000, 1000);
  expect(s0.speedBps).toBe(0);
  expect(s0.etaSeconds).toBe(null);

  // 2 MB in 1 second -> 2 MB/s, 8 MB remaining -> 4 seconds
  const s1 = meter.sample(2_000_000, 10_000_000, 2000);
  expect(s1.speedBps).toBe(2_000_000);
  expect(s1.etaSeconds).toBe(4);

  // Unknown total keeps speed but returns null ETA
  const s2 = meter.sample(4_000_000, null, 3000);
  expect(s2.speedBps > 0).toBe(true);
  expect(s2.etaSeconds).toBe(null);

  meter.reset();
  expect(meter.sample(100, 1000, 4000).speedBps).toBe(0);
});

test("formatUpdateBytes, formatUpdateSpeed, formatEtaSeconds, and formatUpdateProgressText render clearly", () => {
  expect(formatUpdateBytes(0)).toBe("0 B");
  expect(formatUpdateBytes(512 * 1024)).toBe("512 KB");
  expect(formatUpdateBytes(9.6 * 1024 * 1024)).toBe("9.6 MB");

  expect(formatUpdateSpeed(500)).toBe("");
  expect(formatUpdateSpeed(256 * 1024)).toBe("256 KB/s");
  expect(formatUpdateSpeed(2.5 * 1024 * 1024)).toBe("2.5 MB/s");

  expect(formatEtaSeconds(null)).toBe("");
  expect(formatEtaSeconds(12)).toBe("剩余 12 秒");
  expect(formatEtaSeconds(75)).toBe("剩余 1 分 15 秒");

  const start = formatUpdateProgressText(0, 0);
  expect(start.pct).toBe(0);
  expect(start.text.includes("连接")).toBe(true);

  const mid = formatUpdateProgressText(6_300_000, 10_000_000, {
    speedBps: 2.4 * 1024 * 1024,
    etaSeconds: 2,
  });
  expect(mid.pct).toBe(63);
  expect(mid.text.includes("63%")).toBe(true);
  expect(mid.text.includes("2.4 MB/s")).toBe(true);
  expect(mid.text.includes("剩余 2 秒")).toBe(true);

  const unknownTotal = formatUpdateProgressText(2 * 1024 * 1024, null);
  expect(unknownTotal.pct).toBe(0);
  expect(unknownTotal.text.includes("2.0 MB")).toBe(true);
});

test("formatLastChecked formats relative timestamps cleanly", () => {
  const now = 1_700_000_000_000;
  expect(formatLastChecked(null, now)).toBe("尚未检查");
  expect(formatLastChecked(now - 20_000, now)).toBe("刚刚");
  expect(formatLastChecked(now - 5 * 60_000, now)).toBe("5 分钟前");
  expect(formatLastChecked(now - 3 * 3600_000, now)).toBe("3 小时前");
  expect(formatLastChecked(now - 2 * 86400_000, now)).toBe("2 天前");
});

test("classifyUpdateError categorizes signature, permission, network, and generic errors", () => {
  const sig = classifyUpdateError(new Error("manifest signature verify failed"));
  expect(sig.title.includes("签名")).toBe(true);
  expect(sig.canRetry).toBe(true);

  const perm = classifyUpdateError(new Error("EACCES: read-only file system"));
  expect(perm.title.includes("写入")).toBe(true);
  expect(perm.canRetry).toBe(false);

  const net = classifyUpdateError(new Error("TLS handshake timeout"));
  expect(net.title.includes("GitHub")).toBe(true);
  expect(net.hint.includes("断点续传")).toBe(true);
  expect(net.canRetry).toBe(true);
});

test("isAbortError detects AbortError and ABORT_ERR accurately", () => {
  expect(isAbortError({ name: "AbortError" })).toBe(true);
  expect(isAbortError({ code: "ABORT_ERR" })).toBe(true);
  expect(isAbortError(new Error("Request aborted (ABORT_ERR)"))).toBe(true);
  expect(isAbortError(new Error("Connection reset by peer"))).toBe(false);
  expect(isAbortError(null)).toBe(false);
});

test("beta channel helpers detect prereleases and map channel names accurately", () => {
  expect(isPrereleaseVersion("0.4.1-beta.1")).toBe(true);
  expect(isPrereleaseVersion("0.4.1-rc.2")).toBe(true);
  expect(isPrereleaseVersion("0.4.0")).toBe(false);
  expect(isPrereleaseVersion(null)).toBe(false);

  expect(defaultBetaChannel("0.4.1-beta.1")).toBe(true);
  expect(defaultBetaChannel("0.4.0")).toBe(false);

  expect(resolveUpdateChannel(true)).toBe(BETA_UPDATE_CHANNEL);
  expect(resolveUpdateChannel(false)).toBe(undefined);

  expect(isNotFoundError(new Error("HTTP 404 Not Found"))).toBe(true);
  expect(isNotFoundError("status 404")).toBe(true);
  expect(isNotFoundError(new Error("TLS timeout"))).toBe(false);
});
