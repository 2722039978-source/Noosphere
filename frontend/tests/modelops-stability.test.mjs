import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
const root = fileURLToPath(new URL('../', import.meta.url));
const local = { id:'local', name:'local', project_id:'', project_path:'', default_model_id:'' };
const fresh = { ...local, id:'fresh' };
let read;
globalThis.__workspaceAPI = {
  listWorkspaces: () => new Promise(resolve => { read = resolve; }),
  saveWorkspace: async () => fresh, openProjectWorkspace: async () => fresh,
};
globalThis.localStorage = {getItem:()=>null,setItem(){},removeItem(){}};
globalThis.window = {localStorage:globalThis.localStorage};
const bundle = await build({absWorkingDir:root,stdin:{contents:`export * from './src/stores/workspace-store';export * from './src/features/model-lab/custom-datasets';`,resolveDir:root},bundle:true,platform:'browser',write:false,format:'esm',plugins:[{name:'fixture-ipc',setup(b){
  b.onResolve({filter:/^@\/lib\/api$/},()=>({path:'api',namespace:'fixture'}));
  b.onLoad({filter:/.*/,namespace:'fixture'},()=>({contents:'export const api=globalThis.__workspaceAPI;'}));
}}]});
const { useWorkspaceStore: store, datasetToDraft, exampleDataset, draftToDocument } = await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].contents).toString('base64'));

for (const operation of ['save','openProject']) test('a stale workspace list cannot overwrite '+operation, async () => {
  store.setState({workspaces:[local],activeId:'local',hydrated:true,lastChatByWorkspace:{local:'chat',unknown:'removed'},recentProjectIds:['local','unknown']});
  const pending=store.getState().refresh(), completeOld=read;
  await store.getState()[operation](operation==='save' ? fresh : '/project');
  const next=store.getState().refresh(), completeNew=read;
  completeOld({workspaces:[local]}); await pending;
  assert.ok(store.getState().workspaces.some(item=>item.id==='fresh'));
  assert.equal(store.getState().refresh(),next);
  completeNew({workspaces:[local,fresh]}); await next;
  assert.deepEqual(store.getState().lastChatByWorkspace,{local:'chat'});
  assert.deepEqual(store.getState().recentProjectIds,['local']);
});

test('case and assertion row identities survive edits without entering exported datasets', () => {
  const input=exampleDataset(), draft=datasetToDraft(input);
  const task=draft.cases[0], key=task.rowKey;
  assert.ok(key);
  assert.equal(new Set(task.assertions.map(x=>x.rowKey)).size,task.assertions.length);
  assert.deepEqual(draftToDocument(draft).document,input);
  const edited={...task,id:'edited',assertions:task.assertions.slice(1)};
  assert.equal(edited.rowKey,key);
  assert.equal(edited.assertions[0].rowKey,task.assertions[1].rowKey);
});
