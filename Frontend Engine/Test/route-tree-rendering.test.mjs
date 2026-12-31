import assert from "node:assert/strict";
import test from "node:test";
import { attachFreePortRouteSource, buildFreePortRouteRenderPlan } from "../src/Algorithms/graph/freePortCore/routeTreeRendering.ts";

test("multi-level fan-out keeps one marker at every real split and separates shared runs", () => {
  const j1 = { x: 360, y: 215 }, mid = { x: 400, y: 215 }, j2 = { x: 430, y: 215 };
  const route = {
    id: "events",
    points: [{ x: 240, y: 215 }, j1, { x: 360, y: 100 }, { x: 670, y: 100 }],
    sections: [
      { id: "events:trunk", role: "trunk", points: [{ x: 240, y: 215 }, j1] },
      { id: "events:email", role: "branch", targetPortId: "email:in", points: [j1, { x: 360, y: 100 }, { x: 670, y: 100 }] },
      { id: "events:push", role: "branch", targetPortId: "push:in", points: [j1, mid, j2, { x: 520, y: 215 }, { x: 520, y: 235 }, { x: 670, y: 235 }] },
      { id: "events:audit", role: "branch", targetPortId: "audit:in", points: [j1, j2, { x: 430, y: 370 }, { x: 670, y: 370 }] },
    ],
  };

  const plan = buildFreePortRouteRenderPlan(route, ["email:in", "push:in", "audit:in"]);
  assert.deepEqual(plan.junctions, [j1, j2]);
  const sharedPieces = plan.pieces.filter(piece => piece.shared);
  assert.equal(sharedPieces.length, 2, "the source trunk and the two-segment shared sub-trunk are each drawn once");
  assert.equal(sharedPieces.filter(piece => piece.points[0].x === j1.x && piece.points[0].y === j1.y).length, 1);
  assert.equal(sharedPieces.find(piece => piece.points[0].x === j1.x && piece.points[0].y === j1.y)?.points.length, 3, "the shared sub-trunk keeps both aligned grid segments");
  assert.ok(plan.pieces.some(piece => !piece.shared && piece.targetPortId === "email:in" && piece.points[0].x === j1.x && piece.points[0].y === j1.y));
  assert.ok(plan.pieces.some(piece => !piece.shared && piece.targetPortId === "push:in" && piece.points[0].x === j2.x && piece.points[0].y === j2.y));
  assert.ok(plan.pieces.some(piece => !piece.shared && piece.targetPortId === "audit:in" && piece.points[0].x === j2.x && piece.points[0].y === j2.y));
});

test("single-target route keeps one ordinary gradient run and has no fan-out marker", () => {
  const route = { id: "single", points: [{ x: 0, y: 0 }, { x: 30, y: 0 }, { x: 30, y: 20 }], sections: [{ id: "single", role: "trunk", targetPortId: "target", points: [{ x: 0, y: 0 }, { x: 30, y: 0 }, { x: 30, y: 20 }] }] };
  const plan = buildFreePortRouteRenderPlan(route, ["target"]);
  assert.deepEqual(plan.junctions, []);
  assert.equal(plan.pieces.length, 1);
  assert.equal(plan.pieces[0].shared, false);
  assert.equal(plan.pieces[0].targetPortId, "target");
});

test("rendered output badge lead-in preserves its port anchor and keeps the first bend orthogonal", () => {
  const anchor = { x: 30, y: 0 };
  const route = {
    id: "output-to-input",
    points: [{ x: 30, y: 10 }, { x: 30, y: 20 }, { x: 90, y: 20 }],
    sections: [{ id: "output-to-input", role: "trunk", targetPortId: "target", points: [{ x: 30, y: 10 }, { x: 30, y: 20 }, { x: 90, y: 20 }] }],
  };
  const badgeTip = { x: 10, y: 0 };
  const attached = attachFreePortRouteSource(route, badgeTip, anchor);
  const points = attached.sections[0].points;
  assert.deepEqual(points.slice(0, 4), [badgeTip, anchor, { x: 30, y: 10 }, { x: 30, y: 20 }], "the visible badge tip joins the true Port anchor before an orthogonal bridge to the original bend");
  const plan = buildFreePortRouteRenderPlan(attached, ["target"]);
  for (const piece of plan.pieces) for (let index = 1; index < piece.points.length; index += 1) {
    const start = piece.points[index - 1], end = piece.points[index];
    assert.ok(Math.abs(start.x - end.x) < 0.01 || Math.abs(start.y - end.y) < 0.01,
      `rendered segment ${start.x},${start.y} -> ${end.x},${end.y} remains orthogonal`);
  }
});

test("fan-out rendering keeps the badge lead-in and shared trunk as one continuous source path", () => {
  const badgeTip = { x: 0, y: 0 }, anchor = { x: 30, y: 0 }, fork = { x: 50, y: 0 };
  const route = {
    id: "fanout-source",
    points: [anchor, fork, { x: 50, y: 20 }],
    sections: [
      { id: "fanout-source:trunk", role: "trunk", points: [anchor, fork] },
      { id: "fanout-source:a", role: "branch", targetPortId: "a", points: [fork, { x: 80, y: 0 }, { x: 80, y: 20 }] },
      { id: "fanout-source:b", role: "branch", targetPortId: "b", points: [fork, { x: 50, y: 20 }] },
    ],
  };
  const attached = attachFreePortRouteSource(route, badgeTip, anchor);
  const plan = buildFreePortRouteRenderPlan(attached, ["a", "b"]);
  const trunkPieces = plan.pieces.filter(piece => piece.role === "trunk");
  assert.ok(trunkPieces.length > 0);
  assert.deepEqual(trunkPieces[0].points[0], badgeTip);
  for (let index = 1; index < trunkPieces.length; index += 1) {
    assert.deepEqual(trunkPieces[index].points[0], trunkPieces[index - 1].points.at(-1),
      "the next painted trunk run starts exactly at the preceding run's end");
  }
  for (const piece of plan.pieces) for (let index = 1; index < piece.points.length; index += 1) {
    const before = piece.points[index - 1], after = piece.points[index];
    assert.ok(Math.abs(before.x - after.x) < 0.01 || Math.abs(before.y - after.y) < 0.01,
      "every shared and target branch run stays orthogonal");
  }
});
