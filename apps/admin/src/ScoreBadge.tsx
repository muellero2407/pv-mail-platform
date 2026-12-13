import { SCORE_LEVEL_LABEL, type ScoreLevel } from "@pv/shared";

export function ScoreBadge({ score, level }: { score: number; level: ScoreLevel }) {
  return (
    <span className={`score-badge score-${level}`} title={`Lead-Score ${score} (${SCORE_LEVEL_LABEL[level]})`}>
      {level === "hot" ? "🔥 " : ""}
      {score}
    </span>
  );
}
