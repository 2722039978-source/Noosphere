import { tr } from '../../../lib/language.ts';
import { byteSize, materialLabel, saveableTeam, type Draft, type Team } from './plan';

interface Preset { name: string; team: Team }
const key = (workspace: string) => 'noosphere-collaboration-v1:' + workspace;

function validPreset(entry: Preset) {
  const { name, team } = entry ?? {};
  return typeof name === 'string' && !!name.trim() && name.length <= 40 && team &&
    ['auto', 'research', 'code', 'writing'].includes(team.mode) && typeof team.localOnly === 'boolean' &&
    Array.isArray(team.roles) && [2, 3].includes(team.roles.length) && team.roles.every(role =>
      role && typeof role.modelId === 'string' && !!role.modelId &&
      (role.duty === undefined || typeof role.duty === 'string' && byteSize(role.duty) <= 160) &&
      (role.preference === undefined || typeof role.preference === 'string' && byteSize(role.preference) <= 1024) &&
      (role.optional === undefined || typeof role.optional === 'boolean') &&
      (role.omit === undefined || Array.isArray(role.omit) && role.omit.every(m => Object.keys(materialLabel).includes(m))));
}

export function readPresets(workspace: string, storage = localStorage): Preset[] {
  const entries = JSON.parse(storage.getItem(key(workspace)) || '[]');
  if (!Array.isArray(entries) || !entries.every(validPreset)) throw new Error(tr("组合数据无法读取，原记录已保留。"));
  return entries.map(entry => ({ name: entry.name, team: saveableTeam(entry.team) }));
}

export function writePreset(workspace: string, name: string, draft?: Draft, storage = localStorage) {
  const entries = readPresets(workspace, storage).filter(p => p.name !== name);
  if (draft) {
    const preset = { name, team: saveableTeam(draft) };
    if (!validPreset(preset)) throw new Error(tr("请先补齐组合名称、连接和角色职责。"));
    entries.unshift(preset);
  }
  storage.setItem(key(workspace), JSON.stringify(entries));
  return entries;
}
