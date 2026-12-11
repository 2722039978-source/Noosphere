const assert = require('node:assert/strict');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const { createContext, errors } = require('./ui-regression.cjs');
const base = process.env.QA_URL || 'http://127.0.0.1:1420/';

async function assertModelRoute(page, section, heading = section) {
  const main = page.getByRole('main');
  await main.getByRole('heading', { name: heading, level: 1, exact: true }).waitFor();
  assert.equal(await main.count(), 1);
  assert.equal(await main.evaluate(element => element === window.qa.modelWorkspace), true, 'model navigation preserves the workspace frame');
  const active = page.getByRole('navigation', { name: '模型导航', exact: true }).locator('a[aria-current="page"]');
  assert.equal(await active.count(), 1);
  assert.equal((await active.textContent()).trim(), section);
  assert.equal(await page.locator('canvas').count(), 0);
}

(async () => {
  const browser = await chromium.launch({channel:process.env.QA_BROWSER || 'chromium'});
  try {
    const context = await createContext(browser, {width:1280,height:800});
    const page = await context.newPage();
    await page.addInitScript(() => {
      const original=window.__TAURI_INTERNALS__.invoke;
      window.qa.ops=[];
      window.__TAURI_INTERNALS__.invoke=async (cmd,args) => {
        if (cmd==='diagnose') return {ai_diagnosis:'first line\nsecond line',tools:{system_info:{success:true,output:'x'.repeat(410)+'末行'}}};
        if (cmd === 'submit_workspace_run' && args.kind === 'diagnosis' && window.qa.failDiagnosis) {
          const run = await original(cmd, args);
          return Object.assign(run, { status: 'failed', phase: 'failed', error: '夹具诊断读取失败。', result: null });
        }
        if (cmd!=='model_engineering') return original(cmd,args);
        const req=args.request;
        const arm={model_name:'Fixture'}, release={id:'release-a',title:'测试灰度',state:'ROLLED_BACK',stable:arm,candidate:arm,revision:2,target_bps:0,route_epoch:2,event_sequence:21};
        const stat={requests:0,successful:0,errors:0,pending:0,feedback:0,bad_feedback:0,mean_latency_ms:null,error_rate:null,bad_feedback_rate:null};
        window.qa.ops.push(req);
        switch (req.operation) {
          case 'list_profiles': return {profiles:[]};
          case 'list_models': return {models:[]};
          case 'list_datasets': return {datasets:['a','b'].map(id=>({id,title:id,benchmark_id:'local-text-v1',cases:[],version:'v1'}))};
          case 'list_evaluations': return {evaluations:[],next_cursor:''};
          case 'environment': return {environment:{os:'fixture',arch:'fixture',vram:{}},preflight:{available:true}};
          case 'list_live_canaries': return {releases:[release],next_cursor:'',default_policy:null};
          case 'get_live_canary':
            if(window.qa.holdLive)await new Promise(resolve=>{window.qa.finishLive=resolve;});
            return {release,arms:{stable:stat,candidate:stat},limitations:[],running:0,effective_bps:0,decision:{rules:[]}};
          case 'list_live_canary_requests': return {requests:[],next_cursor:''};
          case 'live_canary_events': {
            const after=req.after||0;
            return {events:Array.from({length:Math.min(20,21-after)},(_,i)=>({sequence:after+i+1,command:'fixture',decision:{evidence_hash:'fixture'}})),next_after:Math.min(after+20,21)};
          }
          case 'list_releases': return {releases:[],next_cursor:''};
          case 'list_policies': return {policies:[]};
          case 'get_report': throw new Error('夹具未找到此报告');
          default: return {};
        }
      };
    });
    const sceneRequests = [];
    page.on('request', request => {
      const url = request.url();
      // project-archive.ts only shares types, constants and motion math.
      if (/ArchiveCanvas|archive-cassette|GLTFLoader|[\/@]three(?:[/.?_-]|$)|\/home\/scene\/(?!project-archive\.ts(?:[?#]|$))|\.(?:glb|gltf)(?:[?#]|$)/i.test(url)) sceneRequests.push(url);
    });
    await page.goto(base+'#/model-lab?dataset=a');
    await page.waitForURL(base + '#/models/lab?dataset=a');
    const select=page.getByRole('combobox',{name:'测评集',exact:true});
    await page.waitForFunction(()=>document.querySelector('select[aria-label="测评集"]')?.value==='a');
    const ops=()=>page.evaluate(()=>window.qa.ops.map(r=>r.operation));
    await page.getByRole('main').evaluate(element => { window.qa.modelWorkspace = element; });
    await assertModelRoute(page, '实验与数据集', '实验');
    const before=await ops();
    await select.selectOption('b');
    await page.waitForURL(base + '#/models/lab?dataset=b');
    await page.waitForTimeout(100);
    assert.equal(await select.inputValue(), 'b');
    assert.deepEqual(await ops(),before,'dataset switch performs no new IPC reads');
    await assertModelRoute(page, '实验与数据集', '实验');
    console.log('PASS legacy lab link keeps its query and changing datasets preserves setup without more IPC reads');

    await page.evaluate(()=>{ location.hash='/models/releases?report=first'; });
    await page.waitForURL(base + '#/models/releases?report=first');
    const input = page.getByRole('textbox', { name: '评测报告 ID', exact: true });
    await input.waitFor();
    await assertModelRoute(page, '发布');
    await page.waitForFunction(()=>window.qa.ops.some(r=>r.operation==='get_report' && r.id==='first'));
    await input.fill('second');
    await input.fill('third');
    await page.waitForFunction(()=>window.qa.ops.some(r=>r.operation==='get_report' && r.id==='third'));
    assert.equal(await page.evaluate(()=>window.qa.ops.some(r=>r.operation==='get_report' && r.id==='second')),false);
    await page.evaluate(()=>{ location.hash='/models/releases?report=fourth'; });
    await page.waitForFunction(()=>window.qa.ops.some(r=>r.operation==='get_report' && r.id==='fourth'));
    assert.equal(await input.inputValue(),'fourth');
    await assertModelRoute(page, '发布');
    console.log('PASS report ID updates in place and rapid edits debounce the intermediate read');

    await page.evaluate(()=>{location.hash='/models/releases?mode=live&live=release-a'});
    const region=page.getByRole('region',{name:'真实灰度状态与门禁'});await region.waitFor();
    await page.getByRole('button',{name:'加载后续真实事件'}).click();
    await page.waitForFunction(()=>window.qa.ops.some(r=>r.operation==='live_canary_events' && r.after===20));
    const reads=()=>page.evaluate(()=>window.qa.ops.filter(r=>r.operation==='get_live_canary').length);
    const readCount=await reads();await page.waitForTimeout(5200);assert.equal(await reads(),readCount,'terminal release must stop polling');
    await page.evaluate(()=>{window.qa.holdLive=true;});
    await page.getByRole('button',{name:'刷新真实证据'}).click();
    await page.waitForFunction(()=>!!window.qa.finishLive);
    assert.ok(await region.isVisible(),'refresh retains previous evidence');await page.evaluate(()=>window.qa.finishLive());
    console.log('PASS live evidence paginates, stops polling for a terminal release and remains visible during refresh');

    await page.evaluate(()=>{window.qa.holdTasks=true;location.hash='/models/status?view=diagnostics';});
    await page.waitForURL(base + '#/models/status?view=diagnostics');
    await assertModelRoute(page, '运行状态');
    const diagnosis = page.getByRole('region', { name: '按问题诊断', exact: true });
    const issue = diagnosis.getByRole('textbox', { name: '诊断问题', exact: true });
    await issue.fill('fixture');
    await issue.press('Enter');
    await diagnosis.getByRole('button', { name: '取消诊断', exact: true }).click();
    await diagnosis.getByRole('status').filter({ hasText: '诊断已取消。' }).waitFor();
    await page.waitForFunction(() => !document.querySelector('section[aria-label="按问题诊断"] button[type=submit]')?.disabled);
    assert.equal(await diagnosis.getByRole('alert').filter({ hasText: /取消/ }).count(), 0);
    const tasks = await page.evaluate(() => window.qa.tasks.map(({ kind, status, workspace_id }) => ({ kind, status, workspace_id })));
    assert.deepEqual(tasks, [{ kind: 'diagnosis', status: 'cancelled', workspace_id: 'local' }]);
    await page.evaluate(() => { window.qa.failDiagnosis = true; });
    await issue.fill('failing fixture');
    await issue.press('Enter');
    await diagnosis.getByRole('alert').getByText('夹具诊断读取失败。', { exact: true }).waitFor();
    assert.equal(await diagnosis.getByRole('status').filter({ hasText: '诊断已取消。' }).count(), 0);
    console.log('PASS Enter creates a durable diagnosis, cancellation stays neutral and a failed run raises an alert');

    const systemCheck = page.getByRole('region', { name: '系统检查', exact: true });
    await systemCheck.getByRole('button', { name: '一键诊断', exact: true }).click();
    const tool = systemCheck.locator('details').filter({ hasText: 'system_info' });
    const summary = tool.locator('summary');
    await summary.click();
    const output = tool.locator('pre');
    await output.waitFor();
    assert.equal(await output.textContent(), 'x'.repeat(410) + '末行');
    await summary.click();
    await output.waitFor({ state: 'hidden' });
    assert.deepEqual(sceneRequests, []);
    assert.deepEqual(errors,[]);
    console.log('PASS system diagnostics reveal and collapse the full tool output without loading a 3D scene');
  } finally { await browser.close(); }
})().catch(error=>{console.error(error);process.exitCode=1;});
