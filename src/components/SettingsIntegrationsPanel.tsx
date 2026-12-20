/**
 * [INPUT]: depends on nsh primitives (View), SettingsClipperCard, SettingsBrainMcpSection, SettingsAnkiCard
 * [OUTPUT]: exports SettingsIntegrationsPanel uniting Qiaomu Clipper Chrome extension onboarding, external MCP Agent connections, and AnkiConnect vocabulary sync
 * [POS]: Mounted as Settings › 外部连接 inside SettingsView
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { View } from "nsh";
import { SettingsAnkiCard } from "./SettingsAnkiCard";
import { SettingsBrainMcpSection } from "./SettingsBrainMcpPanel";
import { SettingsClipperCard } from "./SettingsClipperCard";

export function SettingsIntegrationsPanel() {
  return (
    <View class="gap-5">
      <SettingsClipperCard />
      <SettingsBrainMcpSection />
      <SettingsAnkiCard />
    </View>
  );
}
