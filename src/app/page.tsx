import fs from "fs";
import path from "path";
import { WorkspaceApp, type EvalSummaryReport } from "@/components/WorkspaceApp";

function loadEvalReport(): EvalSummaryReport | null {
  try {
    const filePath = path.join(process.cwd(), "evals", "results.json");
    if (!fs.existsSync(filePath)) return null;
    const raw = fs.readFileSync(filePath, "utf8");
    return JSON.parse(raw) as EvalSummaryReport;
  } catch {
    return null;
  }
}

export default function HomePage() {
  const evalReport = loadEvalReport();
  return <WorkspaceApp initialEvalReport={evalReport} />;
}
