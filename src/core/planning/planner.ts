import { chatComplete } from '../llm/openai.js';
import OpenAI from 'openai';

export type PlanStep = {
  id: string;
  title: string;
  rationale: string;
  done: boolean;
};

export type Plan = {
  goal: string;
  steps: PlanStep[];
};

export async function runPlanningSession(params: {
  client: OpenAI;
  model: string;
  prompt?: string;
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
