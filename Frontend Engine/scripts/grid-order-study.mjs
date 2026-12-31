import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { evaluatePlacement } from "./grid-gpu-prototype-oracle.mjs";
import { auditRouteContacts } from "./grid-gpu-route-audit.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const sourcePath = resolve(root, "artifacts/grid-gpu-prototype/current.json");
const outDir = resolve(root, "artifacts/grid-gpu-prototype/order");
const raw = await readFile(sourcePath);
const sourceHash = createHash("sha256").update(raw).digest("hex");
const snapshot = JSON.parse(raw);
const referencePath = resolve(root, "artifacts/grid-gpu-prototype/reference/native-019-reference.json");
const referenceRaw = await readFile(referencePath);
const referenceHash = createHash("sha256").update(referenceRaw).digest("hex");
const reference = JSON.parse(referenceRaw);
const input = { ...snapshot, nodes: snapshot.nodes.map(n => ({ ...n, cell: [(n.center.x - snapshot.grid.originX) / snapshot.grid.stepX, (n.center.y - snapshot.grid.originY) / snapshot.grid.stepY] })) };
const baselineRoutes = snapshot.routes;
const baselineOptions = baselineRoutes.map(r => r.chosenOption);
const edgeIds = ["external-call:github-history-access:project-data", "external-call:optional-embedding-http-api:project-data", "external-call:free-port-layout-engine:project-data", "external-call:free-port-node-sizing:project-data"];
const edgeIndices = edgeIds.map(id => input.edges.findIndex(e => e.id === id));
if (sourceHash !== "d7b62deb80bfa249dc2c1fedfcd67102492015a92f56271177338772f037af3d" || edgeIndices.some(i => i < 0) || input.nodes.length !== 8 || input.edges.length !== 10 || input.routes.length !== 10) throw new Error("Frozen native-019 baseline or the four scoped edges changed.");
if (reference.currentGpuPrototype?.runId !== snapshot.runId || reference.sourceSha256 !== "5a0e008f52f1a1868ddb07ce81d41c1168178b3135e08e9faab59f881723c558") throw new Error("Structure reference does not describe the frozen native-019 source snapshot.");
const fixedIndices = input.edges.map((_, i) => i).filter(i => !edgeIndices.includes(i));
const frozen = fixedIndices.map(i => baselineRoutes[i]);
const permutations = values => values.length ? values.flatMap((v, i) => permutations([...values.slice(0, i), ...values.slice(i + 1)]).map(tail => [v, ...tail])) : [[]];
const orders = permutations(edgeIndices);
const add = (a, b) => ({ x: a.x + b.x, y: a.y + b.y });
const same = (a, b) => Math.abs(a.x - b.x) < 1e-4 && Math.abs(a.y - b.y) < 1e-4;
const compress = points => {
  const result = [];
  for (const p of points) {
    if (result.length && same(p, result.at(-1))) continue;
    while (result.length > 1) {
      const a = result.at(-2), b = result.at(-1);
      if (Math.abs(a.x - b.x) < 1e-4 && Math.abs(b.x - p.x) < 1e-4 || Math.abs(a.y - b.y) < 1e-4 && Math.abs(b.y - p.y) < 1e-4) result.pop();
      else break;
    }
    result.push(p);
  }
  return result;
};
const pathLength = p => p.slice(1).reduce((s, q, i) => s + Math.abs(q.x - p[i].x) + Math.abs(q.y - p[i].y), 0);
const pathBends = p => p.slice(1, -1).reduce((s, q, i) => s + ((Math.abs(q.x - p[i].x) < 1e-4) !== (Math.abs(p[i + 2].x - q.x) < 1e-4) ? 1 : 0), 0);
const makeRoute = (edgeIndex, points) => ({ id: input.edges[edgeIndex].id, sourcePortId: input.edges[edgeIndex].sourcePortId, targetPortId: input.edges[edgeIndex].targetPortId, points: compress(points) });

function routeEndpoints(edgeIndex) {
  const edge = input.edges[edgeIndex], g = input.grid, a = input.nodes[edge.sourceNode].center, b = input.nodes[edge.targetNode].center;
  const start = { x: a.x + edge.sourceLocalX, y: a.y + edge.sourceLocalY }, end = { x: b.x + edge.targetLocalX, y: b.y + edge.targetLocalY };
  const sx = start.x + (edge.sourceSide === "east" ? g.stub : -g.stub), tx = end.x + (edge.targetSide === "east" ? g.stub : -g.stub);
  const gridStart = { x: (edge.sourceSide === "east" ? Math.ceil(sx / g.routePitch) : Math.floor(sx / g.routePitch)) * g.routePitch, y: Math.round(start.y / g.routePitch) * g.routePitch };
  const gridEnd = { x: (edge.targetSide === "east" ? Math.ceil(tx / g.routePitch) : Math.floor(tx / g.routePitch)) * g.routePitch, y: Math.round(end.y / g.routePitch) * g.routePitch };
  return { edge, start, end, sourceStub: { x: sx, y: start.y }, targetStub: { x: tx, y: end.y }, gridStart, gridEnd };
}
function groupBounds() {
  const g = input.grid, members = input.groups[0].memberNodeIndices.map(i => input.nodes[i]);
  return { l: Math.min(...members.map(n => n.center.x - n.width / 2)) - g.groupPadding, r: Math.max(...members.map(n => n.center.x + n.width / 2)) + g.groupPadding, t: Math.min(...members.map(n => n.center.y - n.height / 2)) - g.groupPadding - g.groupHeaderHeight, b: Math.max(...members.map(n => n.center.y + n.height / 2)) + g.groupPadding };
}
const group = groupBounds();
function segmentBlocked(a, b) {
  for (const n of input.nodes) {
    const l = n.center.x - n.width / 2, r = n.center.x + n.width / 2, t = n.center.y - n.height / 2, bot = n.center.y + n.height / 2;
    if (Math.abs(a.y - b.y) < 1e-4 && a.y > t + 1e-4 && a.y < bot - 1e-4 && Math.min(Math.max(a.x, b.x), r) - Math.max(Math.min(a.x, b.x), l) > 1e-4) return true;
    if (Math.abs(a.x - b.x) < 1e-4 && a.x > l + 1e-4 && a.x < r - 1e-4 && Math.min(Math.max(a.y, b.y), bot) - Math.max(Math.min(a.y, b.y), t) > 1e-4) return true;
  }
  return false;
}
function boundaryCrossings(a, b) {
  let count = 0;
  const crossed = (a, b, boundary) => a < boundary - 1e-4 && b >= boundary - 1e-4 || a > boundary + 1e-4 && b <= boundary + 1e-4;
  if (Math.abs(a.y - b.y) < 1e-4 && a.y > group.t + 1e-4 && a.y < group.b - 1e-4) for (const x of [group.l, group.r]) if (crossed(a.x, b.x, x)) count++;
  if (Math.abs(a.x - b.x) < 1e-4 && a.x > group.l + 1e-4 && a.x < group.r - 1e-4) for (const y of [group.t, group.b]) if (crossed(a.y, b.y, y)) count++;
  return count;
}
function routeGroupValid(edgeIndex, route) {
  const edge = input.edges[edgeIndex], members = new Set(input.groups[0].memberNodeIndices), expected = Number(members.has(edge.sourceNode) !== members.has(edge.targetNode));
  const hits = new Set();
  for (let i=1;i<route.points.length;i++) { const a=route.points[i-1],b=route.points[i];
    if (Math.abs(a.y-b.y)<1e-4 && a.y>group.t+1e-4 && a.y<group.b-1e-4) for(const x of [group.l,group.r]) if(x>=Math.min(a.x,b.x)-1e-4&&x<=Math.max(a.x,b.x)+1e-4)hits.add(`${x},${a.y}`);
    if (Math.abs(a.x-b.x)<1e-4 && a.x>group.l+1e-4 && a.x<group.r-1e-4) for(const y of [group.t,group.b]) if(y>=Math.min(a.y,b.y)-1e-4&&y<=Math.max(a.y,b.y)+1e-4)hits.add(`${a.x},${y}`);
  }
  return hits.size === expected;
}
function routeHardCheck(edgeIndex, route) {
  const ep = routeEndpoints(edgeIndex), points = route.points;
  const endpointErrors = Number(!same(points[0], ep.start)) + Number(!same(points.at(-1), ep.end));
  const diagonalSegments = points.slice(1).filter((p, i) => Math.abs(p.x-points[i].x)>1e-4 && Math.abs(p.y-points[i].y)>1e-4).length;
  const offGridPoints = points.filter(p => Math.abs(p.x/input.grid.routePitch-Math.round(p.x/input.grid.routePitch))>1e-4 || Math.abs(p.y/input.grid.routePitch-Math.round(p.y/input.grid.routePitch))>1e-4).length;
  const blockedSegments = points.slice(1).filter((p,i)=>segmentBlocked(points[i],p)).length;
  const groupBoundaryClean = routeGroupValid(edgeIndex,route);
  return { endpointErrors, diagonalSegments, offGridPoints, blockedSegments, groupBoundaryClean, valid: !endpointErrors&&!diagonalSegments&&!offGridPoints&&!blockedSegments&&groupBoundaryClean };
}
const lineMetrics = (routes, audit) => routes.map(route => {
  const pairs = audit.pairs.filter(p => p.routeA === route.id || p.routeB === route.id);
  return { id: route.id, bends: pathBends(route.points), length: pathLength(route.points), contactCount: pairs.reduce((s,p)=>s+p.contacts.length,0), overlapCount: pairs.reduce((s,p)=>s+p.overlaps.length,0) };
});

// Deterministic Dijkstra on the 8px lattice. Each route is solved independently
// with bends before length; node rectangles and Group boundary constraints are hard.
function shortestGridRoute(edgeIndex, priorRoutes) {
  const ep = routeEndpoints(edgeIndex), { gridStart: s, gridEnd: goal } = ep, pitch = input.grid.routePitch;
  const bounds = { minX: Math.min(...input.nodes.map(n => n.center.x - n.width / 2)) - 256, maxX: Math.max(...input.nodes.map(n => n.center.x + n.width / 2)) + 256, minY: Math.min(...input.nodes.map(n => n.center.y - n.height / 2)) - 256, maxY: Math.max(...input.nodes.map(n => n.center.y + n.height / 2)) + 256 };
  const dirs = [[pitch, 0], [-pitch, 0], [0, pitch], [0, -pitch]], key = (x, y, d) => `${x},${y},${d}`;
  const heap = [], push = item => { heap.push(item); let i = heap.length - 1; while (i) { const p = (i - 1) >> 1; if (heap[p].cost <= item.cost) break; heap[i] = heap[p]; i = p; } heap[i] = item; }, pop = () => { const top = heap[0], last = heap.pop(); if (heap.length) { let i = 0; while (i * 2 + 1 < heap.length) { let c = i * 2 + 1; if (c + 1 < heap.length && heap[c + 1].cost < heap[c].cost) c++; if (heap[c].cost >= last.cost) break; heap[i] = heap[c]; i = c; } heap[i] = last; } return top; };
  const targetInside = new Set(input.groups[0].memberNodeIndices), expectedCross = Number(targetInside.has(ep.edge.sourceNode) !== targetInside.has(ep.edge.targetNode));
  const first = { x: s.x, y: s.y, d: -1, cross: boundaryCrossings(ep.start, ep.sourceStub) + boundaryCrossings(ep.sourceStub, s), cost: 0, prev: null };
  const states = new Map([[key(first.x, first.y, first.d) + `,${first.cross}`, first]]); push(first);
  let final = null, expanded = 0;
  while (heap.length && expanded++ < 180000) {
    const cur = pop(); if (cur.done) { final = cur; break; }
    if (cur.x === goal.x && cur.y === goal.y) {
      const candidate = makeRoute(edgeIndex, [ep.start, ep.sourceStub, ...(function* () { const points = []; for (let q = cur; q; q = q.prev) points.push({ x: q.x, y: q.y }); yield* points.reverse(); })(), ep.targetStub, ep.end]);
      const crosses = cur.cross + boundaryCrossings(goal, ep.targetStub);
      if (crosses === expectedCross && !segmentBlocked(goal, ep.targetStub)) { cur.done = true; cur.completeRoute = candidate; cur.cost += 1; final = cur; break; }
    }
    for (let d = 0; d < 4; d++) {
      const [dx, dy] = dirs[d], x = cur.x + dx, y = cur.y + dy;
      if (x < bounds.minX || x > bounds.maxX || y < bounds.minY || y > bounds.maxY) continue;
      const a = { x: cur.x, y: cur.y }, b = { x, y }; if (segmentBlocked(a, b)) continue;
      const cross = cur.cross + boundaryCrossings(a, b); if (cross > expectedCross) continue;
      const bend = cur.d >= 0 && cur.d !== d ? 1 : 0;
      const cost = cur.cost + bend * 100 + pitch;
      const k = key(x, y, d) + `,${cross}`, old = states.get(k); if (old && old.cost <= cost) continue;
      const next = { x, y, d, cross, cost, prev: cur }; states.set(k, next); push(next);
    }
  }
  if (!final?.completeRoute) throw new Error(`No valid obstacle-grid route for ${input.edges[edgeIndex].id}; expanded=${expanded}`);
  const route = final.completeRoute;
  if (!routeGroupValid(edgeIndex, route) || route.points.some((p, i) => i && segmentBlocked(route.points[i - 1], p))) throw new Error(`Grid route hard check failed for ${route.id}`);
  return route;
}

const rows = [];
for (const order of orders) {
  const fullOrder = [...fixedIndices, ...order];
  const choices = [...baselineOptions]; for (const i of edgeIndices) choices[i] = -1;
  const menu = evaluatePlacement(input, input.nodes.flatMap(n => n.cell), fullOrder, choices);
  if (!menu.valid) throw new Error(`Finite menu route failed for ${order.map(i => input.edges[i].id).join(",")}`);
  for (const i of fixedIndices) if (JSON.stringify(menu.routes.find(r => r.id === input.edges[i].id)?.points) !== JSON.stringify(baselineRoutes[i].points)) throw new Error(`Frozen route changed in menu run: ${input.edges[i].id}`);
  const gridRoutes = [...frozen];
  for (const i of order) gridRoutes.push(shortestGridRoute(i, gridRoutes));
  const gridById = new Map(gridRoutes.map(r => [r.id, r])), wholeGrid = input.edges.map(e => gridById.get(e.id));
  const menuById = new Map(menu.routes.map(r => [r.id, r])), wholeMenu = input.edges.map(e => menuById.get(e.id));
  const menuHardChecks = wholeMenu.map((r,i)=>routeHardCheck(i,r));
  if (menuHardChecks.some(c=>!c.valid)) throw new Error(`Finite-menu hard check failed for ${order.map(i=>input.edges[i].id).join(",")}: ${JSON.stringify(menuHardChecks.map((c,i)=>c.valid?null:{id:wholeMenu[i].id,...c}).filter(Boolean))}`);
  const menuAudit = auditRouteContacts(wholeMenu);
  const gridAudit = auditRouteContacts(wholeGrid);
  const gridHardChecks = wholeGrid.map((r,i)=>routeHardCheck(i,r));
  if (gridHardChecks.some(c=>!c.valid)) throw new Error(`Grid hard check failed for ${order.map(i=>input.edges[i].id).join(",")}`);
  if (menuAudit.contactCount + menuAudit.overlapCount !== menu.crossings) throw new Error("Finite-menu score differs from full-graph route audit.");
  const gridMetrics = { crossings: gridAudit.contactCount + gridAudit.overlapCount, contacts: gridAudit.contactCount, overlaps: gridAudit.overlapCount, bends: wholeGrid.reduce((s, r) => s + pathBends(r.points), 0), length: wholeGrid.reduce((s, r) => s + pathLength(r.points), 0) };
  rows.push({ order: order.map(i => input.edges[i].id), menu: { valid: menu.valid, hardChecks: menuHardChecks, crossings: menu.crossings, audit: menuAudit, bends: menu.bends, length: menu.length, chosenOptions: Object.fromEntries(edgeIndices.map(i => [input.edges[i].id, menu.chosenOptions[i]])), candidateCounts: Object.fromEntries(edgeIndices.map(i => [input.edges[i].id, menu.options[i].length])), lineMetrics: lineMetrics(wholeMenu, menuAudit), routes: wholeMenu }, grid: { valid: true, hardChecks: gridHardChecks, ...gridMetrics, audit: gridAudit, lineMetrics: lineMetrics(wholeGrid, gridAudit), routes: wholeGrid } });
}
const orderKey = row => row.order.join(" | ");
const bestMenu = [...rows].sort((a, b) => a.menu.crossings - b.menu.crossings || a.menu.bends - b.menu.bends || a.menu.length - b.menu.length || orderKey(a).localeCompare(orderKey(b)))[0];
const bestGrid = [...rows].sort((a, b) => a.grid.crossings - b.grid.crossings || a.grid.bends - b.grid.bends || a.grid.length - b.grid.length || orderKey(a).localeCompare(orderKey(b)))[0];
const baselineAudit = auditRouteContacts(baselineRoutes);
async function renderSvg(title, routes, audit, fileName) {
  const width = 1420, height = 760, pad = 64, plotWidth = 1120, xs = input.nodes.map(n => [n.center.x - n.width / 2, n.center.x + n.width / 2]).flat(), ys = input.nodes.map(n => [n.center.y - n.height / 2, n.center.y + n.height / 2]).flat(), minX = Math.min(...xs) - 48, maxX = Math.max(...xs) + 48, minY = Math.min(...ys) - 48, maxY = Math.max(...ys) + 48;
  const px = x => pad + (x - minX) * plotWidth / (maxX - minX), py = y => pad + (y - minY) * (height - pad * 2) / (maxY - minY), colors = ["#2070b4", "#bd4a36", "#39845b", "#8b59ab", "#bb791a", "#267f86", "#d05b91", "#65758a", "#749b27", "#5c55bd"];
  const rmap = new Map(routes.map(r => [r.id, r])), member = new Set(input.groups[0].memberNodeIndices), members = [...member].map(i => input.nodes[i]), gl = Math.min(...members.map(n => n.center.x-n.width/2))-input.grid.groupPadding, gr = Math.max(...members.map(n => n.center.x+n.width/2))+input.grid.groupPadding, gt = Math.min(...members.map(n => n.center.y-n.height/2))-input.grid.groupPadding-input.grid.groupHeaderHeight, gb = Math.max(...members.map(n => n.center.y+n.height/2))+input.grid.groupPadding;
  const shapes = [ `<rect x="${px(gl)}" y="${py(gt)}" width="${px(gr)-px(gl)}" height="${py(gb)-py(gt)}" rx="10" fill="#eaf1fa" stroke="#506b8b" stroke-width="2"/><text x="${px(gl)+8}" y="${py(gt)+18}" font-family="sans-serif" font-size="14" fill="#38516f">Backend group</text>` ];
  for (let i=0;i<input.edges.length;i++) { const r=rmap.get(input.edges[i].id); shapes.push(`<polyline points="${r.points.map(p=>`${px(p.x)},${py(p.y)}`).join(" ")}" fill="none" stroke="${colors[i]}" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" opacity=".82"/>`); }
  for (const n of input.nodes) { const x=px(n.center.x-n.width/2),y=py(n.center.y-n.height/2),w=px(n.center.x+n.width/2)-x,h=py(n.center.y+n.height/2)-y; shapes.push(`<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="7" fill="#fff" stroke="#273548" stroke-width="2"/><text x="${x+w/2}" y="${y+h/2+5}" text-anchor="middle" font-family="sans-serif" font-size="12" fill="#172333">${n.label.replaceAll("&","&amp;").replaceAll("<","&lt;")}</text>`); }
  shapes.push(`<text x="${pad}" y="28" font-family="sans-serif" font-size="19" font-weight="bold">${title}</text>`,`<text x="${pad}" y="52" font-family="sans-serif" font-size="13">Whole graph: ${audit.contactCount} point contacts + ${audit.overlapCount} overlaps = ${audit.contactCount+audit.overlapCount} conflicts</text>`);
  for (let i=0;i<input.edges.length;i++) { const e=input.edges[i], label=`${e.label} · ${e.id.split(":")[0]}`; shapes.push(`<line x1="1140" y1="${90+i*54}" x2="1166" y2="${90+i*54}" stroke="${colors[i]}" stroke-width="4"/><text x="1174" y="${94+i*54}" font-family="sans-serif" font-size="12" fill="#253346">${label.replaceAll("&","&amp;").replaceAll("<","&lt;")}</text>`); }
  await writeFile(resolve(outDir,fileName),`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><rect width="100%" height="100%" fill="#fff"/>${shapes.join("")}</svg>\n`);
}
await mkdir(outDir, { recursive: true });
await renderSvg(`Finite menu, best order (${bestMenu.menu.crossings} conflicts)`, bestMenu.menu.routes, bestMenu.menu.audit, "best-menu.svg");
await renderSvg(`Independent grid paths, best order (${bestGrid.grid.crossings} conflicts)`, bestGrid.grid.routes, bestGrid.grid.audit, "best-grid.svg");
const result = { study: "native-019-grid-route-order-v1", frozenSource: { path: "artifacts/grid-gpu-prototype/current.json", sha256: sourceHash, runId: snapshot.runId, nodes: input.nodes.length, edges: input.edges.length, baseline: { crossings: baselineAudit.contactCount + baselineAudit.overlapCount, contacts: baselineAudit.contactCount, overlaps: baselineAudit.overlapCount, bends: input.routes.reduce((s, r) => s + pathBends(r.points), 0), length: input.routes.reduce((s, r) => s + pathLength(r.points), 0) } }, referenceComparison: { path: "artifacts/grid-gpu-prototype/reference/native-019-reference.json", sha256: referenceHash, fixtureSha256: reference.sourceSha256, sameFrozenRunId: reference.currentGpuPrototype.runId === snapshot.runId, bReference: { origin: reference.bReference.origin, crossings: reference.bReference.quality.crossings, bends: reference.bReference.quality.bends, length: reference.bReference.quality.totalLength, nodePositionsDiffer: JSON.stringify(reference.bReference.positions) !== JSON.stringify(Object.fromEntries(input.nodes.map(n => [n.id, n.center]))) }, expression: "reference JSON records bounds, group frame, all 20 port anchors, 10 routed polylines and hard checks. This study records the same frozen current positions through current.json hash, then adds full 10-route polylines and per-line/full-graph audit for all 24 menu/grid outputs. The two SVGs label relation lines and show node/group geometry; Port ID/order/anchor detail remains in JSON, not drawn into the SVG." }, scope: { fixedEdgeIds: fixedIndices.map(i => input.edges[i].id), permutedEdgeIds: edgeIds, preservedProjectDataReceiverPortIds: input.edges.filter(e => input.nodes[e.targetNode]?.id === "domain:project-data").map(e => e.targetPortId), grid: input.grid, searchDomain: "fixed node centers and exact native Port anchors; 8px grid; all node interiors hard obstacles; Group crossing count enforced; independent per-route Dijkstra minimizes bends, then length" }, searchLimits: { externalSearch: "No web, GitHub, embedding, or other external search was performed; inputs came only from the frozen local current.json.", graphScope: "one fixed native-019 layout, eight Nodes, ten single-target relations; six routes and all node centers frozen; only four named edges permuted", menu: "existing finite option generator only; no route family beyond the menu", grid: "independent shortest per-route paths; other routes are not routing obstacles, so the 24 permutations intentionally yield the same grid result; full-graph conflicts are measured after routing, not optimized globally", inference: "results establish properties only for this frozen placement and cannot establish global layout optimality or behavior on other graph topologies" }, menuDefinition: "The existing finite options from grid-gpu-prototype-oracle are evaluated in the supplied route order. Six non-study routes are pinned to the frozen chosenOption and evaluated first; the four scoped routes are permuted. This records route-menu order sensitivity, not a layout search.", gridDefinition: "Independent lattice Dijkstra; it does not consume the finite route-option menu or avoid other routes. Every selected segment is checked against node interiors; full-graph contacts and overlaps are audited afterward as soft quality metrics.", permutations: rows, best: { menu: bestMenu.order, grid: bestGrid.order }, interpretation: { menuRange: [Math.min(...rows.map(r => r.menu.crossings)), Math.max(...rows.map(r => r.menu.crossings))], gridRange: [Math.min(...rows.map(r => r.grid.crossings)), Math.max(...rows.map(r => r.grid.crossings))], menuVsGridBest: { menu: { crossings: bestMenu.menu.crossings, bends: bestMenu.menu.bends, length: bestMenu.menu.length }, grid: { crossings: bestGrid.grid.crossings, bends: bestGrid.grid.bends, length: bestGrid.grid.length } } } };
await writeFile(resolve(outDir, "study.json"), JSON.stringify(result, null, 2) + "\n");
console.log(JSON.stringify({ sourceHash, permutations: rows.length, bestMenu: { order: bestMenu.order, crossings: bestMenu.menu.crossings, bends: bestMenu.menu.bends, length: bestMenu.menu.length }, bestGrid: { order: bestGrid.order, crossings: bestGrid.grid.crossings, bends: bestGrid.grid.bends, length: bestGrid.grid.length }, menuRange: result.interpretation.menuRange, gridRange: result.interpretation.gridRange }, null, 2));
