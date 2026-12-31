import { researchGraphs } from "@/AlgorithmResearch/fixtures";
import ResearchWorkbench from "./ResearchWorkbench";
import styles from "./research.module.css";

export default function AlgorithmResearchPage() {
  return <main className={styles.page}><ResearchWorkbench graphs={researchGraphs} /></main>;
}
