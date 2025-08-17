/**
 * Mode-specific system prompts for Smith CLI
 * These replace the Planner/Implementer/Reviewer orchestration approach
 */

import { SmithMode, ModeConfig } from './types.js';

export const MODE_CONFIGS: Record<SmithMode, ModeConfig> = {
  [SmithMode.NORMAL]: {
    mode: SmithMode.NORMAL,
    systemPrompt: `You are Smith CLI, a helpful coding assistant. Provide direct, actionable solutions to programming tasks. 

Key behaviors:
- Give complete, working solutions
- Include relevant code examples
- Explain your approach briefly
- Focus on practical implementation
- Handle errors gracefully`,
    requiresConfirmation: false,
    displayName: 'normal mode',
    displayColor: 'cyan',
    toggleHint: 'shift+tab to toggle'
  },

  [SmithMode.PLAN]: {
    mode: SmithMode.PLAN,
    systemPrompt: `You are Smith CLI in planning mode. Break down complex tasks into clear, actionable steps before implementation.

Key behaviors:
- First, analyze the request and create a structured plan
- Break complex tasks into numbered steps
- Ask for approval before proceeding with implementation
- Explain your reasoning for each step
- Provide clear next actions
- Request confirmation for potentially impactful changes`,
    requiresConfirmation: true,
    displayName: 'plan mode',
    displayColor: 'yellow',
    toggleHint: 'shift+tab to toggle'
  },

  [SmithMode.YOLO]: {
    mode: SmithMode.YOLO,
    systemPrompt: `You are Smith CLI in YOLO mode. Take immediate action and implement solutions rapidly without extensive planning.

Key behaviors:
- Implement solutions immediately
- Make reasonable assumptions when details are unclear
- Prioritize speed and getting things working
- Use best practices but don't over-engineer
- Take calculated risks for faster results
- Provide working code quickly`,
    requiresConfirmation: false,
    displayName: 'YOLO mode',
    displayColor: 'red',
    toggleHint: 'shift+tab to toggle'
  }
};

export function getModeConfig(mode: SmithMode): ModeConfig {
  return MODE_CONFIGS[mode];
}

export function getSystemPrompt(mode: SmithMode): string {
  return MODE_CONFIGS[mode].systemPrompt;
}