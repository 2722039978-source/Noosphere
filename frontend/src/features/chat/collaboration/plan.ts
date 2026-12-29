import { tr, localizeLabels } from '../../../lib/language.ts';
import type { AgentAuthorization, ChatAttachment, ModelConfig, SourceLocation } from '@/lib/api';
import type { CollaborationMode, CollaborationRequest, CollaborationRole, Material } from '@/lib/collaboration';
import { agentCapability, chatCapabilityBlocker, imageInputBlocker } from '@/lib/model-capabilities';
import { isLocalModel } from '@/features/gateway/local-model-match';

export type ModeChoice = CollaborationMode | 'auto';
export interface RoleProfile {
  modelId: string;
  duty?: string;
  preference?: string;
  omit?: Material[];
  optional?: boolean;
}

export interface Team {
  mode: ModeChoice;
  roles: RoleProfile[];
  localOnly: boolean;
}

export interface Draft extends Team {
  extras?: Material[];
  consent?: string;
  allowSameModel?: boolean;
}

export interface PlanScope {
  models: ModelConfig[];
  controller?: ModelConfig;
  text: string;
  files: ChatAttachment[];
  sources: SourceLocation[];
  workspaceId: string;
  projectBinding?: string;
  indexId?: string;
  history?: string;
  ocr: boolean;
  grant?: AgentAuthorization;
}

export const modeLabel = localizeLabels({ auto: '自动分工', research: '研究', writing: '写作', code: '编程' });
export const materialLabel: Record<Material, string> = localizeLabels({
  attachments: '附件节选', images: '图片信息', sources: '选中代码', memory: '已确认记忆',
  index: '项目索引', history: '本对话前文', draft: '项目草稿与验证',
});
export const roleLabel: Record<CollaborationMode, string[]> = localizeLabels({
  research: ['主控', '研究员', '核对员'],
  writing: ['主控', '主笔', '编辑'],
  code: ['主控', '执行者', '审查者'],
});
const duties: Record<CollaborationMode, string[]> = {
  research: ['核对证据，说明分歧与结论', '提取原文，标出版本和出处', '独立查找反例与冲突'],
  writing: ['对照约束，审校并定稿', '保留原文风格，完成初稿', '按段落检查逻辑、语气和重复'],
  code: ['核对验收条件和实际验证，汇总结果', '在私有副本修复并运行检查', '核对资料，独立审查差异与验证结果'],
};
const encoder = new TextEncoder();
export const byteSize = (value: string) => encoder.encode(value).length;

export function suggestMode(text: string, hasMaterials: boolean) {
  const question = text.trim();
  const code = /(?:修复|改|补|跑|运行|实现|开发|重构|修改).{0,30}(?:代码|应用|模块|项目|解析|测试|配置|接口|[.](?:go|jsx?|py|tsx?|rs|cpp))|(?:修复|排查|解决).{0,20}bug|(?:代码|项目|程序|go|rust|python).{0,24}(?:修复|改动|重构|测试)|\b(?:refactor|implement|fix (?:a |the )?bug|run tests?)\b/iu.test(question);
  const writing = /续写|改写|润色|校对|改稿|写[出作一份篇个段]|草拟|撰写|编辑本文|文案|小说|整理成.{0,12}(?:稿|报告|文章)|\b(?:write|proofread|rewrite|draft)\b/iu.test(question);
  const research = /对比|分析|查找|查询|考证|研究|区别|统计|审查|依据|比较|梳理|汇总|冲突|核对|反例|引用|证据|风险|\b(?:research|compare|evidence)\b/iu.test(question);
  // Only a user action can switch to code execution, even for an unambiguous imperative.
  return {
    mode: writing && !code && !research ? 'writing' as const : 'research' as const,
    code, simple: !!question && question.length < 48 && !hasMaterials && !writing && !code && !research,
  };
}

export function localDestination(model?: ModelConfig) {
  if (!model) return false;
  return model.capabilities?.local_endpoint ?? (isLocalModel(model) &&
    !(model.provider === 'ollama' && /(?:-|:)cloud$/i.test(model.model_name)));
}

export function destinationName(model?: ModelConfig) {
  if (!model) return tr("未选择连接");
  return [model.name || model.model_name, model.model_name === model.name || !model.name ? '' : model.model_name,
    localDestination(model) ? tr("本机") : tr("外部 API"), model.id].filter(Boolean).join(' · ');
}

export function canExecute(model?: ModelConfig) {
  const support = agentCapability(model);
  return Boolean(model && support.known && !support.blocked && !chatCapabilityBlocker(model, false));
}

export function pickRole(models: ModelConfig[], used: string[], localOnly: boolean, execution = false): RoleProfile {
  const eligible = models.filter(model => !chatCapabilityBlocker(model, false) &&
    (!localOnly || localDestination(model)) && (!execution || canExecute(model)));
  const unused = eligible.filter(model => !used.includes(model.id));
  const choice = unused.find(model => localDestination(model)) ?? unused[0] ?? eligible[0];
  return { modelId: choice?.id ?? '' };
}

export function initialTeam(models: ModelConfig[], controller?: ModelConfig, mode: ModeChoice = 'auto'): Draft {
  const localOnly = localDestination(controller);
  const modelId = controller?.id ?? '';
  return { mode, localOnly, roles: [{ modelId }, pickRole(models, [modelId], localOnly, mode === 'code')] };
}

export function updateMode(team: Draft, mode: ModeChoice, models: ModelConfig[]): Draft {
  const roles = team.roles.map((role, i) => {
    if (i === 1 && mode === 'code' && !canExecute(models.find(m => m.id === role.modelId))) {
      return pickRole(models, [team.roles[0].modelId], team.localOnly, true);
    }
    return { ...role, duty: undefined, optional: mode !== 'code' && role.optional };
  });
  return { ...team, mode, roles, consent: undefined, allowSameModel: false };
}

export function saveableTeam(draft: Draft): Team {
  // A preset never remembers recipients' consent, the prompt, previous messages, or granted tools.
  const { mode, localOnly } = draft;
  return { mode, localOnly, roles: draft.roles.map(({ modelId, duty, preference, omit, optional }) =>
    ({ modelId, duty, preference, omit, optional })) };
}

function activeMaterials(scope: PlanScope, team: Draft, mode: CollaborationMode) {
  const materials: Material[] = [];
  if (scope.files.some(f => !/\.(?:jpe?g|png)$/i.test(f.name)) || scope.ocr) materials.push('attachments');
  if (!scope.ocr && scope.files.some(f => /\.(?:jpe?g|png)$/i.test(f.name))) materials.push('images');
  if (scope.sources.length) materials.push('sources');
  if (team.extras?.includes('history') && scope.history) materials.push('history');
  if (team.extras?.includes('index') && scope.indexId) materials.push('index');
  if (team.extras?.includes('memory') && scope.projectBinding) materials.push('memory');
  if (mode === 'code') materials.push('draft');
  return materials;
}

function roleMaterials(included: Material[], team: Draft, mode: CollaborationMode, position: number) {
  if (position === 0 || mode === 'code') return included;
  // The editor sees everything the writer used, including derived evidence.
  return included.filter(material => !team.roles[position].omit?.includes(material) ||
    (mode === 'writing' && position === 2 && !team.roles[1].omit?.includes(material)));
}

export function buildPlan(scope: PlanScope, team: Draft) {
  const { controller, files, sources, text, models, history, grant, ocr } = scope;
  const suggestion = suggestMode(text, !!files.length || !!sources.length);
  const mode = team.mode === 'auto' ? suggestion.mode : team.mode;
  const included = activeMaterials(scope, team, mode);
  const selected = team.roles.map(role => models.find(m => m.id === role.modelId));
  const roles: CollaborationRole[] = team.roles.map((role, i) => ({
    model_id: role.modelId, duty: (role.duty ?? tr(duties[mode][i])).trim(),
    expected_fingerprint: selected[i]?.capabilities?.fingerprint,
    ...(role.preference?.trim() ? { preference: role.preference.trim() } : {}),
    materials: roleMaterials(included, team, mode, i),
    ...(i === 2 && mode !== 'code' && role.optional ? { optional: true } : {}),
  }));
  const sameModel = roles.length !== new Set(roles.map(role => role.model_id)).size;
  const remote = selected.some(model => model && !localDestination(model));
  const consentKey = JSON.stringify([
    scope.workspaceId, scope.projectBinding, mode, selected.map(m => m && [m.id, m.provider, m.model_name, m.base_url, localDestination(m), m.capabilities?.fingerprint]),
    roles.map(r => r.materials), files.map(f => [f.id, f.source_hash]), sources, scope.indexId, ocr,
    included.includes('history') ? history : undefined,
  ]);
  const approved = team.consent === consentKey;
  if (approved) roles.forEach((role, i) => { if (!localDestination(selected[i])) role.allow_remote = true; });

  function validate() {
    if (!controller || !roles[0]?.model_id) return tr("先为对话选择可用的主控模型。");
    if (controller.id !== roles[0].model_id) return tr("会话模型已切换，请核对主控后更新分工。");
    if (mode === 'code' && !scope.projectBinding) return tr("编程执行需要绑定项目。可先用研究模式进行只读分析。");
    if (roles.length < 2 || roles.length > 3) return tr("请选择两个或三个角色。");
    if (sources.length > 8) return tr("一次最多引用 8 段代码，请减少引用。");
    if (byteSize(text) > 48 * 1024) return tr("目标超过 48 KiB，请缩短内容或改为附件。");
    for (const [i, role] of roles.entries()) {
      const model = selected[i];
      const name = roleLabel[mode][i];
      const executor = mode === 'code' && i === 1;
      if (!model) return executor ? tr("请为执行者选择支持工具的连接，或切换到只读研究。") : name + tr("的连接不可用，请重新选择。");
      const reason = chatCapabilityBlocker(model, false);
      if (reason) return name + ' · ' + reason;
      if (executor && !canExecute(model)) return tr("执行者未确认支持工具，可切换连接或只读研究。");
      if (team.localOnly && !localDestination(model)) return name + tr("使用外部 API。仅本机模式需要全部选择本机连接。");
      if (!role.duty || byteSize(role.duty) > 160 || byteSize(role.preference || '') > 1024) return name + tr("的职责不能为空且最多 160 字节，偏好最多 1024 字节。");
    }
    if (included.includes('images')) {
      if (mode === 'code' && imageInputBlocker(selected[1])) return tr("执行者需要视觉能力。请选择视觉模型、授权 OCR 或移除图片。");
      if (!roles.some((role, i) => role.materials.includes('images') && !imageInputBlocker(selected[i]))) return tr("请选择至少一个可读取图片的视觉角色，或移除图片。");
    }
    if (ocr && (team.localOnly || mode !== 'code')) return tr("协作 OCR 需要明确选择编程执行和外部服务。");
    if (sameModel && !team.allowSameModel) return tr("请确认同一连接分角色，或选择不同的连接。");
    if (remote && !approved) return tr("请先确认外部 API 的接收范围。");
    if (mode === 'code' && (!grant || grant.authorized_binding_id !== scope.projectBinding)) return tr("执行前请授权当前项目。");
    return '';
  }

  const blocker = validate();
  const request: CollaborationRequest = {
    version: 1, mode, local_only: team.localOnly, roles, ...(sameModel && team.allowSameModel ? { same_model: true } : {}),
    ...(scope.projectBinding ? { project_binding_id: scope.projectBinding } : {}),
    ...(sources.length ? { sources } : {}), ...(included.includes('history') ? { history } : {}),
  };
  const authorization: AgentAuthorization | undefined = blocker ? undefined : {
    ...(mode === 'code' && grant ? grant : { engine_version: 2 as const, mode: 'review' as const, authorized_binding_id: '' }),
    collaboration: request,
  };
  return { mode, roles, included, selected, suggestion, sameModel, remote, approved, consentKey, blocker, authorization };
}
export type Plan = ReturnType<typeof buildPlan>;
