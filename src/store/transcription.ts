/**
 * [INPUT]: SubCast 的模型清单、引擎、语言和服务密钥状态。
 * [OUTPUT]: recognition 选择本机模型，返回本次转写的参数和可见名称。
 * [POS]: 字幕、导入文件和设置共享选择规则。本地文件只用本机。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import type { UnifiedSettings } from "../types";

export const COHERE_ID = "cohere-transcribe-2.0-nano";

export function recognition(settings:UnifiedSettings|null, override?:string) {
  const prefs=settings?.subcast;
  const catalog=settings?.localModels??[];
  const specific = override?.startsWith("local:") ? override.slice(6) : null;
  const requested = specific ? "local" : override || (settings?.useCohere ? "local" : String(prefs?.asrEngine || "local"));
  const preset = settings?.asrPresets?.find(p=>p.id===requested);
  const cloud = preset && (!preset.needsKey || preset.hasKey) ? preset : null;
  const engine = cloud?.id || "local";
  const candidates = cloud ? catalog.filter(m=>m.id!==COHERE_ID) : catalog;
  const id = specific || (settings?.useCohere && !cloud ? COHERE_ID : prefs?.asrModel);
  const preferred = candidates.find(m=>m.id===id);
  const local = preferred?.installed ? preferred : candidates.find(m=>m.installed) ?? preferred ?? candidates[0];
  const model = local?.id || "qwen3-asr";
  const language = typeof prefs?.asrLanguage==="string" && prefs.asrLanguage.trim()?prefs.asrLanguage.trim():"auto";
  const cleanName = (s: string) => s.replace(/（[^）]*推荐[^）]*）/g, "").replace(/\s+/g, " ").trim();
  const localName = cleanName(local?.name || "Qwen3-ASR");
  const shortLabel = cloud ? cleanName(cloud.name) : localName;
  const label = cloud ? "云端 · " + shortLabel : "本机 · " + localName;
  const requestedName = preset ? cleanName(preset.name) : requested === "local" ? localName : requested;
  return {
    engine,
    model,
    language,
    label,
    shortLabel,
    requestedName,
    unavailable: requested !== "local" && !cloud,
    installed: !!local?.installed,
  };
}
