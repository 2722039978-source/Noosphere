// Sample the background behind visible glyphs with text paint disabled for one capture.
// Record details for investigation when illustration, blur or alpha alters a nominal token color.
const { chromium }=require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const { createContext }=require('./ui-regression.cjs');
const path=require('node:path');
const { PNG }=require(path.join(path.dirname(require.resolve('playwright-core/package.json')),'lib/utilsBundle.js'));
(async()=>{
 const browser=await chromium.launch({channel:process.env.QA_BROWSER || 'chromium'});
 const failures=[];
 try{
  const context=await createContext(browser,{width:1280,height:800});
  const page=await context.newPage();
  await page.addInitScript(()=>{
   const original=window.__TAURI_INTERNALS__.invoke;
   window.__TAURI_INTERNALS__.invoke=(cmd,args)=>cmd==='model_engineering'?Promise.resolve({models:[],datasets:[],environment:{},next_cursor:''}):original(cmd,args);
  });
  await page.goto((process.env.QA_URL||'http://127.0.0.1:1420/')+'#/settings');
  for(const route of ['settings','devops','model-hub/config','model-lab/datasets']){
   await page.evaluate(route=>{location.hash='/'+route},route);await page.waitForTimeout(320);
   for(const dark of [false,true]) for(const glass of ['rich','subtle','solid']){
    await page.evaluate(({dark,glass})=>{
     document.documentElement.classList.toggle('dark',dark);document.documentElement.dataset.glass=glass;
    },{dark,glass});await page.waitForTimeout(350);
    const samples=await page.evaluate(()=>{
      const walker=document.createTreeWalker(document.body,NodeFilter.SHOW_TEXT), values=[];
      let n;
      while(n=walker.nextNode()){
       const label=n.textContent.trim();if(!label)continue;
       const el=n.parentElement;
       if(el.closest('script,style,svg,[hidden],[aria-hidden=true],:disabled'))continue;
       const css=getComputedStyle(el),range=new Range();range.selectNodeContents(n);
       const sr=range.getClientRects()[0];if(!sr||sr.width<2||sr.height<2)continue;
       const x=Math.floor(sr.x+Math.min(sr.width/2,9)),y=Math.floor(sr.y+sr.height/2);
       if(x<2||y<2||x>=innerWidth-2||y>=innerHeight-2)continue;
       if(!el.contains(document.elementFromPoint(x,y)))continue;
       let opacity=1;
       for(let ancestor=el;ancestor;ancestor=ancestor.parentElement)opacity*=Number(getComputedStyle(ancestor).opacity);
       const match=css.color.match(/-?[.\d]+/g);if(!match||!/^rgb|^color\(srgb/.test(css.color))continue;
       const rgba=match.map(Number);if(css.color.startsWith('color(srgb'))for(let i=0;i<3;i++)rgba[i]*=255;
       values.push({x,y,label:label.slice(0,20),selector:el.tagName+'.'+el.className,color:rgba,alpha:opacity*(rgba[3]??1),threshold:parseFloat(css.fontSize)>=24||(parseFloat(css.fontSize)>=18.66&&+css.fontWeight>=700)?3:4.5});
      }
      return values;
    });
    const hidden=await page.addStyleTag({content:'*{-webkit-text-fill-color:transparent!important;text-shadow:none!important;caret-color:transparent!important}'});
    const image=PNG.sync.read(await page.screenshot());
    await hidden.evaluate(el=>el.remove());
    const lum=c=>c.map(v=>{v/=255;return v<=.04045?v/12.92:((v+.055)/1.055)**2.4}).reduce((a,x,i)=>a+x*[.2126,.7152,.0722][i],0);
    let min=100;
    for(const s of samples){
     const i=(s.y*image.width+s.x)*4,bg=[...image.data.slice(i,i+3)], fg=s.color.slice(0,3).map((x,j)=>x*s.alpha+bg[j]*(1-s.alpha));
     const a=lum(fg),b=lum(bg),ratio=(Math.max(a,b)+.05)/(Math.min(a,b)+.05);
     min=Math.min(min,ratio);if(ratio<s.threshold)failures.push({route,dark,glass,label:s.label,selector:s.selector,color:s.color,bg,alpha:s.alpha,ratio:+ratio.toFixed(2)});
    }
    console.log(route,dark?'dark':'light',glass,samples.length,min.toFixed(2));
   }
  }
 } finally {await browser.close();}
 if(failures.length) { console.log(JSON.stringify(failures));process.exitCode=1; }
})().catch(e=>{console.error(e);process.exitCode=1});
