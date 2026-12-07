import assert from "node:assert/strict";
import { overlaps, segments, type RoutePath } from "./route-geometry.js";

interface Path extends RoutePath { flow: string; region: string; occurrence: string; edge: string; ancestors: string[]; references: string }
interface Box { id: string; x: number; y: number; width: number; height: number; parent?: string; kind: string }
interface Capture { paths: Path[]; unclassified: string[]; boxes: Box[]; junctions: {x:number;y:number}[]; gaps: RoutePath[] }

export async function inspectAllPaths(evaluate: (expression: string) => Promise<unknown>, name: string) {
  const capture = JSON.parse(String(await evaluate(`JSON.stringify((()=>{
    const paths=[...document.querySelectorAll('#canvas path,#canvas line,#canvas polyline')].filter(n=>!n.closest('defs')&&!n.classList.contains('route-crossing-gap')&&!n.classList.contains('structure-line'));
    const rectangle=(n,id,kind,parent)=>{const b=n.getBBox();return {id,kind,parent,x:b.x,y:b.y,width:b.width,height:b.height}};
    return {unclassified:paths.filter(n=>!n.dataset.routeEdge||!n.dataset.routeData||!n.dataset.scope||!n.dataset.flow||!n.dataset.region).map(n=>n.outerHTML),
      paths:paths.map(n=>({id:n.dataset.routeData,d:n.getAttribute('d'),kind:n.getAttribute('class'),scope:n.dataset.scope,to:n.dataset.to,references:n.dataset.references??"[]",flow:n.dataset.flow,region:n.dataset.region,occurrence:n.dataset.occurrence,edge:n.dataset.routeEdge,ancestors:[...function*(p){while(p){if(p.classList.contains('data-band'))yield p.dataset.occurrence;p=p.parentElement}}(n.parentElement)]})),
      boxes:[...document.querySelectorAll('.module-node > rect')].map(n=>rectangle(n,n.parentElement.dataset.id,'module',n.parentElement.dataset.parent)).concat([...document.querySelectorAll('.data-band > rect')].map(n=>rectangle(n,n.parentElement.dataset.occurrence,'band')), [...document.querySelectorAll('#canvas text:not(.context-label)')].map(n=>rectangle(n,n.textContent,'label'))),
      gaps:[...document.querySelectorAll('.route-crossing-gap')].map(n=>({id:'gap',d:n.getAttribute('d'),kind:'gap'})),junctions:[...document.querySelectorAll('.route-junction')].map(n=>({x:+n.getAttribute('cx'),y:+n.getAttribute('cy')}))};})())`))) as Capture;
  assert.deepEqual(capture.unclassified, [], `${name}: every painted business path must declare identity, scope, flow and region`);
  const paths = capture.paths;
  const lines = paths.flatMap(path => segments([path]).map(line => ({ ...line, path })));
  assert.deepEqual(overlaps(lines), [], `${name}: all business paths, including connectors and band transmissions, must be unique`);
  const ancestors = (region: string): Set<string> => {
    const ids = new Set<string>();
    while (!ids.has(region)) { ids.add(region); const parent = capture.boxes.find(b=>b.kind==='module'&&b.id===region)?.parent; if (!parent) break; region=parent; }
    return ids;
  };
  for (const line of lines) for (const box of capture.boxes) {
    if (box.kind === "module" && ancestors(line.path.region).has(box.id)) continue;
    if (box.kind === "band" && line.path.ancestors.includes(box.id)) continue;
    const hit = line.x1 === line.x2
      ? line.x1 > box.x && line.x1 < box.x+box.width && Math.min(line.y1,line.y2) < box.y+box.height && Math.max(line.y1,line.y2) > box.y
      : line.y1 > box.y && line.y1 < box.y+box.height && Math.min(line.x1,line.x2) < box.x+box.width && Math.max(line.x1,line.x2) > box.x;
    assert.ok(!hit, `${name}: ${line.id} ${JSON.stringify(line)} crosses unrelated ${box.kind} ${box.id} ${JSON.stringify(box)}`);
  }
  for (const point of capture.junctions) {
    const touching=lines.filter(l=>(l.x1===point.x&&l.y1===point.y)||(l.x2===point.x&&l.y2===point.y));
    assert.ok(touching.length>=3, `${name}: junction has actual branches`);
    assert.equal(new Set(touching.map(l=>l.path.flow)).size,1,`${name}: junction cannot imply connectivity between different output identities`);
  }
  const crossingPoints = new Map<string, {x:number;y:number}>();
  for (const a of lines) for (const b of lines) {
    if ((a.x1 === a.x2) === (b.x1 === b.x2) || a.path.flow === b.path.flow) continue;
    const v = a.x1 === a.x2 ? a : b, h = a.x1 === a.x2 ? b : a;
    if (v.x1 >= Math.min(h.x1,h.x2) && v.x1 <= Math.max(h.x1,h.x2) && h.y1 >= Math.min(v.y1,v.y2) && h.y1 <= Math.max(v.y1,v.y2)) crossingPoints.set(`${v.x1},${h.y1}`,{x:v.x1,y:h.y1});
  }
  const on = (l: typeof lines[number], p:{x:number;y:number}) => l.x1===l.x2 ? p.x===l.x1 && p.y>=Math.min(l.y1,l.y2)&&p.y<=Math.max(l.y1,l.y2) : p.y===l.y1 && p.x>=Math.min(l.x1,l.x2)&&p.x<=Math.max(l.x1,l.x2);
  for (const p of crossingPoints.values()) {
    const touching=lines.filter(l=>on(l,p)), flows=new Set(touching.map(l=>l.path.flow));
    assert.equal(flows.size,2,`${name}: crossing has exactly two independent flows`);
    for (const flow of flows) {
      const own=touching.filter(l=>l.path.flow===flow), dirs=new Set<string>();
      for(const l of own){if(Math.min(l.x1,l.x2)<p.x)dirs.add('left');if(Math.max(l.x1,l.x2)>p.x)dirs.add('right');if(Math.min(l.y1,l.y2)<p.y)dirs.add('up');if(Math.max(l.y1,l.y2)>p.y)dirs.add('down');}
      assert.ok(dirs.size===2 && ((dirs.has('left')&&dirs.has('right'))||(dirs.has('up')&&dirs.has('down'))), `${name}: different flows must cross straight through, not meet at a corner or T: ${JSON.stringify(p)}`);
    }
    assert.ok(!capture.junctions.some(j=>j.x===p.x&&j.y===p.y), `${name}: no false junction dot at crossing`);
    assert.ok(segments(capture.gaps).some(l=>l.y1===l.y2&&l.y1===p.y&&p.x>=Math.min(l.x1,l.x2)&&p.x<=Math.max(l.x1,l.x2)), `${name}: crossing has a visible non-connection gap`);
  }
  return {...capture,crossings:[...crossingPoints.values()]};
}
