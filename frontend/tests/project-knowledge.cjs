// Browser plugin not available. Isolated Playwright tests of real React UI; synthetic IPC, no model calls.
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const {createContext,errors}=require('./ui-regression.cjs');
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const output=process.env.QA_OUTPUT||path.join(os.tmpdir(),'noosphere-knowledge-qa');fs.mkdirSync(output,{recursive:true});
const base=process.env.QA_URL||'http://127.0.0.1:1420/';const passed=[];
async function check(name,fn){await fn();passed.push(name);console.log('PASS '+name);}
(async()=>{
 const browser=await chromium.launch({channel:process.env.QA_BROWSER||'msedge',headless:true});
 try{
  const context=await createContext(browser,{width:1280,height:900});
  await context.addInitScript(()=>{
   const invoke=window.__TAURI_INTERNALS__.invoke;window.qa.memories=[];window.qa.sourceReads=[];
   window.__TAURI_INTERNALS__.invoke=async(command,payload)=>{
    if(command==='list_knowledge')return {memories:[...window.qa.memories.filter(m=>m.workspace_id===payload.workspaceId),...(window.qa.foreignMemoryRecords || [])]};
    if(command==='save_knowledge'){
     if(window.qa.failSave)throw new Error('记录已被更新，请刷新后重试');
     const input=payload.memory,old=window.qa.memories.find(m=>m.id===input.id);
     const workspace=window.qa.workspaces.find(item=>item.id===payload.workspaceId);
     if(input.expected_project_path!==workspace.project_path)throw new Error('记录所属项目已变化');
     if(old&&old.revision!==input.revision)throw new Error('记录已被更新，请刷新后重试');
     const item={...input,id:input.id||crypto.randomUUID(),workspace_id:payload.workspaceId,status:input.status||'proposed',revision:(old?.revision||0)+1,source:{...input.source,project_path:workspace.project_path},created_at:old?.created_at||new Date().toISOString(),updated_at:new Date().toISOString()};
     if(input.supersedes&&!old){const previous=window.qa.memories.find(m=>m.id===input.supersedes);if(previous.revision!==input.supersedes_revision)throw new Error('替代目标版本冲突');previous.status='superseded';previous.superseded_by=item.id;}
     window.qa.memories=window.qa.memories.filter(m=>m.id!==item.id).concat(item);return item;
    }
    if(command==='suggest_knowledge_revision'){
     const item=window.qa.memories.find(m=>m.id===payload.memoryId&&m.workspace_id===payload.workspaceId);
     if(!item||item.revision!==payload.input.revision||item.source.project_path!==payload.input.expected_project_path)throw new Error('记录已被更新，请刷新后重试');
     if(!payload.input.instruction.includes('北京时间'))throw new Error('测试需要明确提出时区变更');
     return {before:item,after:'本项目统一使用北京时间（UTC+8）。'};
    }
    if(command==='delete_knowledge'){
     const item=window.qa.memories.find(m=>m.id===payload.memoryId&&m.workspace_id===payload.workspaceId);
     if(!item||item.revision!==payload.input.revision)throw new Error('记录已被更新，请刷新后重试');
     window.qa.memories=window.qa.memories.filter(m=>m!==item);
     return {deleted:true};
    }
    if(command==='prepare_context')return {workspace_id:payload.workspaceId,project_id:'code-fixture',mode:'lexical',warnings:['部分代码已变化，已排除；请重新索引。'],context:'[R1] SQLite 事务约定\n[R2] 提供的其他文件',citations:[
     {id:'R1',kind:'code',title:'src/store.py',file:'src/store.py',start_line:1,end_line:3,symbol:'save',source_hash:'a'.repeat(64),excerpt:'def save():\n    commit()',workspace_id:payload.workspaceId,project_id:'code-fixture'},
     {id:'R2',kind:'code',title:'src/migrate.py',file:'src/migrate.py',start_line:7,end_line:7,source_hash:'c'.repeat(64),excerpt:'migrate()',workspace_id:payload.workspaceId,project_id:'code-fixture'},
    ]};
    if (command === 'submit_workspace_run' && payload.kind === 'index') {
     window.qa.sourceIndexRequests = [...(window.qa.sourceIndexRequests || []), payload];
     const run = await invoke(command, payload);
     const workspace = window.qa.workspaces.find(item => item.id === payload.workspaceId);
     run.project = {path: workspace.project_path, id: workspace.project_id};
     return run;
    }
    if (command === 'get_workspace_run' && window.qa.finishSourcesIndex) {
     const run = window.qa.tasks.find(item => item.id === payload.id && item.kind === 'index');
     if (run) {
      const indexId = 'source-fixture-index';
      window.qa.workspaces = window.qa.workspaces.map(workspace =>
       workspace.id === run.workspace_id ? {...workspace, project_id: indexId} : workspace);
      Object.assign(run, {
       status: 'completed', phase: 'completed',
       result: {project_id: indexId, retrieval_ready: true, total_files: 4, total_entities: 2, revision: 'a'.repeat(64)},
      });
      return {...run};
     }
    }
    if (command === 'codelens_project_search' || command === 'codelens_trace') {
     window.qa.sourcesSearchRequests = [...(window.qa.sourcesSearchRequests || []), {command, payload}];
     const hit = (file, start, symbol, hash, excerpt) =>
      ({file, start_line: start, end_line: start, symbol, source_hash: hash.repeat(64), excerpt});
     const lexical = {
      partial: false,
      results: [
       hit('src/store.py', 1, '', 'a', 'def save():'),
       hit('z.go', 4, '', 'd', 'func save() {}'),
       hit('docs/reference.md', 2, '', 'b', '调用 save 后提交事务。'),
       hit('src/migrate.py', 7, '', 'c', 'save(schema)'),
       hit('src/store.py', 2, '', 'a', '    save(transaction)'),
       hit('../outside-project.go', 1, '', 'e', 'save(external)'),
       hit('C:/unbound/file.go', 1, '', 'f', 'save(unbound)'),
      ],
     };
     const trace = {
      revision: 'a'.repeat(64), mode: 'lexical', citations: [], warnings: [], relations: [],
      matches: [hit('src/store.py', 1, 'save', 'a', 'def save():')],
     };
     if (payload.query === '迟到的请求') {
      return new Promise(resolve => {
       window.qa.delayedSources ||= [];
       window.qa.delayedSources.push(() => resolve(command === 'codelens_trace'
        ? {...trace, matches: [hit('old-project/stale.py', 1, 'staleSymbol', 'f', 'def staleSymbol():')]}
        : {...lexical, results: [hit('old-project/stale.py', 1, '', 'f', '旧项目的晚到结果')]}));
      });
     }
     if (payload.query !== 'save') return command === 'codelens_trace' ? {...trace, matches: []} : {...lexical, results: []};
     return command === 'codelens_trace' ? trace : lexical;
    }
    if (command === 'codelens_source') {
     window.qa.sourceReads.push(payload);
     const lines = {
      'go.mod': ['module fixture','go 1.25'],
      'docs/reference.md': ['# 事务说明', '调用 save 后提交事务。'],
      'src/migrate.py': ['', '', '', '', '', '', 'save(schema)'],
      'z.go': ['package fixture', '', '', 'func save() {}'],
     }[payload.file] ?? ['def save():','    commit()','    return True'];
     const excerpt = Array.from({length: payload.endLine - payload.startLine + 1},
      (_, index) => lines[payload.startLine + index - 1] ?? '# context').join('\n');
     const hash = {'docs/reference.md': 'b', 'src/migrate.py': 'c', 'z.go': 'd'}[payload.file] || 'a';
     return {file: payload.file, start_line: payload.startLine, end_line: payload.endLine,
      matches_version: !window.qa.staleSource, source_hash: (window.qa.staleSource ? 'b' : hash).repeat(64),
      excerpt: window.qa.staleSource ? undefined : excerpt};
    }
    return invoke(command,payload);
   };
  });
  const page=await context.newPage();page.setDefaultTimeout(12000);await page.goto(base+'#/nebula?view=history');
  await page.waitForURL(base+'#/chat/memory?view=history');
  await page.getByRole('heading',{name:'历史记忆',exact:true}).waitFor();
  await page.getByRole('link',{name:'已保存的记忆',exact:true}).click();
  await page.waitForURL(base+'#/chat/memory');
  await page.getByRole('link',{name:'历史记忆',exact:true}).click();
  await page.waitForURL(base+'#/chat/memory?view=history');
  await page.getByRole('link',{name:'已保存的记忆',exact:true}).click();
  await page.waitForURL(base+'#/chat/memory');
  const panel=page.getByLabel('工作区长期记忆',{exact:true});
  async function actions(record) {
   const summary=record.getByText('更多操作',{exact:true});
   if(!(await summary.evaluate(element=>element.parentElement.open))) await summary.click();
  }
  await check('create, confirm, edit and supersede curated memory',async()=>{
   await panel.getByRole('button',{name:'新建记忆',exact:true}).click();
   await panel.getByText('高级选项',{exact:true}).click();await panel.getByRole('checkbox',{name:'保存为待确认',exact:true}).check();
   await panel.getByLabel('长期记忆内容').fill('SQLite 写入使用事务');await panel.getByRole('button',{name:'保存为待确认',exact:true}).click();
   const record=panel.locator('article').filter({hasText:'SQLite 写入使用事务'});await record.getByText('待确认',{exact:true}).waitFor();
   await page.waitForFunction(() => document.activeElement?.textContent.trim() === '新建记忆');
   await record.getByRole('button',{name:'确认采用',exact:true}).click();await record.getByText('已确认',{exact:true}).waitFor();
   await actions(record);await record.getByRole('button',{name:'编辑内容',exact:true}).click();
   await panel.getByLabel('长期记忆内容').fill('SQLite 使用 WAL 事务');await panel.getByRole('button',{name:'保存修改',exact:true}).click();
   const updated=panel.locator('article').filter({hasText:'SQLite 使用 WAL 事务'});await updated.getByText('已确认',{exact:true}).waitFor();
   await actions(updated);
   await updated.getByRole('button',{name:'用新记录替代',exact:true}).click();await panel.getByLabel('长期记忆内容').fill('PostgreSQL 事务规范');await panel.getByRole('button',{name:'确认并替代旧记录',exact:true}).click();
   await updated.getByText('已被替代',{exact:true}).waitFor();await panel.locator('article').filter({hasText:'PostgreSQL 事务规范'}).getByText('已确认',{exact:true}).waitFor();
  });
  await check('conflict stays visible and retains editor text',async()=>{
   await panel.getByRole('button',{name:'新建记忆',exact:true}).click();
   await page.evaluate(()=>{window.qa.failSave=true});await panel.getByLabel('长期记忆内容').fill('冲突时保留草稿');await panel.getByRole('button',{name:'保存记忆',exact:true}).click();
   await panel.getByRole('alert').filter({hasText:'请刷新后重试'}).waitFor();assert.equal(await panel.getByLabel('长期记忆内容').inputValue(),'冲突时保留草稿');await page.evaluate(()=>{window.qa.failSave=false});
   await page.screenshot({path:path.join(output,'knowledge-desktop.png'),animations:'disabled'});
  });
  await check('desktop minimum and narrow layout keep memory actions accessible',async()=>{
   for(const size of [{width:900,height:600},{width:390,height:844}]){await page.setViewportSize(size);assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));await panel.getByLabel('长期记忆内容').fill('可编辑');await panel.getByRole('button',{name:'保存记忆',exact:true}).scrollIntoViewIfNeeded();assert.ok(await panel.getByRole('button',{name:'保存记忆',exact:true}).isVisible());}
   await page.screenshot({path:path.join(output,'knowledge-narrow.png'),animations:'disabled'});await page.setViewportSize({width:1280,height:900});
  });
  await check('inline citation opens verified source, restores focus and keeps a stale snapshot after reload',async()=>{
   await page.goto(base+'#/chat');await page.getByRole('textbox',{name:'输入问题',exact:true}).fill('如何保存事务');await page.getByRole('button',{name:'发送',exact:true}).click();await page.waitForFunction(()=>window.qa.runs.length===1);
   await page.evaluate(()=>window.qa.emit(0,{done:true,status:'completed',content:'应使用事务保存 [R1]。'}));
   const chip=page.getByRole('button',{name:'查看出处 store.py:1',exact:true});
   const inspector=page.getByRole('complementary',{name:'检查器',exact:true});
   const available=page.getByRole('region',{name:'提供但未引用的资料',exact:true});
   await available.getByRole('button',{name:'查看出处 migrate.py:7',exact:true}).waitFor();
   assert.equal(await available.getByRole('button',{name:'查看出处 store.py:1',exact:true}).count(),0);
   assert.equal(await page.getByText('未引用项目资料',{exact:true}).count(),0);
   await page.getByText(/部分代码已变化/).waitFor();
   await chip.press('Enter');
   await inspector.locator('[data-line="1"][data-cited="true"]').getByText('def save():',{exact:true}).waitFor();
   await inspector.locator('[data-line="4"][data-cited="false"]').waitFor();
   const request=await page.evaluate(()=>window.qa.sourceReads.find(read=>read.file==='src/store.py'));
   assert.equal(request.workspaceId,'local');assert.equal(request.file,'src/store.py');assert.equal(request.sourceHash,'a'.repeat(64));
   assert.ok(request.startLine<=1 && request.endLine>=3);
   await page.screenshot({path:path.join(output,'knowledge-chat-evidence.png'),animations:'disabled'});
   await page.keyboard.press('Escape');await inspector.waitFor({state:'hidden'});
   assert.equal(await chip.evaluate(element=>document.activeElement===element),true);
   await page.evaluate(async()=>await (await window.qa.store()).flushChatPersistence());await page.reload();
   await page.evaluate(()=>{window.qa.staleSource=true;});await chip.click();
   await inspector.getByText(/文件内容已变化/).waitFor();
   await inspector.getByText('def save():',{exact:false}).waitFor();
   await inspector.getByRole('button',{name:'关闭检查器',exact:true}).click();
   await page.getByRole('button',{name:'整理为待确认记忆',exact:true}).click();await page.getByText('已保存为待确认，可在记忆区查看。',{exact:true}).waitFor();
   assert.equal(await page.evaluate(()=>window.qa.memories.at(-1).source.kind),'chat');assert.equal(await page.evaluate(()=>window.qa.memories.at(-1).status),'proposed');
  });
  await check('conversation candidate saves only by confirmation and rewrite stays advisory until accepted',async()=>{
   const input=page.getByRole('textbox',{name:'输入问题',exact:true});
   const send=page.getByRole('button',{name:'发送',exact:true});
   await input.fill('请记住：本项目统一使用 UTC 时间。');await send.click();
   await page.waitForFunction(()=>window.qa.runs.length===1);
   const candidate=page.getByLabel('记忆候选',{exact:true});
   assert.match(await page.evaluate(()=>window.qa.runs[0].messages.at(-1).content),/confirmation in the app/);
   assert.equal(await page.evaluate(()=>window.qa.memories.some(m=>m.content.includes('UTC 时间'))),false);
   assert.equal(await candidate.count(),0);
   await page.evaluate(()=>window.qa.emit(0,{done:true,status:'completed',content:'好的。'}));
   await candidate.getByText('本项目统一使用 UTC 时间',{exact:true}).waitFor();
   assert.ok(await page.getByText('好的。',{exact:true}).evaluate(answer=>Boolean(answer.compareDocumentPosition(document.querySelector('[aria-label="记忆候选"]')) & Node.DOCUMENT_POSITION_FOLLOWING)));
   assert.equal(await page.evaluate(()=>window.qa.memories.some(m=>m.content.includes('UTC 时间'))),false);
   await page.screenshot({path:path.join(output,'memory-inline-hint.png'),animations:'disabled'});
   await candidate.getByRole('button',{name:'记住',exact:true}).click();
   await page.getByText('已保存到工作区记忆。',{exact:true}).waitFor();
   assert.equal(await page.evaluate(()=>window.qa.memories.find(m=>m.content==='本项目统一使用 UTC 时间。').status),'confirmed');
   await input.fill('修改这条记忆：改为北京时间');await send.click();
   const review=page.getByLabel('改写工作区记忆',{exact:true});
   await review.getByLabel('要改写的记忆').selectOption({label:'本项目统一使用 UTC 时间。'});
   await review.getByRole('button',{name:'让模型提出改写',exact:true}).click();
   await review.getByText('模型建议',{exact:true}).waitFor();
   assert.equal(await page.evaluate(()=>window.qa.runs.length),1);
   assert.equal(await page.evaluate(()=>window.qa.memories.some(m=>m.content.includes('北京时间'))),false);
   await page.screenshot({path:path.join(output,'memory-revision-review.png'),animations:'disabled'});
   await review.getByRole('button',{name:'确认更新',exact:true}).click();
   await review.getByText('记忆已更新。',{exact:true}).waitFor();
   assert.equal(await page.evaluate(()=>window.qa.memories.filter(m=>m.content==='本项目统一使用北京时间（UTC+8）。').length),1);
  });
  await check('source opens the original chat and saved memory can be paused, resumed or deleted',async()=>{
   await page.goto(base+'#/chat/memory');
   const record=panel.locator('article').filter({hasText:'本项目统一使用北京时间（UTC+8）。'});
   const originTitle = await page.evaluate(async () => {
    const memory = window.qa.memories.find(item => item.content === '本项目统一使用北京时间（UTC+8）。');
    const {useChatStore} = await window.qa.store();
    return useChatStore.getState().sessions.find(session => session.id === memory.source.session_id).title;
   });
   await record.getByRole('link', {name: originTitle, exact: true}).waitFor();
   await record.getByText('查看来源',{exact:true}).click();
   await record.getByText('请记住：本项目统一使用 UTC 时间。',{exact:true}).waitFor();
   await record.getByRole('link',{name:'回到原对话',exact:true}).click();
   await page.locator('[data-search-match="true"]').getByText('请记住：本项目统一使用 UTC 时间。',{exact:true}).waitFor();
   await page.goto(base+'#/chat/memory');await actions(record);
   await record.getByRole('button',{name:'暂停使用',exact:true}).click();await record.getByText('已暂停',{exact:true}).waitFor();
   await actions(record);
   await record.getByRole('button',{name:'恢复使用',exact:true}).click();await record.getByText('已确认',{exact:true}).waitFor();
   await actions(record);
   await record.getByRole('button',{name:'删除',exact:true}).click();
   const dialog=page.getByRole('dialog',{name:'删除这条记忆？'});
   await dialog.getByRole('button',{name:'取消',exact:true}).click();await record.waitFor();
   await record.getByRole('button',{name:'删除',exact:true}).click();
   await dialog.getByRole('button',{name:'确认删除',exact:true}).click();await record.waitFor({state:'detached'});
   await page.goto(base+'#/chat');
   await page.getByText('请记住：本项目统一使用 UTC 时间。',{exact:true}).waitFor();
   assert.equal(await page.getByLabel('记忆候选',{exact:true}).count(),0);
  });
  await check('grouped memories preserve categories and reject records outside the active project', async () => {
   await page.evaluate(() => {
    const date = '2026-12-10T18:00:00Z';
    const record = (id, category, content) => ({
     id, category, content, workspace_id: 'local', status: 'confirmed', revision: 1,
     source: {kind: 'note', project_path: 'fixture'}, created_at: date, updated_at: date,
    });
    window.qa.memories.push(
     record('grouped-convention', 'convention', '变更前先运行事务测试。'),
     record('grouped-decision', 'decision', '索引快照使用原子替换。'),
     record('grouped-preference', 'preference', '审查优先展示失败原因。'),
     record('grouped-solution', 'solution', '回归用例覆盖数据库重试。'),
    );
    const stale = record('foreign-project-record', 'convention', '旧项目私有资料。');
    stale.source.project_path = 'different-root';
    const foreign = record('foreign-workspace-record', 'decision', '其他工作区私有资料。');
    foreign.workspace_id = 'different-workspace';
    window.qa.foreignMemoryRecords = [stale, foreign];
   });
   await page.goto(base + '#/chat/memory');
   const commands = panel.getByRole('region', {name: '命令', exact: true});
   const conventions = panel.getByRole('region', {name: '约定', exact: true});
   const decisions = panel.getByRole('region', {name: '决策', exact: true});
   const others = panel.getByRole('region', {name: '其他记忆', exact: true});
   await commands.getByText('暂无命令。', {exact: true}).waitFor();
   await conventions.getByText('变更前先运行事务测试。', {exact: true}).waitFor();
   await decisions.getByText('索引快照使用原子替换。', {exact: true}).waitFor();
   await others.locator('[data-memory-id=grouped-preference]').getByText('稳定偏好', {exact: true}).waitFor();
   await others.locator('[data-memory-id=grouped-solution]').getByText('已验证方案', {exact: true}).waitFor();
   assert.equal(await panel.getByText(/旧项目私有资料|其他工作区私有资料/).count(), 0);
   await page.screenshot({path: path.join(output, 'stage5-memory.png'), animations: 'disabled'});

   await panel.getByLabel('筛选长期记忆').fill('事务测试');
   await conventions.getByText('变更前先运行事务测试。', {exact: true}).waitFor();
   assert.equal(await panel.locator('[data-memory-id="grouped-decision"]').count(), 0);
   await page.keyboard.press('Control+k');
   const palette = page.getByRole('dialog', {name: '命令面板'});
   const search = palette.getByRole('combobox');
   await search.fill('索引快照使用原子替换');
   await palette.getByRole('option', {name: '索引快照使用原子替换。', exact: true}).waitFor();
   await search.press('Enter');
   await page.waitForURL(base + '#/chat/memory#memory-grouped-decision');
   await decisions.getByText('索引快照使用原子替换。', {exact: true}).waitFor();
   await page.waitForFunction(() => document.activeElement?.id === 'memory-grouped-decision');
  });
  await check('sources use actual index, sorted files, symbol evidence and keyboard navigation', async () => {
   await page.evaluate(async () => {
    window.qa.staleSource = false;
    window.qa.holdTasks = true;
    window.qa.finishSourcesIndex = false;
    window.qa.workspaces = window.qa.workspaces.map(workspace =>
     workspace.id === 'local' ? {...workspace, project_id: ''} : workspace);
    const resource = performance.getEntriesByType('resource').find(entry => new URL(entry.name).pathname === '/src/stores/workspace-store.ts');
    const {useWorkspaceStore} = await import(resource.name);
    await useWorkspaceStore.getState().refresh();
   });
   await page.goto(base + '#/codelens');
   await page.waitForURL(base + '#/chat/sources');
   await page.getByRole('heading', {name: '资料', exact: true}).waitFor();
   await page.getByRole('heading', {name: '项目索引', exact: true}).waitFor();
   const tree = page.getByRole('tree', {name: '搜索结果文件树', exact: true});
   assert.equal(await tree.count(), 0);
   const indexStatus = page.getByLabel('索引状态', {exact: true});
   await page.getByRole('button', {name: '建立索引', exact: true}).click();
   await page.getByRole('button', {name: '索引中…', exact: true}).waitFor();
   assert.match(await indexStatus.textContent(), /索引中|进行中/);
   const request = await page.evaluate(() => window.qa.sourceIndexRequests[0]);
   assert.equal(request.workspaceId, 'local');
   assert.equal(request.kind, 'index');
   assert.equal(await page.evaluate(() => window.qa.sourceIndexRequests.length), 1);
   await page.evaluate(() => { window.qa.finishSourcesIndex = true; window.qa.holdTasks = false; });
   await page.getByRole('button', {name: '更新索引', exact: true}).waitFor({state: 'visible'});
   assert.match(await indexStatus.textContent(), /已建立|已索引|已就绪|索引可用/);
   await page.waitForFunction(async () => {
    const resource = performance.getEntriesByType('resource').find(entry => new URL(entry.name).pathname === '/src/stores/workspace-store.ts');
    const {useWorkspaceStore} = await import(resource.name);
    return useWorkspaceStore.getState().workspaces.find(workspace => workspace.id === 'local')?.project_id === 'source-fixture-index';
   });

   const query = page.getByLabel('搜索符号或文件', {exact: true});
   const search = page.getByRole('button', {name: '搜索', exact: true});
   const evidence = page.getByRole('complementary', {name: '检查器', exact: true});
   await query.fill('save');
   await search.click();
   await tree.waitFor();
   await page.getByRole('heading', {name: '符号', exact: true}).waitFor();
   await page.getByRole('heading', {name: '内容匹配', exact: true}).waitFor();
   const topItems = await tree.evaluate(element =>
    Array.from(element.querySelectorAll('[role="treeitem"]'))
     .filter(item => !item.closest('[role="group"]'))
     .map(item => item.getAttribute('aria-label') || item.querySelector('[aria-hidden="false"]')?.textContent || item.textContent.trim()));
   assert.deepEqual(topItems, ['docs', 'src', 'z.go']);
   const folder = tree.getByRole('treeitem', {name: 'src', exact: true});
   await folder.focus();
   if (await folder.getAttribute('aria-expanded') === 'true') await folder.press('ArrowLeft');
   assert.equal(await folder.getAttribute('aria-expanded'), 'false');
   await folder.press('ArrowRight');
   assert.equal(await folder.getAttribute('aria-expanded'), 'true');
   const migrate = tree.getByRole('treeitem', {name: 'migrate.py', exact: true});
   const storeFile = tree.getByRole('treeitem', {name: 'store.py', exact: true});
   await migrate.waitFor();
   assert.equal(await storeFile.count(), 1);
   await page.screenshot({path: path.join(output, 'stage5-sources.png'), animations: 'disabled'});
   await folder.press('ArrowRight');
   assert.equal(await migrate.evaluate(element => document.activeElement === element), true);
   await page.keyboard.press('Enter');
   await evidence.getByText('save(schema)', {exact: true}).waitFor();
   await page.screenshot({path: path.join(output, 'stage5-source-inspector.png'), animations: 'disabled'});
   await page.keyboard.press('Escape');
   await evidence.waitFor({state: 'hidden'});
   assert.equal(await migrate.evaluate(element => document.activeElement === element), true);

   await page.keyboard.press('Control+k');
   const palette = page.getByRole('dialog', {name: '命令面板'});
   const command = palette.getByRole('combobox');
   await command.fill('save');
   await palette.getByRole('option', {name: /save.*src\/store\.py:1/}).waitFor();
   await command.press('Enter');
   await evidence.locator('[data-line="1"][data-cited="true"]').getByText('def save():', {exact: true}).waitFor();
   await page.setViewportSize({width: 390, height: 844});
   const mobileInspector = page.getByRole('dialog', {name: 'src/store.py', exact: true});
   await mobileInspector.locator('[data-line="1"][data-cited="true"]').waitFor();
   assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
   await page.keyboard.press('Escape');
   await mobileInspector.waitFor({state: 'hidden'});
   await page.setViewportSize({width: 1280, height: 900});
   await page.keyboard.press('Control+Backslash');
   await evidence.locator('[data-line="1"][data-cited="true"]').getByText('def save():', {exact: true}).waitFor();

   await query.fill('没有这个内容');
   await search.click();
   await page.getByText('没有找到匹配的资料。', {exact: true}).waitFor();
   await tree.waitFor({state: 'hidden'});
   await query.fill('迟到的请求');
   await search.click();
   await page.waitForFunction(() => window.qa.delayedSources?.length >= 1);
   await page.evaluate(async () => {
    const resource = performance.getEntriesByType('resource').find(entry => new URL(entry.name).pathname === '/src/stores/workspace-store.ts');
    const {useWorkspaceStore} = await import(resource.name);
    const state = useWorkspaceStore.getState();
    const workspace = state.workspaces.find(item => item.id === 'local');
    await state.save({...workspace, project_path: 'rebound-source-root'});
    window.qa.delayedSources.splice(0).forEach(resolve => resolve());
   });
   await page.getByRole('region', {name: '项目索引', exact: true})
    .getByText('rebound-source-root', {exact: true}).waitFor();
   await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
   assert.equal(await tree.count(), 0);
   assert.equal(await page.getByText(/staleSymbol|stale\.py/).count(), 0);
   if (!(await evidence.isVisible())) await page.keyboard.press('Control+Backslash');
   await evidence.getByRole('heading', {name: '检查器', exact: true}).waitFor();
   assert.equal(await evidence.getByText('def save():', {exact: true}).count(), 0);
   await page.keyboard.press('Escape');
   await page.evaluate(async () => {
    const resource = performance.getEntriesByType('resource').find(entry => new URL(entry.name).pathname === '/src/stores/workspace-store.ts');
    const {useWorkspaceStore} = await import(resource.name);
    const state = useWorkspaceStore.getState();
    const workspace = state.workspaces.find(item => item.id === 'local');
    await state.save({...workspace, project_path: 'fixture'});
   });
  });
  await check('changing workspace resets memory editor and list',async()=>{
   await page.goto(base+'#/chat/memory');await panel.getByRole('button',{name:'新建记忆',exact:true}).click();await panel.getByLabel('长期记忆内容').fill('原工作区草稿');
   await page.evaluate(async()=>{
    const module=performance.getEntriesByType('resource').find(entry=>new URL(entry.name).pathname==='/src/stores/workspace-store.ts');
    const {useWorkspaceStore}=await import(module?.name??'/src/stores/workspace-store.ts');
    const state=useWorkspaceStore.getState();const workspace=await state.save({name:'独立知识工作区',project_path:'independent',default_model_id:''});state.select(workspace.id);
   });
   await panel.getByRole('heading',{name:'独立知识工作区',exact:true}).waitFor();
   assert.equal(await panel.getByLabel('长期记忆内容').count(),0);assert.equal(await panel.locator('article').count(),0);
  });
  assert.deepEqual(errors,[]);fs.writeFileSync(path.join(output,'project-knowledge-results.json'),JSON.stringify({passed,errors},null,2));console.log(JSON.stringify({passed:passed.length,errors}));await context.close();
 }finally{await browser.close()}
})().catch(error=>{console.error(error);process.exitCode=1});
