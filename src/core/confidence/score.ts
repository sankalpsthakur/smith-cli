import { CriticResult } from '../critic/critic.js';

export type ConfidenceSignals = {
  critic?: CriticResult;
  selfAssessment?: number; // 0..1
  toolReliability?: number; // 0..1
  retrievalCoverage?: number; // 0..1
};

export function aggregateConfidence(signals: ConfidenceSignals): { overall: number; breakdown: Record<string, number> } {
  const weights = { critic: 0.6, self: 0.2, tools: 0.1, retrieval: 0.1 };
  const criticScore = signals.critic?.overall ?? 0.5;
  const self = signals.selfAssessment ?? 0.5;
  const tools = signals.toolReliability ?? 0.5;
  const retrieval = signals.retrievalCoverage ?? 0.5;
  const overall = criticScore * weights.critic + self * weights.self + tools * weights.tools + retrieval * weights.retrieval;
  return { overall, breakdown: { critic: criticScore, self, tools, retrieval } };
}
