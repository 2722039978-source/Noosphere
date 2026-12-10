// WCAG relative luminance of the resolved CSS palette composited over a module light field.
// This is a token/material test. Content screenshots and native WebView QA cover final rendering.
const assert = require('node:assert/strict');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const {createContext} = require('./ui-regression.cjs');
(async () => {
  const browser=await chromium.launch({channel:process.env.QA_BROWSER || 'chromium'});
  try {
    const context=await createContext(browser,{width:1280,height:800});
    const page=await context.newPage();
    await page.goto((process.env.QA_URL || 'http://127.0.0.1:1420/')+'#/settings');
    await page.getByRole('heading',{name:'设置',exact:true}).last().waitFor();
    const measurements=[];
    for (const reduced of ['no-preference','reduce']) {
      await page.emulateMedia({reducedMotion:reduced});
      measurements.push(...await page.evaluate(reduced=>{
        const root=document.documentElement, probe=document.createElement('span');
        probe.style.setProperty('transition','none','important'); root.append(probe);
        const color=name=>{
          if(!getComputedStyle(root).getPropertyValue(name).trim()) throw Error('Missing '+name);
          probe.style.backgroundColor='var('+name+')';
          const css=getComputedStyle(probe).backgroundColor;
          const values=css.match(/[.\d]+/g).map(Number);
          if(css.startsWith('color(srgb')) for(let i=0;i<3;i++)values[i]*=255;
          else if(!css.startsWith('rgb'))throw Error('Unsupported '+name+': '+css);
          return [values[0],values[1],values[2],values[3]??1];
        };
        const blend=(fg,bg,alpha=fg[3])=>fg.slice(0,3).map((v,i)=>alpha*v+(1-alpha)*bg[i]);
        const L=c=>c.slice(0,3).map(v=>{v/=255;return v<=0.04045?v/12.92:((v+.055)/1.055)**2.4}).reduce((sum,n,i)=>sum+n*[.2126,.7152,.0722][i],0);
        const contrast=(a,b)=>(Math.max(L(a),L(b))+.05)/(Math.min(L(a),L(b))+.05);
        const results=[];
        for(const dark of [false,true]) for(const glass of ['rich','subtle','solid']){
          root.classList.toggle('dark',dark); root.dataset.glass=glass;
          let minimum=Infinity,worst='',count=0;
          for(const module of ['chat','codelens','nebula','devops','gateway','model-lab','settings']){
            root.dataset.module=module;
            const base=color('--bg-canvas');
            const fields=[base];
            if(glass!=='solid' && reduced!=='reduce') {
              fields.push(blend(color('--module-accent'),base,.17),blend(color('--module-accent-2'),base,.17));
            }
            for(const field of fields){
              for(const material of ['--glass-shell-bg','--glass-surface-bg','--glass-float-bg','--glass-input-bg']){
                const glassColor=color(material);
                if ((reduced==='reduce' || glass==='solid') && glassColor[3]!==1) throw Error(dark+'/'+glass+'/'+reduced+'/'+material+' should be opaque');
                const bg=blend(glassColor,field);
                for(const token of ['--text-1','--text-2','--text-muted-readable','--ok','--warn','--err','--info']){
                  const ratio=contrast(color(token),bg);count++;
                  if(ratio<minimum){minimum=ratio;worst=[module,material,token].join('/');}
                }
              }
            }
          }
          results.push({reduced,dark,glass,count,minimum,worst});
        }
        probe.remove();
        return results;
      },reduced));
    }
    for(const row of measurements) console.log(row.dark?'dark':'light',row.glass,row.reduced,row.count,row.minimum.toFixed(2),row.worst);
    assert.ok(measurements.every(x=>x.minimum>=4.5),'normal text requires 4.5:1');
  } finally {await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
