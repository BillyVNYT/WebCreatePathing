import React, { useEffect, useMemo, useRef, useState } from 'react'
import { Bot, Plus, Upload, Download, Play, Pause, Trash2, RotateCcw, MousePointer2, Route, Clock3, Settings2, Grid3X3, Eye, Box, Crosshair, ImagePlus, Copy, Code2, Square, ChevronLeft, ChevronRight, FolderOpen, WandSparkles } from 'lucide-react'
import Scene3D from './Scene3D.jsx'
import { generateJava } from './core/javaExporter.js'
import { migrateProject, pathMetrics as metrics, samplePath as samples, poseAtTime, zoomCameraAt, screenToWorld } from './core/geometry.js'
import { createSmartRoute } from './core/smartRouting.js'
import { parseTelemetryFile, compareTrace, addCompletedRun, exportLocalStats, readLocalStats } from './core/telemetry.js'

const FIELD_MM = 3657.6
const point = (x=0,y=0)=>({x,y})
const uid = ()=>Math.random().toString(36).slice(2,10)
const MOVEMENT_TYPES = [
  {value:'bezier',label:'Cubic Bezier',description:'4 control points'},
  {value:'linear',label:'Linear',description:'Straight line · hold heading'},
  {value:'pose',label:'Drive + turn',description:'Translate and rotate together'},
  {value:'turn',label:'Turn in place',description:'Rotate without translating'},
  {value:'wait',label:'Wait',description:'Wait for a fixed duration'},
  {value:'action',label:'Typed action',description:'Run a safe hook or wait action'},
  {value:'arc',label:'Arc',description:'Curved quadratic arc'},
  {value:'smart',label:'Smart Route',description:'Generated from smart points'}
]
const newSegment = (start, index=0, type='bezier')=>({
  id:uid(),name:`Path ${index+1}`,type,p0:{...start},
  p1:{x:start.x+260,y:start.y},p2:{x:start.x+540,y:start.y+220},
  p3:{x:start.x+(type==='wait'||type==='action'?0:800),y:start.y+(type==='wait'||type==='action'?0:260)},center:{x:start.x+400,y:start.y+360},
  waypoints:[{...start},{x:start.x+400,y:start.y+180},{x:start.x+800,y:start.y+260}],
  maxVelocity:250,maxAcceleration:450,maxAngularVelocity:180,maxAngularAcceleration:360,headingMode:'constant',headingStart:0,headingEnd:0,durationSeconds:1,action:type==='action'?{type:'hook',name:'onPathAction'}:null,actions:[]
})
const clamp=(v,a,b)=>Math.max(a,Math.min(b,v))
const samplePose=(samples,time)=>{
  if(!samples?.length)return {x:0,y:0,heading:0}
  let lo=0,hi=samples.length-1
  while(lo<hi){const mid=(lo+hi)>>>1;if(samples[mid].t<time)lo=mid+1;else hi=mid}
  const b=samples[lo],a=samples[Math.max(0,lo-1)],f=b.t===a.t?0:clamp((time-a.t)/(b.t-a.t),0,1),dh=((b.heading-a.heading+Math.PI*3)%(Math.PI*2))-Math.PI
  return {x:a.x+(b.x-a.x)*f,y:a.y+(b.y-a.y)*f,heading:(a.heading+dh*f)*180/Math.PI}
}
const fmt=(n)=>`${n.toFixed(2)} s`
function App(){
  const [field,setField]=useState({length:FIELD_MM,width:FIELD_MM,preset:'custom'})
  const [robot,setRobot]=useState(null)
  const [segments,setSegments]=useState([])
  const [selected,setSelected]=useState(-1)
  const [newPathType,setNewPathType]=useState('bezier')
  const [selectedPoint,setSelectedPoint]=useState('p3')
  const [obstacles,setObstacles]=useState([])
  const [selectedObstacle,setSelectedObstacle]=useState(-1)
  const [smartPoints,setSmartPoints]=useState([])
  const [routeObjective,setRouteObjective]=useState('distance')
  const [selectedSmartPoint,setSelectedSmartPoint]=useState(-1)
  const [image,setImage]=useState(null)
  const [view,setView]=useState('2d')
  const [camera,setCamera]=useState({x:0,y:0,zoom:1})
  const [playing,setPlaying]=useState(false)
  const [currentTime,setCurrentTime]=useState(0)
  const [showGrid,setShowGrid]=useState(true)
  const [showLabels,setShowLabels]=useState(true)
  const [showZones,setShowZones]=useState(true)
  const [showRobot,setShowRobot]=useState(true)
  const [showTelemetry,setShowTelemetry]=useState(true)
  const [showVirtualTrace,setShowVirtualTrace]=useState(true)
  const [tool,setTool]=useState('select')
  const [addZone,setAddZone]=useState(false)
  const [addSmartPoint,setAddSmartPoint]=useState(false)
  const [className,setClassName]=useState('BillyAuto')
  const [exportOpen,setExportOpen]=useState(false)
  const [planResult,setPlanResult]=useState(null)
  const [replayResult,setReplayResult]=useState(null)
  const [planStatus,setPlanStatus]=useState('Not simulated')
  const [telemetryLog,setTelemetryLog]=useState(null)
  const [traceComparison,setTraceComparison]=useState(null)
  const [statsRevision,setStatsRevision]=useState(0)
  const [playbackSpeed,setPlaybackSpeed]=useState(1)
  const [autosaveReady,setAutosaveReady]=useState(false)
  const projectFileRef=useRef(null)
  const telemetryFileRef=useRef(null)
  const plannerWorkerRef=useRef(null)
  const planRevisionRef=useRef(0)
  const replayRevisionRef=useRef(0)
  const historyRef=useRef({past:[],future:[],last:null,skip:false})
  const [toast,setToast]=useState('')
  const [drag,setDrag]=useState(null)
  const [rightOpen,setRightOpen]=useState(true)
  const [leftOpen,setLeftOpen]=useState(true)
  const svgRef=useRef(null)
  const canvasRef=useRef(null)
  const imageRef=useRef(null)
  const timerRef=useRef(0)
  const simTimeRef=useRef(0)
  const seg=segments[selected]||null
  const appSnapshot=()=>JSON.stringify({field,robot,segments,obstacles,smartPoints,className,image})
  const estimatedTime=useMemo(()=>segments.reduce((sum,s)=>sum+metrics(s).time,0),[segments])
  const totalTime=Math.max(planResult?.duration||estimatedTime,replayResult?.samples?.at(-1)?.t||0)
  const totalDistance=useMemo(()=>segments.reduce((sum,s)=>sum+metrics(s).length,0),[segments])
  const segmentDuration=(s,index)=>{const timing=planResult?.segmentTimings?.[index];return timing?timing.end-timing.start:metrics(s).time}
  const simPose=robot?(replayResult?.samples?.length?samplePose(replayResult.samples,currentTime):planResult?.samples?.length?samplePose(planResult.samples,currentTime):poseAtTime(segments,currentTime,robot)):{x:0,y:0,heading:0}
  const notify=(s)=>{setToast(s);window.clearTimeout(timerRef.current);timerRef.current=window.setTimeout(()=>setToast(''),2300)}
  useEffect(()=>{const h=historyRef.current,current=appSnapshot();if(h.skip){h.skip=false;h.last=current;return}if(h.last&&h.last!==current){h.past.push(h.last);h.past=h.past.slice(-40);h.future=[]}h.last=current},[field,robot,segments,obstacles,smartPoints,className,image])
  const restoreSnapshot=value=>{if(!value)return;const s=JSON.parse(value);historyRef.current.skip=true;setField(s.field);setRobot(s.robot);setSegments(s.segments);setObstacles(s.obstacles);setSmartPoints(s.smartPoints);setClassName(s.className);setImage(s.image);setSelected(-1);setSelectedObstacle(-1);setSelectedSmartPoint(-1)}
  const undo=()=>{const h=historyRef.current;if(!h.past.length)return;h.future.push(appSnapshot());restoreSnapshot(h.past.pop())}
  const redo=()=>{const h=historyRef.current;if(!h.future.length)return;h.past.push(appSnapshot());restoreSnapshot(h.future.pop())}
  useEffect(()=>{try{const raw=localStorage.getItem('billypath.project.autosave.v3');if(raw){const data=migrateProject(JSON.parse(raw));setField(data.field);setRobot(data.startPose?{...data.startPose,heading:data.startPose.heading*180/Math.PI}:null);setSegments(data.segments);setObstacles(data.obstacles);setSmartPoints(data.smartPoints);setImage(data.imageData||null);setClassName(data.name||'BillyAuto');if(data.imageData){const im=new Image();im.onload=()=>imageRef.current=im;im.src=data.imageData}}}catch{}finally{setAutosaveReady(true)}},[])
  useEffect(()=>{if(!autosaveReady)return;try{localStorage.setItem('billypath.project.autosave.v3',JSON.stringify({format:'billypath-project',schemaVersion:3,name:className,field,startPose:robot?{x:robot.x,y:robot.y,heading:(robot.heading||0)*Math.PI/180}:null,robot,robotProfile:{lengthMm:430,widthMm:380,profileId:'billydrive-v2.4-robot-1'},segments,obstacles,smartPoints,imageData:image,planner:{corridorMm:0,allowCornerRounding:false}}))}catch{}},[autosaveReady,field,robot,segments,obstacles,smartPoints,image,className])
  useEffect(()=>{const onKey=e=>{if(!(e.ctrlKey||e.metaKey))return;const tag=e.target?.tagName?.toLowerCase();if(['input','textarea','select'].includes(tag))return;if(e.key.toLowerCase()==='z'){e.preventDefault();e.shiftKey?redo():undo()}else if(e.key.toLowerCase()==='y'){e.preventDefault();redo()}};window.addEventListener('keydown',onKey);return()=>window.removeEventListener('keydown',onKey)},[field,robot,segments,obstacles,smartPoints,className,image])
  useEffect(()=>{
    const worker=new Worker(new URL('./core/planner.worker.js',import.meta.url),{type:'module'})
    plannerWorkerRef.current=worker
    worker.onmessage=event=>{if(event.data.type==='replay'){if(event.data.revision!==-replayRevisionRef.current)return;if(!event.data.error)setReplayResult(event.data.result);return}if(event.data.revision!==planRevisionRef.current)return;if(event.data.error){setPlanStatus(`Planner error: ${event.data.error}`);return}setPlanResult(event.data.result);setPlanStatus(event.data.result.status||'Rollout complete')}
    return()=>{worker.terminate();plannerWorkerRef.current=null}
  },[])
  useEffect(()=>{
    const worker=plannerWorkerRef.current,revision=++planRevisionRef.current
    setReplayResult(null)
    if(!worker||!robot||!segments.length){setPlanResult(null);setPlanStatus('Add a robot and steps to simulate');return}
    worker.postMessage({type:'cancel',revision:revision-1});setPlanResult(null);setPlanStatus('Checking bounded speed candidates…')
    const timer=window.setTimeout(()=>worker.postMessage({type:'plan',revision,project:{segments,startPose:{x:robot.x,y:robot.y,heading:(robot.heading||0)*Math.PI/180},robot:{lengthMm:430,widthMm:380,positionToleranceMm:12,headingToleranceRad:2*Math.PI/180},field,obstacles,voltage:12}}),180)
    return()=>{window.clearTimeout(timer);worker.postMessage({type:'cancel',revision})}
  },[segments,robot?.x,robot?.y,robot?.heading,field,obstacles])
  const worldToSvg=(p)=>{const k=900*camera.zoom/Math.max(field.width,field.length);return{x:500+((p.y-camera.y)*k),y:500-((p.x-camera.x)*k)}}
  const svgToWorld=(x,y)=>{const k=900*camera.zoom/Math.max(field.length,field.width);return{x:camera.x+(500-y)/k,y:camera.y+(x-500)/k}}
  const scale=900*camera.zoom/Math.max(field.length,field.width)
  const updateSegment=(i,patch)=>setSegments(old=>{
    const next=old.map((s,j)=>({...s,...(j===i?patch:{}),waypoints:(j===i&&patch.waypoints?patch.waypoints:s.waypoints)?.map(p=>({...p}))}))
    if(next[i]?.type==='turn')next[i].p3={...next[i].p0}
    if(next[i]?.type==='pose')next[i].headingMode='linear'
    // Enforce a continuous chain: each segment starts exactly at the previous endpoint.
    for(let j=1;j<next.length;j++){next[j].p0={...next[j-1].p3};if(next[j].type==='turn')next[j].p3={...next[j].p0};if(next[j].waypoints?.length)next[j].waypoints[0]={...next[j].p0}}
    if(next[i]?.waypoints?.length){next[i].waypoints[0]={...next[i].p0};next[i].waypoints[next[i].waypoints.length-1]={...next[i].p3}}
    return next
  })
  const updatePoint=(i,key,axis,value)=>{
    const n=Number(value);if(!Number.isFinite(n))return
    if(i===0&&(key==='p0'||key==='wp-0')&&robot)setRobot(r=>({...r,[axis]:n}))
    setSegments(old=>{
      const next=old.map(s=>({...s,p0:{...s.p0},p1:{...s.p1},p2:{...s.p2},p3:{...s.p3},center:{...s.center},waypoints:(s.waypoints||[]).map(p=>({...p}))}))
      if(key.startsWith('wp-')){const wi=Number(key.slice(3)),last=(next[i].waypoints?.length||1)-1;if(wi===0)next[i].p0[axis]=n;else if(wi===last)next[i].p3[axis]=n;else if(next[i].waypoints?.[wi])next[i].waypoints[wi][axis]=n}
      else if(next[i][key])next[i][key][axis]=n
      if(key==='p3'||(key.startsWith('wp-')&&Number(key.slice(3))===(next[i].waypoints?.length||0)-1)){if(next[i+1])next[i+1].p0={...next[i].p3}}
      if(i>0&&key==='p0')next[i-1].p3={...next[i].p0}
      for(let j=1;j<next.length;j++)next[j].p0={...next[j-1].p3}
      if(next[i].waypoints?.length){next[i].waypoints[0]={...next[i].p0};next[i].waypoints[next[i].waypoints.length-1]={...next[i].p3}}
      return next
    })
  }
  const createRobot=()=>{if(robot){notify('Robot đã được tạo');return}setRobot({x:-field.length/2+350,y:-field.width/2+350,heading:0});notify('Robot đã tạo · đặt vị trí bằng kéo thả hoặc nhập số')}
  const addPath=()=>{
    if(!robot){notify('Hãy tạo robot trước khi tạo path');return}
    const start=segments.length?segments[segments.length-1].p3:robot
    const s=newSegment(start,segments.length,newPathType)
    s.headingStart=segments.length?segments[segments.length-1].headingEnd:(robot.heading||0)
    s.headingEnd=(newPathType==='turn'||newPathType==='pose')?s.headingStart+90:s.headingStart
    if(newPathType==='turn')s.p3={...start}
    if(newPathType==='pose')s.headingMode='linear'
    if(s.waypoints?.length){s.waypoints[0]={...start};s.waypoints[s.waypoints.length-1]={...s.p3}}
    setSegments(old=>[...old,s]);setSelected(segments.length);setSelectedPoint('p3');setCurrentTime(totalTime);setPlaying(false)
  }
  const deletePath=()=>{if(selected<0)return;setSegments(old=>{const next=old.filter((_,i)=>i!==selected).map(s=>({...s,p0:{...s.p0},p1:{...s.p1},p2:{...s.p2},p3:{...s.p3},waypoints:(s.waypoints||[]).map(p=>({...p}))}));if(next.length&&robot){next[0].p0={x:robot.x,y:robot.y};if(next[0].waypoints?.length)next[0].waypoints[0]={...next[0].p0}}for(let i=1;i<next.length;i++){next[i].p0={...next[i-1].p3};if(next[i].waypoints?.length)next[i].waypoints[0]={...next[i].p0}}return next});setSelected(Math.max(-1,selected-1));setCurrentTime(0)}
  const movePath=delta=>{const to=selected+delta;if(selected<0||to<0||to>=segments.length)return;setSegments(old=>{const next=[...old],moved=next.splice(selected,1)[0];next.splice(to,0,moved);for(let i=0;i<next.length;i++){const start=i===0?(robot||next[i].p0):next[i-1].p3;next[i]={...next[i],p0:{x:start.x,y:start.y},waypoints:next[i].waypoints?.map(p=>({...p}))};if(next[i].waypoints?.length)next[i].waypoints[0]={...next[i].p0};if(next[i].type==='turn')next[i].p3={...next[i].p0}}return next});setSelected(to);setCurrentTime(0);notify(`Đã chuyển ${seg.name} ${delta<0?'lên trước':'xuống sau'}`)}
  const removeObstacle=index=>{setObstacles(old=>old.filter((_,i)=>i!==index));setSelectedObstacle(-1);notify('Đã xóa vùng cấm')}
  const moveObstacle=delta=>{const to=selectedObstacle+delta;if(selectedObstacle<0||to<0||to>=obstacles.length)return;setObstacles(old=>{const next=[...old],item=next.splice(selectedObstacle,1)[0];next.splice(to,0,item);return next});setSelectedObstacle(to)}
  const addActionMarker=()=>{if(selected<0)return;setSegments(old=>old.map((s,i)=>i===selected?{...s,actions:[...(s.actions||[]),{id:uid(),type:'hook',name:`onAction${(s.actions||[]).length+1}`}]}:s));notify('Đã thêm hook action sau segment này')}
  const updateActionMarker=(actionId,name)=>setSegments(old=>old.map((s,i)=>i===selected?{...s,actions:(s.actions||[]).map(a=>a.id===actionId?{...a,name}:a)}:s))
  const removeActionMarker=(actionId)=>setSegments(old=>old.map((s,i)=>i===selected?{...s,actions:(s.actions||[]).filter(a=>a.id!==actionId)}:s))
  const onImage=(e)=>{const f=e.target.files?.[0];if(!f)return;const reader=new FileReader();reader.onload=()=>{const data=String(reader.result);setImage(data);const im=new Image();im.onload=()=>imageRef.current=im;im.src=data};reader.readAsDataURL(f)}
  const setPreset=(preset)=>{
    setField({length:FIELD_MM,width:FIELD_MM,preset})
    setSegments([]);setSmartPoints([]);setSelectedSmartPoint(-1);setSelected(-1);setCurrentTime(0);setPlaying(false)
    notify(`${preset==='decode'?'DECODE':preset==='biobuzz'?'BIOBUZZ':'Custom'} field loaded`)
  }
  const svgPoint=(e)=>{
    const svg=svgRef.current,pt=svg.createSVGPoint();pt.x=e.clientX;pt.y=e.clientY
    const q=pt.matrixTransform(svg.getScreenCTM().inverse())
    return svgToWorld(q.x,q.y)
  }
  useEffect(()=>{
    const canvas=canvasRef.current
    if(!canvas||view!=='2d')return
    const onWheel=e=>{
      const svg=svgRef.current,matrix=svg?.getScreenCTM()
      if(!matrix)return
      e.preventDefault()
      const point=svg.createSVGPoint();point.x=e.clientX;point.y=e.clientY
      const anchor=point.matrixTransform(matrix.inverse())
      setCamera(current=>zoomCameraAt(current,field,anchor,e.deltaY,e.deltaMode,canvas.clientHeight))
    }
    canvas.addEventListener('wheel',onWheel,{passive:false})
    return()=>canvas.removeEventListener('wheel',onWheel)
  },[view,field])
  const onDown=(e)=>{
    if(!svgRef.current)return
    const p=svgPoint(e),target=e.target
    if(addZone){setObstacles(old=>[...old,{id:uid(),name:`Zone ${old.length+1}`,x:p.x,y:p.y,length:420,width:420}]);setSelectedObstacle(obstacles.length);setSelected(-1);setSelectedSmartPoint(-1);setAddZone(false);notify('Vùng cấm hình chữ nhật đã được thêm');return}
    if(addSmartPoint){setSmartPoints(old=>[...old,{id:uid(),name:`Smart Point ${old.length+1}`,x:p.x,y:p.y}]);setSelectedSmartPoint(smartPoints.length);setSelectedObstacle(-1);setAddSmartPoint(false);notify('Đã thêm Smart Point · kéo để chỉnh vị trí');return}
    if(tool==='pan'){setDrag({kind:'pan',start:p,camera:{...camera}});e.currentTarget.setPointerCapture(e.pointerId);return}
    if(target.dataset.smartPoint!==undefined){const index=Number(target.dataset.smartPoint);setSelectedSmartPoint(index);setSelectedObstacle(-1);setDrag({kind:'smartPoint',index});e.currentTarget.setPointerCapture(e.pointerId);return}
    if(target.dataset.robot==='true'){setDrag({kind:'robot'});e.currentTarget.setPointerCapture(e.pointerId);return}
    if(target.dataset.obstacle!==undefined){const index=Number(target.dataset.obstacle);setSelectedObstacle(index);setSelected(-1);setSelectedSmartPoint(-1);setDrag({kind:'obstacle',index});e.currentTarget.setPointerCapture(e.pointerId);return}
    if(target.dataset.resizeLength!==undefined||target.dataset.resizeWidth!==undefined){const index=Number(target.dataset.resizeLength??target.dataset.resizeWidth);setSelectedObstacle(index);setSelected(-1);setSelectedSmartPoint(-1);setDrag({kind:target.dataset.resizeLength!==undefined?'resizeLength':'resizeWidth',index});e.currentTarget.setPointerCapture(e.pointerId);return}
    if(target.dataset.point&&selected>=0){setSelectedPoint(target.dataset.point);setDrag({kind:'point',key:target.dataset.point,index:selected});e.currentTarget.setPointerCapture(e.pointerId);return}
    if(target.dataset.segment!==undefined){setSelected(Number(target.dataset.segment));setSelectedObstacle(-1);setSelectedSmartPoint(-1);return}

  }
  const onMove=(e)=>{
    if(!drag)return
    if(drag.kind==='pan'){const svg=svgRef.current,pt=svg.createSVGPoint();pt.x=e.clientX;pt.y=e.clientY;const q=pt.matrixTransform(svg.getScreenCTM().inverse()),p=screenToWorld(q,drag.camera,field);setCamera({...drag.camera,x:drag.camera.x+drag.start.x-p.x,y:drag.camera.y+drag.start.y-p.y});return}
    const p=svgPoint(e)
    if(drag.kind==='robot')setRobot(r=>({...r,x:p.x,y:p.y}))
    if(drag.kind==='smartPoint')setSmartPoints(old=>old.map((point,i)=>i===drag.index?{...point,x:p.x,y:p.y}:point))
    if(drag.kind==='point')updatePoint(drag.index,drag.key,'x',p.x),updatePoint(drag.index,drag.key,'y',p.y)
    if(drag.kind==='obstacle')setObstacles(old=>old.map((o,i)=>i===drag.index?{...o,x:p.x,y:p.y}:o))
    if(drag.kind==='resizeLength')setObstacles(old=>old.map((o,i)=>i===drag.index?{...o,length:Math.max(100,Math.round(Math.abs(p.x-o.x)*2))}:o))
    if(drag.kind==='resizeWidth')setObstacles(old=>old.map((o,i)=>i===drag.index?{...o,width:Math.max(100,Math.round(Math.abs(p.y-o.y)*2))}:o))
  }
  const seek=(t)=>{const n=clamp(Number(t),0,totalTime||0);simTimeRef.current=n;setPlaying(false);setCurrentTime(n)}
  const play=()=>{if(!robot||!segments.length){notify('Tạo robot và ít nhất một path để simulate');return}if(playing){setPlaying(false);return}const start=currentTime>=totalTime?0:currentTime;simTimeRef.current=start;setCurrentTime(start);setPlaying(true)}
  useEffect(()=>{
    if(!playing)return
    let raf,last=performance.now()
    const tick=now=>{
      const dt=(now-last)/1000;last=now
      simTimeRef.current=Math.min(totalTime,simTimeRef.current+dt*playbackSpeed)
      setCurrentTime(simTimeRef.current)
      if(simTimeRef.current>=totalTime){setPlaying(false);return}
      raf=requestAnimationFrame(tick)
    }
    raf=requestAnimationFrame(tick);return()=>cancelAnimationFrame(raf)
  },[playing,totalTime,playbackSpeed])
  useEffect(()=>{simTimeRef.current=currentTime;if(currentTime>totalTime){simTimeRef.current=totalTime;setCurrentTime(totalTime)}},[totalTime,currentTime])
  useEffect(()=>{
    if(!robot||!segments.length)return
    setSegments(old=>{
      if(!old.length)return old
      if(Math.abs(old[0].p0.x-robot.x)<.01&&Math.abs(old[0].p0.y-robot.y)<.01)return old
      const next=old.map(s=>({...s,p0:{...s.p0},p1:{...s.p1},p2:{...s.p2},p3:{...s.p3},waypoints:s.waypoints?.map(p=>({...p}))}))
      next[0].p0={x:robot.x,y:robot.y}
      if(next[0].waypoints?.length)next[0].waypoints[0]={...next[0].p0}
      for(let i=1;i<next.length;i++){next[i].p0={...next[i-1].p3};if(next[i].waypoints?.length)next[i].waypoints[0]={...next[i].p0}}
      return next
    })
  },[robot?.x,robot?.y])
  const javaResult=robot?generateJava(segments,{x:robot.x,y:robot.y,heading:(robot.heading||0)*Math.PI/180},className):{code:'',errors:[],warnings:[]}
  const code=javaResult.code
  const copyCode=async()=>{await navigator.clipboard.writeText(code);notify('Đã copy Java code')}
  const downloadStats=()=>{const blob=new Blob([exportLocalStats()],{type:'application/json'}),url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download='billypath-measured-stats.json';a.click();URL.revokeObjectURL(url)}
  const downloadCode=()=>{const blob=new Blob([code],{type:'text/x-java'}),url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download=`${className||'BillyAuto'}.java`;a.click();URL.revokeObjectURL(url);notify('Đã export Java')}
  const saveProject=()=>{const startPose=robot?{x:robot.x,y:robot.y,heading:(robot.heading||0)*Math.PI/180}:null;const data={format:'billypath-project',schemaVersion:3,version:3,name:className,field,startPose,robot,robotProfile:{lengthMm:430,widthMm:380,profileId:'billydrive-v2.4-robot-1'},segments,obstacles,smartPoints,className,imageData:image||null,planner:{corridorMm:0,allowCornerRounding:false},metadata:{savedAt:new Date().toISOString()}};const blob=new Blob([JSON.stringify(data,null,2)],{type:'application/json'}),url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download=`${className||'BillyPath'}.billypath.json`;a.click();URL.revokeObjectURL(url);notify('Đã lưu project để mở và chỉnh sửa sau')}
  const openProject=async e=>{const file=e.target.files?.[0];if(!file)return;try{const raw=JSON.parse(await file.text()),data=migrateProject(raw);setField(data.field);setRobot(raw.startPose?{...data.startPose,heading:data.startPose.heading*180/Math.PI}:raw.robot||null);setSegments(data.segments);setObstacles(data.obstacles);setSmartPoints(data.smartPoints);setImage(data.imageData||null);if(data.imageData){const im=new Image();im.onload=()=>imageRef.current=im;im.src=data.imageData}else imageRef.current=null;setClassName(raw.className||data.name||'BillyAuto');setSelected(-1);setSelectedObstacle(-1);setSelectedSmartPoint(-1);setAddZone(false);setAddSmartPoint(false);setCurrentTime(0);setPlaying(false);notify('Đã mở project · có thể tiếp tục chỉnh sửa')}catch(err){notify(`Không mở được file: ${err.message}`)}e.target.value=''}
  const importTelemetry=async e=>{const file=e.target.files?.[0];if(!file)return;try{const log=await parseTelemetryFile(file);setTelemetryLog(log);setReplayResult(null);const hasMotors=log.samples.some(sample=>sample.motorPowers);if(hasMotors){const revision=++replayRevisionRef.current;plannerWorkerRef.current?.postMessage({type:'replay',revision:-revision,log})}const comparison=!hasMotors&&planResult?.samples?.length?compareTrace(log,planResult.samples):null;setTraceComparison(comparison);if(comparison&&robot){const saved=addCompletedRun(log,comparison,{segments,robot:{profileId:'billydrive-v2.4-robot-1'},startPose:{x:robot.x,y:robot.y,heading:(robot.heading||0)*Math.PI/180}});setStatsRevision(v=>v+1);notify(saved.accepted?`Measured ${log.outcome} log loaded · ${comparison.count} aligned samples`:saved.reason)}else notify(`${log.source} ${log.outcome} log loaded · ${log.samples.length} samples${hasMotors?' · motor replay started':''}`)}catch(err){notify(`Log not imported: ${err.message}`)}e.target.value=''}
  useEffect(()=>{const reference=replayResult?.samples?.length?replayResult.samples:planResult?.samples;if(telemetryLog&&reference?.length){const comparison=compareTrace(telemetryLog,reference);setTraceComparison(comparison);if(robot&&telemetryLog.source==='measured'&&telemetryLog.outcome==='completed'){const saved=addCompletedRun(telemetryLog,comparison,{segments,robot:{profileId:'billydrive-v2.4-robot-1'},startPose:{x:robot.x,y:robot.y,heading:(robot.heading||0)*Math.PI/180}});if(saved.accepted)setStatsRevision(v=>v+1)} }},[planResult,replayResult])
  const activeSegmentIndex=()=>{if(!replayResult&&planResult?.segmentTimings?.length){const timing=planResult.segmentTimings.find(item=>currentTime<=item.end);return timing?.segmentIndex??segments.length-1}let t=currentTime;for(let i=0;i<segments.length;i++){const d=metrics(segments[i]).time;if(t<=d)return i;t-=d}return Math.max(0,segments.length-1)}
  const activeIndex=activeSegmentIndex()
  const addObstacle=()=>{if(!robot){notify('Tạo robot trước');return}setAddSmartPoint(false);setAddZone(true);setTool('select')}
  const beginAddSmartPoint=()=>{if(!robot){notify('Tạo robot trước');return}setAddSmartPoint(true);setAddZone(false);setTool('select');notify('Bấm vào field để đặt Smart Point')}
  const removeSmartPoint=index=>{setSmartPoints(old=>old.filter((_,i)=>i!==index));setSelectedSmartPoint(-1)}
  const moveSmartPoint=delta=>{const to=selectedSmartPoint+delta;if(selectedSmartPoint<0||to<0||to>=smartPoints.length)return;setSmartPoints(old=>{const next=[...old],item=next.splice(selectedSmartPoint,1)[0];next.splice(to,0,item);return next});setSelectedSmartPoint(to)}
  const optimize=()=>{
    if(!robot){notify('Tạo robot trước');return}
    if(!smartPoints.length){notify('Thêm ít nhất một Smart Point trên field trước');return}
    if(seg&&['turn','wait','action'].includes(seg.type)){notify('Hãy chọn path di chuyển hoặc bỏ chọn path trước');return}
    const start=selected>=0?seg.p0:segments.length?segments[segments.length-1].p3:robot
    const heading=selected>=0?seg.headingStart:segments.at(-1)?.headingEnd??robot.heading??0
    const result=createSmartRoute(start,smartPoints,obstacles,field,{objective:routeObjective,maxVelocity:seg?.maxVelocity||250,maxAcceleration:seg?.maxAcceleration||450,headingMode:seg?.headingMode||'constant',headingStart:heading,headingEnd:seg?.headingEnd??heading,maxAngularVelocity:seg?.maxAngularVelocity||180})
    if(result.error){notify(result.error);return}
    const autoSegment={...newSegment(start,selected>=0?selected:segments.length,'smart'),...(selected>=0?seg:{}),...result.step,name:'Smart Route'}
    if(selected>=0)updateSegment(selected,autoSegment)
    else {setSegments(old=>[...old,autoSegment]);setSelected(segments.length)}
    setSelectedObstacle(-1);setSelectedSmartPoint(-1);setCurrentTime(0);setPlaying(false)
    notify(`Đã tạo đường ${routeObjective==='distance'?'ngắn nhất':'nhanh nhất trong các phương án đã xét'} · ${(result.metric.length/10).toFixed(1)} cm · ~${result.metric.time.toFixed(2)} s${result.step.smartCurve?' · có đường cong':''}`)
  }

  const fieldDecoration=()=>{
    const items=[]
    if(field.preset==='decode'){
      // Approximate schematic of field elements, not a replacement for official CAD.
      items.push(<g key="decode"><rect x="390" y="410" width="220" height="180" rx="18" fill="#777b86" opacity=".28" stroke="#b7bbc4" strokeWidth="3"/><text x="500" y="505" textAnchor="middle" fill="#e8e8ec" fontSize="20">OBELISK</text><rect x="65" y="80" width="150" height="95" rx="10" fill="#2563eb" opacity=".55"/><text x="140" y="135" fill="white" fontSize="16" textAnchor="middle">BLUE GOAL</text><rect x="785" y="825" width="150" height="95" rx="10" fill="#dc3545" opacity=".55"/><text x="860" y="880" fill="white" fontSize="16" textAnchor="middle">RED GOAL</text><rect x="40" y="770" width="170" height="150" fill="#2563eb" opacity=".13" stroke="#60a5fa" strokeWidth="3"/><rect x="790" y="80" width="170" height="150" fill="#dc3545" opacity=".13" stroke="#fb7185" strokeWidth="3"/><text x="125" y="850" fill="#93c5fd" textAnchor="middle" fontSize="15">BLUE BASE</text><text x="875" y="150" fill="#fda4af" textAnchor="middle" fontSize="15">RED BASE</text></g>)
    } else if(field.preset==='biobuzz'){
      items.push(<g key="bio"><rect x="350" y="390" width="300" height="220" rx="16" fill="#777b86" opacity=".25" stroke="#b7bbc4" strokeWidth="3"/><text x="500" y="500" fill="#e8e8ec" textAnchor="middle" fontSize="20">HIVE FRAME</text>{[[110,110],[890,110],[110,890],[890,890]].map(([x,y],i)=><g key={i}><circle cx={x} cy={y} r="48" fill="#eab308" opacity=".18" stroke="#facc15" strokeWidth="5"/><text x={x} y={y+6} fill="#fde68a" textAnchor="middle" fontSize="15">FLOWER</text></g>)}<rect x="0" y="390" width="75" height="220" fill="#2563eb" opacity=".22"/><rect x="925" y="390" width="75" height="220" fill="#dc3545" opacity=".22"/><text x="38" y="510" fill="#93c5fd" fontSize="13" textAnchor="middle" transform="rotate(-90 38 510)">BLUE LOADING</text><text x="963" y="510" fill="#fda4af" fontSize="13" textAnchor="middle" transform="rotate(90 963 510)">RED LOADING</text></g>)
    }
    return items
  }
  const fieldTiles=Array.from({length:5},(_,i)=><g key={i}><line x1={(i+1)*1000/6} y1="0" x2={(i+1)*1000/6} y2="1000" stroke="rgba(255,255,255,.10)" strokeDasharray="5 5"/><line x1="0" y1={(i+1)*1000/6} x2="1000" y2={(i+1)*1000/6} stroke="rgba(255,255,255,.10)" strokeDasharray="5 5"/></g>)
  const handle=(p)=>worldToSvg(p)
  const currentPose=robot?simPose:null
  return <div className="app-shell">
    <header className="topbar">
      <div className="brand"><div className="brand-mark"><Route size={19}/></div><div><div className="brand-name">BILLYPATH <span>STUDIO</span></div><div className="brand-sub">FTC AUTONOMOUS PATH DESIGNER</div></div></div>
      <div className="top-center"><span className="status-dot"/><span>{robot?'Virtual robot ready':'No virtual robot'}</span><span className="top-divider"/><span>{field.preset.toUpperCase()} · {Math.round(field.length)} × {Math.round(field.width)} mm</span></div>
      <div className="top-actions"><input ref={projectFileRef} type="file" accept=".json,.billypath.json,application/json" hidden onChange={openProject}/><input ref={telemetryFileRef} type="file" accept=".json,.csv,application/json,text/csv" hidden onChange={importTelemetry}/><button className="btn ghost" onClick={()=>telemetryFileRef.current?.click()}>Import log</button><button className="btn ghost" onClick={()=>projectFileRef.current?.click()}><FolderOpen size={14}/> Open</button><button className="btn ghost" onClick={saveProject}><Download size={14}/> Save project</button><button className="btn ghost" onClick={()=>{setRobot(null);setSegments([]);setSelected(-1);setObstacles([]);setSmartPoints([]);setSelectedSmartPoint(-1);setAddZone(false);setAddSmartPoint(false);setCurrentTime(0);setPlaying(false);notify('Project đã reset')}}><Plus size={14}/> New</button><button className="btn primary" disabled={!robot||!segments.length} onClick={()=>setExportOpen(true)}><Code2 size={14}/> Export Java</button></div>
    </header>
    <div className="workspace">
      <aside className={`left-panel ${leftOpen?'':'collapsed'}`}>
        <div className="panel-heading"><span>PROJECT & FIELD</span><button className="icon-btn panel-collapse" onClick={()=>setLeftOpen(v=>!v)}><ChevronLeft size={15}/></button></div>
        <div className="project-card"><div className="project-icon"><Bot size={18}/></div><div className="project-info"><b>FTC Autonomous</b><small>BillyDriveLib v2.4 · Shadow simulation</small></div><span className="live-dot"/></div>
        <div className="section-label">ROBOT · REQUIRED FIRST</div>
        <button className="wide-action" onClick={createRobot}><Bot size={15}/>{robot?'Robot created':'Create robot'}{robot?<span className="checkmark">✓</span>:<Plus size={14}/>}</button>
        {robot&&<div className="field-grid"><label>X <input type="number" value={robot.x.toFixed(0)} onChange={e=>setRobot({...robot,x:Number(e.target.value)})}/><small>mm</small></label><label>Y <input type="number" value={robot.y.toFixed(0)} onChange={e=>setRobot({...robot,y:Number(e.target.value)})}/><small>mm</small></label><label className="full">Heading <input type="number" value={robot.heading} onChange={e=>setRobot({...robot,heading:Number(e.target.value)})}/><small>°</small></label></div>}
        <div className="section-label">FIELD PRESETS</div>
        <select className="preset-select" value={field.preset} onChange={e=>setPreset(e.target.value)}><option value="custom">Custom field</option><option value="decode">FTC DECODE 2025–26</option><option value="biobuzz">FTC BIOBUZZ 2026–27</option></select>
        {field.preset!=='custom'&&<div className="preset-note">Schematic layout for path planning, not official CAD geometry. Verify exact element positions with FIRST field drawings.</div>}
        <label className="upload-field"><ImagePlus size={16}/><span><b>Upload field image</b><small>PNG / JPG background</small></span><Upload size={14}/><input type="file" accept="image/*" onChange={onImage}/></label>
        <div className="field-grid"><label>Length <input type="number" value={field.length} onChange={e=>setField({...field,length:Math.max(500,Number(e.target.value))})}/><small>mm</small></label><label>Width <input type="number" value={field.width} onChange={e=>setField({...field,width:Math.max(500,Number(e.target.value))})}/><small>mm</small></label></div>
        <div className="section-label">PATH TOOLS</div>
        <select className="preset-select movement-select" value={newPathType} onChange={e=>setNewPathType(e.target.value)} disabled={!robot}>{MOVEMENT_TYPES.map(t=><option key={t.value} value={t.value}>{t.label} · {t.description}</option>)}</select>
        <button className="wide-action" disabled={!robot} onClick={addPath}><Plus size={15}/> Add {MOVEMENT_TYPES.find(t=>t.value===newPathType)?.label}</button>
        <select className="preset-select" aria-label="Smart Route objective" value={routeObjective} onChange={e=>setRouteObjective(e.target.value)}><option value="distance">Smart Point / Shortest distance</option><option value="time">Smart Point / Fastest / safe curves</option></select><div className="tool-list"><button className={tool==='select'?'tool active':'tool'} onClick={()=>setTool('select')}><MousePointer2 size={15}/> Select / drag</button><button className={tool==='pan'?'tool active':'tool'} onClick={()=>setTool('pan')}><Crosshair size={15}/> Pan field</button><button className="tool" disabled={!robot} onClick={addObstacle}><Square size={15}/> Add no-go zone <Plus size={13}/></button><button className="tool" disabled={!robot} onClick={beginAddSmartPoint}><Crosshair size={15}/> Add Smart Point <Plus size={13}/></button><button className="tool" disabled={!smartPoints.length} onClick={optimize}><WandSparkles size={15}/> Auto create path</button></div>
        <div className="section-label">DISPLAY</div><div className="toggle-row"><span><Grid3X3 size={14}/> Grid</span><button className={`switch ${showGrid?'on':''}`} onClick={()=>setShowGrid(!showGrid)}/></div><div className="toggle-row"><span><Eye size={14}/> Path labels</span><button className={`switch ${showLabels?'on':''}`} onClick={()=>setShowLabels(!showLabels)}/></div><div className="toggle-row"><span><Square size={14}/> No-go zones</span><button className={`switch ${showZones?'on':''}`} onClick={()=>setShowZones(!showZones)}/></div><div className="toggle-row"><span><Bot size={14}/> Robot footprint</span><button className={`switch ${showRobot?'on':''}`} onClick={()=>setShowRobot(!showRobot)}/></div><div className="toggle-row"><span><Route size={14}/> Virtual trace</span><button className={`switch ${showVirtualTrace?'on':''}`} onClick={()=>setShowVirtualTrace(!showVirtualTrace)}/></div><div className="toggle-row"><span><Eye size={14}/> Imported trace</span><button className={`switch ${showTelemetry?'on':''}`} onClick={()=>setShowTelemetry(!showTelemetry)}/></div>
        <div className="left-footer">BillyPath Studio <span>v0.7</span></div>
      </aside>
      <main className="main-area">
        <div className="canvas-toolbar"><div className="view-tabs"><button className={view==='2d'?'selected':''} onClick={()=>setView('2d')}><Grid3X3 size={14}/> 2D Field</button><button className={view==='3d'?'selected':''} onClick={()=>setView('3d')}><Box size={14}/> 3D Preview</button></div><div className="canvas-tools"><span className="coord-readout">+X FORWARD <i/> +Y RIGHT</span><button className="icon-btn" onClick={()=>setCamera({x:0,y:0,zoom:1})} title="Fit field">Fit</button><button className="icon-btn" onClick={()=>{setCurrentTime(0);setPlaying(false)}} title="Reset simulation"><RotateCcw size={14}/></button></div></div>
        <div className="canvas-wrap" ref={canvasRef}>
          {view==='2d'?<svg ref={svgRef} className="field-svg" viewBox="0 0 1000 1000" preserveAspectRatio="xMidYMid meet" onPointerDown={onDown} onPointerMove={onMove} onPointerUp={()=>setDrag(null)} onPointerCancel={()=>setDrag(null)}>
            <defs><clipPath id="fieldClip"><rect x="0" y="0" width="1000" height="1000"/></clipPath></defs>
            <rect width="1000" height="1000" fill="#202228"/>
            {image&&<image href={image} x="0" y="0" width="1000" height="1000" opacity=".65" preserveAspectRatio="none"/>}
            {field.preset!=='custom'&&<g opacity=".8">{fieldDecoration()}</g>}
            {showGrid&&<g>{fieldTiles}</g>}
            <rect x="4" y="4" width="992" height="992" fill="none" stroke="#8b8e98" strokeWidth="8"/>
            {showZones&&obstacles.map((o,i)=>{const p=worldToSvg(o),length=(o.length||o.size||420)*scale,width=(o.width||o.size||420)*scale,active=selectedObstacle===i;return <g key={o.id}><rect data-obstacle={i} x={p.x-width/2} y={p.y-length/2} width={width} height={length} fill="#e34450" fillOpacity={active?'.34':'.24'} stroke={active?'#fff':'#ff5b66'} strokeWidth="3" rx="2"/><circle data-resize-length={i} cx={p.x} cy={p.y-length/2} r="8" fill="#ff727b" stroke="#fff" strokeWidth="2"/><circle data-resize-width={i} cx={p.x+width/2} cy={p.y} r="8" fill="#ff727b" stroke="#fff" strokeWidth="2"/><text x={p.x} y={p.y-length/2-10} textAnchor="middle" fill="#ffb3b8" fontSize="18">{o.name||`Zone ${i+1}`} · {Math.round(o.length||o.size||420)} × {Math.round(o.width||o.size||420)} mm</text></g>})}
            {showVirtualTrace&&(replayResult?.samples?.length||planResult?.samples?.length)>1&&<path d={(replayResult?.samples?.length?replayResult.samples:planResult.samples).filter(sample=>sample.t<=currentTime).map((sample,i)=>{const p=worldToSvg(sample);return `${i?'L':'M'}${p.x},${p.y}`}).join(' ')} fill="none" stroke={replayResult?'#ffc26f':'#ffad5c'} strokeWidth="5" opacity=".92" pointerEvents="none"/>}
            {showTelemetry&&telemetryLog?.samples?.length>1&&<path d={telemetryLog.samples.map((sample,i)=>{const p=worldToSvg(sample);return `${i?'L':'M'}${p.x},${p.y}`}).join(' ')} fill="none" stroke={telemetryLog.source==='measured'?'#55e6c1':'#b79cff'} strokeWidth="4" strokeDasharray="7 5" opacity=".92" pointerEvents="none"/>}
            {segments.map((s,i)=>{
              const pts=samples(s,70).map(worldToSvg),d=pts.map((p,j)=>`${j?'L':'M'}${p.x},${p.y}`).join(' '),active=i===selected
              const keys=s.type==='bezier'?['p0','p1','p2','p3']:s.type==='arc'?['p0','center','p3']:['linear','pose','turn'].includes(s.type)?['p0','p3']:(s.waypoints||[]).map((_,j)=>`wp-${j}`)
              const getPoint=k=>k.startsWith('wp-')?s.waypoints[Number(k.slice(3))]:s[k]
              return <g key={s.id}>
                <path d={d} fill="none" stroke={active?'#ff5964':'#ed7c83'} strokeWidth={active?7:4} strokeLinecap="round" strokeLinejoin="round" data-segment={i}/>
                {showLabels&&<text x={pts[0].x+15} y={pts[0].y-15} fill="#fff" fontSize="19" stroke="#17181d" strokeWidth="4" paintOrder="stroke">{s.name} · {s.type}</text>}
                {active&&<>{s.type==='bezier'&&<path d={`M${handle(s.p0).x},${handle(s.p0).y} L${handle(s.p1).x},${handle(s.p1).y} M${handle(s.p3).x},${handle(s.p3).y} L${handle(s.p2).x},${handle(s.p2).y}`} stroke="#ffc0c4" strokeDasharray="8 7" strokeWidth="2" fill="none"/>}
                  {s.type==='arc'&&<path d={`M${handle(s.p0).x},${handle(s.p0).y} L${handle(s.center).x},${handle(s.center).y} L${handle(s.p3).x},${handle(s.p3).y}`} stroke="#ffc0c4" strokeDasharray="8 7" strokeWidth="2" fill="none"/>}
                  {keys.map(k=>{const p=handle(getPoint(k)),endpoint=k==='p0'||k==='p3'||k==='wp-0'||k===`wp-${(s.waypoints||[]).length-1}`;return <circle key={k} data-point={k} cx={p.x} cy={p.y} r={endpoint?13:10} fill={selectedPoint===k?'#fff':endpoint?'#ff5964':'#ffc0c4'} stroke="#202228" strokeWidth="4"/>})}
                </>}
              </g>
            })}
            {smartPoints.map((p,i)=>{const q=worldToSvg(p),active=selectedSmartPoint===i;return <g key={p.id}><circle data-smart-point={i} cx={q.x} cy={q.y} r={active?17:13} fill={active?'#fff':'#55e6c1'} stroke="#102520" strokeWidth="5"/><text x={q.x+17} y={q.y-12} fill="#a9ffe7" fontSize="17" stroke="#17181d" strokeWidth="4" paintOrder="stroke">{p.name||`Smart Point ${i+1}`}</text></g>})}
            {showRobot&&robot&&<g transform={`translate(${handle(currentPose||robot).x} ${handle(currentPose||robot).y}) rotate(${-(currentPose||robot).heading||0})`}><rect data-robot="true" x={-380*scale/2} y={-430*scale/2} width={380*scale} height={430*scale} rx="4" fill="#f2f2f3" fillOpacity=".88" stroke="#e33b46" strokeWidth="4"/><path d={`M0 ${-430*scale/2-12} L-9 ${-430*scale/2+5} L9 ${-430*scale/2+5} Z`} fill="#e33b46"/><circle cx={-380*scale/2+10} cy={-430*scale/2+14} r="5" fill="#28292e"/><circle cx={380*scale/2-10} cy={-430*scale/2+14} r="5" fill="#28292e"/><circle cx={-380*scale/2+10} cy={430*scale/2-14} r="5" fill="#28292e"/><circle cx={380*scale/2-10} cy={430*scale/2-14} r="5" fill="#28292e"/></g>}
            {!robot&&<g><rect x="250" y="410" width="500" height="180" rx="18" fill="#292a31" stroke="#52545e" strokeDasharray="9 8"/><text x="500" y="480" fill="#f0f0f2" fontSize="30" textAnchor="middle">Create a robot first</text><text x="500" y="525" fill="#a1a3ad" fontSize="19" textAnchor="middle">Path tools unlock after placing your robot</text></g>}
            {addZone&&<text x="500" y="48" textAnchor="middle" fill="#ffb4b8" fontSize="20">Click field to place rectangular no-go zone</text>}{addSmartPoint&&<text x="500" y="48" textAnchor="middle" fill="#a9ffe7" fontSize="20">Click field to add Smart Point</text>}
          </svg>:<Scene3D segments={segments} robot={robot?currentPose:null} field={field} obstacles={obstacles}/>}
          <div className="canvas-legend"><span><i className="legend-line"/> Path</span><span><i className="legend-dot"/> Smart point</span><span><i className="legend-zone"/> No-go rectangle</span></div>
        </div>
        <div className="timeline-panel">
          <div className="timeline-head"><div className="timeline-title"><Clock3 size={15}/><b>SIMULATION TIMELINE</b><span className="muted">{segments.length} commands · {planStatus}</span></div><div className="timeline-controls"><button className="icon-btn" onClick={()=>{setPlaying(false);setCurrentTime(0)}}><RotateCcw size={14}/></button><button className="play-btn" disabled={!robot||!segments.length} onClick={play}>{playing?<Pause size={13}/>:<Play size={13} fill="currentColor"/>}{playing?'Pause':'Simulate'}</button><span className="time-total">{fmt(currentTime)} / {fmt(totalTime)}</span></div></div>
          <input className="timeline-slider" type="range" min="0" max={Math.max(.01,totalTime)} step=".01" value={Math.min(currentTime,totalTime)} onChange={e=>seek(e.target.value)} disabled={!segments.length}/>
          <div className="segment-row">{segments.map((s,i)=><button key={s.id} className={`segment-chip ${selected===i?'active':''} ${activeIndex===i?'playing':''}`} onClick={()=>{setSelected(i);setSelectedObstacle(-1);let t=0;for(let j=0;j<i;j++)t+=segmentDuration(segments[j],j);seek(t)}}><span className="segment-index">{String(i+1).padStart(2,'0')}</span><span>{s.name}</span><small>{s.type.toUpperCase()} · {fmt(segmentDuration(s,i))}</small></button>)}<button className="add-segment" disabled={!robot} onClick={addPath}><Plus size={15}/> Add path</button></div>
          <div className="timeline-foot"><span>0.00 s</span><span>{robot?`Robot: X ${currentPose.x.toFixed(0)} · Y ${currentPose.y.toFixed(0)} · θ ${currentPose.heading.toFixed(1)}°`:'Create a robot to begin'}{planResult&&` · ${planResult.feasible?'candidate feasible':'candidate infeasible'} · source model`}{traceComparison&&` · measured error ${traceComparison.positionMeanMm?.toFixed(1)??'—'} mm`}</span><label>Playback <select value={playbackSpeed} onChange={e=>setPlaybackSpeed(Number(e.target.value))}><option value="0.25">0.25×</option><option value="0.5">0.5×</option><option value="1">1×</option><option value="2">2×</option><option value="4">4×</option></select></label><span>{fmt(totalTime)}</span></div>
        </div>
      </main>
      <aside className={`right-panel ${rightOpen?'':'collapsed'}`}>
        <div className="inspector-head"><div><span className="section-kicker">INSPECTOR</span><h3>{selectedObstacle>=0&&obstacles[selectedObstacle]?'No-go zone settings':selectedSmartPoint>=0&&smartPoints[selectedSmartPoint]?'Smart Point settings':'Path settings'}</h3></div><button className="icon-btn panel-collapse" onClick={()=>setRightOpen(v=>!v)}><ChevronRight size={15}/></button></div>
        {selectedObstacle>=0&&obstacles[selectedObstacle]?<><div className="path-name"><Square size={15} color="#ff626c"/><input value={obstacles[selectedObstacle].name||`Zone ${selectedObstacle+1}`} onChange={e=>setObstacles(old=>old.map((o,i)=>i===selectedObstacle?{...o,name:e.target.value}:o))} aria-label="Zone name"/></div><div className="inspector-section"><div className="inspector-section-title">POSITION · MM</div><div className="field-grid"><label>X<input type="number" value={obstacles[selectedObstacle].x.toFixed(0)} onChange={e=>setObstacles(old=>old.map((o,i)=>i===selectedObstacle?{...o,x:Number(e.target.value)}:o))}/></label><label>Y<input type="number" value={obstacles[selectedObstacle].y.toFixed(0)} onChange={e=>setObstacles(old=>old.map((o,i)=>i===selectedObstacle?{...o,y:Number(e.target.value)}:o))}/></label></div><label className="range-label">Length · X <b>{Math.round(obstacles[selectedObstacle].length||obstacles[selectedObstacle].size||420)} mm</b></label><input className="range" type="range" min="100" max="2500" step="10" value={obstacles[selectedObstacle].length||obstacles[selectedObstacle].size||420} onChange={e=>setObstacles(old=>old.map((o,i)=>i===selectedObstacle?{...o,length:Number(e.target.value)}:o))}/><label className="range-label">Width · Y <b>{Math.round(obstacles[selectedObstacle].width||obstacles[selectedObstacle].size||420)} mm</b></label><input className="range" type="range" min="100" max="2500" step="10" value={obstacles[selectedObstacle].width||obstacles[selectedObstacle].size||420} onChange={e=>setObstacles(old=>old.map((o,i)=>i===selectedObstacle?{...o,width:Number(e.target.value)}:o))}/><div className="point-lock-note">Kéo nút trên để chỉnh chiều dài X, nút bên phải để chỉnh chiều rộng Y.</div><div className="tool-list"><button className="tool" disabled={selectedObstacle<=0} onClick={()=>moveObstacle(-1)}>↑ Move zone up</button><button className="tool" disabled={selectedObstacle>=obstacles.length-1} onClick={()=>moveObstacle(1)}>↓ Move zone down</button></div><button className="wide-outline danger" onClick={()=>removeObstacle(selectedObstacle)}><Trash2 size={14}/> Delete no-go zone</button></div></>:selectedSmartPoint>=0&&smartPoints[selectedSmartPoint]?<><div className="path-name"><Crosshair size={16} color="#55e6c1"/><input value={smartPoints[selectedSmartPoint].name||`Smart Point ${selectedSmartPoint+1}`} onChange={e=>setSmartPoints(old=>old.map((p,i)=>i===selectedSmartPoint?{...p,name:e.target.value}:p))} aria-label="Smart point name"/></div><div className="inspector-section"><div className="inspector-section-title">SMART POINT · MM</div><div className="field-grid"><label>X<input type="number" value={smartPoints[selectedSmartPoint].x.toFixed(0)} onChange={e=>setSmartPoints(old=>old.map((p,i)=>i===selectedSmartPoint?{...p,x:Number(e.target.value)}:p))}/></label><label>Y<input type="number" value={smartPoints[selectedSmartPoint].y.toFixed(0)} onChange={e=>setSmartPoints(old=>old.map((p,i)=>i===selectedSmartPoint?{...p,y:Number(e.target.value)}:p))}/></label></div><div className="tool-list"><button className="tool" disabled={selectedSmartPoint<=0} onClick={()=>moveSmartPoint(-1)}>↑ Move point up</button><button className="tool" disabled={selectedSmartPoint>=smartPoints.length-1} onClick={()=>moveSmartPoint(1)}>↓ Move point down</button></div><button className="wide-outline danger" onClick={()=>removeSmartPoint(selectedSmartPoint)}><Trash2 size={14}/> Delete Smart Point</button></div></>:seg?<><div className="path-name"><div className="path-color"/><input value={seg.name} onChange={e=>updateSegment(selected,{name:e.target.value})}/><span className="tiny-badge">{seg.type.toUpperCase()}</span></div><div className="inspector-section"><div className="inspector-section-title">MOVEMENT TYPE</div><select className="preset-select" value={seg.type} onChange={e=>updateSegment(selected,{type:e.target.value})}>{MOVEMENT_TYPES.map(t=><option key={t.value} value={t.value}>{t.label}</option>)}</select></div>
        <div className="inspector-section"><div className="inspector-section-title">{seg.type==='bezier'?'BEZIER CONTROL POINTS':seg.type==='linear'?'LINE ENDPOINTS':seg.type==='arc'?'ARC CONTROL':'WAYPOINTS'} <span>MM</span></div>
        {(seg.type==='turn'?[]:seg.type==='bezier'?['p0','p1','p2','p3']:['linear','pose'].includes(seg.type)?['p0','p3']:seg.type==='arc'?['p0','center','p3']:(seg.waypoints||[]).map((_,j)=>`wp-${j}`)).map(k=>{const p=k.startsWith('wp-')?seg.waypoints[Number(k.slice(3))]:seg[k];return <div className={`point-editor ${selectedPoint===k?'point-selected':''}`} key={k} onClick={()=>setSelectedPoint(k)}><div className="point-tag">{k.startsWith('wp-')?`W${Number(k.slice(3))+1}`:k.toUpperCase()}</div><div className="point-inputs"><label>X<input type="number" value={p.x.toFixed(0)} onChange={e=>updatePoint(selected,k,'x',e.target.value)}/></label><label>Y<input type="number" value={p.y.toFixed(0)} onChange={e=>updatePoint(selected,k,'y',e.target.value)}/></label></div></div>})}
        {(seg.type==='polyline'||seg.type==='spline'||seg.type==='smart')&&<button className="wide-outline" onClick={()=>{const w=[...(seg.waypoints||[])],last=w[w.length-1],prev=w[w.length-2]||w[0];w.splice(w.length-1,0,{x:(prev.x+last.x)/2,y:(prev.y+last.y)/2});updateSegment(selected,{waypoints:w})}}><Plus size={13}/> Add waypoint</button>}
        <div className="point-lock-note">{seg.type==='turn'?'Rotation is performed at the current robot position.':'Start point is linked to the robot or previous path endpoint. End point links to the next segment.'}</div></div>
        <div className="inspector-section"><div className="inspector-section-title">{seg.type==='turn'?'ROTATION TARGET':'ROBOT HEADING'}</div>{seg.type!=='turn'&&<select className="preset-select" value={seg.headingMode} onChange={e=>updateSegment(selected,{headingMode:e.target.value})}><option value="constant">Constant heading</option><option value="linear">Linear heading</option><option value="tangent">Tangent to path</option><option value="interpolated">Interpolated start → end</option></select>}{(seg.type==='turn'||seg.headingMode!=='tangent')&&<div className="field-grid"><label>Start °<input type="number" value={seg.headingStart} onChange={e=>updateSegment(selected,{headingStart:Number(e.target.value)})}/></label><label>End °<input type="number" value={seg.headingEnd} onChange={e=>updateSegment(selected,{headingEnd:Number(e.target.value)})}/></label></div>}</div>{seg.type==='turn'&&<div className="inspector-section"><div className="inspector-section-title">ROTATION CONSTRAINTS</div><label className="range-label">Max angular velocity <b>{seg.maxAngularVelocity||180} °/s</b></label><input className="range" type="range" min="30" max="720" step="10" value={seg.maxAngularVelocity||180} onChange={e=>updateSegment(selected,{maxAngularVelocity:Number(e.target.value)})}/><label className="range-label">Max angular acceleration <b>{seg.maxAngularAcceleration||360} °/s²</b></label><input className="range" type="range" min="60" max="1440" step="20" value={seg.maxAngularAcceleration||360} onChange={e=>updateSegment(selected,{maxAngularAcceleration:Number(e.target.value)})}/></div>}{seg.type!=='turn'&&<div className="inspector-section"><div className="inspector-section-title">MOTION CONSTRAINTS</div><label className="range-label">Max velocity <b>{seg.maxVelocity} mm/s</b></label><input className="range" type="range" min="50" max="1000" step="10" value={seg.maxVelocity} onChange={e=>updateSegment(selected,{maxVelocity:Number(e.target.value)})}/><label className="range-label">Max acceleration <b>{seg.maxAcceleration} mm/s²</b></label><input className="range" type="range" min="50" max="2000" step="25" value={seg.maxAcceleration} onChange={e=>updateSegment(selected,{maxAcceleration:Number(e.target.value)})}/></div>}<div className="inspector-section"><div className="inspector-section-title">ACTION MARKERS <span>AFTER THIS SEGMENT</span></div><button className="wide-outline" onClick={addActionMarker}><Plus size={13}/> Add action marker</button>{(seg.actions||[]).map((action,actionIndex)=><div className="action-marker-editor" key={action.id}><div className="action-marker-label">ACTION {actionIndex+1} · RUN AFTER SEGMENT</div><div className="action-marker-row"><input value={action.name} onChange={e=>updateActionMarker(action.id,e.target.value)} placeholder="onAction1"/><button className="icon-btn" title="Remove action" onClick={()=>removeActionMarker(action.id)}><Trash2 size={13}/></button></div><small>Export tạo lời gọi hàm và một method TODO bên ngoài runOpMode().</small></div>)}</div><div className="inspector-section"><div className="inspector-section-title">PATH ANALYSIS</div><div className="metric-grid"><div className="metric"><small>Path length</small><b>{(metrics(seg).length/10).toFixed(1)} <em>cm</em></b></div><div className="metric"><small>Estimated time</small><b>{segmentDuration(seg,selected).toFixed(2)} <em>s</em></b></div></div></div><div className="inspector-section"><button className="wide-outline" onClick={addPath}><Plus size={14}/> Continue from route end</button><div className="tool-list"><button className="tool" disabled={selected<=0} onClick={()=>movePath(-1)}>↑ Move path up</button><button className="tool" disabled={selected>=segments.length-1} onClick={()=>movePath(1)}>↓ Move path down</button></div><button className="wide-outline danger" onClick={deletePath}><Trash2 size={14}/> Delete path</button></div></>:<div className="empty-inspector"><Bot size={26}/><b>No path selected</b><span>Create a robot, then add a path. Select a segment to edit its Bezier points.</span></div>}
        <div className="right-summary"><div className="summary-top"><Route size={14}/> ROUTE SUMMARY</div><div className="summary-stat"><span>Total distance</span><b>{(totalDistance/10).toFixed(1)} cm</b></div><div className="summary-stat"><span>Estimated runtime</span><b className="red-text">{fmt(totalTime)}</b></div><div className="summary-stat"><span>Obstacles</span><b>{obstacles.length}</b></div><div className="summary-stat"><span>Completed measured sessions</span><b>{readLocalStats().runs.reduce((n,run)=>n+(run.completed||0),0)+statsRevision*0}</b></div><button className="wide-outline" onClick={downloadStats}>Export measured stats JSON</button></div>
      </aside>
    </div>
    {exportOpen&&<div className="modal-backdrop" onClick={()=>setExportOpen(false)}><div className="export-modal" onClick={e=>e.stopPropagation()}><div className="modal-head"><div><span className="section-kicker">CODE GENERATOR</span><h2>Export Java</h2><p>Generated for BillyDriveLib v2.4 · {segments.length} steps</p></div><button className="icon-btn" onClick={()=>setExportOpen(false)}>×</button></div><label className="export-name">OpMode class name<input value={className} onChange={e=>setClassName(e.target.value)}/></label>{javaResult.errors.length>0&&<div className="export-warning">Export blocked: {javaResult.errors.join(' · ')}</div>}{javaResult.warnings.map((warning,i)=><div className="export-warning" key={i}>{warning}</div>)}<div className="code-window"><div className="code-title"><Code2 size={14}/>{className||'BillyAuto'}.java <span>JAVA</span></div><pre>{code}</pre></div><div className="export-warning">Generated against the actual BillyDriveLib PathBuilder methods. The robot must physically start at the selected pose before resetPose(); web Active simulation does not apply a route to hardware.</div><div className="modal-actions"><button className="btn ghost" disabled={javaResult.errors.length>0} onClick={copyCode}><Copy size={14}/> Copy code</button><button className="btn primary" disabled={javaResult.errors.length>0} onClick={downloadCode}><Download size={14}/> Download .java</button></div></div></div>}
    {toast&&<div className="toast">{toast}</div>}
  </div>
}
export default App
