/**
 * [INPUT]: 自由舞台的定位函数、分镜时间窗和录制帧率。
 * [OUTPUT]: 正常帧原时刻绘制。孤立异常仅在本镜一帧内重采样，返回是否修复。
 * [POS]: 只移动画的取样点。字幕和进度仍用原始时刻。连续故障交给逐镜补画。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
(draw, cues) => (t, fps) => {
  try {
    draw(t);
    return false;
  } catch (error) {
    // 预检必须看到原始异常。录制才有确定的帧间距。
    if (!Number.isFinite(fps) || fps < 1) throw error;
    const shot = cues.find(c => c.startSec <= t && t < c.endSec);
    if (!shot) throw error;
    for (const fraction of [.125, .5, .875]) {
      const gap = fraction / fps;
      if (t - gap < shot.startSec || t + gap >= shot.endSec) break;
      // 两侧均可绘制才算孤立故障。优先保留时间最接近的画面。
      try {
        draw(t + gap);
        draw(t - gap);
        return true;
      } catch {}
    }
    throw error;
  }
}
