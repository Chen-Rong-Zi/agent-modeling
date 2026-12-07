import assert from "node:assert/strict";
import { inflateSync } from "node:zlib";

export function decodePng(buffer:Buffer){
  assert.equal(buffer.subarray(1,4).toString(),"PNG");
  let width=0,height=0,channels=0;const chunks:Buffer[]=[];
  for(let at=8;at<buffer.length;){const length=buffer.readUInt32BE(at),kind=buffer.toString('ascii',at+4,at+8),data=buffer.subarray(at+8,at+8+length);at+=12+length;
    if(kind==='IHDR'){width=data.readUInt32BE(0);height=data.readUInt32BE(4);assert.equal(data[8],8);assert.equal(data[12],0);channels=data[9]===2?3:data[9]===6?4:0;assert.ok(channels,'Chrome PNG RGB/RGBA');}
    if(kind==='IDAT')chunks.push(data);
  }
  const raw=inflateSync(Buffer.concat(chunks)),stride=width*channels,pixels=Buffer.alloc(height*stride);
  const paeth=(a:number,b:number,c:number)=>{const p=a+b-c,pa=Math.abs(p-a),pb=Math.abs(p-b),pc=Math.abs(p-c);return pa<=pb&&pa<=pc?a:pb<=pc?b:c;};
  for(let y=0;y<height;y++){const filter=raw[y*(stride+1)]!;assert.ok(filter<=4);for(let x=0;x<stride;x++){const index=y*stride+x,a=x>=channels?pixels[index-channels]!:0,b=y?pixels[index-stride]!:0,c=y&&x>=channels?pixels[index-stride-channels]!:0;const value=filter===0?0:filter===1?a:filter===2?b:filter===3?Math.floor((a+b)/2):paeth(a,b,c);pixels[index]=(raw[y*(stride+1)+1+x]!+value)&255;}}
  return {width,height,rgb:(x:number,y:number)=>{const at=(Math.floor(y)*width+Math.floor(x))*channels;assert.ok(x>=0&&y>=0&&x<width&&y<height);return [pixels[at]!,pixels[at+1]!,pixels[at+2]!];}};
}
interface Probe {x:number;y:number;scale:number;ink:number[]}

export async function inspectCrossingPixels(evaluate:(expression:string)=>Promise<unknown>,png:Buffer){
  const probes=JSON.parse(String(await evaluate(`JSON.stringify((()=>{const svg=document.querySelector('#canvas'),t=svg.getScreenCTM(),box=svg.getBoundingClientRect(),seen=new Set();return [...document.querySelectorAll('.route-crossing-gap')].flatMap(n=>{const b=n.getBBox(),p=new DOMPoint(b.x+b.width/2,b.y).matrixTransform(t),id=p.x+','+p.y;if(seen.has(id)||p.x<box.left+20||p.x>box.right-20||p.y<box.top+20||p.y>box.bottom-20||t.a<.8)return [];seen.add(id);const under=document.querySelector('[data-route-edge="'+n.dataset.underEdge+'"]'),ink=getComputedStyle(under).stroke.match(/[\\d.]+/g).slice(0,3).map(Number);return [{x:p.x+scrollX,y:p.y+scrollY,scale:t.a,ink}]})})())`))) as Probe[];
  assert.ok(probes.length,"actual user focus exposes at least one crossing for pixel verification");
  const image=decodePng(png),samples=[];
  for(const p of probes){
    const distance=(rgb:number[])=>Math.sqrt(rgb.reduce((sum,n,i)=>sum+(n-p.ink[i]!)**2,0));
    const sample=(dx:number,dy:number)=>{const x=p.x+dx*p.scale,y=p.y+dy*p.scale;return {x,y,rgb:image.rgb(x,y)};};
    const center=sample(0,0),before=sample(0,-7),after=sample(0,7),gapBefore=sample(0,-2.8),gapAfter=sample(0,2.8);
    assert.ok(distance(center.rgb)<100,"overpass remains visibly painted");
    assert.ok(distance(before.rgb)<100&&distance(after.rgb)<100,`underpass resumes on both sides ${JSON.stringify({p,before,after})}`);
    assert.ok(distance(gapBefore.rgb)>100&&distance(gapAfter.rgb)>100,`crossing gap remains visibly distinct ${JSON.stringify({p,gapBefore,gapAfter})}`);
    samples.push({probe:p,center,before,after,gapBefore,gapAfter});
  }
  return samples;
}

// Sample entire separation strips beside marker wings, not just the crossing axis.
export function inspectMarkerSeparation(png:Buffer,c:Awaited<ReturnType<typeof import("./browser-paint.js").inspectPaint>>){
  const image=decodePng(png),samples:{edge:string;foreign:string;count:number}[]=[];
  const ink=[23,109,134];
  for(const arrow of c.arrows){
    const minX=Math.min(...arrow.triangle.map(p=>p.x)),maxX=Math.max(...arrow.triangle.map(p=>p.x)),minY=Math.min(...arrow.triangle.map(p=>p.y)),maxY=Math.max(...arrow.triangle.map(p=>p.y));
    for(const line of c.visible){
      if(line.p.flow===arrow.flow||line.box.height<maxY-minY||line.box.width>4)continue;
      if(line.box.y>minY||line.box.y+line.box.height<maxY)continue;
      const left=line.box.x+line.box.width<=minX;
      const lo=left?line.box.x+line.box.width:maxX,hi=left?minX:line.box.x;
      if(hi-lo<1||hi-lo>32)continue;
      let count=0;
      for(let y=minY+.5;y<maxY;y+=.5){
        if(Math.abs(y-(minY+maxY)/2)<4)continue;
        const worldX=(lo+hi)/2,x=worldX*c.screen.a+c.screen.e,sy=y*c.screen.d+c.screen.f;
        if(x<0||sy<0||x>=image.width||sy>=image.height||x<c.viewport.x+2||x>c.viewport.x+c.viewport.width-2||sy<c.viewport.y+2||sy>c.viewport.y+c.viewport.height-2||c.screen.a<.8)continue;
        if(c.context&&x>=c.context.x&&x<=c.context.x+c.context.width&&sy>=c.context.y&&sy<=c.context.y+c.context.height)continue;
        const pad=1/c.screen.a;
        const near=(b:{x:number;y:number;width:number;height:number})=>worldX>=b.x-pad&&worldX<=b.x+b.width+pad&&y>=b.y-pad&&y<=b.y+b.height+pad;
        if(c.visible.some(l=>near(l.box))||c.decorations.some(near)||c.ports.some(p=>near({x:p.x-p.radius,y:p.y-p.radius,width:p.radius*2,height:p.radius*2}))||c.arrows.some(a=>{const xs=a.triangle.map(p=>p.x),ys=a.triangle.map(p=>p.y);return near({x:Math.min(...xs),y:Math.min(...ys),width:Math.max(...xs)-Math.min(...xs),height:Math.max(...ys)-Math.min(...ys)})}))continue;
        const rgb=image.rgb(x,sy),distance=Math.sqrt(rgb.reduce((sum,n,i)=>sum+(n-ink[i]!)**2,0));
        assert.ok(distance>100,`visible separation along marker wing ${JSON.stringify({edge:arrow.edge,foreign:line.p.edge,x,sy,rgb})}`);count++;
      }
      if(count)samples.push({edge:arrow.edge,foreign:line.p.edge,count});
    }
  }
  for(const arrow of c.arrows){
    if(c.screen.a<.8)continue;
    const xs=arrow.triangle.map(p=>p.x),ys=arrow.triangle.map(p=>p.y);
    const box={x:Math.min(...xs),y:Math.min(...ys),width:Math.max(...xs)-Math.min(...xs),height:Math.max(...ys)-Math.min(...ys)};
    let count=0;
    for(let y=box.y-6;y<=box.y+box.height+6;y+=1/c.screen.a)for(let x=box.x-6;x<=box.x+box.width+6;x+=1/c.screen.a){
      const sx=x*c.screen.a+c.screen.e,sy=y*c.screen.d+c.screen.f;
      if(sx<2||sy<2||sx>=image.width-2||sy>=image.height-2||sx<c.viewport.x+2||sx>=c.viewport.x+c.viewport.width-2||sy<c.viewport.y+2||sy>=c.viewport.y+c.viewport.height-2)continue;
      const pad=1.1/c.screen.a;
      const near=(b:{x:number;y:number;width:number;height:number})=>x>=b.x-pad&&x<=b.x+b.width+pad&&y>=b.y-pad&&y<=b.y+b.height+pad;
      if(c.context&&sx>=c.context.x&&sx<=c.context.x+c.context.width&&sy>=c.context.y&&sy<=c.context.y+c.context.height)continue;
      if(c.visible.some(l=>near(l.box))||c.decorations.some(near)||c.ports.some(p=>near({x:p.x-p.radius,y:p.y-p.radius,width:p.radius*2,height:p.radius*2}))||c.arrows.some(a=>{const xx=a.triangle.map(p=>p.x),yy=a.triangle.map(p=>p.y);return near({x:Math.min(...xx),y:Math.min(...yy),width:Math.max(...xx)-Math.min(...xx),height:Math.max(...yy)-Math.min(...yy)})}))continue;
      const rgb=image.rgb(sx,sy),distance=Math.sqrt(rgb.reduce((sum,n,i)=>sum+(n-ink[i]!)**2,0));
      assert.ok(distance>100,`marker neighborhood has no unexpected painted bridge ${JSON.stringify({edge:arrow.edge,sx,sy,rgb})}`);count++;
    }
    if(count)samples.push({edge:arrow.edge,foreign:'whole-neighborhood',count});
  }
  return samples;
}

export function inspectVisibleRoutePixels(png:Buffer,c:Awaited<ReturnType<typeof import("./browser-paint.js").inspectPaint>>){
  const image=decodePng(png),checks:{edge:string;samples:number}[]=[];
  for(const line of c.visible){
    if(line.p.stroke*c.screen.a<1.25)continue;
    const vertical=line.box.height>line.box.width;
    const from=vertical?line.box.y:line.box.x,to=from+(vertical?line.box.height:line.box.width);
    let samples=0;
    for(let at=from+8;at<to-8;at+=2/c.screen.a){
      const wx=vertical?line.box.x+line.box.width/2:at,wy=vertical?at:line.box.y+line.box.height/2;
      const x=wx*c.screen.a+c.screen.e,y=wy*c.screen.d+c.screen.f;
      if(x<0||y<0||x>=image.width||y>=image.height||x<c.viewport.x+2||x>=c.viewport.x+c.viewport.width-2||y<c.viewport.y+2||y>=c.viewport.y+c.viewport.height-2)continue;
      const rgb=image.rgb(x,y),distance=Math.sqrt(rgb.reduce((s,n,i)=>s+(n-[23,109,134][i]!)**2,0));
      assert.ok(distance<160,`visible route has uninterrupted paint outside declared masks ${JSON.stringify({edge:line.p.edge,x,y,rgb})}`);samples++;
    }
    if(samples)checks.push({edge:line.p.edge,samples});
  }
  assert.ok(checks.length,'visible scene provides route pixel samples');
  return checks;
}
