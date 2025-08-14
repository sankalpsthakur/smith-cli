import { chatComplete } from '../llm/openai.js';
import OpenAI from 'openai';

export type PlanStep = {
  id: string;
  title: string;
  rationale: string;
  done: boolean;
  dependsOn?: string[];
  confidence?: number;
};

export type Plan = {
  goal: string;
  steps: PlanStep[];
  assumptions?: string[];
  risks?: string[];
  citations?: Array<{ source: string; locator?: string }>;
};

export async function runPlanningSession(params: {
  client: OpenAI | null;
  model: string;
  prompt?: string;
  dryRun?: boolean;
}): Promise<Plan> {
  const goal = params.prompt || 'You are in planning mode. Ask user for a goal.';

  const system = `You are a rigorous project planner. Break a software task into 4-8 small, verifiable steps. Each step needs a title and a brief rationale. Prefer parallelizable steps when possible. Return JSON.`;

  const content = await chatComplete({
    client: params.client,
    model: params.model,
    messages: [
      { role: 'system', content: system },
      { role: 'user', content: `Goal: ${goal}\nReturn a JSON object with { goal, steps: [{ id, title, rationale, done }] }` }
    ],
    dryRun: params.dryRun,
    dryRunFixture: JSON.stringify({
      goal,
      assumptions: ['Access to repo', 'Node 20 available'],
      risks: ['Ambiguous requirements', 'Integration unknowns'],
      steps: [
        { id: '1', title: 'Clarify requirements', rationale: 'Ensure alignment on scope', done: false, confidence: 0.8 },
        { id: '2', title: 'Design plan', rationale: 'Outline architecture and tasks', done: false, dependsOn: ['1'], confidence: 0.7 },
        { id: '3', title: 'Implement incrementally', rationale: 'Deliver stepwise value', done: false, dependsOn: ['2'], confidence: 0.6 },
        { id: '4', title: 'Test & iterate', rationale: 'Verify and improve quality', done: false, dependsOn: ['3'], confidence: 0.65 }
      ],
      citations: []
    })
  });

  try {
    const json = JSON.parse(stripCodeFences(content));
    return json as Plan;
  } catch {
    // Fallback: best-effort structure
    return { goal, steps: [{ id: '1', title: content.slice(0, 60), rationale: 'LLM output could not be parsed as JSON', done: false }] };
  }
}

function stripCodeFences(text: string): string {
  return text.replace(/^```(?:json)?/i, '').replace(/```$/i, '').trim();
}
