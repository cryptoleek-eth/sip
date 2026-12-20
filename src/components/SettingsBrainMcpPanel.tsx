/**
 * [INPUT]: sipApi 的本地 MCP 状态、能力测试与 Sip Doctor 诊断接口，NSH 语言和剪贴板。
 * [OUTPUT]: SettingsBrainMcpSection 提供读写双令牌安装指引、全部 MCP 能力提问示例与 Sip Doctor 脱敏诊断自检卡片。
 * [POS]: 按工具 ID 匹配界面文案，并承载只读/读写令牌隔离与本地健康自检。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { Clipboard, signal, Text, View } from "nsh";
import { sipApi } from "../api/client";
import { notify } from "../store/appStore";
import { resolvedUiLocale, t } from "../utils/i18n";
import type { DiagnosticsReport, McpStatusPayload } from "../types";
import { Copy } from "./Icons";
import { SipButton } from "./SipButton";

const examples:Record<string,Record<string,[string,string]>>={
  zh:{
    sip_search_knowledge:["搜索阅读记录","帮我找出文章、书摘和播客里关于习惯养成的内容。"],
    sip_list_highlights:["整理划线","列出我最近的 10 条划线，按主题归类。"],
    sip_get_document:["读一篇文章","打开刚才找到的第一篇文章，结合我的批注总结重点。"],
    sip_get_ambient_connections:["找相关笔记","我在写一篇关于专注力的文章，哪些旧笔记值得参考？"],
    sip_add_highlight:["保存金句","把「每天留十分钟，回顾今天读过的内容」存到 Sip。"],
    sip_add_rss_subscription:["添加订阅源","帮我订阅 https://blog.qiaomu.ai/rss.xml 到「AI 与产品」分组。"],
    sip_add_vocab:["加入生词本","把单词 serendipity 和例句存入我的 Sip 生词本。"],
    sip_trigger_sync:["立即跨设备同步","帮我触发一次 Sip 的全量跨设备同步。"],
    sip_run_diagnostics:["运行健康自检","检查一下当前 Sip 的数据库、资源校验、同步和 MCP 是否正常。"],
  },
  en:{
    sip_search_knowledge:["Search your library","Find articles, quotes and podcast notes on building habits."],
    sip_list_highlights:["Organize highlights","Group my 10 most recent highlights by topic."],
    sip_get_document:["Read an article","Summarize the first article you found, including my notes."],
    sip_get_ambient_connections:["Connect notes","Which of my old notes could help me write about focus?"],
    sip_add_highlight:["Save a quote","Save ‘Spend ten minutes reviewing what you read today’ to Sip."],
    sip_add_rss_subscription:["Subscribe to a feed","Subscribe to https://blog.qiaomu.ai/rss.xml in Sip."],
    sip_add_vocab:["Add vocabulary","Add the word serendipity with an example to my Sip vocabulary list."],
    sip_trigger_sync:["Trigger sync","Run a Sip multi-device sync now."],
    sip_run_diagnostics:["Run Sip Doctor","Check Sip database, asset manifest, sync, and MCP health."],
  },
};
function copyFor(name:string){
  const lang=resolvedUiLocale().split(/[-_]/)[0];
  return examples[lang]?.[name]||examples.zh[name];
}
const card="rounded-2xl border border-border bg-card p-5 gap-3";
const heading="text-[15px] font-semibold text-foreground";
const hint="text-[12px] leading-[19px] text-[#716C65] dark:text-[#BFB9B0]";
export function SettingsBrainMcpSection(){
  const info=signal<McpStatusPayload|null>(null);
  const advanced=signal(false), testing=signal(false), status=signal("");
  const diagnosing=signal(false), diagReport=signal<DiagnosticsReport|null>(null), diagError=signal("");
  void sipApi.getMcpStatus().then(res=>info.set(res)).catch(()=>status.set("未能读取连接信息，请重新打开 Sip。"));
  async function copy(value:string){
    try {
      if(await Clipboard.write({text:value})==="failed")throw new Error();
      notify(t("common.copied"));
    }catch{notify(t("common.copyFailed"),"error");}
  }
  function instructions(){
    const path=info()?.configFile;
    if(!path)return;
    return copy(`请帮我在这台电脑上把 Sip 接入当前 Agent。先检查当前客户端是否支持连接本机的 Streamable HTTP MCP 和自定义 Authorization 请求头。不支持就说明原因，不要对外开放服务。读取本机配置文件「${path}」中的 url 和 authorization（如仅需只读权限，可改用 readOnlyAuthorization），确认地址只指向本机。按当前客户端的配置格式添加或更新名为 sip 的 MCP，Authorization 使用文件中的完整值。保留其他配置，不要在聊天或日志中展示密钥，不要提交到项目。完成后只列出工具名验证连接，不读取我的笔记。如需手动授权或重启，请告诉我。`);
  }
  async function test(){
    testing.set(true);
    try {
      const res=await sipApi.selfTestMcp();
      info.set(res.status);
      status.set(res.ok?"连接正常，可使用 "+res.toolsCount+" 个工具。":"连接失败，请重新打开 Sip。");
    }catch{status.set("暂时无法连接，请重新打开 Sip 后再试。");}
    finally{testing.set(false);}
  }
  async function runDoctor(){
    diagnosing.set(true);
    diagError.set("");
    try {
      const res=await sipApi.runDiagnostics();
      diagReport.set(res);
    }catch(e){
      diagError.set("诊断失败："+String(e));
    }finally{
      diagnosing.set(false);
    }
  }
  return <View class="gap-4">
    <View class={card}>
      <View class="flex-row items-center justify-between gap-3">
        <Text class={heading}>将 Sip 连接到 AI 助手</Text>
        <SipButton testID="mcp-instructions" label="复制给 Agent 安装" icon={Copy} variant="primary" onPress={instructions}
          disabled={()=>!info()?.running||!info()?.configFile}/>
      </View>
      <Text class={hint}>复制说明给本机 AI 助手（Claude Code / Codex / Antigravity）即可接入 Sip MCP，使用时保持应用打开。</Text>
      <View class="flex-row items-center gap-2">
        <SipButton testID="mcp-more" size="xs" variant="ghost" label={()=>advanced()?"收起高级设置":"高级设置"} onPress={()=>advanced.update(v=>!v)}/>
        <If when={advanced()}><SipButton label="测试 MCP" loading={testing} size="xs" onPress={test}/></If>
        <If when={!!status()}><Text class={hint}>{status()}</Text></If>
      </View>
      <If when={advanced()&&!!info()?.running}>
        <Text class={hint}>服务地址　{info()?.endpointUrl}</Text>
        <Text class={hint}>配置文件　{info()?.configFile}</Text>
        <Text class={hint}>含访问密钥，仅用于本机配置，请勿分享。</Text>
        <View class="flex-row flex-wrap items-center gap-2">
          <SipButton size="xs" label="复制 Claude Code 命令（读写）" onPress={()=>{
            const s=info()!;
            void copy(`claude mcp add --transport http sip "${s.endpointUrl}" --header "Authorization: Bearer ${s.token}"`);
          }}/>
          <If when={!!info()?.readOnlyToken}>
            <SipButton size="xs" variant="secondary" label="复制 Claude Code 命令（仅只读）" onPress={()=>{
              const s=info()!;
              void copy(`claude mcp add --transport http sip "${s.endpointUrl}" --header "Authorization: Bearer ${s.readOnlyToken}"`);
            }}/>
          </If>
          <SipButton size="xs" variant="secondary" label="复制 JSON 配置" onPress={()=>{
            const s=info()!;
            void copy(JSON.stringify({mcpServers:{sip:{url:s.endpointUrl,headers:{Authorization:"Bearer "+s.token}}}},null,2));
          }}/>
        </View>
      </If>
    </View>
    <View class={card}>
      <View class="flex-row items-center justify-between gap-3">
        <View class="gap-0.5">
          <Text class={heading}>Sip Doctor 健康自检</Text>
          <Text class={hint}>检测数据库、内置资源、MCP、同步与网络状态（已脱敏）。</Text>
        </View>
        <View class="flex-row items-center gap-2">
          <SipButton testID="sip-doctor-run" size="xs" variant="secondary" label="运行自检" loading={diagnosing} onPress={runDoctor}/>
          <If when={!!diagReport()}>
            <SipButton testID="sip-doctor-copy" size="xs" variant="ghost" icon={Copy} label="复制报告" onPress={()=>copy(diagReport()!.markdown)}/>
          </If>
        </View>
      </View>
      <If when={!!diagError()}>
        <Text class="text-[12px] text-red-600 dark:text-red-400">{diagError()}</Text>
      </If>
      <If when={!!diagReport()}>
        <View class="gap-2 border-t border-border pt-3">
          <Each of={diagReport()?.checks||[]}>{chk=>
            <View class="flex-row items-start justify-between gap-3">
              <View class="flex-1 gap-0.5">
                <Text class="text-[12px] font-medium text-foreground">
                  {chk().label}{chk().code ? ` (${chk().code})` : ""}
                </Text>
                <Text class={hint}>{chk().summary}</Text>
              </View>
              <Text class={`text-[11px] font-medium px-2 py-0.5 rounded-full ${
                chk().status==="ok"
                  ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                  : chk().status==="warn"
                    ? "bg-amber-500/10 text-amber-700 dark:text-amber-300"
                    : "bg-red-500/10 text-red-700 dark:text-red-300"
              }`}>
                {chk().status==="ok" ? "正常" : chk().status==="warn" ? "提示" : "异常"}
              </Text>
            </View>
          }</Each>
        </View>
      </If>
    </View>
    <View class={card}>
      <Text class={heading}>试试这样问</Text>
      <Each of={(info()?.tools||[]).filter(t=>!!copyFor(t.name))}>{tool=>
        <View class="flex-row items-center gap-3 border-t border-border pt-3">
          <View class="flex-1 gap-1">
            <View class="flex-row items-center gap-2">
              <Text class="text-[13px] font-medium text-[#33302B] dark:text-[#F0EDE7]">{copyFor(tool().name)[0]}</Text>
              <Text class="text-[10px] px-1.5 py-0.5 rounded bg-muted text-muted-foreground">
                {tool().annotations?.readOnlyHint===false ? "读写" : "只读"}
              </Text>
            </View>
            <Text class={hint}>{copyFor(tool().name)[1]}</Text>
          </View>
          <SipButton size="xs" variant="ghost" label="复制" icon={Copy} onPress={()=>copy(copyFor(tool().name)[1])}/>
        </View>
      }</Each>
    </View>
  </View>;
}
