import assert from "node:assert/strict";
import { segments, type RoutePath, type Segment } from "./route-geometry.js";

interface Reference {routeIndex:number;endpoint:[string,string];scopeId:string;kind:string;target?:string}
interface Path extends RoutePath {edge:string;flow:string;refs:Reference[];mask:string|null;stroke:number}
interface Gap extends RoutePath {underEdge:string;underFlow:string;overFlow:string;maskId:string;width:number}
interface Port {id:string;module:string;port:string;scope:string;x:number;y:number}
interface Band {occurrence:string;x:number;y:number;width:number;height:number;expanded:boolean}
interface Capture {paths:Path[];gaps:Gap[];ports:Port[];bands:Band[];junctions:{x:number;y:number}[]}
const pointKey=(x:number,y:number)=>`${x},${y}`;

export async function inspectRouteIntegrity(evaluate:(expression:string)=>Promise<unknown>,name:string){
  const g=JSON.parse(String(await evaluate(`JSON.stringify((()=>{
    return {junctions:[...document.querySelectorAll('.route-junction')].map(n=>({x:+n.getAttribute('cx'),y:+n.getAttribute('cy')})),paths:[...document.querySelectorAll('[data-route-edge]')].map(n=>({id:n.dataset.routeData,d:n.getAttribute('d'),kind:n.getAttribute('class'),edge:n.dataset.routeEdge,flow:n.dataset.flow,refs:JSON.parse(n.dataset.references??'[]'),mask:n.getAttribute('mask'),stroke:parseFloat(getComputedStyle(n).strokeWidth)})),
    gaps:[...document.querySelectorAll('.route-crossing-gap')].map(n=>({id:'gap',d:n.getAttribute('d'),kind:'gap',underEdge:n.dataset.underEdge,underFlow:n.dataset.underFlow,overFlow:n.dataset.overFlow,maskId:n.parentElement.id,width:parseFloat(getComputedStyle(n).strokeWidth)})),
    ports:[...document.querySelectorAll('circle.port')].map(n=>({id:n.dataset.id,module:n.dataset.module,port:n.dataset.port,scope:n.dataset.scope,x:+n.getAttribute('cx'),y:+n.getAttribute('cy')})),
    bands:[...document.querySelectorAll('.data-band')].map(n=>{const r=n.querySelector(':scope>rect');return {occurrence:n.dataset.occurrence,x:+r.getAttribute('x'),y:+r.getAttribute('y'),width:+r.getAttribute('width'),height:+r.getAttribute('height'),expanded:!r.classList.contains('data-hit')}})};})())`))) as Capture;
  const lines=g.paths.flatMap(path=>segments([path]).map(line=>({...line,path})));
  const groups=new Map<string,{ref:Reference;lines:Segment[]}>();
  for(const line of lines) for(const ref of line.path.refs){const key=JSON.stringify(ref),entry=groups.get(key)??{ref,lines:[]};entry.lines.push(line);groups.set(key,entry);}
  const graphs=[];
  for(const {ref,lines:owned} of groups.values()){
    const adj=new Map<string,Set<string>>(),incoming=new Map<string,number>(),outgoing=new Map<string,number>();
    for(const l of owned){const a=pointKey(l.x1,l.y1),b=pointKey(l.x2,l.y2);if(!adj.has(a))adj.set(a,new Set());if(!adj.has(b))adj.set(b,new Set());adj.get(a)!.add(b);adj.get(b)!.add(a);outgoing.set(a,(outgoing.get(a)??0)+1);incoming.set(b,(incoming.get(b)??0)+1);}
    const seen=new Set<string>(),todo=[adj.keys().next().value!];while(todo.length){const k=todo.pop()!;if(seen.has(k))continue;seen.add(k);todo.push(...adj.get(k)!);}
    const ends=[...adj].filter(([,v])=>v.size===1).map(([k])=>k);
    assert.equal(seen.size,adj.size,`${name}: reference graph connected ${JSON.stringify(ref)}`);
    assert.equal(ends.length,2,`${name}: reference path has no extra spur ${JSON.stringify({ref,ends})}`);
    assert.equal([...outgoing.values()].filter(n=>n>1).length,0,`${name}: primitive reference path cannot fork`);
    assert.equal([...incoming.values()].filter(n=>n>1).length,0,`${name}: primitive reference path cannot merge with itself`);
    const exactPorts=g.ports.filter(p=>p.module===ref.endpoint[0]&&p.port===ref.endpoint[1]&&p.scope===ref.scopeId);
    assert.ok(ends.some(e=>exactPorts.some(p=>pointKey(p.x,p.y)===e)),`${name}: original endpoint and exact scope present`);
    if(ref.kind==='binding')assert.ok(ends.every(e=>g.ports.some(p=>pointKey(p.x,p.y)===e)),`${name}: binding terminates at interfaces`);
    else {
      const band=g.bands.find(b=>b.occurrence===`route:${ref.routeIndex}`);assert.ok(band);
      const y=band.y+(band.expanded?band.height/2:35);
      assert.equal(ends.filter(e=>e===pointKey(band.x,y)||e===pointKey(band.x+band.width,y)).length,1,`${name}: connection terminates at its own route band`);
    }
    graphs.push({ref,ends,connected:true});
  }
  for(const [i,a] of lines.entries())for(const b of lines.slice(i+1)){
    if(a.path.flow===b.path.flow)continue;const vertical=a.x1===a.x2;if(vertical!==(b.x1===b.x2))continue;
    const interval=vertical?Math.min(Math.max(a.y1,a.y2),Math.max(b.y1,b.y2))-Math.max(Math.min(a.y1,a.y2),Math.min(b.y1,b.y2)):Math.min(Math.max(a.x1,a.x2),Math.max(b.x1,b.x2))-Math.max(Math.min(a.x1,a.x2),Math.min(b.x1,b.x2));
    if(interval<=0)continue;
    const distance=vertical?Math.abs(a.x1-b.x1):Math.abs(a.y1-b.y1);
    assert.ok(distance>=(a.path.stroke+b.path.stroke)/2+2,`${name}: distinct painted strokes need visible clearance ${JSON.stringify({a,b,distance})}`);
  }
  const clearances=[];
  for(const gap of g.gaps){
    const line=segments([gap])[0]!;const x=(line.x1+line.x2)/2,y=line.y1;
    const under=g.paths.find(p=>p.edge===gap.underEdge);assert.ok(under);
    assert.equal(under.flow,gap.underFlow);assert.equal(under.mask,`url(#${gap.maskId})`);
    assert.equal(g.paths.filter(p=>p.mask===under.mask).length,1,`${name}: crossing mask is owned by exactly one underpass segment`);
    assert.ok(!g.junctions.some(j=>j.x===x&&j.y===y),`${name}: crossing cannot mask a true shared junction`);
    const vertical=lines.filter(l=>l.path.flow===gap.underFlow&&l.x1===x&&l.x2===x);
    let low=y,high=y,changed=true;
    while(changed){changed=false;for(const l of vertical){const lo=Math.min(l.y1,l.y2),hi=Math.max(l.y1,l.y2);if(lo<=high&&hi>=low&&(lo<low||hi>high)){low=Math.min(low,lo);high=Math.max(high,hi);changed=true;}}}
    for(const l of lines.filter(l=>l.path.flow===gap.underFlow&&l.y1===l.y2&&x>=Math.min(l.x1,l.x2)&&x<=Math.max(l.x1,l.x2))){if(l.y1<y)low=Math.max(low,l.y1);else if(l.y1>y)high=Math.min(high,l.y1);}
    const clearance=Math.min(y-low,high-y);
    assert.ok(clearance>=gap.width/2+2,`${name}: mask must leave visible continuation before a real bend/endpoint ${JSON.stringify({x,y,low,high,clearance})}`);
    clearances.push({x,y,low,high,clearance,underFlow:gap.underFlow,overFlow:gap.overFlow});
  }
  return {graphs,clearances};
}
