"use client";

import { useState } from "react";
import { GraphExamples } from "./GraphExamples";
import styles from "./styleShowcase.module.css";

const sections = [
  { id: "overview", label: "概览", description: "图算法、React 画布与 Worker 示例。" },
  { id: "graph-canvas", label: "GraphCanvas", description: "关系图布局、路由和环境依赖图示例。" },
  { id: "free-port-canvas", label: "FreePortGraphCanvas", description: "自由端口画布的选择、缩放、平移与布局快照。" },
  { id: "diagnostics", label: "布局诊断", description: "查看算法搜索、ModuCut 与分叉路径诊断。" },
];

export function StyleShowcase() {
  const [activeId, setActiveId] = useState("overview");
  const active = sections.find(section => section.id === activeId) ?? sections[0];

  return <main className={styles.page}>
    <header className={styles.header}>
      <div><span className={styles.kicker}>A04 / ALGORITHM</span><h1>图算法与画布</h1></div>
      <p>独立运行的图布局、布线、Worker 和 React 画布示例。</p>
    </header>
    <div className={styles.workspace}>
      <nav className={styles.navigation} aria-label="A04 示例导航" data-testid="api-sidebar">
        {sections.map(section => <button key={section.id} type="button" aria-current={activeId === section.id ? "page" : undefined} onClick={() => setActiveId(section.id)}>
          {section.label}
        </button>)}
      </nav>
      <section className={styles.content} aria-live="polite">
        <header className={styles.contentHeader}><div><span className={styles.kicker}>A04 / 示例</span><h2>{active.label}</h2></div><code>@a04/algorithm</code></header>
        <p className={styles.description}>{active.description}</p>
        <div className={styles.preview} data-testid={`api-${activeId}`}>
          {activeId === "overview" && <section className={styles.overview}><h3>独立图算法项目</h3><p>A04 自带演示页面样式与原生导航控件。算法包可由其他 React 宿主单独安装。</p><ul><li>图布局与正交布线</li><li>浏览器 Worker 执行</li><li>GraphCanvas 与 FreePortGraphCanvas</li></ul></section>}
          {activeId === "graph-canvas" && <><GraphExamples showPortExample={false} showHeading={false} /><div className={styles.links}><a href="/algorithm-b">布局计算与节点诊断 →</a><a href="/algorithm-b/moducut">ModuCut 实图诊断 →</a><a href="/algorithm-b/fanout-render">共享分叉渲染 →</a></div></>}
          {activeId === "free-port-canvas" && <GraphExamples showGraphs={false} showHeading={false} />}
          {activeId === "diagnostics" && <div className={styles.links}><a href="/algorithm-b">布局计算与节点诊断 →</a><a href="/algorithm-b/moducut">ModuCut 实图诊断 →</a><a href="/algorithm-b/fanout-render">共享分叉渲染 →</a></div>}
        </div>
      </section>
    </div>
  </main>;
}
