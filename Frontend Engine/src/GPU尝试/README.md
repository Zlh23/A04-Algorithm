# GPU尝试 · 已暂停

## 当前决定

按用户决定搁置整个 GPU 布局实验。保留已有工作，不再主动开发、调参或续跑。此处归档优先于历史记录中有关下一步、运行状态与实施顺序的描述。未完成六阶段计划，也没有证据证明该方案优于正式 Algorithm B。

**无效对比**  
最后的人工几何操作试跑把旧压缩图的接收端候选池用于另一张父图，节点对齐阶段没有可用候选。12 → 7 → 5 不具有连续阶段的可比性。不要将 `grid-joint-human/v1` 或旧分支回看用作有效改善证据。若仅查阅历史，先核对各步输入几何、父图指纹和实际选择结果。

## 可复查的阶段成果

- 冻结真实 019 的节点、端口、线路和 Backend Group。RTX 3070 Laptop 上，固定 B 几何样本与 GPU 对账的一个正例是 12 次正式交叉、3 项方向罚、29 弯、4395.5 px、984 × 607 px。计数含正式 B 定义下的部分接触。此为评分样本，不代表 GPU 独立生成了该布局。
- 完成部分 CUDA 几何检查与分项评分、有限域多变量绑定、差分传播及正环提前拒绝。小图穷举对照仅覆盖有限域。旧脚本漏传 device 与 inputContract 等字段已修复，原型 smoke 通过记录为 `21311496-3d29-44e8-b987-eb4ab3c9b859`，不能证明后续算法正确。
- 历史独立试跑中，固定几何原图压缩后交叉仍为 12，单独定向换路后为 11。联合分支曾得到 868 × 563 px、3990.5 px、29 弯、11 次交叉。各自的父图不同，不能串成接续优化。部分候选在 CPU 上生成，CUDA 评分和归约的实验未达到全流程 GPU 搜索。
- 未证实右侧接收真正挤占原发送行并联动标签、跨阶段重建正确性、跨图泛化、完整 ALNS 收益或长期性能。按历史 Run 和夹具解释证据，不将有限菜单失败解释为无解。

## 人眼操作研究断点

从真实坐标发现可拉直的线，归并同轴折返，用直线、L 或 Z 替换绕行。对每个节点聚合多个锚点建议的位移，让同束线共同对齐，单邻居靠近，共邻居按来源分布摆放。接收点可选节点四侧，左右与发送行竞争，发送只允许左右。按端点顺序和可用空间调整行、标签、边界接收点及受影响线路。对剩余交叉分别重画两侧，尝试障碍外侧、改边、增删折点和联合换路。固定拓扑下收紧空白，再联合迭代。以上为研究意图，已有试验尚不能证明全链有效。

## 归档索引

下列路径相对 `Frontend Engine/`。保留源文件、依赖和大体积产物原位，统一归属本 Domain。历史原型说明原文一并保存在这里。

|分类|路径|
|---|---|
|设计与原型文档|`Backend Engine/Node Backend/GRID_GPU_RESEARCH.md`、`GRID_GPU_PROTOTYPE.md`|
|CUDA 与 Python|`Backend Engine/Node Backend/grid_gpu_*`、`grid_structural_gpu.*`、`grid_joint_gpu.*`、`grid_joint_human.py`|
|构图、基线、评分、阶段回放|`scripts/grid-gpu-*`、`grid-order-*`、`grid-reference-*`、`grid-structural-*`、`grid-joint-*`|
|测试|`scripts/test-grid-joint-integration.mjs`、`Test/prototypes/algorithms/frontend-graph-engine/run.mjs`、`Test/fixtures/superwork-backend-019.json`、`Test/fixtures/grid-joint-fixed-topology.json`|
|前端与只读 API|`src/app/gpu-grid-prototype/`、`src/app/grid-joint-research/` 及 `src/app/api/` 下同名目录。服务运行时从 /gpu-grid-prototype 或 /grid-joint-research 回看|
|历史数据、诊断、截图|`artifacts/grid-gpu-prototype/` 下的 reference、order、current.json、截图与独立报告，以及 `artifacts/grid-structural/`|
|联合研究缓存|`artifacts/grid-joint-oracle/`、`grid-joint-gpu/`、`grid-joint-rebuild/`、`grid-joint-stages/`、`grid-joint-human/`。最后一组阶段链无效|
|生产边界|`src/Algorithms/graph/algorithmGpu/` 是正式 B 的参照实现，归原 Domain，无替换或迁移|

## 归档文件

- [研究文档](./GRID_GPU_RESEARCH.md) · [早期原型](./GRID_GPU_PROTOTYPE.md) · [线路顺序实验](./route-order.md)
- [历史计划与证据](./history.md) · [文件清单与校验值](./SHA256SUMS.txt)
- [源码与实验产物快照](./.archive/gpu-attempt.tar.gz) 保留相对于 Frontend Engine 的路径。只作历史快照，原目录仍保留。归档时部分开发中断，文件不代表已验收版本。
