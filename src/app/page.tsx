import fs from "fs";
import path from "path";
import { WorkspaceApp } from "@/components/WorkspaceApp";
import type { EvalSummaryReport } from "@/components/screens/TrustEvidenceScreen";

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
