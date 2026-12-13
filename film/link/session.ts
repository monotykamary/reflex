// Run with Bun. Use Pi's own components for every terminal row and only fixture data.
import {FabricWidget} from '../../../pi-fabric/src/ui/widget.ts'
import {createFabricExecTool} from '../../../pi-fabric/src/fabric-exec-tool.ts'
import {defaultCodePreviewSettings} from '../../../pi-fabric/src/ui/code-preview.ts'
import {writeFileSync} from 'node:fs'
const root = import.meta.dir+'/../../../pi-fabric/node_modules/@earendil-works/pi-coding-agent/dist/modes/interactive/'
const {initTheme,getEditorTheme,theme}=await import(root+'theme/theme.js')
initTheme('dark',false)
const component=(name:string)=>import(root+'components/'+name+'.js')
const {ToolExecutionComponent}=await component('tool-execution')
const {AssistantMessageComponent}=await component('assistant-message')
const {UserMessageComponent}=await component('user-message')
const {CustomEditor}=await component('custom-editor')
const {WorkingStatusIndicator}=await component('status-indicator')
const {FooterComponent}=await component('footer')
const tool=createFabricExecTool({bootstrapped:true,initialized:true,config:{ui:{toolDisplay:'compact',showAgentToolPreview:true}}} as any,defaultCodePreviewSettings(),new Map(),x=>x)
const cwd=process.env.HOME+'/terrain'
const model={id:'gpt-6.3-astra',provider:'openai-codex',contextWindow:200000}
const footer=new FooterComponent({
  state:{model},model,modelRuntime:{isUsingSubscription:()=>true},
  getContextUsage:()=>({percent:3.1,contextWindow:200000}),
  sessionManager:{getEntryCount:()=>0,getSessionId:()=> 'terrain',getLeafId:()=>null,getEntries:()=>[],getCwd:()=>cwd,getSessionName:()=>''}
},{getGitBranch:()=> 'main',getAvailableProviderCount:()=>1,getExtensionStatuses:()=>new Map()})
const prompt='Render three previews'
const commands=['wide','close','square'].map(name=>'bun run preview '+name)
const args={display:{name:'Render terrain previews'},code:'return await Promise.all('+JSON.stringify(commands)+'.map(command=>pi.bash({command})))'}
const frames={}
for(const cols of [52,65]){
  const ui={terminal:{columns:cols,rows:26},requestRender(){},getSize:()=>({columns:cols,rows:26})}
  const input=new CustomEditor(ui,getEditorTheme(),{}, {paddingX:0,embedWorkingStatus:true})
  input.focused=true
  const loader=new WorkingStatusIndicator(ui,'Working')
  const user=new UserMessageComponent(prompt)
  const frame=(text:string,n:number)=>{
    const active=n===-2||(n>=0&&n<3)
    input.setText(text)
    input.setWorkingStatusIndicator(active?loader:undefined)
    const assistant=(text:string)=>new AssistantMessageComponent({role:'assistant',content:[{type:'text',text}],stopReason:'stop'}).render(cols)
    const rows=cols===52?[...new UserMessageComponent('Which crops are ready?').render(cols),...assistant('Wide, close-up and square. All three use the same terrain map.')]:[]
    if(active || n===3){
      if(cols===52)rows.push('')
      rows.push(...user.render(cols))
    }
    if(n>=0){
      const card=new ToolExecutionComponent('fabric_exec','preview',args,{},tool,ui,cwd)
      card.markExecutionStarted()
      const audits=commands.map((command,i)=>({ref:'pi.bash',provider:'pi',tool:'bash',args:{command},success:i<n?true:undefined}))
      card.updateResult({details:{audits,phases:[],success:true},content:[],isError:false},active)
      rows.push(...card.render(cols))
      if(n===3)rows.push(...assistant('All three previews are ready.'))
    }
    rows.push('',...input.render(cols))
    if(n>=0){
      const calls=commands.map((command,i)=>({id:String(i),ref:'pi.bash',name:command,status:i<n?'completed':'running'}))
      const run={id:'demo',name:args.display.name,calls,phases:[],items:[],events:[],status:active?'running':'completed',startedAt:0,updatedAt:1000}
      const snapshot={now:1000,runs:[run],agents:[],actors:[],shells:[],peers:[],main:{id:'main',name:'main',status:run.status}}
      rows.push(...new FabricWidget(theme,()=>snapshot as any,6,()=>ui.terminal.rows).render(cols))
    }
    rows.push(...footer.render(cols))
    return rows.map(x=>x.replaceAll('\x1b_pi:fc\x07','\x1b[7m').replaceAll('\x1b_pi:/fc\x07','\x1b[27m').replaceAll('\x1b_pi:c\x07','').replace(/\x1b\]133;[ABC]\x07/g,'')).join('\r\n')
  }
  frames[cols]=[...Array.from({length:prompt.length+1},(_,i)=>frame(prompt.slice(0,i),-1)),...[0,1,2,3].map(n=>frame('',n)),frame('',-2)]
  loader.dispose()
  console.log(Bun.stripANSI(frames[cols].at(-3)))
}
writeFileSync(import.meta.dir+'/assets/session.js','window.sessionFrames='+JSON.stringify(frames))
process.exit(0)
