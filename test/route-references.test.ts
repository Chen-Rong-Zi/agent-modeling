import assert from "node:assert/strict";
import test from "node:test";
import { normalizeRoutes, type Stroke } from "../src/routing.js";

const stroke = (start: number, end: number, routeIndex: number): Stroke => ({
  points: [{x:start,y:0},{x:end,y:0}], dataId:"request", flowId:"explicit-record-output", regionId:"b",
  reference: {routeIndex,endpoint:["record","request"],scopeId:"request",kind:"connection"}, arrow:true,
});
for (const order of [[0,1,2],[2,1,0],[1,0,2],[1,2,0]]) test(`partial shared intervals retain exact independent contributors (${order})`, () => {
  const input = [stroke(0,100,0),stroke(20,60,1),stroke(40,80,2)];
  const before=JSON.stringify(input);
  for(const s of input){s.points.forEach(Object.freeze);Object.freeze(s.points);Object.freeze(s.reference.endpoint);Object.freeze(s.reference);Object.freeze(s);}
  const edges=normalizeRoutes(order.map(i=>input[i]!));
  assert.equal(JSON.stringify(input),before);
  assert.equal(edges.length,5);
  for(const edge of edges){
    const mid=(edge.a.x+edge.b.x)/2;
    const expected=input.filter(s=>mid>s.points[0]!.x&&mid<s.points[1]!.x).map(s=>s.reference.routeIndex).sort();
    assert.deepEqual(edge.references.map(r=>r.routeIndex).sort(),expected,`exact contribution at ${mid}`);
  }
  assert.equal(new Set(edges.map(e=>e.references)).size,edges.length,"each normalized segment owns its reference collection");
  for(const s of input){const owned=edges.filter(e=>e.references.includes(s.reference)).sort((a,b)=>a.a.x-b.a.x);assert.equal(owned[0]!.a.x,s.points[0]!.x);assert.equal(owned.at(-1)!.b.x,s.points[1]!.x);for(let i=1;i<owned.length;i++)assert.equal(owned[i-1]!.b.x,owned[i]!.a.x);}
});
test("endpoint contact alone does not share references; incompatible identities cannot merge",()=>{
  const a=stroke(0,20,0),b=stroke(20,40,1);
  assert.deepEqual(normalizeRoutes([a,b]).map(e=>e.references.map(r=>r.routeIndex)),[[0],[1]]);
  const other={...stroke(0,20,2),flowId:"another-output"};
  assert.throws(()=>normalizeRoutes([a,other]),/Incompatible/);
});
