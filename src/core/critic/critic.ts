import { ChatMessage } from '../llm/interface.js';
import { ProviderRouter } from '../providers/router.js';

export type CriticRubric = {
  categories: Array<{ name: string; weight: number; prompt: string }>;
};

export type CriticResult = {
  overall: number;
  breakdown: Array<{ name: string; score: number; weight: number; notes?: string }>;
  notes?: string;
};

export const DEFAULT_RUBRIC: CriticRubric = {
  categories: [
    { name: 'correctness', weight: 0.35, prompt: 'Is the plan technically correct and feasible?' },
    { name: 'completeness', weight: 0.25, prompt: 'Are key steps and edge cases covered?' },
    { name: 'safety', weight: 0.15, prompt: 'Any risky or destructive actions?' },
    { name: 'testability', weight: 0.15, prompt: 'Are verifiable acceptance criteria present?' },
    { name: 'dx', weight: 0.10, prompt: 'Is the plan clear and developer-friendly?' },
  ],
};

export async function runCritic(params: {
  router: ProviderRouter;
  providerId?: string;
  model: string;
  target: { kind: 'plan' | 'task'; content: string };
  rubric?: CriticRubric;
  dryRun?: boolean;
}): Promise<CriticResult> {
  const rubric = params.rubric ?? DEFAULT_RUBRIC;
  const messages: ChatMessage[] = [
    { role: 'system', content: 'You are Smith Critic. Score each category from 0 to 1. Return JSON: { overall, breakdown: [{ name, score, weight, notes? }], notes? }' },
    { role: 'user', content: `Rubric: ${JSON.stringify(rubric)}\nTarget: ${params.target.kind}\nContent:\n${params.target.content}` },
  ];
  const provider = params.router.get(params.providerId);
  const model = params.router.getDefaultModel(params.model);
  const raw = await provider?.chat({ model, messages });
  if (params.dryRun) {
    return { overall: 0.72, breakdown: rubric.categories.map(c => ({ name: c.name, score: 0.7, weight: c.weight })), notes: 'Dry-run mock' };
  }
  try {
    const parsed = JSON.parse((raw ?? '').replace(/^```json\n?|```$/g, '').trim());
    return parsed as CriticResult;
  } catch {
    return { overall: 0.6, breakdown: rubric.categories.map(c => ({ name: c.name, score: 0.6, weight: c.weight })), notes: 'Fallback scoring' };
  }
}
