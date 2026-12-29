import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { IDBFactory, IDBObjectStore } from 'fake-indexeddb';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

// Only desktop IPC is replaced. The real stores, persistence and stream runner run below.
const requests=[], searches=[];
let resolveSearch;
globalThis.__workspaceChatApi={
  selectModel: async (selection) => ({...selection,model_id:selection.model_id || 'default',bound:true}),
  getModelSelection: async (workspaceId,sessionId) => ({workspace_id:workspaceId,session_id:sessionId,model_id:'',bound:false}),
  prepareContext: (id) => { searches.push(id); return new Promise(resolve=>{resolveSearch=resolve;}); },
  chatStream: async (...args)=>{requests.push(args);}, cancelChat:async()=>{},
  listWorkspaces:async()=>({workspaces:[]}),
};
globalThis.indexedDB=new IDBFactory();
globalThis.localStorage={getItem:()=>null,setItem:()=>{},removeItem:()=>{}};
globalThis.window={localStorage:globalThis.localStorage,addEventListener(){},removeEventListener(){}};
globalThis.document={addEventListener(){},removeEventListener(){}};
const result=await build({stdin:{contents:`export * from './src/features/chat/chat-runtime'; export * from './src/features/chat/chat-store'; export {useWorkspaceStore} from './src/stores/workspace-store';`,resolveDir:fileURLToPath(new URL('../',import.meta.url))},bundle:true,write:false,format:'esm',platform:'browser',plugins:[{name:'desktop-boundary',setup(build){
  build.onResolve({filter:/^@\/lib\/api$/},()=>({path:'api',namespace:'stub'}));
  build.onLoad({filter:/.*/,namespace:'stub'},()=>({contents:'export const api=globalThis.__workspaceChatApi; export const errMessage=e=>String(e);',loader:'js'}));
  build.onResolve({filter:/^@tauri-apps\/api\/core$/},()=>({path:'channel',namespace:'channel'}));
  build.onLoad({filter:/.*/,namespace:'channel'},()=>({contents:'export class Channel {}',loader:'js'}));
}}]});
const folder=await mkdtemp(join(tmpdir(),'noosphere-chat-test-'));
const bundle=join(folder,'runtime.mjs');
await writeFile(bundle,result.outputFiles[0].text);
const runtime=await import(pathToFileURL(bundle).href);
test.after(async()=>{await runtime.prepareChatShutdown();await rm(folder,{recursive:true});});
const tick=()=>new Promise(setImmediate);
while(!runtime.useChatPersistence.getState().ready) await tick();
const workspace=(id, project_id)=>({id,name:id,project_id,project_path:`C:/${id}`,default_model_id:'default',created_at:'',updated_at:''});
runtime.useWorkspaceStore.setState({activeId:'alpha',workspaces:[workspace('alpha','project-alpha'),workspace('beta','project-beta')]});

test('new sessions and send capture workspace/project/model before a project switch',async()=>{
  const id=runtime.useChatStore.getState().newSession();
  assert.equal(runtime.useChatStore.getState().sessions.find(s=>s.id===id).workspaceId,'alpha');
  await runtime.useChatStore.getState().setModel('explicit');
  assert.equal(runtime.sendChat(id,'hello alpha'),true);
  runtime.useWorkspaceStore.getState().select('beta');
  const beta=runtime.useChatStore.getState().newSession();
  await runtime.useChatStore.getState().setModel('other');
  assert.equal(runtime.sendChat(beta,'busy'),false);
  assert.deepEqual(searches,['alpha']);
  resolveSearch({workspace_id:'alpha',project_id:'project-alpha',context:'[R1] SQLite decision',mode:'lexical',warnings:[],citations:[{id:'R1',kind:'memory',title:'decision',excerpt:'SQLite',workspace_id:'alpha',memory_id:'m1',revision:1}]}); await tick();
  assert.equal(requests.length,1);
  assert.equal(requests[0][3],'explicit');
  assert.equal(requests[0][4],'alpha');
  assert.equal(requests[0][5],id);
  assert.match(requests[0][1].at(-1).content,/\[R1\] SQLite decision/);
  assert.equal(runtime.useChatStore.getState().sessions.find(s=>s.id===id).messages.at(-1).citations[0].memory_id,'m1');
  requests[0][2].onmessage({done:true,content:'answer alpha'});
  assert.equal(runtime.useChatStore.getState().sessions.find(s=>s.id===id).messages.at(-1).content,'answer alpha');
  assert.equal(runtime.useChatStore.getState().sessions.find(s=>s.id===beta).messages.length,0);
  assert.equal(runtime.sendChat(id,'wrong workspace'),false);
});

test('selection and model edits cannot mutate a session outside selected workspace',async()=>{
  const alpha=runtime.useChatStore.getState().sessions.find(s=>s.workspaceId==='alpha');
  const beta=runtime.useChatStore.getState().activeId;
  runtime.useChatStore.getState().setActive(alpha.id);
  assert.equal(runtime.useChatStore.getState().activeId,beta);
  runtime.useChatStore.setState({activeId:alpha.id});
  await runtime.useChatStore.getState().setModel('leak');
  assert.equal(runtime.useChatStore.getState().sessions.find(s=>s.id===alpha.id).modelId,'explicit');
});

test('session switch waits for backend validation, updates captured session and persists across reload',async()=>{
  runtime.useWorkspaceStore.getState().select('alpha');
  const target=runtime.useChatStore.getState().newSession();
  await runtime.useChatStore.getState().setModel('old');
  let finish;
  const original=globalThis.__workspaceChatApi.selectModel;
  globalThis.__workspaceChatApi.selectModel=(input)=>new Promise(resolve=>{finish=()=>resolve({...input,bound:true});});
  const switching=runtime.useChatStore.getState().setModel('new');
  assert.equal(runtime.useChatStore.getState().sessions.find(s=>s.id===target).modelId,'old');
  assert.equal(runtime.sendChat(target,'cannot race pending switch'),false);
  runtime.useWorkspaceStore.getState().select('beta');
  const other=runtime.useChatStore.getState().newSession();
  finish();assert.equal(await switching,true);
  assert.equal(runtime.useChatStore.getState().activeId,other);
  assert.equal(runtime.useChatStore.getState().sessions.find(s=>s.id===target).modelId,'new');
  assert.equal(runtime.useChatStore.getState().sessions.find(s=>s.id===other).modelId,'');
  await runtime.flushChatPersistence();
  await runtime.useChatStore.persist.rehydrate();
  assert.equal(runtime.useChatStore.getState().sessions.find(s=>s.id===target).modelId,'new');
  globalThis.__workspaceChatApi.selectModel=original;
});

test('backend failure and active generation preserve the old session model',async()=>{
  runtime.useWorkspaceStore.getState().select('alpha');
  const id=runtime.useChatStore.getState().newSession();
  await runtime.useChatStore.getState().setModel('old');
  const original=globalThis.__workspaceChatApi.selectModel;
  globalThis.__workspaceChatApi.selectModel=async()=>{throw new Error('Provider unavailable');};
  assert.equal(await runtime.useChatStore.getState().setModel('bad'),false);
  assert.equal(runtime.useChatStore.getState().sessions.find(s=>s.id===id).modelId,'old');
  assert.match(runtime.useChatStore.getState().modelSelectionError,/Provider unavailable/);
  globalThis.__workspaceChatApi.selectModel=original;
  runtime.useChatStore.getState().appendMessage(id,{id:'running',role:'assistant',content:'',streaming:true,status:'preparing',createdAt:Date.now()});
  assert.equal(await runtime.useChatStore.getState().setModel('new'),false);
  assert.equal(runtime.useChatStore.getState().sessions.find(s=>s.id===id).modelId,'old');
  runtime.useChatStore.getState().finishMessage(id,'running');
});

test('restoring a session replaces stale frontend binding with the backend binding',async()=>{
  runtime.useWorkspaceStore.getState().select('alpha');
  const id=runtime.useChatStore.getState().newSession();
  await runtime.useChatStore.getState().setModel('old-cache');
  const original=globalThis.__workspaceChatApi.getModelSelection;
  globalThis.__workspaceChatApi.getModelSelection=async(workspaceId,sessionId)=>({workspace_id:workspaceId,session_id:sessionId,model_id:'server-model',bound:true});
  assert.equal(await runtime.useChatStore.getState().syncModel(id),true);
  assert.equal(runtime.useChatStore.getState().sessions.find(s=>s.id===id).modelId,'server-model');
  globalThis.__workspaceChatApi.getModelSelection=original;
});

test('foreign workspace backups create isolated selectable workspaces and repeated imports do not duplicate them',async()=>{
  let count=0;
  globalThis.__workspaceChatApi.listWorkspaces=async()=>({workspaces:runtime.useWorkspaceStore.getState().workspaces});
  globalThis.__workspaceChatApi.saveWorkspace=async(input)=>({...workspace(`restored-${++count}`,''),...input,project_id:''});
  const incoming={sessions:['one','two'].map(id=>({id:`foreign-${id}`,workspaceId:'foreign-origin',title:id,modelId:'remote-model',messages:[],createdAt:1,updatedAt:1})),activeId:'foreign-one'};
  incoming.sessions[0].messages.push(
    { id: 'registration', role: 'assistant', createdAt: 1, content: '', agentRunId: 'pending', agentEngine: 2, status: 'registered' },
    { id: 'delivered', role: 'assistant', createdAt: 2, content: '原来的答复', agentRunId: 'done', agentEngine: 2, status: 'completed' },
  );
  const backup=JSON.stringify({format:'noosphere-chat-backup',version:1,state:incoming});
  await runtime.importChatBackup(backup);
  const restored=runtime.useWorkspaceStore.getState().workspaces.find(w=>w.id==='restored-1');
  assert.ok(restored,'imported conversations have no selectable workspace');
  assert.equal(restored.project_path,'');assert.equal(restored.project_id,'');
  const sessions=runtime.useChatStore.getState().sessions.filter(s=>s.id.startsWith('foreign-'));
  assert.equal(sessions.length,2);assert.ok(sessions.every(s=>s.workspaceId===restored.id&&s.modelId===''));
  const [pending, delivered] = sessions.find(session => session.id === 'foreign-one').messages;
  assert.equal(pending.agentRunId, undefined);
  assert.equal(pending.status, 'interrupted');
  assert.match(pending.error, /原工作区/);
  assert.equal(delivered.agentRunId, undefined);
  assert.equal(delivered.content, '原来的答复');
  assert.equal(delivered.status, 'completed');
  await runtime.importChatBackup(backup);assert.equal(count,1);
});

test('failed workspace recovery cannot silently merge inaccessible conversations',async()=>{
  globalThis.__workspaceChatApi.saveWorkspace=async()=>{throw new Error('backend unavailable');};
  const sessions=runtime.useChatStore.getState().sessions;
  const backup=JSON.stringify({state:{sessions:[{id:'not-imported',workspaceId:'another-foreign',title:'new',modelId:'',messages:[],createdAt:1,updatedAt:1}],activeId:'not-imported'}});
  await assert.rejects(runtime.importChatBackup(backup),/backend unavailable/);
  assert.equal(runtime.useChatStore.getState().sessions,sessions);
});

test('foreign retrieval evidence is excluded and produces a visible warning',async()=>{
  runtime.useWorkspaceStore.getState().select('beta');
  const id=runtime.useChatStore.getState().newSession();
  assert.equal(runtime.sendChat(id,'isolation check'),true);
  resolveSearch({workspace_id:'alpha',project_id:'project-alpha',context:'FOREIGN SECRET',mode:'lexical',warnings:[],citations:[]});await tick();
  const request=requests.at(-1);assert.ok(!request[1].at(-1).content.includes('FOREIGN SECRET'));
  const message=runtime.useChatStore.getState().sessions.find(s=>s.id===id).messages.at(-1);
  assert.deepEqual(message.citations,[]);assert.match(message.contextWarnings[0],/绑定已变化/);
  request[2].onmessage({done:true,content:'safe answer'});
});

test('explicit project references are version checked, supplied with their own cite IDs, and preserved for regenerate', async()=>{
  runtime.useWorkspaceStore.getState().select('alpha');
  const sessionId=runtime.useChatStore.getState().newSession();
  const selected=[
    {file:'cmd/main.go',start_line:42,end_line:43,source_hash:'a'.repeat(64)},
    {file:'old.go',start_line:1,end_line:1,source_hash:'b'.repeat(64)},
  ];
  const lookedUp=[];
  const reset=globalThis.__workspaceChatApi.codelensSource;
  globalThis.__workspaceChatApi.codelensSource=async (workspaceId, location)=>{
    lookedUp.push({workspaceId,file:location.file});
    return {...location,matches_version:location.file==='cmd/main.go',excerpt:location.file==='cmd/main.go'?'func main() {}':'OBSOLETE EXCERPT'};
  };
  const completeSearch=()=>resolveSearch({
    workspace_id:'alpha',project_id:'project-alpha',context:'',mode:'lexical',citations:[],warnings:[],
  });
  const sent=requests.length;
  try {
    assert.equal(runtime.sendChat(sessionId,'Check @cmd/main.go:42', {sources:selected}), true);
    runtime.useWorkspaceStore.getState().select('beta');
    completeSearch();
    await tick();
    assert.equal(requests.length,sent+1);
    assert.equal(requests[sent][4],'alpha');
    assert.deepEqual(lookedUp, [{workspaceId:'alpha',file:'cmd/main.go'},{workspaceId:'alpha',file:'old.go'}]);
    const prompt=requests[sent][1].at(-1).content;
    assert.match(prompt,/\[S1\] code cmd\/main\.go:42–43\nfunc main\(\) \{\}/u);
    assert.doesNotMatch(prompt,/OBSOLETE EXCERPT/);
    const reply=runtime.useChatStore.getState().sessions.find(session=>session.id===sessionId).messages.at(-1);
    assert.deepEqual(reply.citations.map(({id,file,workspace_id})=>({id,file,workspace_id})), [{id:'S1',file:'cmd/main.go',workspace_id:'alpha'}]);
    assert.match(reply.contextWarnings.join(), /无法核对/);
    requests[sent][2].onmessage({done:true,content:'See [S1].'});

    runtime.useWorkspaceStore.getState().select('alpha');
    runtime.useChatStore.getState().setActive(sessionId);
    assert.equal(runtime.sendChat(sessionId,'',{regenerateFrom:reply.id}),true);
    completeSearch();
    await tick();
    assert.equal(requests.length,sent+2);
    assert.match(requests[sent+1][1].at(-1).content,/\[S1\] code cmd\/main\.go/);
    assert.deepEqual(lookedUp.at(-1),{workspaceId:'alpha',file:'cmd/main.go'});
    requests[sent+1][2].onmessage({done:true,content:'Regenerated [S1].'});
  } finally {
    globalThis.__workspaceChatApi.codelensSource=reset;
    await runtime.cancelGeneration();
  }
});

test('image-only sends use a brief default instruction and explicit OCR applies to this send only', async () => {
  runtime.useWorkspaceStore.getState().select('alpha');
  const id = runtime.useChatStore.getState().newSession();
  const attachment = { id: 'image-only', name: 'screen.png', size: 132, source_hash: 'a'.repeat(64) };
  const initialRequests = requests.length;
  globalThis.__workspaceChatApi.prepareChatAttachments = async (workspaceId, _sessionId, { ids }) => ({
    citations: ids.map(id => ({ id: 'F1', kind: 'attachment', workspace_id: workspaceId, attachment_id: id, title: attachment.name, excerpt: '图片附件' })),
  });
  assert.equal(runtime.sendChat(id, '  '), false);
  assert.equal(runtime.useChatStore.getState().sessions.find(s => s.id === id).messages.length, 0);
  assert.equal(runtime.sendChat(id, '  ', { attachments: [attachment] }), true);
  const resolveEmptyContext = async () => {
    resolveSearch({ workspace_id: 'alpha', project_id: 'project-alpha', context: '', mode: 'lexical', warnings: [], citations: [] });
    await tick();
  };
  await resolveEmptyContext();
  assert.equal(requests.length, initialRequests + 1);
  const chat = requests.at(-1);
  assert.deepEqual(chat[1].at(-1), { role: 'user', content: '请查看并分析这些附件' });
  assert.deepEqual(chat[6].ids, [attachment.id]);
  assert.equal(chat[6].ocr_purpose, undefined);
  chat[2].onmessage({ done: true, content: '图片描述' });
  assert.equal(runtime.sendChat(id, '', { attachments: [attachment], ocrPurpose: 'rich_layout_recognition' }), true);
  await resolveEmptyContext();
  const ocr = requests.at(-1);
  assert.equal(ocr[6].ocr_purpose, 'rich_layout_recognition');
  const getReply = () => runtime.useChatStore.getState().sessions.find(s => s.id === id).messages.at(-1);
  const evidence = { id: 'F1', kind: 'attachment', workspace_id: 'alpha', attachment_id: attachment.id, title: attachment.name, excerpt: '高精度 OCR 结果', page: 1 };
  ocr[2].onmessage({ request_id: 'old-request', attachment_citations: [evidence] });
  ocr[2].onmessage({ attachment_citations: [{ ...evidence, workspace_id: 'beta' }] });
  assert.equal(getReply().citations[0].excerpt, '图片附件');
  ocr[2].onmessage({ attachment_citations: [evidence] });
  assert.deepEqual(getReply().citations, [evidence]);
  ocr[2].onmessage({ done: true, content: 'OCR 结果' });
  const reply = runtime.useChatStore.getState().sessions.find(s => s.id === id).messages.at(-1);
  assert.equal(runtime.sendChat(id, '', { regenerateFrom: reply.id }), true);
  await resolveEmptyContext();
  assert.equal(requests.at(-1)[6].ocr_purpose, undefined);
  requests.at(-1)[2].onmessage({ done: true, content: '重新生成的描述' });
});

test('Agent retains complete recent UTF-8 turns within the 48 KiB goal budget', async () => {
  runtime.useWorkspaceStore.getState().select('alpha');
  const store = runtime.useChatStore.getState();
  const id = store.newSession();
  const history = [
    { id: 'old-user', role: 'user', content: 'old question' },
    { id: 'old-body', role: 'assistant', content: '过'.repeat(15000) + ' old answer' },
    { id: 'recent-user', role: 'user', content: 'previous question' },
    { id: 'recent-body', role: 'assistant', content: '界'.repeat(12000) + ' end of recent answer' },
    { id: 'next-user', role: 'user', content: 'newer question' },
    { id: 'next-body', role: 'assistant', content: '恰'.repeat(2000) + ' end of newer answer' },
  ];
  for (const message of history) store.appendMessage(id, { ...message, createdAt: Date.now() });
  const submitted = [];
  globalThis.__workspaceChatApi.submitWorkspaceRun = async (workspaceId, kind, title, input) => {
    submitted.push({ workspaceId, kind, title, input });
    return { id: 'agent-budget-example', workspace_id: workspaceId, engine_version: 2 };
  };
  assert.equal(runtime.sendChat(id, '请续做', { agentMode: true }), true);
  await tick();
  const goal = submitted[0]?.input.goal;
  assert.ok(goal);
  assert.match(goal, /^\[Question\]\n请续做/);
  assert.ok(goal.indexOf('user: previous question') < goal.indexOf('user: newer question'));
  assert.ok(goal.includes(history[3].content));
  assert.ok(goal.includes(history[5].content));
  assert.ok(!goal.includes('old question') && !goal.includes('old answer'));
  assert.ok(Buffer.byteLength(goal) > 32000 && Buffer.byteLength(goal) <= 48 * 1024);
  await new Promise(resolve => setTimeout(resolve, 0));
  const registered = runtime.useChatStore.getState().sessions.find(s => s.id === id).messages.at(-1);
  assert.equal(registered.status, 'registered');
  assert.equal(registered.streaming, false);
  assert.equal(registered.content, '');
  assert.equal(runtime.chatRunner.active, null);
  await runtime.flushChatPersistence();
  await runtime.useChatStore.persist.rehydrate();
  assert.equal(runtime.useChatStore.getState().sessions.find(s => s.id === id).messages.at(-1).status, 'registered');
});

test('manual session names are trimmed, validated, saved, and present in exported backups', async () => {
  runtime.useWorkspaceStore.getState().select('alpha');
  const store = runtime.useChatStore.getState();
  const id = store.newSession();
  assert.equal(store.renameSession(id, '   '), false);
  assert.equal(store.renameSession(id, '界'.repeat(121)), false);
  const title = '📘'.repeat(120);
  assert.equal(store.renameSession(id, '  ' + title + '  '), true);
  // Read IndexedDB directly without flushing from the test. Renaming should
  // commit before the generic 250 ms writer runs.
  const db = await new Promise((resolve, reject) => {
    const request = indexedDB.open('noosphere-conversations');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  let saved;
  for (let attempt = 0; attempt < 8 && saved?.title !== title; attempt++) {
    saved = await new Promise((resolve, reject) => {
      const req = db.transaction('sessions').objectStore('sessions').get(id);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    await tick();
  }
  db.close();
  assert.equal(saved?.title, title);
  await runtime.useChatStore.persist.rehydrate();
  assert.equal(runtime.useChatStore.getState().sessions.find(s => s.id === id).title, title);
  assert.equal(JSON.parse(runtime.exportChatBackup()).state.sessions.find(s => s.id === id).title, title);
  // An explicitly chosen placeholder is still a title the user wants to keep.
  assert.equal(store.renameSession(id, '  新会话  '), true);
  store.appendMessage(id, { id: 'first-after-rename', role: 'user', content: '请保留我设置的标题', createdAt: 2 });
  assert.equal(runtime.useChatStore.getState().sessions.find(s => s.id === id).title, '新会话');
});

test('normal chat stores thinking separately and never sends it back in later prompts', async () => {
  runtime.useWorkspaceStore.getState().select('alpha');
  const id = runtime.useChatStore.getState().newSession();
  assert.equal(runtime.sendChat(id, '先检查'), true);
  const resolveEmptyContext = async () => {
    resolveSearch({ workspace_id: 'alpha', project_id: 'project-alpha', context: '', mode: 'lexical', warnings: [], citations: [] });
    await tick();
  };
  await resolveEmptyContext();
  const first = requests.at(-1);
  first[2].onmessage({ reasoning_content: '内部思考', token: '初步' });
  first[2].onmessage({ reasoning_content: '，后续检查' });
  first[2].onmessage({ done: true, content: '最终回复' });
  await runtime.flushChatPersistence();
  await runtime.useChatStore.persist.rehydrate();
  const assistant = runtime.useChatStore.getState().sessions.find(s => s.id === id).messages.at(-1);
  assert.equal(assistant.content, '最终回复');
  assert.equal(assistant.reasoningContent, '内部思考，后续检查');
  assert.equal(runtime.sendChat(id, '再检查'), true);
  await resolveEmptyContext();
  const second = requests.at(-1);
  assert.deepEqual(second[1].find(message => message.role === 'assistant'), { role: 'assistant', content: '最终回复' });
  assert.ok(!JSON.stringify(second[1]).includes('内部思考'));
  second[2].onmessage({ done: true, content: '第二次回复' });
});

test('rehydration only writes interrupted sessions, and an unchanged model binding does not rewrite history', async t => {
  runtime.useWorkspaceStore.getState().select('alpha');
  const store = runtime.useChatStore.getState();
  const id = store.newSession();
  await store.setModel('current');
  for (const [key, extras] of [
    ['partial', {}],
    ['finished', { agentEngine: 2, agentRunId: 'finished', content: 'persisted worker answer' }],
    ['registered', { agentEngine: 2, agentRunId: 'registered' }],
    ['legacy', { agentRunId: 'legacy' }],
  ]) {
    store.appendMessage(id, { id: key, role: 'assistant', content: '', streaming: true, createdAt: 1, ...extras });
  }
  await runtime.flushChatPersistence();
  const puts = [];
  const put = IDBObjectStore.prototype.put;
  t.mock.method(IDBObjectStore.prototype, 'put', function (...args) {
    if (this.name === 'sessions') puts.push(args[0].id);
    return put.apply(this, args);
  });
  const restore = async () => {
    await runtime.useChatStore.persist.rehydrate();
    assert.equal(await runtime.flushChatPersistence(), true);
    const session = runtime.useChatStore.getState().sessions.find(s => s.id === id);
    assert.deepEqual(session.messages.map(m => [m.streaming, m.status]), [
      [false, 'interrupted'], [false, 'completed'], [false, 'registered'], [false, 'disconnected'],
    ]);
    assert.equal(session.messages[1].content, 'persisted worker answer');
    assert.equal(session.messages[2].content, '');
    assert.match(session.messages[3].error, /重连/);
  };
  await restore();
  assert.deepEqual(puts, [id]);
  puts.length = 0;
  await restore();
  assert.deepEqual(puts, []);
  t.mock.method(globalThis.__workspaceChatApi, 'getModelSelection', async () =>
    ({ workspace_id: 'alpha', session_id: id, model_id: 'current', bound: true }));
  assert.equal(await store.syncModel(id), true);
  await runtime.flushChatPersistence();
  assert.deepEqual(puts, []);
});

test('rebinding a project during context preparation stops the old request before the model sees it', async () => {
  runtime.useWorkspaceStore.getState().select('alpha');
  const id = runtime.useChatStore.getState().newSession();
  const before = requests.length;
  const { workspaces } = runtime.useWorkspaceStore.getState();
  try {
    assert.equal(runtime.sendChat(id, 'check origin'), true);
    runtime.useWorkspaceStore.setState({ workspaces: workspaces.map(ws => ws.id === 'alpha' ?
      { ...ws, project_path: 'C:/new', project_binding_id: 'new-binding' } : ws) });
    resolveSearch({ workspace_id: 'alpha', project_id: 'project-alpha', context: 'OLD', mode: 'lexical', warnings: [], citations: [] });
    await tick();
    assert.equal(requests.length, before);
    const message = runtime.useChatStore.getState().sessions.find(s => s.id === id).messages.at(-1);
    assert.equal(message.status, 'failed');
    assert.match(message.error, /项目绑定/);
  } finally {
    await runtime.cancelGeneration();
    runtime.useWorkspaceStore.setState({ workspaces });
  }
});

test('reindexing the same project drops stale retrieval evidence while preserving the question', async () => {
  runtime.useWorkspaceStore.getState().select('alpha');
  const id = runtime.useChatStore.getState().newSession();
  const { workspaces } = runtime.useWorkspaceStore.getState();
  try {
    assert.equal(runtime.sendChat(id, 'check latest'), true);
    runtime.useWorkspaceStore.setState({ workspaces: workspaces.map(ws => ws.id === 'alpha' ?
      { ...ws, project_id: 'new-index' } : ws) });
    resolveSearch({ workspace_id: 'alpha', project_id: 'project-alpha', context: 'STALE', mode: 'lexical', warnings: [],
      citations: [{ id: 'R1', kind: 'code', title: 'old', excerpt: 'STALE', workspace_id: 'alpha', project_id: 'project-alpha' }] });
    await tick();
    const request = requests.at(-1);
    assert.equal(request[5], id);
    assert.equal(request[1].at(-1).content, 'check latest');
    const message = runtime.useChatStore.getState().sessions.find(s => s.id === id).messages.at(-1);
    assert.deepEqual(message.citations, []);
    assert.match(message.contextWarnings.join(), /无法核对/);
    request[2].onmessage({ done: true, content: 'answer' });
  } finally {
    await runtime.cancelGeneration();
    runtime.useWorkspaceStore.setState({ workspaces });
  }
});

test('token batches update the live bubble without invalidating the conversation list', async () => {
  const { useChatStore, selectSessionList, selectStreamMessage } = runtime;
  const store = useChatStore.getState();
  const id = store.newSession();
  store.appendMessage(id, { id: 'stream', role: 'assistant', content: '', streaming: true, createdAt: 1 });
  const snapshot = selectSessionList(useChatStore.getState());
  for (let i = 1; i <= 100; i++) {
    store.appendToken(id, 'stream', 'x', 'y');
    const state = useChatStore.getState();
    assert.equal(selectSessionList(state), snapshot);
    assert.equal(selectStreamMessage(state, id, 'stream').content.length, i);
    assert.equal(selectStreamMessage(state, id, 'stream').reasoningContent.length, i);
    assert.equal(selectStreamMessage(state, id, 'wrong-id'), undefined);
    assert.equal(selectStreamMessage(state, 'wrong-session', 'stream'), undefined);
  }
  store.finishMessage(id, 'stream');
  const final = selectSessionList(useChatStore.getState());
  assert.notEqual(final, snapshot);
  assert.equal(final.find(s => s.id === id).messages.at(-1).content, 'x'.repeat(100));
  assert.equal(final.find(s => s.id === id).messages.at(-1).streaming, false);
  await runtime.flushChatPersistence();
});

test('one collaborative v2 request omits unrelated history and protects derived follow-ups on model change', async () => {
  runtime.useWorkspaceStore.getState().select('alpha');
  const store = runtime.useChatStore.getState();
  const id = store.newSession();
  const recipient = { controller: 'lead', origin: 'http://localhost', model: 'lead', localOnly: true, fingerprint: 'f1' };
  const authorization = { engine_version: 2, mode: 'review', authorized_binding_id: '', collaboration: {
    version: 1, mode: 'research', local_only: true, roles: [
      { model_id: 'lead', duty: '主控', materials: ['attachments'], expected_fingerprint: 'f1' },
      { model_id: 'participant #/%', duty: '核对', materials: [] },
    ],
  } };
  store.appendMessage(id, { id: 'prior-u', role: 'user', content: 'UNSHARED', createdAt: 1 });
  store.appendMessage(id, { id: 'prior-a', role: 'assistant', content: 'ANSWER', reasoningContent: 'PRIVATE', createdAt: 1 });
  const before = { requests: requests.length, searches: searches.length };
  const submissions = [];
  const api = globalThis.__workspaceChatApi;
  const original = api.submitWorkspaceRun;
  try {
    api.submitWorkspaceRun = async (ws, kind, title, input) => {
      submissions.push({ ws, kind, input });
      return { workspace_id: ws, session_id: id, kind, id: 'joined', engine_version: 2, collaboration_mode: 'research' };
    };
    const options = { agentMode: true, authorization, recipient, attachments: [{ name: '夹具.md', id: 'f1', size: 9, source_hash: 'f'.repeat(64) }] };
    assert.equal(runtime.sendChat(id, '换连接', { ...options, recipient: { ...recipient, fingerprint: 'wrong' } }), false);
    assert.equal(runtime.sendChat(id, '换模式', { ...options, agentMode: false }), false);
    assert.equal(runtime.sendChat(id, '本机目标', options), true);
    await tick();
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.equal(submissions.length, 1);
    const { input, kind, ws } = submissions[0];
    assert.equal(ws, 'alpha');
    assert.equal(kind, 'agent');
    assert.equal(input.goal, '本机目标');
    assert.equal(input.model_id, 'lead');
    assert.deepEqual(input.collaboration, authorization.collaboration);
    assert.deepEqual(input.attachment_turn.ids, ['f1']);
    assert.ok(input.request_id);
    assert.doesNotMatch(JSON.stringify(input), /UNSHARED|ANSWER|PRIVATE/);
    assert.equal(requests.length, before.requests);
    assert.equal(searches.length, before.searches);
    const messages = () => runtime.useChatStore.getState().sessions.find(s => s.id === id).messages;
    assert.equal(messages().at(-1).status, 'registered');
    assert.equal(messages().at(-1).agentRunId, 'joined');
    assert.equal(messages().at(-1).content, '');
    store.updateMessage(id, messages().at(-1).id, { content: '受限成果', status: 'completed' });
    assert.equal(runtime.sendChat(id, '继续', { recipient }), true);
    resolveSearch({ workspace_id: 'alpha', project_id: 'project-alpha', context: '', citations: [], warnings: [], mode: 'lexical' });
    await tick();
    assert.match(JSON.stringify(requests.at(-1)[1]), /受限成果/);
    requests.at(-1)[2].onmessage({ done: true, content: '延续受限信息' });
    await store.setModel('other');
    assert.equal(runtime.sendChat(id, '新问题', { recipient: { ...recipient, controller: 'other', localOnly: false } }), true);
    resolveSearch({ workspace_id: 'alpha', project_id: 'project-alpha', context: '', citations: [], warnings: [], mode: 'lexical' });
    await tick();
    assert.doesNotMatch(JSON.stringify(requests.at(-1)[1]), /受限|本机目标/);
    assert.equal(requests.length, before.requests + 2);
    requests.at(-1)[2].onmessage({ done: true, content: '新回答' });
    assert.equal(submissions.length, 1);
  } finally {
    api.submitWorkspaceRun = original;
    await runtime.cancelGeneration();
  }
});
