# GPU尝试 · 历史计划与证据

已暂停。以下内容仅保留作历史记录。

## 历史任务范围

研究主线：在研究原型与 Algorithm B 生产路径/缓存隔离的前提下，构建全 GPU 并行 ALNS。外层以当前冲突归因驱动局部拓扑重建，内层用差分约束联合优化几何；GPU 负责候选搜索、Node cells/路线选项状态、受影响路径重建、完整正式损失评分和 incumbent 更新，CPU 仅做输入准备、启动和最终读回。离线参照不得进入原始图冷启动或生产运行路径。按六阶段交付：1) 定义与正式 Algorithm B 一致的统一损失，并建立保留真实 Node/Port/label/Group 几何语义的合法性 oracle；2) 固定拓扑，在 GPU 上联合求解坐标与几何约束；3) 建立约束归因与局部拓扑重建，覆盖 group/共同邻居/单邻居/多重边、树结构和双向关系；4) 构成 ALNS 冷启动闭环；5) 研究有可证明依据的安全剪枝与共享增量加速；6) 进行多种群比较与消融。统一实验口径为 8px 网格、默认 700×700 软目标上限且可配置为 500×250；正式 B 与研究方案在同一设备串行配对，每次运行最长 500 秒，并在同一次运行的第 1、5、10、30、100、500 秒采样 best-so-far 正式 B 损失与合法性。优化目标是最小化合法布局的正式 B 损失；crossings 仅作为损失/诊断分项，须与 contacts 和 overlap 分开报告。保留真实留出图迁移验证；有限搜索未找到解不得推断无解，也不得宣称全局最优。

## 原验收条件

研究输入可复现：使用 native superwork-backend-019 fixture，记录 fixture SHA-256、seed、GPU/设备、8px 网格与 64×2048 搜索设置，以及完整原始 Port IDs、方向、绑定、标签、Port group/order、Node 几何和 Backend Group 边界；原始图冷启动不读取离线参照坐标或 artifacts，研究原型与 Algorithm B 生产路由及缓存隔离。

阶段1完成与正式 Algorithm B 一致的统一损失定义，并建立保留真实 Node/Port/label/Group 几何语义的合法性 oracle。oracle覆盖端点、正交性、Node/Port/label 几何、Group 边界和完整路线；分别报告 route contacts、crossings、共线 overlap 等审计量，历史 contacts 计数不得直接称为 crossings。

阶段2在固定拓扑下由 GPU 联合优化坐标与几何约束；GPU 搜索状态持有 Node cells、每条 edge 的 route options/path，支持 Node move、单 edge route change 与冲突关系组 rip-up/reroute；GPU 重建受影响路径并按完整关系集正式损失评分，完成非法拒绝、accept/rollback 和 incumbent 更新。以独立 oracle 对账，记录硬约束及失败原因。

阶段3实现约束归因与局部拓扑重建，至少覆盖 group、共同邻居、单邻居、多重边、树结构与双向关系；可复用连接结构生成节点相对方位、group boundary-through order、边间通道和 Port order 候选，并用真实完整路线/几何损失反馈到造成冲突的结构决策。

阶段4完成原始输入冷启动的全 GPU 并行 ALNS 闭环，外层执行冲突驱动的局部拓扑重建，内层用差分约束联合优化几何；GPU 承担候选搜索、完整损失评分、非法拒绝、accept/rollback 和 incumbent 更新，CPU 只准备输入、启动和最终读回。不得将离线参照送入运行输入。

阶段5的剪枝有可检查的安全性证明或等价完备性依据；共享增量计算与完整重算及独立 oracle 对账，报告适用前提、覆盖范围和正确性结果。

阶段6在相同 GPU/设备上对正式 Algorithm B 与研究方案做串行配对实验；每个算法/设置单次运行预算至多 500 秒，并在同一次运行中于 1、5、10、30、100、500 秒采样记录 best-so-far 正式 B 损失、硬约束合法性和运行状态。统一使用 8px 网格、默认 700×700 软目标上限（可配置为 500×250）；对多种群设置做消融。运行目标是持续最小化合法布局的正式 B 损失，crossings/contact/overlap、bends、length 和占地均作为分项诊断指标报告，不把 crossings 单列为优化目标。

保留未参与调参的真实留出图，并通过节点重命名和输入乱序检查迁移性。019 诊断以最小化合法布局正式 B 损失为目标；交叉仅为损失/诊断分项，按独立审计分别报告 crossing、contact 与 overlap。不得把 0 crossings 设为未经依据的必达门槛。

固定最终 Node positions 下，对 greedy17 route choices 执行确定性 GPU group route proposal，验证已知 10-contact route-option 组合可接受且与离线 oracle 一致；此结果只适用于固定节点布局和该 route menu，不得解释为所有布局的全局下界。完整 Node+route GPU chain 提供可重放 trace，并逐步与 oracle 对账。

与现有原型在同设备、输入、预算和验收几何下配对比较；逐项消融结构排列、Port reorder、channel allocation，并比较多种群设置。019 多 seed 报正式损失和完整合法性结果、各诊断分项、best-so-far 到达采样点及完整失败图；另用真实单目标 Port 留出图验证迁移。不得使用 6-node Node-level 派生 Port 的过期 0 crossing 指标替代 native-019 证据。

登记的 Superwork unfinished 测试、相关定向验证及项目必要验收通过；任务保持 in_progress，结论限定于实际实验范围，不宣称全局最优或超出证据的可行性结论。

## 历史记录

审计更正（2026-12-30）：此前 gridgpu-20261230-RTX3070-01/-02、Run ID 17c4991d-5889-46e5-a493-6d68b69277d6 及相关截图中的“0 crossings”均来自 6-node Node-level 子图派生 Port，不能代表 superwork-backend-019 原生 FreePortGraph；该 UI 已撤下，旧0指标作废。旧 snapshot 严格 interior-only pair detector 漏掉 T/端点接触与共线重叠。

---

独立 route segment 审计旧 snapshot（不是通过的0指标）：4个不同路线接触点为 Backend→Agent × Backend→外部Agent：(88,-24)、(192,-32)；Backend→外部Agent × Backend→Frontend：(88,-8)；Backend→被测项目测试进程 × Backend→Frontend：(88,8)；另有共线重叠。新 detector 对 unrelated route pairs 将 crossing/T/endpoint contacts 和重叠计冲突，同一路线内部不互计。

---

当前原生 fixture 真实 CUDA Run ID gridgpu-1798611972031-ecf9bd08：Test/fixtures/superwork-backend-019.json，8 Nodes/10 single-target edges/20 native Ports/backend Group；RTX 3070；crossings=17（独立审计15个不同路线触点+2个共线重叠）、22 bends、3416 px；endpoint/diagonal/off-grid/Node overlap/blocked segment/group boundary violations均0，GPU metric 与独立 audit一致；kernel 4772.4ms，H2D 480B，D2H 1080B。此 fixture 无 fanout，原型暂不支持 fanout。

---

Superwork task-target Run ID 6a6fe2d9-9ad1-4b70-84d0-2a62dca01f40：prototype-all-gpu-grid-layout，2/2 passed（typecheck + native019 GPU prototype smoke），0 failed/review/untested。该 Run 真实重跑了 CUDA 并检查 native Ports、backend Group boundary与独立 contact audit。

---

Live UI 验收：Chrome http://127.0.0.1:3000/gpu-grid-prototype 实际加载 snapshot gridgpu-1798611972031-ecf9bd08；Next API HTTP 200。DOM含10条关系route、20个带原始Port ID的锚点、1个Backend Group框、15个红色独立contact markers和2个共线overlap spans；展开后的native Port ledger列出10条source→target ID映射。页面summary 17=15+2、22 bends、3416px与snapshot一致。页面只读显示，不做本地GPU/CPU搜索。

---

2026-12-30 根因诊断阶段：冻结 fixture Test/fixtures/superwork-backend-019.json SHA-256 5a0e008f52f1a1868ddb07ce81d41c1168178b3135e08e9faab59f881723c558、seed 90210、RTX 3070 Laptop GPU、8px grid、64×2048。Diagnostic Run 019-diagnostic-1798616110338-f1a0ae83，winner chain 6，完整 2048-step GPU replay与独立 JS oracle 0 mismatch；75 accepted、1973 rejected、1547 invalid geometry、19 incumbent updates、76 unique accepted placements；winner score 17,005,616。trace 和summary见 Frontend Engine/artifacts/grid-gpu-prototype/diagnostics/019-diagnostic-1798616110338-f1a0ae83.ndjson/.json。固定最终 Node positions 下，同一 route menu 输入顺序 greedy=17 contacts/22 bends/3416；对照 reverse+45 pair-swap，最佳=13 contacts/22 bends/3468；bounded exact route-option组合搜索以1,000,000上限、24,445 states穷尽，最优=10 contacts/26 bends/3772（score 10,006,372）。这证明当前固定布局/menu下顺序greedy漏选更好路线组合；不证明10是所有Node布局的下界、不证明Node search无问题或SA是另一瓶颈。现阶段不设0/17门槛。Superwork unfinished Run ID 859845db-4789-4b46-9624-304b8b0f6550，typecheck与prototype定向测试2/2 passed；先前 Run b4434a35-9cfd-499e-9c28-73143290dfa7仅因过时源码文本assertion失败，已改assertion并在新Run复验通过。

---

2026-12-30：新增长期研究文档 `Frontend Engine/Backend Engine/Node Backend/GRID_GPU_RESEARCH.md`，并从原型说明文档增加相对入口。文档记录正式B目标与硬约束、native-019 Port/Group几何、B/手工/strict-grid参照差异、冻结几何route-order研究、原型与正式B loss/硬约束断点、HOLA/ELK/GAMER/InstantGR来源、研究候选方案与消融/留出边界。此交付仅更新研究文档和项目记录，没有启动算法新实现或新布局实验；任务保持 in_progress。记录前最新Superwork测试快照（2026-12-30 09:34 UTC）为1/2通过：typecheck通过，prototype smoke失败Run `01b061df-68ea-4125-bc98-5807223cd204`，harness在 `run.mjs:32` 对 `undefined` GPU-device字段做 `assert.match`；历史Run `6a6fe2d9-9ad1-4b70-84d0-2a62dca01f40`、`859845db-4789-4b46-9624-304b8b0f6550`曾通过，不作为当前测试状态。

---

2026-12-30 文档交付后的 Superwork unfinished 检查 Run `221398ee-5fd4-4347-aba8-e5ff0974b96a`：1项已登记的未完成检查执行，prototype smoke failed；完整失败输出指向 `Test/prototypes/algorithms/frontend-graph-engine/run.mjs:32`，断言GPU device字段为 string，但实际为 undefined。当前测试汇总仍为 typecheck pass、prototype smoke fail。研究文档交付未启动算法实现，也没有借此次检查改动算法。

---

2026-12-30：仅更新 Superwork 计划记录后，按项目规则运行全项目 unfinished 测试。Run ID `bfdb8f25-8a4f-4e76-852b-64871177d7cf`，1 项执行、0 通过、1 失败、0 review/untested；`prototype-all-gpu-grid-layout-smoke` 在 `Test/prototypes/algorithms/frontend-graph-engine/run.mjs:32` 因 GPU device 字段为 `undefined`，而断言期望 `/NVIDIA GeForce RTX 3070 Laptop GPU/`，退出码 1。此为既存测试脚本/结果字段问题；按任务授权未修改代码。

---

2026-12-30：纠正计划时间采样与目标定义，并保留有效约束后重新执行全项目 unfinished。Run ID `975270b7-8b79-410a-815f-170be3907f72`，1 项执行、0 通过、1 失败、0 review/untested；`prototype-all-gpu-grid-layout-smoke` 在 `Test/prototypes/algorithms/frontend-graph-engine/run.mjs:32` 因 GPU device 字段为 `undefined`，断言期望 `/NVIDIA GeForce RTX 3070 Laptop GPU/` 而失败，退出码 1。此为既存测试脚本/结果字段问题，按授权未修改代码。
