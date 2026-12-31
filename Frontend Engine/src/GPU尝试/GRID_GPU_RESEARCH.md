# A04 GPU 网格结构布线研究记录

## 联合拓扑与几何优化

当前统一入口：研究一个全 GPU 并行的自适应大邻域搜索（ALNS），联合决定结构拓扑与网格几何；所有最终候选沿用正式 Algorithm B 的硬规则、原损失和精确检查。目标设备 RTX 3070 Laptop GPU，步长默认8px。目标画布默认700×700px，简单场景用500×250px，并支持任意像素软目标，不是格点数量；搜索预算目标为500s。以上是实验配置，不是正确性前提。

状态写作 $X=(T,Z)$。拓扑 $T=(N_s,P_o,C_r,L_o,B_f)$ 包括节点分离与相对序、Port 侧序及接收边分配、通道绕行、线序和树分叉；几何 $Z$ 包括节点与唯一 Group 框、Port/标签锚点、路线折点和树分支坐标。只允许一个自动收紧 Group；同侧内外路线零穿越，跨界路线一次穿越，禁止多 Group。发送 Port 只在左右侧且最多承载一条关系，接收端为 Node 边界自由点，标签不得重叠。双向关系保留为一条且方向语义不变；同关系树仅分叉点免计弯，主干普通折弯仍计一次；不同关系不得共用物理线段，但可在满足间距时使用同一宽通道的不同轨道。内层对固定拓扑求差分约束几何，外层用 GPU ALNS 破坏和重建局部拓扑。

历史证据与项目背景见下文；研究方案见[联合拓扑与几何优化：研究设计](#联合拓扑与几何优化研究设计)，实施步骤见[实施计划](#实施计划)。

> **接手先读**：本页是 `prototype-all-gpu-grid-layout` 的长期研究记录，任务仍为 `in_progress`，属于 Plan `node-layout-research-platform`。先读本页首屏、[原型运行说明](./GRID_GPU_PROTOTYPE.md) 和 [原生 019 route-order 记录](../../artifacts/grid-gpu-prototype/order/README.md)。本页区分正式 B、隔离原型和研究方案；只有输入、几何契约、预算与评分口径一致的结果才可直接比较。
>
> **研究重心**：从 GPU 数据并行与损失结构研究可迁移的布局/布线搜索。native-019 与 Cursor Bridge 是样本，不是唯一目标。优化目标是保持正式 Algorithm B 的 loss 与硬合法性定义，找合法完整布局并降低同一 B loss；研究目标不以 019 零交叉为成功门槛。旧计划 R1–R4 及清零门槛已撤销。有限搜索没找到解不构成无解证明。

## 历史快照与快速恢复（记录时状态）

- 基准 fixture：`Test/fixtures/superwork-backend-019.json`，SHA-256 `5a0e008f52f1a1868ddb07ce81d41c1168178b3135e08e9faab59f881723c558`；8 Nodes、10 single-target Relations、20 原生 Ports、1 Backend Group，无 fanout。
- 记录中的隔离 GPU snapshot：`Frontend Engine/artifacts/grid-gpu-prototype/current.json`，run `gridgpu-1798618075870-b3129d79`，seed 90210、RTX 3070 Laptop GPU、64 chains × 2,048 proposals；10 contacts、0 overlaps、18 bends、4,232 px。
- 正式 B 原生参照：`Frontend Engine/artifacts/grid-gpu-prototype/reference/formal-b-native-019.json`；同一 fixture/seed/device，40s 上限，29.208s 返回；B 自己的坐标与 Port 几何下 0 contacts、23 bends、2,772 px，硬几何检查通过。这不是 8px 全顶点网格结果。
- 固定原型几何的 24 route orders 给整图 10–12 contacts；独立 8px shortest paths 忽略其他路线，整图审计为 13。B-center迁移有两条边的 finite menu 为空，因而没有完整十边菜单；单边合法网格路径不证明整图零冲突。
- 记录时的 Superwork 测试快照（2026-12-30 09:47:42 UTC）：typecheck 通过，`prototype-all-gpu-grid-layout-smoke` 失败。当时 smoke Run `948c5ab5-4e7a-4362-8472-1f3e790f41ae` 及先前 Run `221398ee-5fd4-4347-aba8-e5ff0974b96a` 在 harness `run.mjs:32` 对 GPU device 字符串做 `assert.match`，实际为 `undefined`。更早Run `01b061df-68ea-4125-bc98-5807223cd204` 也是相同故障；历史 Run `859845db-4789-4b46-9624-304b8b0f6550` 和 `6a6fe2d9-9ad1-4b70-84d0-2a62dca01f40` 曾通过，不能替代当前状态。当时任务状态为 `in_progress`；实时状态以 Superwork 记录为准。

## 研究边界与来源层级

1. **正式 B**：生产 Algorithm B 的最终 loss、硬几何检查、候选选择、精确路由与 cache contract。
2. **网格原型**：独立 CUDA 研究代码的 state、route menu、目标与检查，不是正式 B。
3. **研究方案**：外部算法启发与拟做的结构候选/联合路线搜索；本页数学设计和阶段方案不是已实现事实。
4. **观测**：记录 fixture hash、run ID、device、输入几何、预算、独立 audit 与产物路径。不同坐标、端口锚点、menu 或 loss 下的数据不串成单一提升序列。

记录时 task 扩为四阶段：离线真实参照；逐因素隔离能力；GPU 拓扑结构候选搜索；配对消融和留出验证。实现不能写死 019 IDs、名称或目标坐标，原型运行输入不能读 reference artifact。

## 正式 B 目标、硬约束与计算层次

最终排序在 `Frontend Engine/src/Algorithms/graph/algorithmGpu/freePortLayoutGpu.ts`：

```text
objective = crossings × 1,000,000
          + directionPreferencePenalty × 1,200
          + compactnessCost
          + (length + 52 × bends) / 100,000
compactnessCost = max(1, width/targetWidth, height/targetHeight) - 1
                + 0.8 × area/(targetWidth × targetHeight)
                + 0.08 × height/targetHeight
```

Crossings 在可行布局之间先决定排序；方向一致性、占地及 length/bends 随后影响结果。它不是只优化 crossings。candidate hard rank 的数值大惩罚项显式计 pairwise、route/node、lane 失败；其它项由 `hard.ok` 拒绝，不应说每个硬项都有独立rank权重。最终 acceptance 要求 `hard.ok && routesClearOfNodes && nodesOutsideGroups`。精确检查汇总于 `Frontend Engine/src/Algorithms/graph/algorithmGpu/gpuFinalRouter.ts:465–471`，覆盖 Node pairwise spacing、lane clearance、Port labels、output side、orthogonality、Group boundary、外部 Node/Group clearance、route/node 与端点。`:475–477` 的 `exactCandidateRank` 是 B内层route-order搜索比较最多两个次序/候选的排序，不是外层正式 B objective。

正式 B 的 CUDA scorer 是**节点位置代理**，不是最终 objective：`freePortLayoutNodeScorer.ts:92–116` 以直线端点曼哈顿长度、占地、比例、重叠罚和直线 crossing proxy 筛位置；finalists 再走精确路由/几何验收。native-019 正式运行是 CUDA 批量评分、CPU 精确路由与检查，不能描述成 B 全部布线都在 GPU。

## 019 端口、标签与 Group 几何契约

不能把 Port group 的 aggregate side 当成其中所有 Port 的方向。正式 B artifact 中 `portSides`、`portOrders`、`ports`、routes 可对照 fixture 原图。ProjectValidation aggregate `outputs` side 是 EAST；单个 `task-test-status` Port 实际是 WEST，`test-report-ingress` 与 `project-validation-test-runs` 是 EAST。每个 Port 的真实 ID、owner、label、side、anchor 和 side-local order 都是契约。

正式 B Backend Group frame：`x=[−186.726, 62.033]`, `y=[43.711, 361.711]`。8 条跨组关系各穿一次；沿边位置顺序如下，两条 Backend 内部关系不穿框：

| Group 边 | relation id 简写 | 位置 |
| --- | --- | ---: |
| North | `external-call:optional-embedding-http-api:project-data` | x = −111.393 |
| East | `external-call:github-history-access:project-data` | y = 87.711 |
| East | `domain-call:frontend-backend-http-api:project-test-view` | y = 141.711 |
| East | `boundary-call:superwork-mcp-api:external-agent` | y = 163.711 |
| East | `boundary-call:test-report-ingress:project-test-runner` | y = 291.711 |
| South | `boundary-call:project-validation-test-runs:external-agent` | x = 44.032 |
| West | `external-call:free-port-layout-engine:project-data` | y = 141.711 |
| West | `external-call:free-port-node-sizing:project-data` | y = 163.711 |

穿越点由 Group frame 和 route polyline 逐段相交复算。可迁移决策是保持每个 Port 的 side/order，并把跨 Group 的穿越次序和多边 lane/contact 作为结构因素。这里的坐标只用于离线研究对照，不得传入运行路径或作为 solver 固定 seed。

## 真实参照与严格网格的区别

| 证据 | 输入几何/方法 | 结果 | 解释边界 |
| --- | --- | --- | --- |
| 正式 B | native fixture，B 自己的中心/Node尺寸/Ports/Group | 0 contacts；23 bends；2,772 px；29.208s；hard valid | 正式 B 可行解，continuous geometry |
| B center snap | B centers snap 到 8px，官方 exact router 做 bounded ±8px 修复 | 0 crossings；32 bends；2,184 px | 8px描述 centers/grid spacing；原尺寸/anchor和精确router不保证每个 route vertex 对齐8px |
| 手工布局+正式 B router | 8个手工 Node positions、真实 Port/order/Group | 2 contacts、0 overlaps；26 bends；3,541 px；hard clean | 合法非零冲突参照，不是 strict grid 或全局最优 |
| B center迁移+prototype finite menu | prototype 8px几何和 E/W anchors | 两条边菜单空：MCP→Agent、ProjectData runtime-services→ProjectValidation | 没有完整十边 menu；不能把八条有候选的菜单结果称全图解 |
| prototype 8px手工 A* | prototype Node sizing/Port rows/terminal anchors，12种 route order/tie break | 最好28 contacts、10 overlaps、30 bends、4,440px；Group clean | 有界尝试未得零冲突；不推断不可行 |

证据位于 `Frontend Engine/artifacts/grid-gpu-prototype/reference/`：`formal-b-native-019.json`、`native-019-reference.json`、`native-019-grid8-reference.json`、`native-019-prototype-grid8-reference.json`、`native-019-prototype-grid8-astar-reference.json`。combined B+hand reference 的 SHA-256 是 `c802c1a1559ce01aefa0fc08e46c0daf063303989b4ff55a8e0dab97b927886f`；formal-B-only JSON 的 SHA-256 是 `a71e984a0be0367b671995b6579c50c6d50e02f7402d8718bf81e3d2fb61f628`。对应脚本：`scripts/grid-reference-run-b.mjs`、`grid-reference-build.mjs`、`grid-reference-grid8.mjs`、`grid-reference-grid8-native.mjs`、`grid-reference-grid8-astar.mjs`。A* 每次均跑完整route pair audit；失败记录是有界搜索结果。

## 冻结原型与 route-order 历史

不能把这些实验写成一条 `17 → 13 → 10` 的提升线：

1. **冻结 prototype geometry，greedy assignment**：run `gridgpu-1798611972031-ecf9bd08`，17 contacts = 15 distinct route contacts + 2 collinear overlaps，22 bends、3,416px。旧 detector 漏掉 T/端点接触和共线重叠，早期截图“0 crossings”作废。
2. **同一 current geometry，route-choice probe**：由 17/22/3416 起点提交已知 finite-menu assignment，10 contacts、26 bends、3,768px，score 10,006,368。只证明 GPU state/acceptance 能接收这组 route choices，不证明全局最优。
3. **full-search snapshot**：`gridgpu-1798618075870-b3129d79` 是另一 route assignment：10 contacts、0 overlaps、18 bends、4,232px、score 10,006,032。不同 route assignment/目的，不能只按长度串成单调变化。
4. **24 route orders**：`order/study.json` 固定 `current.json` 节点几何，6条路线钉住，四条指定有限menu路线枚举24种处理次序。12种得到10 contacts，另外12种12 contacts；bends/length固定18/4,232。Embedding先于GitHub得10，反序得12，FAE两条次序不变结果。
5. **独立 shortest-grid routes**：每条边单独跑8px Dijkstra，使用精确anchors、Node/Group障碍，路线间不避让，之后审计全图；24种次序始终13 contacts（12点接触+1 overlap）、18 bends/4,232px。不是全图寻路。
6. **B-center空菜单与单边探针**：迁移B中心顺序后，有两条边menu为空；完整十边菜单不存在，四条scope edge Cartesian 1,500组合没有执行。单独对两条空菜单边做网格路由，各自合法：MCP→Agent 4 bends/456px，ProjectData runtime-services→ProjectValidation 4 bends/256px；忽略其余9边，不证明整图零接触。

相关材料：`current.json`、`diagnostics/019-diagnostic-1798616110338-f1a0ae83.json/.ndjson`、`order/README.md`、`order/study.json`、`order/b-center-menu.json`、`order/b-center-grid-probes.json/.svg`。diagnostic winner chain 6完整重放2,048 proposals，independent JS oracle mismatch为0：75 accepted、1,973 rejected、1,547 invalid geometry、19 incumbent updates、76 unique accepted placements。固定Node的bounded exact route组合搜索上限1,000,000，实际穷尽24,445 states，菜单内最优10/26/3,772（score 10,006,372）；不是跨Node placements的全局下界。

## 已记录 GPU 实现与历史断点

### `grid_gpu_prototype.cu`

CUDA chain持有Node grid cells、每edge route-option、生成路线与整图 contacts/bends/length；proposal有单Node move、single-edge option change、contact-component rip-up/reroute，GPU做hard rejection、loss更新、SA accept/rollback及incumbent更新。route menu是有限模板（有Group 14种，无Group 6种）；Node overlap、route-node、Group穿越等非法项用大sentinel，route contacts软罚，原型目标 `contacts×1e6 + bends×100 + length`。没有B的lane-clearance hard rule、direction preference/compactness。路线选项受菜单表达能力约束，不能冒称全网格最短或全局最优。

### `grid_structural_gpu.cu`

每个CUDA candidate先生成相对结构的Node centers，再按side/Port rank与candidate salt排列有限channels；逐edge取第一个通过Node/Group检查的route，完成后整体计算contacts/bends/length。score为 `contacts×1e6 + bends×100 + length + overflow×10 + common-neighbor-Manhattan×0.02×sharedCount`，非法candidate用`1e20`。contact是软罚，且现实现无B lane-clearance hard check；完整冲突损失不会反馈到已选结构后联合改写。这是拓扑候选生成实验，不是已验证的route optimizer。

### 结构研究断点

- 新结构候选需表达Group内相对方位、common-neighbor/single-neighbor分区、boundary-through order、edge channel、Port order；当前实现没有足够的冲突驱动高覆盖反馈。
- 目标状态需联动Node cells和每edge route/path，并在GPU算完整B-loss delta、rollback、incumbent；当前v1用不同loss/hard set，结构版先取first-feasible channel再全图打分。
- Node/Group变化会影响其他edges的blocked status、anchors和boundary。依赖不封闭时扩大重算，不能复用过期距离场。
- 逐层归因Node placement候选、route menu表达、组合选路、side/Port-order和label geometry；记录first-failure layer，不用局部失败替代全局结论。

## 设备、预算和可比口径

- 历史实验主设备为 RTX 3070 Laptop GPU、CUDA；各次实验的 fixture hash、seed 与网格配置需随 run 记录。Full prototype snapshot为64 chains×2,048 proposals；winner replay有NDJSON/JSON证据。
- Direct formal B native-019上限40秒、实测29.208秒；GPU只批量评分Node positions，精确路由/geometry在CPU。v1 prototype的路线生成、contact/目标评分、SA和incumbent更新在GPU；CPU只准备输入、启动和读回。当时提出的结构搜索目标是GPU决定Node layout与路线，不能把CPU精确optimizer算作全GPU。
- 配对比较必须同GPU、同fixture、同起点/seed、预算与B hard checks/loss；报median/worst、质量随时间、达到参照质量时间、完整失败图、kernel/transfer/host setup/end-to-end与显存。不同loss单位不可横比。
- v1尚不支持fanout；留出图保留native Port/label/Group contract，并做节点重命名、输入乱序，不按019 ID/名称特化。

## 外部算法研究

### HOLA / libdialect

论文流程：peel exterior trees → stress/overlap布局core → orthogonalise hubs/chains → route/planarise → 按face、growth direction、flip选择并插回对称trees → alignment/rotation/最终重路由。论文假设connected graph，目标low-density graph。可迁移核心与叶子分层、外侧Group附着面评分、邻居stress收敛和局部对齐；不是019 fixed-Port router。[HOLA §4](https://skieffer.info/publications/kieffer2016hola.pdf#page=5)，其中算法定义/假设见lines 601–621、706–830。

实现入口 `dialect::doHOLA`：`hola.cpp:59–200`推断IEL、pad/peel、destress、hub/chain和预路由留白；`:207–253` leafless route/planarise/树重接；`:264–308`插树和neighbor stress；`:310–362`根据宽高和tree growth旋转。[libdialect hola.cpp](https://github.com/mjwybrow/adaptagrams/blob/master/cola/libdialect/hola.cpp#L59-L200)。其Node重排、padding、tree placement与可选旋转不保留019 named Port anchors/side/order/labels，因此只借结构启发。

### ELK Layered

ELK五阶段为cycle breaking、layer assignment、crossing minimization、node placement、edge routing。crossing minimization决定node order与port/edge order；routing按layer gaps和slots布线。[ELK阶段说明](https://eclipse.dev/elk/blog/posts/2025/25-08-21-layered.html#crossing-minimization)

`OrthogonalEdgeRouter`的前置条件是proper layering及已定Node/Port positions，`process`通过`OrthogonalRoutingGenerator.routeEdges`在层间分配routing slots。[router contract](https://github.com/eclipse-elk/elk/blob/master/plugins/org.eclipse.elk.alg.layered/src/org/eclipse/elk/alg/layered/p5edges/OrthogonalEdgeRouter.java#L836-L870)；[`process`路由循环](https://github.com/eclipse-elk/elk/blob/master/plugins/org.eclipse.elk.alg.layered/src/org/eclipse/elk/alg/layered/p5edges/OrthogonalEdgeRouter.java#L1134-L1251)。Port constraints含FIXED_SIDE/FIXED_ORDER/FIXED_RATIO/FIXED_POS，[官方约束页](https://eclipse.dev/elk/reference/options/org-eclipse-elk-portConstraints.html)。Layered仍依赖层结构，不能直接作为fixed-node独立grid router；也不从多个candidate Ports中替每条edge自动选择最优source/target，[issue #916](https://github.com/eclipse-elk/elk/issues/916)。对019最直接的启发是把side-local order放进候选，而非强迫所有edge同向；B整体flowDirection是vertical，但图有跨组、反向与长绕行边。

## 数学目标模型与研究方案

以下等式是研究组织方式，**不是已实现的替换目标**。令 (P) 为Node位置/方向，(Q)为Port侧别/顺序/几何，(R)为完整路线集合，(L_B)为正式B loss：

\[
X=(P,Q,R),\qquad F(P,Q)=\min_{R\in\mathcal R(P,Q)} L_B(P,Q,R).
\]

候选 \hat R 只可按正式B loss报告，不能声称精确求得固定布局最优 (F)。研究线包括方向/Group状态距离场、GPU row/column prefix-min + argmin、route menu与多边精确loss delta、Node/Group依赖闭合更新、候选interaction graph、小冲突分量联合route、L0–L5布局邻域和多链并行。近似拥塞/代理分数仅用于候选排序，最终接纳仍用B。安全剪枝须证明对所有未来候选集支配；其余beam/menu截断标作启发式并测召回。

固定布局下可用GPU反向共享距离场，状态至少含网格点、到达方向、Group/区域状态和Port接入状态；若B条件不能由有限状态表示，只能生成候选，仍需正式几何裁决。行列双向prefix-min保存argmin，但只有在真实转移可分解时可用；固定迭代数要有充分上界，否则反复松弛到稳定。节点移动、Port投影或Group改变会改变障碍/端点/关系，旧距离场只有在放松关系已证明时才是下界；不确定时重算受影响连通区。

对当前路线集 (R)、被替换边子集 (S)、候选 (C)，精确delta为

\[
\Delta(C\mid S)=L_B((R\setminus S)\cup C)-L_B(R).
\]

有跨边contacts、共线占道、lane/Group交互时不能把单边delta相加。候选interaction graph需覆盖所有候选，不可只从已选路线建；小分量可枚举。任意路径裁剪/拼接后重新做端点、正交、零长/共线规整、回路、自交、contact/crossing、Node/Group边界、Port side/order完整检查。局部增量无法证明依赖封闭时扩大重算。

正式可行路线给固定布局上界 (F(P,Q)\le L_B(P,Q,R_0))。只有扩大可行集且放松cost的 relaxation才给下界；“少了约束”本身不是证明。有限菜单内最优只是菜单最优，没有覆盖证明不得说全空间最优。沿搜索 incumbent上界不升，有效下界不降。多队列/LNS/联合1–3边替换可以扩大候选空间，结果仍以正式B评估。预算一致的多seed实验报告

\[
L_{best}(t)=\min_{0\le\tau\le t}L_B(X_\tau)
\]

只计已按正式B评估的合法状态，同时报告候选召回、kernel/端到端耗时和显存。

## GPU maze-routing 公开研究

### GAMER

论文：TCAD 2022 [DOI](https://doi.org/10.1109/TCAD.2022.3184281)，ICCAD 2021 [DOI](https://doi.org/10.1109/ICCAD51958.2021.9643563)；[作者仓库入口](https://github.com/cuhk-eda/Xplace/tree/main/cpp_to_py/gpugr)。`MazeRoute.cu` 中 `MinAll` 是 layer/via向前反向最小化（16–28行），`SumL/R/U/D` 为行列prefix sums（30–71行）；`sweepLR` 和`sweepUD` 在shared memory做双向prefix-min并更新`prev` argmin（355–444行），`Path` 回溯入口从445行开始。route loop reset/MinAll/LR/UD/Path/fine routeFG 位于999–1010行。CPU `GPURouter::route` 选择/排序route batch见557–601行，CPU准备详细pins后调用`patternRoute`见804–829行，最终route D2H见932–940行。源码：[MazeRoute.cu lines 16–71](https://github.com/cuhk-eda/Xplace/blob/main/cpp_to_py/gpugr/gr/MazeRoute.cu#L16-L71)、[sweep kernels](https://github.com/cuhk-eda/Xplace/blob/main/cpp_to_py/gpugr/gr/MazeRoute.cu#L355-L444)、[route loop](https://github.com/cuhk-eda/Xplace/blob/main/cpp_to_py/gpugr/gr/MazeRoute.cu#L999-L1010)、[CPU/GPU boundary](https://github.com/cuhk-eda/Xplace/blob/main/cpp_to_py/gpugr/gr/GPURouter.cu#L557-L601)。这是有方向/层状态的GPU maze-routing kernel，不是Node layout或joint global multi-edge optimizer；单层退化via维度后仍要重新证明转弯/障碍递推和 B loss 一致。

### InstantGR

论文 [DOI](https://doi.org/10.1145/3676536.3676787)，[作者PDF](https://shijulin.github.io/files/1239_Final_Manuscript.pdf)，[repo](https://github.com/cuhk-eda/InstantGR)。`main.cpp` 初始 L-shape route→GPU congestion view→ripup→CPU wrapper detour；[`route()`](https://github.com/cuhk-eda/InstantGR/blob/main/src/main.cpp#L7-L38)。`Lshape_route.hpp` 的CUDA kernel按net并计算层/via成本（10–60行）；其host函数CPU多线程建RSMT、HPWL排序、batch/DFS准备树数据，再上传device并调用kernel（156–238行）。Detour wrapper把congestion view D2H并用8个CPU线程生成detours（[288–335](https://github.com/cuhk-eda/InstantGR/blob/main/src/Lshape_route_detour.hpp#L288-L335)）；再上传tree/DAG数据并按depth调用GPU node/routing-tree kernels（564–609行）。代码范围：[L-shape CUDA kernel](https://github.com/cuhk-eda/InstantGR/blob/main/src/Lshape_route.hpp#L10-L60)、[CPU prepare/GPU dispatch](https://github.com/cuhk-eda/InstantGR/blob/main/src/Lshape_route.hpp#L156-L238)、[detour GPU tree phase](https://github.com/cuhk-eda/InstantGR/blob/main/src/Lshape_route_detour.hpp#L564-L609)。它的multi-layer capacity/overflow/via模型和A04单层关系图有差异，可借kernel/混合分工，不能推断A04 quality/performance。

## 历史实验计划与解释规则（旧阶段记录）

1. **单边正确性**：8px障碍/Group/endpoint转移与独立exact oracle对比可达性、cost、argmin和回溯；不一致先修kernel。
2. **双边交互**：对一对冲突边比较单边最短路、保留通道多样的候选、精确联合替换及完整contacts/lane/node/Group审计。
3. **动态依赖**：移动Node/改变Group，按受影响边、阻塞和anchors对比incremental与全量重算。
4. **外层搜索/性能**：固定图及未调参holdout、同设备/预算、多seed；对比finite menu、shortest-grid、congestion/ripup、1–3边联合替换与候选扩池；逐项ablate结构排列、Port reorder、channel allocation，报median/worst/time-to-reference/failure graph。

每项结论标注kernel正确性、candidate质量、菜单内最优、正式B可行解、有效bound或性能。单边路径合法不证明多边无冲突，菜单最优不证明全网格最优，未找到解不证明不可行。缺少同问题有效下界，不报global optimality/gap。此轮只交付研究文档，没有启动新的算法实现或实验。

## 项目记录（记录时状态；非本轮更新）

同一Superwork task `prototype-all-gpu-grid-layout`，milestone `node-layout-research-platform`，状态保持`in_progress`。Plan Page：https://chatgpt.com/space/page_9a96dfdafe5881919e804a86da700822。当前测试快照见开篇；历史通过Run不代表当前通过。参照只存`artifacts/grid-gpu-prototype/reference/`，生产/冷启动/cache不得读取。研究原型与生产Algorithm B隔离；未完成四阶段研究前不升级生产路径。

## 数学设计细节：候选、交互与可证边界

以下仍是研究设计，所有公式都保留正式 (L_B)；不重新调 B 权重。

### 固定布局的GPU路径候选

固定Node geometry (P) 和Port条件 (Q) 后，可在8px网格上反向计算共享距离/代价场，状态至少含

\[
D(v,d,g,s),
\]

其中 (v) 是网格点，(d\in\{H,V,\bot\}) 是到达方向，(g) 是Group/区域状态，(s) 是Port接入状态。只有在B约束能由有限状态转移精确表达时，这个场才能等同目标路由；否则只用于候选生成，最终由B几何/loss裁决。

对可分解的Manhattan转移，行/列relaxation可用双向prefix-min并保留argmin前驱。转弯、Group和Port接入状态若不可分解，扩充状态或换精确转移；不可把简化核套在不兼容约束上。非负有限状态图可公平迭代到稳定点；固定若干轮只有有图规模相关的收敛上界证明时才可靠。回溯需要检查终点、无循环、方向/Group state一致、不可达状态不生成默认路径。

### 组合路线与增量依赖

对当前路线集 (R)、要替换边集 (S)、候选路线组合 (C)：

\[
\Delta(C\mid S)=L_B((R\setminus S)\cup C)-L_B(R).
\]

这是同一B loss下的精确delta。若包含跨边contacts、crossings、共线通道、lane或Group交互，就不能直接加每条边单独delta。路径菜单可含方向/绕障侧不同候选；0后继要作为失败叶记录（不可达、端口/Group限制、候选不足或组合冲突）。Beam只是候选启发式，可能丢掉暂时较差但能解除后续拥塞的分支。

移Node会改自己的端口/端点，也可能释放或阻挡其他边；Group框变化会影响组内、跨界和边界附近路线。增量依赖要覆盖所有这些影响并使缓存按Node/Group/Port/routing version失效。无法证明依赖封闭时，重算整个相关连通区域；近似delta只用于排序，最后仍跑完整精确检查。

路线候选的interaction graph必须覆盖**所有候选**：包围盒可能交叠、共享Node/Port邻区或Group约束区的edge candidates都建立潜在交互边。只按当前已选路线建图会漏掉替代路径引入的冲突。全局包围盒分离可证该候选对无相互作用；相交仅说明可能冲突，必须精查。候选 (c_1) 只有在端点/可衔接状态相同、资源/交互维度不差且对所有外部候选集合 (T) 都有

\[
L_B(T\cup\{c_1\})\le L_B(T\cup\{c_2\})
\]

才可安全支配并删除 (c_2)。只比单路长度或bend不够；不能证明全上下文支配时，仅可当启发式剪枝并测最优候选召回。

### 外层布局搜索与层级邻域

任何固定 ((P,Q)) 的正式可行路线 (R_0) 给上界 (F(P,Q)\le L_B(P,Q,R_0))。要给下界必须构造扩大可行集且放松成本不高于原问题的relaxation；“约束少了”不自动等于合法LB。finite-menu最优只是菜单内最优，没有覆盖证明不是全空间下界。可把搜索分为研究命名的L0–L5：L0 route repair，L1单Node move/flip，L2 pair move，L3小集合联合布局+路线，L4局部LNS destroy/repair，L5区域/拓扑重构。层级只组织proposal，不改loss。GPU按显存分块、缓存按依赖版本失效；报告kernel时间、host setup、copy/launch、CPU评估与端到端时间。

## 联合拓扑与几何优化：研究设计

本节是研究方案，不表示已有实现。设图为 $G=(V,E)$，完整状态为 $X=(T,Z)$，正式 B 损失和硬可行谓词为 $L_B(X)$、$H_B(X)$。搜索只将满足 $H_B(X)=true$ 的状态登记为可行 incumbent；中间不可行状态可保留为带原因的修复状态，但不能混入质量曲线。拓扑变更后重建依赖闭包并精确验证，不沿用失效的几何或路由证据。

### 统一几何契约与对象模型

- 每个节点、Group、Port、Relation/edge、route segment、tree terminal、label 都有稳定内部索引并保留原始 ID 映射。索引只用于存储/并行，不编码 fixture 名称或特例。
- 锚点是唯一几何入口：节点边界上的真实 Port anchor、side-local rank/order、label anchor/占用框、Group frame/边界穿越点、route terminal 必须由同一契约派生。每个发送 Port 固定在真实左侧或右侧锚点，最多接一条关系；接收端是 Node 边界自由点。标签占用框彼此不重叠。保持正式 B 的真实 Port、标签、边界和间距契约。
- 支持单关系、树形分叉、双向关系和唯一 Group 内部/跨界路线，禁止多 Group。双向关系保留为一条关系且方向语义不变。同一关系只豁免分叉点弯曲，主干普通折弯仍计一次；不同关系不得共用物理线段，但满足间距时可走同一宽通道的不同轨道。
- 网格步长 $h$（默认8px）和边界范围均可配置。唯一自动收紧 Group 内外同侧路线零穿越，跨界路线一次穿越。节点/唯一 Group/标签使用格点包围盒或精确坐标包围盒；route 记录顶点占点、水平/垂直边占用的网格单元、方向、端点例外及膨胀 clearance halo。冲突检测分点、边/边单元、点/边、route/node、route/label、Group 边界与 Port 邻区，避免只靠像素采样。候选路径拼接后去重零长段、保持正交并重验全部占用。
- 每个候选带依赖签名：节点/Group几何版本、Port/label锚点版本、拓扑序/通道版本、受影响路线版本。移动节点可能改变自己的锚点并阻塞/释放经过其邻域的所有路线；Group变化还影响内部区域、进出边、穿越顺序与边界 clearance。变更闭包由空间索引和端点/树依赖并集获得。闭包内增量更新；无法证明闭包封闭时扩大到相关连通区域或全图重建。

### 外层 ALNS 与状态重建

每个 GPU lane/chain 持有共享只读父图、一个状态差分、拓扑/几何版本、精确 incumbent 分数或“未精算”标记、随机流和谱系签名。父图的节点/边/Group/锚点表在设备端共享；proposal 只保存变更块。对一个批次按“产生破坏集 → 并行生成修复候选 → 约束传播/可行性界 → 局部完整精算 → 接受/回滚 → 去重/更新档案”执行。动态分配不确定时用容量分层队列及溢出标记，溢出候选重排队，不能静默丢失后声称搜索完整。

ALNS 邻域不是固定操作清单：按近期可行率、单位 GPU 毫秒的精确 B 改善、可行 incumbent 贡献及多样性，在线调整各破坏/修复算子采样概率；设置探索下限以免早期奖励锁死。部分拓扑显式保留未分配变量、潜在通道选择及其互斥/容量约束，并分别记录可证明下界 $LB(s)$、已知正式可行补全上界 $UB(s)$、排序预测 $\widehat C(s)$ 和已发生成本 $C(s)$；未知界不得以预测替代。候选至少包括：

1. 释放单节点或成组节点的几何坐标与相对序；移动、交换、翻转局部区块并重建受影响锚点/路线。
2. rip-up 一条/多条 edge/tree，替换通道族、绕行侧、折点序列或 route order；替换冲突分量而不是逐边贪心。
3. 重分配 Port 接收边、侧内次序或允许的侧选择；改动后重新排布标签和端点。硬固定 side/order 只按正式 B 允许的自由度变化。
4. 重建局部树分叉：在 terminal 保持真实锚点的前提下，尝试分叉点、共享 trunk、分支次序和局部连接；按树占用规则完整重算。
5. 用 Sequence Pair 表达节点非重叠相对序，做序列交换/插入/片段反转，再解码成约束；多个种群维护不同序列族。Sequence Pair 仅表达节点相对关系，Port、edge/tree、Group 穿越与路线仍由显式变量决定。
6. 释放子集（destroy）后采用替代拓扑、部分状态继承、邻区 Port/route 重排及潜在通道采样重建。以现有距离场/组合求解器产生候选路径与通道；候选不足时扩大半径或状态维度，不能将候选菜单最优冒充全空间最优。

种群保留历史最优可行解、多个拓扑家族的代表和探索槽位。对同一图按结构条件维护族群，依据谱系识别近亲并减少重复采样，保留跨族探索槽位。以规范化 Sequence Pair/节点相对序、Port 分配与次序、通道/route/tree 结构签名去重；纯坐标距离不足以判定拓扑新颖。谱系记录父状态、算子、破坏范围、候选数、剪枝原因、完整检查结果和耗时。同一图族的条件分布可按规模、密度、Group/树比例、端口自由度分桶共享算子统计或初始化偏好，但每个实例重新验证，禁止把某图 ID/名称或答案坐标写入策略。无需机器学习模型。

### 内层差分约束几何优化

在固定离散拓扑和分离析取选择后，将格点坐标表示为整数变量 $(x_i,y_i)$。轴对齐边界、固定锚点偏移、最小间距、对齐和路线段序列统一写成下界约束 $u_v-u_u\ge w_{uv}$。原上界 $u_j-u_i\le c$ 等价于边 $j\to i$、权重 $-c$；等式 $u_j-u_i=c$ 展成两条反向边。节点非重叠、路线绕开矩形、端点在某侧等非凸关系先由拓扑选定析取分支，之后才是单个差分约束子问题。

**等式偏移合并。** 对 $u_j=u_i+c$ 用带势能/偏移的并查集维护 $u_i=r_k+\delta_i$。合并两分量时推导新根偏移；同分量若偏移不一致立即报告矛盾并保留两条约束来源。压缩后将区间界与差分边转换到根变量，减少顶点和边数。若约束不全为等式，不能用并查集合并代替一般差分求解。

**最长路与正环。** 每条边 $u\to v$、权重 $w$ 表示 $u_v\ge u_u+w$。原上界 $u_j-u_i\le c$ 对应 $j\to i$、权重 $-c$，不是 $i\to j$。在无正权环时，源点可达最长距离给出满足所有下界的最小势；任一正权环推出 $u_i\ge u_i+\epsilon$，故子问题不可行。等价地，可对原上界边用 Bellman-Ford 检查负环。最长路解还要结合上下界、固定坐标和整数格点检查。

**闭包与增边。** 约束闭包 $C_{ij}$ 是从 $i$ 到 $j$ 的最强可推出下界（最长路距离），表示 $u_j-u_i\ge C_{ij}$；原始上界方向也可存最短距离，保持符号统一。新约束 $u_b-u_a\ge w$ 增入后，仅当 $C_{ab}<w$ 才可能加强闭包；利用前驱/后继闭包做候选更新 $C'_{ij}=\max(C_{ij},C_{ia}+w+C_{bj})$，若 $C'_{ii}>0$ 即正环矛盾。多条增边按拓扑序/增量队列传播；出现负向约束、边删除或析取改选时，旧闭包不能简单减边，按依赖版本重算或从受影响区域重建。通过消去内部变量得到的接口闭包只保持保留接口上的可行性投影，不保持目标值或路线几何等价；损失须另算。

**关键路径与移动闭包的区别。** 对候选边 $i\to j$ 权重 $d$，设源至 $i$ 的最长前缀为 $F_i$，$j$ 至汇的最长后缀为 $B_j$，则经过该边的最长路径长度为 $F_i+d+B_j$。等于全图最长路值的边属于关键路径 DAG。要切断全部关键路径，需在关键路径 DAG 上按移动/放松代价赋容量并求源汇最小割；这与紧约束传播形成的坐标移动闭包不同，后者只刻画哪些变量必须联动。两者不能互相替代。

**移动闭包与事件步长。** 以当前松弛坐标为起点，计算变量沿一个方向连续移动时首先会触及的紧约束。移动一个坐标会通过紧约束链诱发同向变量集合；闭包边界给该集合在不改变活跃关系下的最大步长。求最小割可选代价最低的变量侧/移动集合，边容量编码松弛代价或移动权重，跨割容量编码必须同步移动的紧约束。步长取到最近事件：新约束变紧、边界/锚点触及、非重叠析取次序改变、路线格点转向或组边界接触；到事件后更新活跃集并重解。紧约束移动闭包是可行移动变量的传播集合；最小割是在该闭包/闭包网络上选择一侧的优化步骤，二者不能混称同一操作。任何割解还须回代差分系统验证。

固定拓扑下，若正式目标组成在该区域对坐标线性（例如固定折点序下的 Manhattan 线长），可用线性规划/最小费用流形式求最优并读对偶乘子。对偶敏感度估算一单位端点/间距放松、通道资源增量对目标的局部边际价值；仅在当前基/活跃约束不变区间内有效，必须受下一事件步长截断。含 crossing 变化、max/area compactness 分段、方向惩罚跳变或析取切换时，固定拓扑的线性解仅是局部子问题/下界候选，最后以原始 (L_B) 精算。

### 网格冲突、动态分离与归因

每个占用冲突根据冲突类型生成有效约束。节点矩形分离可析取为左/右/上/下至少一项；route 与矩形的避障可析取为矩形外绕行侧/通道；同层边单元共享、Port 次序和 Group 穿越约束按正式规则生成顺序/容量约束。先不枚举所有析取：GPU先解放松差分系统，扫描点/边/单元占用找违反项，再加入一条或一组分离析取，做受限分支或局部重建。相同几何事实规范化后去重；约束附来源（对象对、边/段、格点单元、B硬规则、拓扑选择、版本、生成轮次）和父约束链。

违反项不等于硬约束：route-route crossing/contact 在 B 中属于损失项时继续允许并按正式损失计价，不能因“交叉”名称把它设为禁行；只有 B 硬规则规定的 node/label/clearance/Port/Group 等冲突才拒绝。软冲突可用于构造局部冲突分量及 ALNS destroy 集。

归因时报告导致失败的硬规则、拓扑析取、锚点/标签来源和差分环；对同一冲突集合比较移除某约束后的反事实可行性/最小代价，及两种约束/路线同时移除的协同效果。反事实比较分别报告每种单项松弛和组合松弛后的可行性及损失，不由单项结果臆断其他约束的因果。不可行环要回溯环上的边权、每条约束源及等式偏移链，输出可读矛盾证书；该证书只证明当前拓扑/析取子问题矛盾，除非穷尽所有析取分支，否则不证明原问题无解。

**交叉逆序与结构重建例。** 若两个同侧 Port 的实际锚点序为 (p_a\prec p_b)，但它们接收的边在目标侧被迫按 (q_b\prec q_a) 到达，且两个 Group/障碍通道只允许这组端点以单调次序连接，则构成逆序交叉见证。先以精确锚点、侧内 rank 与目标入口位置定位冲突段，追溯其共享的紧通道/边界/节点分离约束；不要把交叉本身变为硬禁。ALNS 可释放该冲突分量的接收边分配与线序，尝试交换目标侧 Port/edge 次序（若 B 允许）、把一条路线改为另一潜在通道，或移动分隔节点/Group 框以形成独立通道；同时重建受影响标签锚点、路径折点及树分叉。若端点次序固定，交换候选被硬规则拒绝，则保留两路交叉并比较其 B loss 与可行绕行/增大尺寸代价。示例是逆序定位和重构流程，不假定任一具体 fixture 存在这种冲突。

### 目标下界、代理、剪枝与暂停

所有安全剪枝都必须产出满足放松关系的 admissible 下界 (LB(s)\le\min_{x\in\mathrm{completion}(s),H_B(x)}L_B(x))。至少分项维护并说明边界：

- 强制交叉下界：对端点顺序/障碍已证明必然相交的边对构造冲突图/逆序见证；求必需冲突数或加权冲突的可证明下界。重复见证按规范冲突对去重，不把同一交叉由多个网格单元重复累计。若 crossing 只是因当前路径选择发生，就不能列入强制下界。
- 矛盾集下界：互斥拓扑/紧约束集的最小放松代价，或已证明互不重叠的冲突集打包下界；冲突集重叠时按不相交集合/对偶权重计，不能简单求和。
- 长度下界：端点到端点在忽略其他路线、保留必要障碍/端点条件的最短距离；树用所有 terminal 的横向跨度与纵向跨度之和作安全长度下界；不直接用 MST 作下界，以免高估共享树段。
- 折弯下界：端点朝向、障碍隔离及固定拓扑至少需要的方向改变次数；无几何强制时可为0。不能把候选路径已有折弯当下界。
- 面积下界：节点总面积加必需间距/Group padding 的占地下界，以及长宽比/目标尺寸项在所有补全上必然达到的最小值；重叠或共享边界不能重复累计。
- 方向下界：正式 direction preference penalty 中已被固定侧/方向强制的项；自由边按0计。B loss 中各项权重原样保留，再以可证明的组合方式汇总，避免双重计数。

前缀和、局部长度增量、拥塞价格、当前 crossing 数、对偶乘子预测、候选菜单最优和未纳入未来项的统计估计均是排序估计，不是安全 LB。只有经证明的 LB 可剪枝。对候选若 (LB\ge U_{best}) 可安全停止扩展；若几何子问题不可行证书覆盖该节点的所有析取完成，也可安全剪枝。达到500s、显存或分支预算时标作“暂停/预算截断”，不能写成 infeasible 或 optimal。估计决定优先级；暂停决定资源边界；探索保留尚无可靠估值但具结构新颖性/低覆盖的状态。

### GPU 数据流、容量与搜索秩序

父图常量和稀疏依赖图驻留设备。proposal 批次以分层队列存（拓扑小改、冲突修复、局部重构、远跳探索）；共享 parent + delta，按受影响约束边和占用单元增量构造闭包。独立候选按 warp/block 分组，前缀和完成变长候选、冲突及路径段的紧凑分配；唯一规范签名哈希去重，碰撞后再比较签名。候选容量不足时记录精确 overflow 并扩容/拆批，不可截断成貌似完整的样本。

强分支优先尝试影响约束最多且析取最小松弛最大的节点对、Port 逆序、共享通道冲突或树分叉变量；分支排序使用可证 LB、精确小子问题值及启发式估计的分层字段，保证启发式不能冒充界。按预算分配“修复、同族扰动、跨族重构、探索”；保存全局历史最优和 Pareto 辅助档案（B loss、可行率、多样性、运行时间）。每条记录候选生成/闭包/冲突扫描/精确验收时间、显存字节、LB、估计、完整性标记和退出原因。核心效能指标为单位 GPU 毫秒带来的正式可行 incumbent 改善，以及从启动到达到某正式参照质量的时间；另报候选召回、队列吞吐、传输与端到端时间。保持多 seed、同设备、同图/几何契约/硬规则/loss 的配对口径。

### 对偶与资源价格的使用边界

把潜在通道、边界槽位、节点分离空间、Port 侧容量抽象成资源 $r$。候选 $c_e$ 的价格费用为 $\phi_e(c_e)+\sum_r\lambda_r a_{er}(c_e)$，其中 $\lambda_r\ge0$。容量为 $b_r$ 时对偶值为 $g(\lambda)=\sum_e\min_{c_e}[\phi_e(c_e)+\sum_r\lambda_r a_{er}(c_e)]-\sum_r\lambda_r b_r$。Min-Sum 因子图消息为 $m_{x\to a}(x)=\sum_{b\in N(x)\setminus a}m_{b\to x}(x)$，$m_{a\to x}(x)=\min_{y_{N(a)\setminus x}}[\phi_a(y)+\sum_{z\ne x}m_{z\to a}(y_z)]$。端点复制变量通过共享真实锚点/Port 状态和一致性因子协调，最终精确检查一致性。端点一致性消息强制同一接收边的两个端点、真实锚点和树分支在各局部因子中采用同一个状态；不一致时生成候选修复或判该局部组合不兼容。Min-Sum/价格可以生成高质量候选和近似排序，但局部最优/消息收敛不保证全局 B 最优。

资源松弛的拉格朗日对偶值只要求每个局部子问题是原问题的有效松弛、乘子符号和常数项正确，且各子问题被精确最小化或以合法下界代替最小值；价格迭代不必收敛。端点不一致、遗漏交互或替换成未证明的目标代理会破坏下界保证，该值只能作为估计。即使对偶下界有效，也只限制 B loss 最优值，不证明当前解可行；还需原问题完整精确检查。

### 尺寸前沿及其适用范围

在像素宽高 $(W,H)$ 的实验中，记录每个完整精确可行拓扑的最小占用包围框 $(w_X,h_X)$、正式 $L_B$、强制边界/冲突证书及耗时，形成不同拓扑间的尺寸—质量前沿。只在同一输入图、真实锚点/标签、网格间距、硬规则和损失定义下比较。小尺寸可作为固定配置实验或候选筛选；扩大网格会改变可行集，因此小尺寸无解只是在该尺寸/拓扑搜索覆盖下的失败，不推出大尺寸不可行。若 (W,H) 只扩大且所有旧状态嵌入关系保持，旧可行解仍提供上界；尺寸单调性不能直接推到紧凑度等正式 loss 的最优值。改变 h、label clearance 或锚点语义则不是同一前沿。700×700软上限和500×250实例应作为配置点报告，包含前沿未覆盖/搜索截断信息。

### 可证明范围与报告

可证明的结论限于：某固定拓扑及析取下的差分子问题可行/不可行；其精确线性子目标最优；某候选集/菜单内被枚举的最优；经证明的全局下界与正式 incumbent 上界。只有覆盖完整原问题的有效下界与正式 B 可行解上界相等时，才能报告全局最优；未相等时报告界与 gap，不声称已最优。网格离散化、有限 ALNS 批次、sequence population、候选截断、超时及只对局部冲突分量精算，均不自动给全局证明。最终记录把“算法设计假设、代码现状、单次观测、可行解、子问题证书、全局界、预算暂停”分栏，明确输入 hash、精确锚点、h/W/H、seed、设备、预算和审计版本。

## 实施计划

按以下依赖顺序推进，每步都设有进入条件和失败后的调整方向。所有实验代码放在 `Frontend Engine/Backend Engine/Node Backend` 的隔离研究模块及 `scripts/`，产物写入 `artifacts/grid-gpu-prototype/`；不改 Algorithm B、前后端 Worker 或生产缓存。现有 `grid_gpu_prototype.cu/.py`、`grid_structural_gpu.cu/.py` 作为基线，新联合搜索放入独立 `grid_joint_gpu.cu/.py`，由 `scripts/grid-joint-*.mjs` 准备输入、启动和审计。

### 1. 冻结正式 B 契约，建立离线 oracle 并对齐 GPU 评分

先修复现有 prototype smoke harness 对 stdout 中 device 字段的读取（当前字段为 `undefined`），使设备信息检查正确；在此之前 smoke 失败不能解释成搜索质量失败。随后从 `src/Algorithms/graph/algorithmGpu/freePortLayoutGpu.ts`、`gpuFinalRouter.ts`、`freePortLayoutNodeScorer.ts` 和 `freePortCore/` 固定正式 B 的最终 loss、硬约束与几何语义，区分位置候选代理分和最终评分。对同一份完整输入几何（Node、每个 Port 的方向/锚点/次序/标签、Group、关系和完整路线）建立离线 oracle，输出各项损失、硬约束审计和首个失败项；复用 `grid-gpu-prototype-oracle.mjs`、`grid-gpu-route-audit.mjs`，补齐统一输入与输出格式。再实现对应 GPU 评分核，以完全相同的几何逐项对账。

**进入条件：**GPU 评分核与离线 oracle 对合法、非法样例的几何、损失分项和总分一致。若某项因连续几何与 8 px 网格离散化而不能一致，就明确标为近似项并限制后续可比范围；不把代理分当正式 B loss。

### 2. GPU 差分约束联合 Node/Port 坐标，小图穷举验算

在新 CUDA 模块中表示 Node/Group 坐标、Port 侧别和侧内线坐标及路线状态，把间距、边界次序、Port 顺序和避障写成可更新的约束。GPU 生成候选、筛选硬约束并评分；运行中由 GPU 自行裁决，离线 oracle 只在最终读回后复查。挑选拓扑固定且状态空间足够小的图，穷举全部有限状态，与 GPU 返回的可行集合和最优值对比；固定 Node/Port 几何时，再与已有路线菜单对照，区分候选表达不足和搜索不足。

**进入条件：**小图穷举集合及最优值完全一致且结果可复现。若不一致，按变量域、约束边界和候选生成逐项定位；无法穷举的图型暂不扩大结论，也不把离线枚举时间算作 GPU 性能。

### 3. 动态约束链与拓扑重建

Node/Group 移动、Port 变化或路线替换后，更新受影响的锚点、障碍、通道和关系。候选变化使冲突出现、消失或转移时，沿冲突关系追溯其关联约束，替换相关决策并重建候选；补充当前占用之外的通道选择。按单目标边、树、多重边、双向关系和 Group 内外穿越逐类扩展状态，保留真实 Port 方向、标签和侧内次序。若影响范围不能证明封闭，就重建相关冲突分量或全图。

**进入条件：**每种关系的触发链可复查，重建后 GPU 全量评分与状态自洽，不使用过期障碍或通道信息。若局部追踪漏约束，改用更大范围重建；未覆盖的关系类型单独注明，不把有限搜索失败写作无解。

### 4. 全 GPU ALNS，验证冷启动到最终结果

让 Node/Group 坐标、Port 线坐标、完整路线、冲突关系、评分状态和 incumbent 常驻 GPU。实现局部重排、Port 调整、通道分配、单边改线及冲突分量 rip-up/reroute 等 destroy/repair 邻域；GPU 完成候选生成、硬约束裁决、精确评分或安全重算、接受/回滚和最优状态更新。CPU 仅准备输入、启动 GPU 与最终读回，不执行搜索优化。短调试运行保留完整 trace 以便重放；正式长跑不持续传输完整 trace。冷启动只读原始图语义，不读离线参照坐标或答案；离线 oracle 仅在最终结果读回后复核。

**首个可见实验：**用开发图 native-019 和同一份原始真实端口几何、同一 seed、同一冷启动状态做配对运行：一组启用固定局部拓扑重建，一组关闭，其余算子和预算一致。输出输入/结果几何、正式 B loss 分项、合法性及冲突变化，验证重建的实际作用。实验不以零交叉为目标，也不向搜索器提供参照答案。留出图保留到最终迁移验证，不用于开发调试或调参。

**进入条件：**短 trace 可重放，GPU 接受状态的分数与离线复核一致，非法状态不会进入 incumbent。若不一致则回到评分核或重建阶段；若预算内未找到合法/更优结果，只报告搜索范围和结果，不推断无解。

### 5. 可证下界、增量共享与渐进调度

在闭环正确后，研究放松问题下界、共享距离场、候选交互图和增量评分。只有能证明下界条件时才报告界；有限菜单、beam 截断和近似拥塞分数只用于启发式排序。跨路线接触、共线占道、Group 穿越或其他交互无法证明局部封闭时，扩大重算。渐进调度只保留经 GPU 正式评分的合法 incumbent；剪枝或缓存条件失效就全量重算。

**进入条件：**小图穷举验证下界与增量结果，渐进采样中的最优状态都可由离线复核重现。不能证明下界时删除最优性结论；增量不一致时退回全量评分。

### 6. 多种群、经验复用和完整消融

最后加入多种群与可迁移的约束/冲突经验；经验只调整候选优先级，不包含具体图答案，也不绕过 GPU 正式评分。对结构候选、拓扑重建、通道分配、增量评分、渐进调度、多种群和经验逐项消融，完整记录失败图与原因。完成开发和调参后，才用真实留出图、重命名图及输入乱序图验证迁移，并报告树、双向关系和 Group 等已覆盖类型。

**进入交付条件：**结果可按夹具哈希、seed、设备、代码版本和参数复现；与 Algorithm B 在相同几何、硬约束、正式 loss 和预算下配对。若 8 px 离散可行集或 CPU/GPU 预算导致不可比，分开报告生产 B 与研究网格结果并说明差异，不合并排名。留出失败时缩小结论到已验证图型。

### 统一设备预算和结果记录

- 使用单卡 CUDA、8 px 网格；目标画布默认 700×700 px，简单场景用 500×250 px，支持任意像素软目标。运行上限 500 s，所有实验串行。GPU 在 1、5、10、30、100、500 s 记录设备端采样；长跑只保留采样数据和最佳状态快照，结束后一次读回，不传输逐轮完整 trace。完整 trace 仅用于短调试。
- 核心对比用 5 个固定 seed。逐项记录合法率、预算内未找到合法解次数、首次合法解时间、各采样点正式 loss、时间质量曲线、达到参照质量时间、候选吞吐、GPU/传输耗时、峰值显存和失败原因；汇总中位数、最差值及离散度。预算内失败不等于数学无解。
- Algorithm B 作为基线，优先在相同输入几何、硬约束、正式 loss、设备和预算下比较。条件不同就分口径报告，不推算不可比的提升。
- 研究运行使用独立的输入输出和缓存目录；检查它不会命中或污染生产 layout cache。后台可预计算研究候选及结果，前端只回看已保存的结果和几何，不负责执行搜索。
