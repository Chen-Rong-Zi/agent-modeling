import type { AuthoredModel, Endpoint } from "./model.js";
import type { Scene, SceneEndpoint, SceneModule, SceneRoute } from "./view.js";
import { paint } from "./paint.js";
import {
  inHandleId,
  outHandleId,
  renderedHandleAnchor,
  routeHandleLayout,
} from "./react/mapping.js";

export interface Point { readonly x: number; readonly y: number }
export interface RouteReference { readonly routeIndex: number; readonly endpoint: Readonly<Endpoint>; readonly scopeId: string; readonly target?: string; readonly kind: "binding" | "connection" }
export interface RouteEdge { a: Point; b: Point; dataId: string; flowId: string; regionId: string; references: RouteReference[]; arrow: boolean }
export interface Crossing extends Point { underFlow: string; overFlow: string }
export interface RouteGeometry { edges: RouteEdge[]; junctions: Point[]; crossings: Crossing[]; fallbacks: RouteFallback[] }
export interface RouteFallback {
  readonly flowId: string;
  readonly dataId: string;
  readonly regionId: string;
}
interface Rectangle { x: number; y: number; width: number; height: number }
export interface Stroke { readonly points: readonly Point[]; readonly dataId: string; readonly flowId: string; readonly regionId: string; readonly reference: RouteReference; readonly arrow: boolean }
const same = (a: Point, b: Point) => a.x === b.x && a.y === b.y;
const key = (p: Point) => `${p.x},${p.y}`;
const inside = (p: Point, r: Rectangle) => p.x > r.x && p.x < r.x + r.width && p.y > r.y && p.y < r.y + r.height;
const penetrates = (a: Point, b: Point, r: Rectangle) => a.x === b.x
  ? a.x > r.x && a.x < r.x + r.width && Math.min(a.y,b.y) < r.y+r.height && Math.max(a.y,b.y) > r.y
  : a.y > r.y && a.y < r.y + r.height && Math.min(a.x,b.x) < r.x+r.width && Math.max(a.x,b.x) > r.x;
const overlap = (a: Point, b: Point, c: Point, d: Point) => a.x === b.x && c.x === d.x && a.x === c.x
  ? Math.min(Math.max(a.y,b.y),Math.max(c.y,d.y)) > Math.max(Math.min(a.y,b.y),Math.min(c.y,d.y))
  : a.y === b.y && c.y === d.y && a.y === c.y && Math.min(Math.max(a.x,b.x),Math.max(c.x,d.x)) > Math.max(Math.min(a.x,b.x),Math.min(c.x,d.x));
export const routeClearance = 12;
const parallelTooClose = (a: Point,b: Point,c: Point,d: Point) => {
  const vertical = a.x === b.x;
  if (vertical !== (c.x === d.x)) return false;
  const distance = vertical ? Math.abs(a.x-c.x) : Math.abs(a.y-c.y);
  const interval = vertical
    ? Math.min(Math.max(a.y,b.y),Math.max(c.y,d.y))-Math.max(Math.min(a.y,b.y),Math.min(c.y,d.y))
    : Math.min(Math.max(a.x,b.x),Math.max(c.x,d.x))-Math.max(Math.min(a.x,b.x),Math.min(c.x,d.x));
  return distance < routeClearance && interval > 0;
};
const onSegment = (p: Point, a: Point, b: Point) => a.x === b.x
  ? p.x === a.x && p.y >= Math.min(a.y,b.y) && p.y <= Math.max(a.y,b.y)
  : p.y === a.y && p.x >= Math.min(a.x,b.x) && p.x <= Math.max(a.x,b.x);
const direction = (a: Point, b: Point) => a.x === b.x ? Math.sign(b.y-a.y)*2 : Math.sign(b.x-a.x);
const intersection = (a: Point,b: Point,c: Point,d: Point): Point | undefined => {
  if ((a.x===b.x)===(c.x===d.x)) return;
  const v = a.x===b.x ? [a,b] : [c,d], h = a.x===b.x ? [c,d] : [a,b];
  const x=v[0]!.x,y=h[0]!.y;
  if(x>Math.min(h[0]!.x,h[1]!.x)&&x<Math.max(h[0]!.x,h[1]!.x)&&y>Math.min(v[0]!.y,v[1]!.y)&&y<Math.max(v[0]!.y,v[1]!.y))return{x,y};
};

class Queue {
  private items: { state: number; cost: number }[] = [];
  push(value: { state: number; cost: number }) {
    this.items.push(value); let i=this.items.length-1;
    while(i>0){const p=(i-1)>>1;if(this.items[p]!.cost<=value.cost)break;this.items[i]=this.items[p]!;i=p;}this.items[i]=value;
  }
  pop() {
    const first=this.items[0],last=this.items.pop();if(!this.items.length||!last)return first;
    let i=0;while(i*2+1<this.items.length){let c=i*2+1;if(c+1<this.items.length&&this.items[c+1]!.cost<this.items[c]!.cost)c++;if(this.items[c]!.cost>=last.cost)break;this.items[i]=this.items[c]!;i=c;}this.items[i]=last;return first;
  }
}

function orthogonal(start: Point,end: Point,bounds: Rectangle,obstacles: Rectangle[],occupied: RouteEdge[],flowId: string,maxExpansions=6000): Point[] {
  if(same(start,end))return[start];
  const xs=new Set([start.x,end.x,bounds.x,bounds.x+bounds.width]);
  const ys=new Set([start.y,end.y,bounds.y,bounds.y+bounds.height]);
  for(const r of obstacles){xs.add(r.x);xs.add(r.x+r.width);ys.add(r.y);ys.add(r.y+r.height);}
  for(const edge of occupied){for(const p of [edge.a,edge.b]){xs.add(p.x-16);xs.add(p.x+16);ys.add(p.y-16);ys.add(p.y+16);}}
  const xx=[...xs].filter(x=>x>=bounds.x&&x<=bounds.x+bounds.width).sort((a,b)=>a-b);
  const yy=[...ys].filter(y=>y>=bounds.y&&y<=bounds.y+bounds.height).sort((a,b)=>a-b);
  const width=xx.length,points=yy.flatMap(y=>xx.map(x=>({x,y}))),allowed=points.map(p=>!obstacles.some(r=>inside(p,r)));
  const origin=points.findIndex(p=>same(p,start)),target=points.findIndex(p=>same(p,end));
  if(origin<0||target<0||!allowed[origin]||!allowed[target])throw Error(`No legal routing portal: ${JSON.stringify({start,end,bounds})}`);
  const dist=new Map<number,number>(),previous=new Map<number,number>(),queue=new Queue();
  const initial=origin*3;dist.set(initial,0);queue.push({state:initial,cost:Math.abs(start.x-end.x)+Math.abs(start.y-end.y)});let finish:number|undefined;
  let expansions=0;
  for(let entry=queue.pop();entry;entry=queue.pop()){
    if(++expansions>maxExpansions)break;
    const {state}=entry;
    const node=Math.floor(state/3),axis=state%3;
    const cost=entry.cost-Math.abs(points[node]!.x-end.x)-Math.abs(points[node]!.y-end.y);
    if(cost!==dist.get(state))continue;
    if(node===target){finish=state;break;}
    const row=Math.floor(node/width),col=node%width;
    const neighbors=[...(col?[node-1]:[]),...(col+1<width?[node+1]:[]),...(row?[node-width]:[]),...(row+1<yy.length?[node+width]:[])];
    for(const next of neighbors){
      if(!allowed[next])continue;const a=points[node]!,b=points[next]!;
      if(obstacles.some(r=>penetrates(a,b,r)))continue;
      // Reserve paint clearance, not just distinct centerlines. A nearby parallel
      // arm also protects the bend at either end of a perpendicular crossing.
      if (occupied.some(e => e.flowId !== flowId && parallelTooClose(a,b,e.a,e.b))) continue;
      const shared=occupied.filter(e=>overlap(a,b,e.a,e.b));
      if(shared.some(e=>e.flowId!==flowId||direction(a,b)!==direction(e.a,e.b)))continue;
      const nextAxis=a.x===b.x?2:1;
      // A foreign flow may only be crossed straight through, never met at a turn,
      // terminal or junction. This keeps the non-connection crossing unambiguous.
      const foreign = occupied.filter(e => e.flowId !== flowId);
      if (axis && axis !== nextAxis && foreign.some(e => onSegment(a,e.a,e.b))) continue;
      const atNext = foreign.filter(e => onSegment(b,e.a,e.b));
      if (atNext.length) {
        const directions = new Set(atNext.flatMap(e => [e.a,e.b].filter(p => !same(p,b)).map(p => direction(b,p))));
        if (directions.size !== 2 || ![...directions].every(d => directions.has(-d))) continue;
      }
      const length=Math.abs(a.x-b.x)+Math.abs(a.y-b.y);
      const crossing=occupied.filter(e=>intersection(a,b,e.a,e.b)).length;
      const candidate=cost+length*(shared.length?0.6:1)+(axis&&axis!==nextAxis?24:0)+crossing*40;
      const nextState=next*3+nextAxis;
      if(candidate<(dist.get(nextState)??Infinity)){dist.set(nextState,candidate);previous.set(nextState,state);queue.push({state:nextState,cost:candidate+Math.abs(b.x-end.x)+Math.abs(b.y-end.y)});}
    }
  }
  if(finish===undefined)throw Error(`No obstacle-free route: ${JSON.stringify({start,end})}`);
  const path:Point[]=[];let cursor:number|undefined=finish;
  while(cursor!==undefined){path.unshift(points[Math.floor(cursor/3)]!);cursor=previous.get(cursor);}
  return path.filter((p,i)=>!i||i===path.length-1||direction(path[i-1]!,p)!==direction(p,path[i+1]!));
}

function fallbackRoute(start: Point, end: Point, bounds: Rectangle, obstacles: Rectangle[]): Point[] | undefined {
  const clear = (raw: Point[]) => {
    const points = raw.filter((point, index) => !index || !same(point, raw[index - 1]!));
    if (points.some((point, index) => {
      if (!index) return false;
      const previous = points[index - 1]!;
      return obstacles.some((obstacle) => penetrates(previous, point, obstacle));
    })) return undefined;
    return points;
  };
  const left = Math.max(bounds.x + 2, Math.min(...obstacles.map((obstacle) => obstacle.x)) - 2);
  const right = Math.min(bounds.x + bounds.width - 2, Math.max(...obstacles.map((obstacle) => obstacle.x + obstacle.width)) + 2);
  const top = Math.max(bounds.y + 2, Math.min(...obstacles.map((obstacle) => obstacle.y)) - 2);
  const bottom = Math.min(bounds.y + bounds.height - 2, Math.max(...obstacles.map((obstacle) => obstacle.y + obstacle.height)) + 2);
  for (let lane = 0; lane < 128; lane++) {
    const leftLane = bounds.x + 2 + lane;
    const rightLane = bounds.x + bounds.width - 2 - lane;
    const topLane = bounds.y + 2 + lane;
    const bottomLane = bounds.y + bounds.height - 2 - lane;
    const prefixes: Point[][] = [
      [start, { x: leftLane, y: start.y }, { x: leftLane, y: topLane }],
      [start, { x: rightLane, y: start.y }, { x: rightLane, y: topLane }],
      [start, { x: leftLane, y: start.y }, { x: leftLane, y: bottomLane }],
      [start, { x: rightLane, y: start.y }, { x: rightLane, y: bottomLane }],
      [start, { x: start.x, y: topLane }, { x: leftLane, y: topLane }],
      [start, { x: start.x, y: topLane }, { x: rightLane, y: topLane }],
      [start, { x: start.x, y: bottomLane }, { x: leftLane, y: bottomLane }],
      [start, { x: start.x, y: bottomLane }, { x: rightLane, y: bottomLane }],
    ];
    for (const prefix of prefixes) {
      const row = prefix.at(-1)!.y;
      for (const offset of Array.from({ length: 65 }, (_, index) => (index - 32) * 2)) {
        const endX = end.x + offset;
        const points = clear([
          ...prefix,
          { x: endX, y: row },
          { x: endX, y: end.y },
          end,
        ]);
        if (points) return points;
      }
    }
  }
  return undefined;
}

export function normalizeRoutes(strokes: readonly Stroke[], allowIncompatibleOverlap=false): RouteEdge[] {
  const raw: RouteEdge[]=[];
  for(const stroke of strokes)for(let i=1;i<stroke.points.length;i++){
    const a=stroke.points[i-1]!,b=stroke.points[i]!;
    if(!same(a,b))raw.push({a,b,dataId:stroke.dataId,flowId:stroke.flowId,regionId:stroke.regionId,references:[stroke.reference],arrow:stroke.arrow&&i===stroke.points.length-1});
  }
  const result=new Map<string,RouteEdge>();
  for(const edge of raw){
    const vertical=edge.a.x===edge.b.x,values=new Set([vertical?edge.a.y:edge.a.x,vertical?edge.b.y:edge.b.x]);
    for(const other of raw)for(const p of [other.a,other.b]){
      if (vertical ? p.x !== edge.a.x : p.y !== edge.a.y) continue;
      const value=vertical?p.y:p.x;
      if(value>Math.min(...values)&&value<Math.max(...values))values.add(value);
    }
    const sorted=[...values].sort((a,b)=>direction(edge.a,edge.b)>0?a-b:b-a);
    for(let i=1;i<sorted.length;i++){
      const a=vertical?{x:edge.a.x,y:sorted[i-1]!}:{x:sorted[i-1]!,y:edge.a.y};
      const b=vertical?{x:edge.a.x,y:sorted[i]!}:{x:sorted[i]!,y:edge.a.y};
      const id=`${key(a)}>${key(b)}`;let mapKey=id;let previous=result.get(mapKey);
      if(previous&&(previous.flowId!==edge.flowId || previous.regionId!==edge.regionId || previous.dataId!==edge.dataId)){
        if(!allowIncompatibleOverlap)throw Error(`Incompatible routes occupy the same segment ${id} ${previous.flowId}/${previous.dataId} ${edge.flowId}/${edge.dataId}`);
        mapKey=`${id}\0${edge.flowId}\0${edge.dataId}`;
        previous=result.get(mapKey);
      }
      if(previous){
        for(const reference of edge.references)if(!previous.references.some(r=>r.routeIndex===reference.routeIndex && r.endpoint[0]===reference.endpoint[0] && r.endpoint[1]===reference.endpoint[1] && r.scopeId===reference.scopeId && r.kind===reference.kind && r.target===reference.target))previous.references = [...previous.references, reference];
        previous.arrow ||= edge.arrow&&same(b,edge.b);
      }else result.set(mapKey,{...edge,a,b,references:[...edge.references],arrow:edge.arrow&&same(b,edge.b)});
    }
  }
  return [...result.values()];
}

export function routeScene(model: AuthoredModel,scene: Scene): RouteGeometry {
  const modules=new Map<string,SceneModule>();
  const visit=(item:SceneModule)=>{modules.set(item.id,item);item.children.forEach(visit);};scene.modules.forEach(visit);
  const handleLayout=routeHandleLayout(scene);
  const denseRegion=(regionId:string)=>scene.data.filter(band=>band.routeIndex===undefined
    ? regionId===model.root.id
    : scene.routes[band.routeIndex]?.regionId===regionId
  ).length>32;
  const renderedRouteHandle=(routeIndex:number,endpoint:SceneEndpoint,role:"source"|"target")=>{
    const segment=handleLayout.segments.find(candidate=>
      candidate.routeIndex===routeIndex &&
      candidate.kind==="trunk" &&
      (role==="source"?candidate.source===endpoint:candidate.target===endpoint)
    );
    if(!segment)return;
    const boundary=handleLayout.boundaries.get(segment.id);
    const pair=handleLayout.sides.get(segment.id);
    const side=role==="source"
      ? boundary?.sourceBoundary?.side ?? boundary?.sourceSide ?? pair?.source
      : boundary?.targetBoundary?.side ?? boundary?.targetSide ?? pair?.target;
    const rect=handleLayout.rects.get(endpoint.moduleId);
    const spec=side&&handleLayout.handles.get(endpoint.moduleId)?.find(candidate=>
      candidate.id===(role==="source"?outHandleId(endpoint,side):inHandleId(endpoint,side))
    );
    if(!side||!rect||!spec)return;
    const point=renderedHandleAnchor(rect,spec);
    const normal=side==="left"?{x:-1,y:0}:side==="right"?{x:1,y:0}:side==="top"?{x:0,y:-1}:{x:0,y:1};
    return {point,stub:{x:point.x+normal.x*16,y:point.y+normal.y*16}};
  };
  const rectangles=(item:SceneModule):Rectangle=>({x:item.x,y:item.y+48,width:item.width,height:item.height});
  const maxX=Math.max(900,...scene.modules.map(m=>m.x+m.width),...scene.data.map(b=>b.x+b.width))+120;
  const maxY=Math.max(500,...scene.modules.map(m=>m.y+m.height+48),...scene.data.map(b=>b.y+b.height))+120;
  const strokes:Stroke[]=[],occupied:RouteEdge[]=[],fallbacks:RouteFallback[]=[];
  let denseFallback=false;
  const terminals: (Rectangle & {flowId:string})[] = [];
  const jobs: (() => void)[] = [];
  const add=(route:SceneRoute,regionId:string,start:Point,end:Point,startStub:Point,endStub:Point,reference:RouteReference,arrow:boolean)=>{
    const dx = Math.sign(end.x-endStub.x);
    if (arrow && dx) {
      const back = end.x-dx*paint.arrowSize*paint.arrowRef;
      const tip = end.x+dx*paint.arrowSize*(1-paint.arrowRef);
      const radius = paint.portRadius+paint.portStroke/2;
      const left = Math.min(back,tip,end.x-radius)-paint.clearance;
      const right = Math.max(back,tip,end.x+radius)+paint.clearance;
      const half = Math.max(routeClearance+paint.clearance,paint.arrowSize/2+paint.clearance);
      terminals.push({x:left,y:end.y-half,width:right-left,height:half*2,flowId:route.flowId});
    }
    jobs.push(() => {
    const container=modules.get(regionId);
    const children=container?.children??scene.modules;
    const bands=scene.data.filter(band => band.routeIndex === undefined
      ? regionId === model.root.id
      : scene.routes[band.routeIndex]?.regionId === regionId);
    const cardObstacles:Rectangle[]=[...children.map(rectangles),...bands].map(r=>({x:r.x-8,y:r.y-8,width:r.width+16,height:r.height+16}));
    const solidObstacles:Rectangle[]=[...cardObstacles];
    for (const band of bands) solidObstacles.push({x:band.x-8,y:band.y-28,width:band.width+16,height:28});
    if(container&&container.children.length){
      const child=container.children[0]!;
      solidObstacles.push({x:child.x+8,y:container.y+58,width:Math.max(120,container.name.length*18+24),height:66});
    }
    const obstacles:Rectangle[]=[...solidObstacles,...terminals.filter(t=>t.flowId!==route.flowId)];
    const bounds=container?{x:container.x+8,y:container.y+56,width:container.width-16,height:container.height-16}:{x:0,y:0,width:maxX,height:maxY};
    // End ports are the only authorized openings in their obstacle boundaries.
    const portals: RouteEdge[] = [[start,startStub],[endStub,end]].flatMap(([a,b]) => a && b && !same(a,b) ? [{a,b,dataId:route.dataId,flowId:route.flowId,regionId,references:[reference],arrow:false}] : []);
    let body: Point[];
    const denseBands=bands.length>32;
    if(denseBands){
      denseFallback=true;
      const fallback=fallbackRoute(startStub,endStub,bounds,cardObstacles.slice(0,children.length));
      if(!fallback){
        throw new Error(`No obstacle-free route in dense band scene: flow=${route.flowId} data=${route.dataId} region=${regionId}`);
      }
      fallbacks.push({flowId:route.flowId,dataId:route.dataId,regionId});
      body=fallback;
    }else{
      try {
        body=orthogonal(startStub,endStub,bounds,obstacles,[...occupied.filter(e=>e.regionId===regionId),...portals],route.flowId);
      } catch (error) {
        const fallback=fallbackRoute(startStub,endStub,bounds,cardObstacles.slice(0,children.length));
        if (!fallback) throw new Error(`${(error as Error).message} flow=${route.flowId} data=${route.dataId} region=${regionId}`);
        fallbacks.push({flowId:route.flowId,dataId:route.dataId,regionId});
        body=fallback;
      }
    }
    const points=[start,...body,end].filter((p,i,list)=>!i||!same(p,list[i-1]!));
    const stroke={points,dataId:route.dataId,flowId:route.flowId,regionId,reference,arrow};strokes.push(stroke);
    for(let i=1;i<points.length;i++)occupied.push({a:points[i-1]!,b:points[i]!,dataId:route.dataId,flowId:route.flowId,regionId,references:[reference],arrow:false});
    });
  };
  const stub=(endpoint:SceneEndpoint,regionId:string):Point=>{
    const p=endpoint.point;if(!p)throw Error("Missing positioned endpoint");
    return {x:endpoint.moduleId===regionId?p.internalX:p.x+(p.output?16:-16),y:p.y};
  };
  const binding=(route:SceneRoute,parent:SceneEndpoint,child:SceneEndpoint,source:boolean,routeIndex:number)=>{
    if(!parent.point||!child.point)return;
    const first=source?child:parent,last=source?parent:child;
    add(route,parent.moduleId,first.point!,last.point!,stub(first,parent.moduleId),stub(last,parent.moduleId),{routeIndex,endpoint:child.original,scopeId:child.scopeId,target:child.moduleId,kind:"binding"},true);
  };
  const tree=(route:SceneRoute,endpoint:SceneEndpoint,source:boolean,routeIndex:number)=>{
    for(const child of endpoint.branches){binding(route,endpoint,child,source,routeIndex);tree(route,child,source,routeIndex);}
  };
  scene.routes.forEach((route,routeIndex)=>{
    tree(route,route.from,true,routeIndex);route.to.forEach(target=>tree(route,target,false,routeIndex));
    for(const [chain,source] of [[route.fromChain,true],...route.toChains.map(chain=>[chain,false] as const)] as const){
      for(let i=1;i<chain.length;i++)binding(route,chain[i-1]!,chain[i]!,source,routeIndex);
    }
    const band=route.band;if(!band)return;
    const from=route.fromChain[0]!,firstTarget=route.toChains[0]?.[0];
    const reverse=(from.point?.x??0)>(firstTarget?.point?.x??0);
    const connect=(endpoint:SceneEndpoint,source:boolean)=>{
      if(!endpoint.point)return;
      const rendered=denseRegion(route.regionId)
        ? renderedRouteHandle(routeIndex,endpoint,source?"source":"target")
        : undefined;
      const endpointPoint=rendered?.point??endpoint.point;
      const x=source!==reverse?band.x:band.x+band.width,y=band.y+(band.expanded?band.height/2:35);
      const anchor={x,y},outside={x:x+(x===band.x?-16:16),y};
      const endpointStub=rendered?.stub??stub(endpoint,route.regionId);
      const start=source?endpointPoint:anchor,end=source?anchor:endpointPoint;
      add(route,route.regionId,start,end,source?endpointStub:outside,source?outside:endpointStub,{routeIndex,endpoint:endpoint.original,scopeId:endpoint.scopeId,kind:"connection"},!source);
    };
    connect(from,true);route.toChains.forEach(chain=>connect(chain[0]!,false));
  });
  jobs.forEach(job=>job());
  const edges=normalizeRoutes(strokes,denseFallback),junctions=new Map<string,Point>(),crossings=new Map<string,Crossing>();
  for(const edge of edges)for(const p of [edge.a,edge.b]){
    const touching=edges.filter(e=>e.flowId===edge.flowId&&(same(e.a,p)||same(e.b,p)));
    if(touching.length>=3)junctions.set(key(p),p);
  }
  for (const horizontal of edges.filter(e => e.a.y === e.b.y)) for (const vertical of edges.filter(e => e.a.x === e.b.x)) {
    const p = {x: vertical.a.x, y: horizontal.a.y};
    const contains = (e: RouteEdge) => e.a.x === e.b.x
      ? p.x === e.a.x && p.y >= Math.min(e.a.y,e.b.y) && p.y <= Math.max(e.a.y,e.b.y)
      : p.y === e.a.y && p.x >= Math.min(e.a.x,e.b.x) && p.x <= Math.max(e.a.x,e.b.x);
    if (!contains(horizontal) || !contains(vertical) || junctions.has(key(p))) continue;
    const touching = edges.filter(contains);
    const throughX = touching.some(e=>Math.min(e.a.x,e.b.x)<p.x) && touching.some(e=>Math.max(e.a.x,e.b.x)>p.x);
    const throughY = touching.some(e=>Math.min(e.a.y,e.b.y)<p.y) && touching.some(e=>Math.max(e.a.y,e.b.y)>p.y);
    if (throughX && throughY) crossings.set(key(p),{...p,underFlow:vertical.flowId,overFlow:horizontal.flowId});
  }
  return {edges,junctions:[...junctions.values()],crossings:[...crossings.values()],fallbacks};
}
