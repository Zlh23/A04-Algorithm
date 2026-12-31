import { spawnSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { buildGridStructuralInput } from "./grid-structural-input.mjs";
import { auditRouteContacts } from "./grid-gpu-route-audit.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
function value(name, fallback) { const found = args.find(a => a === `--${name}` || a.startsWith(`--${name}=`)); if (!found) return fallback; return found.includes("=") ? found.slice(found.indexOf("=") + 1) : args[args.indexOf(found) + 1]; }
const fixture = resolve(root, value("fixture", "Test/fixtures/superwork-backend-019.json"));
const seed = Number(value("seed", 90210));
const candidates = Number(value("candidates", 131072));
if (!Number.isInteger(seed) || !Number.isInteger(candidates) || candidates < 1 || candidates > 1000000) throw new Error("seed and candidates must be positive integers; candidates <= 1000000");
const input = await buildGridStructuralInput(fixture);
input.search = { seed, candidates, channelPlans: 10, portPermutationCount: 24, gridPitch: 8, softTarget: [700, 700] };
const py = spawnSync(process.env.PYTHON || "python3", [resolve(root, "Backend Engine/Node Backend/grid_structural_gpu.py")], { input: JSON.stringify(input), encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
if (py.error) throw py.error;
if (py.status !== 0) throw new Error(py.stderr || py.stdout || `GPU worker exited ${py.status}`);
const gpu = JSON.parse(py.stdout);
if (gpu.error) throw new Error(gpu.error);
const close = (a, b) => Math.abs(a - b) < 1e-3;
let nodeOverlaps = 0, endpointErrors = 0, diagonalSegments = 0, offGridPoints = 0, blockedSegments = 0;
for (let a = 0; a < input.nodes.length; a++) for (let b = a + 1; b < input.nodes.length; b++) {
  const pa = gpu.nodeCenters[a], pb = gpu.nodeCenters[b], na = input.nodes[a], nb = input.nodes[b];
  if (Math.abs(pa.x - pb.x) < (Math.ceil(na.width / 8) * 8 + Math.ceil(nb.width / 8) * 8) / 2 && Math.abs(pa.y - pb.y) < (Math.ceil(Math.max(na.height, 48) / 8) * 8 + Math.ceil(Math.max(nb.height, 48) / 8) * 8) / 2) nodeOverlaps++;
}
for (let e = 0; e < input.edges.length; e++) {
  const edge = input.edges[e], route = gpu.routes[e], a = gpu.nodeCenters[edge.sourceNode], b = gpu.nodeCenters[edge.targetNode];
  const aw = Math.ceil(input.nodes[edge.sourceNode].width / 8) * 8, bw = Math.ceil(input.nodes[edge.targetNode].width / 8) * 8;
  const ac = Math.ceil(Math.max(input.nodes[edge.sourceNode].height, 48) / 8) * 8, bc = Math.ceil(Math.max(input.nodes[edge.targetNode].height, 48) / 8) * 8;
  const sourceY = Math.round((a.y + (edge.sourcePortOrdinal - (edge.sourcePortCount - 1) / 2) * 8) / 8) * 8;
  const targetY = Math.round((b.y + (route.portOrder - (edge.targetPortCount - 1) / 2) * 8) / 8) * 8;
  if (!close(route.points[0]?.x, a.x + aw / 2) || !close(route.points[0]?.y, sourceY) || !close(route.points.at(-1)?.x, b.x - bw / 2) || !close(route.points.at(-1)?.y, targetY)) endpointErrors++;
  for (let p = 0; p < route.points.length; p++) {
    const point = route.points[p];
    if (!close(point.x / 8, Math.round(point.x / 8)) || !close(point.y / 8, Math.round(point.y / 8))) offGridPoints++;
    if (!p) continue;
    const prev = route.points[p - 1];
    if (!close(point.x, prev.x) && !close(point.y, prev.y)) diagonalSegments++;
    for (let n = 0; n < input.nodes.length; n++) {
      if (n === edge.sourceNode || n === edge.targetNode) continue;
      const node = input.nodes[n], center = gpu.nodeCenters[n], w = Math.ceil(node.width / 8) * 8, h = Math.ceil(Math.max(node.height, 48) / 8) * 8;
      const l = center.x - w / 2, r = center.x + w / 2, t = center.y - h / 2, bot = center.y + h / 2;
      const hit = close(point.y, prev.y) ? point.y > t + 1e-3 && point.y < bot - 1e-3 && Math.min(Math.max(point.x, prev.x), r) - Math.max(Math.min(point.x, prev.x), l) > 1e-3
        : close(point.x, prev.x) ? point.x > l + 1e-3 && point.x < r - 1e-3 && Math.min(Math.max(point.y, prev.y), bot) - Math.max(Math.min(point.y, prev.y), t) > 1e-3 : true;
      if (hit) blockedSegments++;
    }
  }
}
const groupViolations = [];
if (input.groups.length) {
  const ids = new Set(input.groups[0].memberNodeIndices), members = [...ids];
  const frame = { left: Math.min(...members.map(i => gpu.nodeCenters[i].x - Math.ceil(input.nodes[i].width / 8) * 4)) - 16, right: Math.max(...members.map(i => gpu.nodeCenters[i].x + Math.ceil(input.nodes[i].width / 8) * 4)) + 16, top: Math.min(...members.map(i => gpu.nodeCenters[i].y - Math.ceil(Math.max(input.nodes[i].height, 48) / 8) * 4)) - 40, bottom: Math.max(...members.map(i => gpu.nodeCenters[i].y + Math.ceil(Math.max(input.nodes[i].height, 48) / 8) * 4)) + 16 };
  for (let n = 0; n < input.nodes.length; n++) if (!ids.has(n)) { const node=input.nodes[n],p=gpu.nodeCenters[n],w=Math.ceil(node.width/8)*8,h=Math.ceil(Math.max(node.height,48)/8)*8; if(p.x-w/2<frame.right+8&&p.x+w/2>frame.left-8&&p.y-h/2<frame.bottom+8&&p.y+h/2>frame.top-8)groupViolations.push(`external-node:${node.id}`); }
  for (let e = 0; e < input.edges.length; e++) {
    const edge=input.edges[e],route=gpu.routes[e];let contacts=0;
    for(let p=1;p<route.points.length;p++){const a=route.points[p-1],b=route.points[p];if(close(a.y,b.y)&&a.y>frame.top+1e-3&&a.y<frame.bottom-1e-3){for(const x of [frame.left,frame.right])if(x>=Math.min(a.x,b.x)-1e-3&&x<=Math.max(a.x,b.x)+1e-3)contacts++;}else if(close(a.x,b.x)&&a.x>frame.left+1e-3&&a.x<frame.right-1e-3){for(const y of [frame.top,frame.bottom])if(y>=Math.min(a.y,b.y)-1e-3&&y<=Math.max(a.y,b.y)+1e-3)contacts++;}}
    const expected=ids.has(edge.sourceNode)!==ids.has(edge.targetNode)?1:0;if(contacts!==expected)groupViolations.push(`route:${edge.id}:contacts=${contacts}:expected=${expected}`);
  }
}
const audit = auditRouteContacts(gpu.routes);
const measured = { contacts: audit.contactCount + audit.overlapCount, bends: 0, length: 0 };
for (const route of gpu.routes) { let last=-1; for (let p=1;p<route.points.length;p++){ const axis=close(route.points[p].y,route.points[p-1].y)?0:1;if(last>=0&&last!==axis)measured.bends++;last=axis;measured.length+=Math.abs(route.points[p].x-route.points[p-1].x)+Math.abs(route.points[p].y-route.points[p-1].y); } }
const checks={nodeOverlaps,endpointErrors,diagonalSegments,offGridPoints,blockedSegments,groupBoundaryClean:groupViolations.length===0,groupViolations,independentRouteContacts:audit.contactCount,independentRouteOverlaps:audit.overlapCount,measured};
if (process.argv.includes("--debug")) console.log(JSON.stringify({gpu: {candidate:gpu.candidate, quality:gpu.quality, centers:gpu.nodeCenters, routes:gpu.routes},checks}));
if (nodeOverlaps || endpointErrors || diagonalSegments || offGridPoints || blockedSegments || groupViolations.length || measured.contacts!==gpu.quality.contacts || measured.bends!==gpu.quality.bends || !close(measured.length,gpu.quality.length)) throw new Error(`hard audit failed: ${JSON.stringify({ checks, gpu: gpu.quality })}`);
const runId=`gridstruct-${Date.now()}-${randomUUID().slice(0,8)}`;
const artifact={algorithm:"grid-structural-v1",runId,createdAt:new Date().toISOString(),input:{contract:input.contract,fixture:input.fixture,fixtureSha256:input.fixtureSha256,nodes:input.nodes,edges:input.edges,groups:input.groups,grid:input.grid,search:input.search},device:gpu.device,candidate:gpu.candidate,candidateCount:gpu.candidateCount,quality:gpu.quality,score:gpu.score,scoreDistribution:gpu.scoreDistribution,nodeCenters:gpu.nodeCenters,routes:gpu.routes,checks,timing:{gpuSearchMs:gpu.gpuSearchMs,hostWallMs:gpu.hostWallMs},transfer:gpu.transfer};
const dir=resolve(root,"artifacts/grid-structural/runs");await mkdir(dir,{recursive:true});const path=resolve(dir,`${runId}.json`);await writeFile(path,JSON.stringify(artifact,null,2));
console.log(JSON.stringify({runId,path,fixture:input.fixture,fixtureSha256:input.fixtureSha256,seed,candidates,device:gpu.device,quality:gpu.quality,scoreDistribution:gpu.scoreDistribution,checks,timing:artifact.timing,transfer:artifact.transfer}));
