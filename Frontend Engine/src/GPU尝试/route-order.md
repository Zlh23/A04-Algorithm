# Native 019 route-order study

## Frozen input and scope

The first comparison uses `current.json` SHA-256 `d7b62deb80bfa249dc2c1fedfcd67102492015a92f56271177338772f037af3d`: 8 nodes, 10 single-target relations, five ProjectData receiver Ports, the existing Backend Group, and the same node centers. Six routes stay pinned to their original option IDs and exact polylines. The four variable relations are GitHub, Embedding, 021 FAE layout engine, and 021 FAE node sizing.

The finite-menu comparison enumerates all 24 orders of those four edges. The independent 8px lattice comparison computes each route separately with the original exact Port anchors and node rectangles as hard constraints, then audits contacts across the complete ten-route graph. It does not avoid other routes, so it tests independent geometric routing rather than a global conflict optimizer.

## Findings

| Comparison | Full-graph conflicts | Bends | Length |
| --- | ---: | ---: | ---: |
| Frozen current | 10 (10 point contacts, 0 overlaps) | 18 | 4232 px |
| Finite menu, best of 24 orders | 10 | 18 | 4232 px |
| Finite menu, other 12 orders | 12 | 18 | 4232 px |
| Independent shortest grid paths, all 24 orders | 13 (12 point contacts, 1 overlap) | 18 | 4232 px |

For this fixed layout and menu, the score is determined entirely by the relative order of Embedding and GitHub: Embedding first gives 10; GitHub first gives 12. The two 021 FAE routes can appear in any positions without changing that result. The menu’s best order matches the frozen layout’s contact count. Independent per-route shortest paths ignore order and produce 13 conflicts for every permutation.

The B reference reports zero contacts, 23 bends, and 2772 px under its own layout. Its centers and Port geometry differ from the frozen prototype, so those figures are context, not a same-input comparison. The structure reference records bounds, Group frame, all 20 Port anchors, and all 10 polylines. The SVGs in this directory show the complete graph; the JSON keeps exact Port IDs and route points.

## B-center order transfer

`b-center-menu.json` rounds the B reference center coordinates to 8 px, applies one shared translation into the prototype grid, and retains prototype node dimensions, Port IDs, anchor offsets, sides, Groups, and receiver Ports. The resulting centers preserve B’s x/y ordering. All eight nodes already fit without overlap or an external-node/Group clearance violation, so the experiment needed zero node-separation moves.

At these migrated centers the existing finite route menu has no valid candidate for `boundary-call:superwork-mcp-api:external-agent` and `domain-call:project-data-runtime-services:project-validation`. The other eight edges have candidates. Since an empty edge menu cannot be repaired by choosing different options for other edges or changing route order, no complete ten-edge layout exists inside this finite menu at these fixed centers and Port contracts. The four scoped option combinations were therefore not enumerated.

An isolated 8px grid probe then routed each blocked edge by itself, retaining all migrated centers, node boxes, exact prototype Port anchors, and Group rules while ignoring other routes. Both probes passed endpoint, orthogonal, grid, node-obstacle, and Group-boundary checks: MCP to external-agent is 4 bends / 456 px; ProjectData runtime services to ProjectValidation is 4 bends / 256 px. This proves these two paths exist outside the finite menu. It does not establish their contacts with other routes or a full-graph zero-contact solution.

No global infeasibility claim is made for other route families, changing the other six route choices, other center placements, or joint grid routing.

## Search boundary

No web, GitHub, embedding, or external graph search was used. The study reads only the frozen local prototype and structure reference. It does not establish a global optimum or general behavior for other graph topologies.
