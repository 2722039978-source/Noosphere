const assert = require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const {createContext,errors} = require('./ui-regression.cjs');

(async()=>{
 const browser=await chromium.launch({channel:process.env.QA_BROWSER || 'chromium'});
 const output=process.env.QA_OUTPUT;
 if(output)fs.mkdirSync(output,{recursive:true});
 try {
  for(const theme of ['light','dark']){
   const context=await createContext(browser,{width:1448,height:900},true,'no-preference','windows');
   const page=await context.newPage();
   await page.addInitScript(theme=>{
    localStorage.setItem('noosphere-theme',theme);
    const invoke=window.__TAURI_INTERNALS__.invoke;
    window.qa.win=[];
    window.__TAURI_INTERNALS__.invoke=(cmd,args)=>{
     if(cmd.startsWith('plugin:window|')){window.qa.win.push(cmd);return Promise.resolve(cmd.endsWith('is_maximized')?false:undefined);}
     if(cmd==='codelens_trace')return Promise.resolve({matches:[{file:'src/example.ts',symbol:'lookup',start_line:3,end_line:5}],warnings:[],relations:[]});
     if(cmd==='codelens_source')return Promise.resolve({matches_version:true,excerpt:'export function lookup() { return 1; }',source_hash:'fixture-qa'});
     if(cmd==='model_engineering')return Promise.resolve({models:[],next_cursor:'',environment:{os:'fixture',arch:'fixture'}});
     return invoke(cmd,args);
    }
   },theme);
   const base=process.env.QA_URL || 'http://127.0.0.1:1420/';
   for(const kind of ['evidence','model']){
    await page.goto(base+(kind==='evidence'?'#/codelens':'#/model-hub/config'));
    if(kind==='evidence'){
     await page.getByRole('textbox',{name:'追踪符号或路径'}).fill('lookup');
     await page.getByRole('button',{name:'追踪',exact:true}).click();
     await page.getByRole('button',{name:'src/example.ts:3'}).click();
    }else{
     await page.getByRole('button',{name:'查看模型 测试模型'}).click();
    }
    const drawer=page.getByRole('dialog'),titlebar=page.locator('.ns-desktop-titlebar');
    await drawer.waitFor();await page.waitForTimeout(450);
    for(const [width,height] of [[1448,900],[1280,800],[900,600],[390,844]]){
    await page.setViewportSize({width,height});
    const box=await drawer.boundingBox(),bar=await titlebar.boundingBox();
    console.log(theme,kind,JSON.stringify({box,bar}));
    assert.ok(Math.abs(box.y-(bar.y+bar.height))<=1,'drawer starts below titlebar');
    assert.ok(Math.abs(box.x+box.width-width)<=1 && Math.abs(box.y+box.height-height)<=1,'right drawer covers remaining frame');
    if(output && (width===1448 || width===390))await page.screenshot({path:path.join(output,theme+'-'+kind+(width===390?'-mobile':'')+'.png')});
    const controls=page.locator('.ns-desktop-controls button');
    assert.equal(await controls.count(),3);
    for(let i=0;i<3;i++){
     const button=controls.nth(i),hit=await button.evaluate(el=>{const r=el.getBoundingClientRect();return el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));});
     assert.equal(hit,true,'window control hit-test '+i);
     const previous=await page.evaluate(()=>window.qa.win.length);
     await button.click();
     assert.ok(await page.evaluate(([offset,cmd])=>window.qa.win.slice(offset).includes(cmd),[previous,'plugin:window|'+['minimize','toggle_maximize','close'][i]]),'native command reached');
     assert.ok(await drawer.isVisible(),'control click preserves open drawer');
    }
    }
    await page.setViewportSize({width:1448,height:900});
    await page.keyboard.press('Escape');await drawer.waitFor({state:'hidden'});
   }
   await context.close();
  }
  assert.deepEqual(errors,[]);
  console.log('PASS light/dark source and model drawers, 48 real clicks across four viewport sizes on window commands, no page/console errors');
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1});
