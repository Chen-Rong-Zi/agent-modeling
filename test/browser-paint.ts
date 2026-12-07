import assert from "node:assert/strict";
import { segments } from "./route-geometry.js";

type Point = {x:number;y:number};
type Box = {x:number;y:number;width:number;height:number};
interface Path {id:string;kind:string;d:string;flow:string;edge:string;stroke:number;marker:string;cuts:Box[]}
interface Capture {paths:Path[];marker:{width:number;height:number;refX:number;refY:number;units:string};context:Box|null;viewport:Box;decorations:Box[];screen:{a:number;d:number;e:number;f:number};ports:(Point & {radius:number})[]}
function clip(poly:Point[],box:Box):Point[]{
  let result=poly;
  for(const [axis,bound,sign] of [['x',box.x,1],['x',box.x+box.width,-1],['y',box.y,1],['y',box.y+box.height,-1]] as const){
    const input=result;result=[];
    for(let i=0;i<input.length;i++){
      const a=input[i]!,b=input[(i+1)%input.length]!,ain=(a[axis]-bound)*sign>=0,bin=(b[axis]-bound)*sign>=0;
      if(ain)result.push(a);
      if(ain!==bin){const t=(bound-a[axis])/(b[axis]-a[axis]);result.push({x:a.x+t*(b.x-a.x),y:a.y+t*(b.y-a.y)});}
    }
  }
  return result;
}
const area=(p:Point[])=>Math.abs(p.reduce((sum,a,i)=>{const b=p[(i+1)%p.length]!;return sum+a.x*b.y-b.x*a.y;},0))/2;
export async function inspectPaint(evaluate:(s:string)=>Promise<unknown>,name:string){
  const c=JSON.parse(String(await evaluate(`JSON.stringify((()=>{const svg=document.querySelector('#canvas'),t=svg.getScreenCTM(),m=svg.querySelector('marker'),context=document.querySelector('.context-label-background')??document.querySelector('.context-strip button'),rect=n=>{const b=n.getBoundingClientRect();return {x:b.x,y:b.y,width:b.width,height:b.height}};return {decorations:[...svg.querySelectorAll('text,.module-node>rect,.data-band>rect')].flatMap(n=>{const b=n.getBBox();if(n.tagName==='text')return [{x:b.x,y:b.y,width:b.width,height:b.height}];return [{x:b.x-2,y:b.y-2,width:b.width+4,height:4},{x:b.x-2,y:b.y+b.height-2,width:b.width+4,height:4},{x:b.x-2,y:b.y,width:4,height:b.height},{x:b.x+b.width-2,y:b.y,width:4,height:b.height}]}),viewport:rect(svg),screen:{a:t.a,d:t.d,e:t.e,f:t.f},context:context?rect(context):null,marker:{width:+(m?.getAttribute('markerWidth')??0),height:+(m?.getAttribute('markerHeight')??0),refX:+(m?.getAttribute('refX')??0),refY:+(m?.getAttribute('refY')??0),units:m?.getAttribute('markerUnits')??'strokeWidth'},ports:[...svg.querySelectorAll('circle.port,.route-junction')].map(n=>({x:+n.getAttribute('cx'),y:+n.getAttribute('cy'),radius:+n.getAttribute('r')+(parseFloat(getComputedStyle(n).strokeWidth)||0)/2})),paths:[...svg.querySelectorAll('[data-route-edge]')].map(n=>{const id=n.getAttribute('mask')?.match(/#([^)]*)/)?.[1];return {id:n.dataset.routeData,kind:n.getAttribute('class'),d:n.getAttribute('d'),flow:n.dataset.flow,edge:n.dataset.routeEdge,stroke:parseFloat(getComputedStyle(n).strokeWidth),marker:n.getAttribute('marker-end')??'',cuts:id?[...document.getElementById(id).querySelectorAll('path')].map(p=>{const b=p.getBBox(),w=parseFloat(getComputedStyle(p).strokeWidth);return {x:b.x,y:b.y-w/2,width:b.width,height:w}}):[]}})}})())`))) as Capture;
  const lines=c.paths.flatMap(p=>segments([p]).map(s=>({p,...s})));
  const visible=lines.flatMap(s=>{
    const vertical=s.x1===s.x2;let ranges=[[Math.min(vertical?s.y1:s.x1,vertical?s.y2:s.x2),Math.max(vertical?s.y1:s.x1,vertical?s.y2:s.x2)]];
    if(vertical)for(const cut of s.p.cuts)if(s.x1>=cut.x&&s.x1<=cut.x+cut.width){ranges=ranges.flatMap(([lo,hi])=>{if(hi!<=cut.y||lo!>=cut.y+cut.height)return [[lo!,hi!]];return [[lo!,Math.min(hi!,cut.y)],[Math.max(lo!,cut.y+cut.height),hi!]].filter(([a,b])=>b!>a!);});}
    return ranges.map(([lo,hi])=>({p:s.p,box:vertical?{x:s.x1-s.p.stroke/2,y:lo!,width:s.p.stroke,height:hi!-lo!}:{x:lo!,y:s.y1-s.p.stroke/2,width:hi!-lo!,height:s.p.stroke}}));
  });
  const arrows=lines.filter(s=>s.p.marker).map(s=>{
    const factor=c.marker.units==='strokeWidth'?s.p.stroke:1,w=c.marker.width*factor,h=c.marker.height*factor;
    const dx=Math.sign(s.x2-s.x1),dy=Math.sign(s.y2-s.y1);
    const transform=(x:number,y:number)=>({x:s.x2+(x-c.marker.refX/10*w)*dx-(y-c.marker.refY/10*h)*dy,y:s.y2+(x-c.marker.refX/10*w)*dy+(y-c.marker.refY/10*h)*dx});
    return {flow:s.p.flow,edge:s.p.edge,triangle:[transform(0,0),transform(w,h/2),transform(0,h)]};
  });
  const collisions=[];
  for(const arrow of arrows)for(const line of visible)if(arrow.flow!==line.p.flow&&area(clip(arrow.triangle,line.box))>1e-6)collisions.push({arrow,line});
  assert.deepEqual(collisions,[],`${name}: complete marker paint cannot touch a foreign visible stroke`);
  for(const [i,a] of arrows.entries())for(const b of arrows.slice(i+1))if(a.flow!==b.flow){
    const xs=b.triangle.map(p=>p.x),ys=b.triangle.map(p=>p.y);
    assert.ok(area(clip(a.triangle,{x:Math.min(...xs),y:Math.min(...ys),width:Math.max(...xs)-Math.min(...xs),height:Math.max(...ys)-Math.min(...ys)}))<1e-6,`${name}: foreign markers remain separate`);
  }
  for(const port of c.ports){
    const owners=new Set(lines.filter(l=>(l.x1===port.x&&l.y1===port.y)||(l.x2===port.x&&l.y2===port.y)).map(l=>l.p.flow));
    for(const line of visible)if(!owners.has(line.p.flow)){
      const dx=Math.max(line.box.x-port.x,0,port.x-line.box.x-line.box.width),dy=Math.max(line.box.y-port.y,0,port.y-line.box.y-line.box.height);
      assert.ok(dx*dx+dy*dy>=port.radius*port.radius,`${name}: unrelated port/node cannot touch a route ${line.p.edge}`);
    }
    for(const arrow of arrows)if(!owners.has(arrow.flow))assert.ok(area(clip(arrow.triangle,{x:port.x-port.radius,y:port.y-port.radius,width:port.radius*2,height:port.radius*2}))<1e-6,`${name}: marker cannot cover unrelated port/node`);
  }
  const contextHits=[];
  if(c.context){
    const screenBox=(b:Box)=>({x:b.x*c.screen.a+c.screen.e,y:b.y*c.screen.d+c.screen.f,width:b.width*c.screen.a,height:b.height*c.screen.d});
    const hit=(b:Box)=>{const x=Math.max(b.x,c.viewport.x),y=Math.max(b.y,c.viewport.y),right=Math.min(b.x+b.width,c.viewport.x+c.viewport.width),bottom=Math.min(b.y+b.height,c.viewport.y+c.viewport.height);return right>x&&bottom>y&&c.context!.x<right&&c.context!.x+c.context!.width>x&&c.context!.y<bottom&&c.context!.y+c.context!.height>y;};
    for(const line of visible)if(hit(screenBox(line.box)))contextHits.push(line.p.edge);
    for(const arrow of arrows){const tri=arrow.triangle.map(p=>({x:p.x*c.screen.a+c.screen.e,y:p.y*c.screen.d+c.screen.f}));if(area(clip(clip(tri,c.viewport),c.context))>0)contextHits.push(arrow.edge);}
    for(const p of c.ports)if(hit(screenBox({x:p.x-p.radius,y:p.y-p.radius,width:p.radius*2,height:p.radius*2})))contextHits.push('port');
  }
  assert.deepEqual(contextHits,[],`${name}: complete context interaction area cannot cover visible routes/markers/ports`);
  return {...c,arrows,visible,collisions,contextHits};
}
