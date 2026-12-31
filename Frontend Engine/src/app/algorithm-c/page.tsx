import { researchGraphs } from "@/AlgorithmResearch/fixtures";
import AlgorithmCWorkbench from "./workbench";
import styles from "./workbench.module.css";

export default function AlgorithmCPage() {
  return <main className={styles.page}><AlgorithmCWorkbench graphs={researchGraphs} /></main>;
}
