import OpenAI from 'openai';
import { chatComplete } from '../llm/openai.js';

export type SubAgentSpec = {
  name: string;
  systemPrompt: string;
};

export type OrchestrationResult = {
  goal: string;
  transcript: Array<{ speaker: string; content: string }>;
  outcome: string;
};

const DEFAULT_AGENTS: SubAgentSpec[] = [
  {
    name: 'Planner',
    systemPrompt: 'You propose concrete next actions and milestones to reach the goal.'
  },
  {
    name: 'Implementer',
    systemPrompt: 'You write code-level implementation ideas and edge cases.'
  },
  {
    name: 'Reviewer',
    systemPrompt: 'You review risks, dependencies, and add test ideas.'
  }
];

export async function runSubAgents(params: {
  client: OpenAI | null;
  model: string;
  prompt?: string;
  agents?: SubAgentSpec[];
  turns?: number;
  dryRun?: boolean;
  progressCallback?: (agent: string, turn: number, totalTurns: number) => void;
}): Promise<OrchestrationResult> {
  const goal = params.prompt || 'Build a small CLI feature.';
  const agents = params.agents || DEFAULT_AGENTS;
  const turns = params.turns ?? 3;

  const transcript: Array<{ speaker: string; content: string }> = [];

  for (let t = 0; t < turns; t++) {
    for (const agent of agents) {
      params.progressCallback?.(agent.name, t + 1, turns);
      const content = await chatComplete({
        client: params.client,
        model: params.model,
        messages: [
          { role: 'system', content: agent.systemPrompt },
          { role: 'user', content: `Goal: ${goal}\nSo far: ${transcript.map(m => `${m.speaker}: ${m.content}`).join('\n')}` }
        ],
        temperature: 0.3,
        dryRun: params.dryRun,
      });
      transcript.push({ speaker: agent.name, content });
    }
  }

  const outcome = await chatComplete({
    client: params.client,
    model: params.model,
    messages: [
      { role: 'system', content: 'You summarize a multi-agent discussion into a clear actionable outcome with next steps.' },
      { role: 'user', content: `Goal: ${goal}\nTranscript:\n${transcript.map(m => `${m.speaker}: ${m.content}`).join('\n')}` }
    ],
    dryRun: params.dryRun,
  });

  return { goal, transcript, outcome };
}
