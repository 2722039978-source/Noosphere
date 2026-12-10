const assert = require('node:assert/strict');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const { createContext, errors } = require('./ui-regression.cjs');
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
    const base=process.env.QA_URL || 'http://127.0.0.1:1420/';
    await page.goto(base+'#/model-lab?dataset=a');
    const select=page.getByRole('combobox',{name:'测评集',exact:true});
    await page.waitForFunction(()=>document.querySelector('select[aria-label="测评集"]')?.value==='a');
    const ops=()=>page.evaluate(()=>window.qa.ops.map(r=>r.operation));
    await page.evaluate(async()=>{
      window.qa.backdrop=document.querySelector('[data-model-archive-backdrop]');
      window.qa.image=window.qa.backdrop.querySelector('img[data-model-archive-image]');
      await window.qa.image.decode();
    });
    const archive=async(active)=>{
      const state=await page.evaluate(()=>{
        const backdrop=document.querySelector('[data-model-archive-backdrop]'), image=backdrop?.querySelector('img[data-model-archive-image]');
        return {single:document.querySelectorAll('[data-model-archive-backdrop]').length, node:backdrop===window.qa.backdrop&&image===window.qa.image,
          src:image?.getAttribute('src'),width:image?.naturalWidth,renderer:backdrop?.dataset.renderer,active:backdrop?.dataset.modelArchiveActive,canvases:document.querySelectorAll('canvas').length};
      });
      assert.ok(state.width>0);assert.deepEqual({...state,width:1},{single:1,node:true,src:'/assets/model-archive-background.webp',width:1,renderer:'static-image',active:String(active),canvases:0});
    };
    await archive(true);
    const before=await ops();
    await select.selectOption('b');
    await page.waitForFunction(()=>location.hash.includes('dataset=b'));
    await page.waitForTimeout(100);
    assert.deepEqual(await ops(),before,'dataset switch performs no new IPC reads');
    await page.evaluate(()=>{ location.hash='/release-center?report=first'; });
    const input=page.getByRole('textbox',{name:'测评报告 ID'});await input.waitFor();await archive(true);
    await page.waitForFunction(()=>window.qa.ops.some(r=>r.operation==='get_report' && r.id==='first'));
    await input.fill('second');
    await input.fill('third');
    await page.waitForFunction(()=>window.qa.ops.some(r=>r.operation==='get_report' && r.id==='third'));
    assert.equal(await page.evaluate(()=>window.qa.ops.some(r=>r.operation==='get_report' && r.id==='second')),false);
    await page.evaluate(()=>{ location.hash='/release-center?report=fourth'; });
    await page.waitForFunction(()=>window.qa.ops.some(r=>r.operation==='get_report' && r.id==='fourth'));
    assert.equal(await input.inputValue(),'fourth');
    await page.evaluate(()=>{location.hash='/release-center?mode=live&live=release-a'});
    const region=page.getByRole('region',{name:'真实灰度状态与门禁'});await region.waitFor();
    await page.getByRole('button',{name:'加载后续真实事件'}).click();
    await page.waitForFunction(()=>window.qa.ops.some(r=>r.operation==='live_canary_events' && r.after===20));
    const reads=()=>page.evaluate(()=>window.qa.ops.filter(r=>r.operation==='get_live_canary').length);
    const readCount=await reads();await page.waitForTimeout(5200);assert.equal(await reads(),readCount,'terminal release must stop polling');
    await page.evaluate(()=>{window.qa.holdLive=true;});
    await page.getByRole('button',{name:'刷新真实证据'}).click();
    await page.waitForFunction(()=>!!window.qa.finishLive);
    assert.ok(await region.isVisible(),'refresh retains previous evidence');await page.evaluate(()=>window.qa.finishLive());
    await page.evaluate(()=>{window.qa.holdTasks=true;location.hash='/devops?view=diagnostics';});
    const issue=page.getByRole('textbox',{name:'诊断问题'});await issue.waitFor();await archive(false);await issue.fill('fixture');await issue.press('Enter');
    await page.getByRole('button',{name:'取消诊断'}).click();
    await page.getByText('诊断已取消。',{exact:true}).waitFor();
    await page.waitForFunction(()=>!document.querySelector('button[type=submit]')?.disabled);
    assert.equal(await page.getByRole('alert').filter({hasText:/取消/}).count(),0);
    await page.getByRole('button',{name:'一键诊断'}).click();
    await page.getByRole('button',{name:'展开全部'}).click();
    await page.getByText(/x{410}末行/).waitFor();
    await page.getByRole('button',{name:'收起',exact:true}).click();
    assert.equal(await page.getByText(/x{410}末行/).count(),0);
    assert.deepEqual(errors,[]);
    console.log('PASS dataset navigation preserves setup, report links update in place, report reads debounce, Enter runs a diagnosis, cancellation stays neutral, full tool output expands and collapses');
  } finally { await browser.close(); }
})().catch(error=>{console.error(error);process.exitCode=1;});
