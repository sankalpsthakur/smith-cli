/**
 * Mode management for Smith CLI
 * Handles mode switching, state, and configuration
 */

import { SmithMode, ModeState, ModeConfig } from './types.js';
import { getModeConfig } from './prompts.js';

export class ModeManager {
  private state: ModeState;
  private readonly modes: SmithMode[] = [SmithMode.NORMAL, SmithMode.PLAN, SmithMode.YOLO];

  constructor(initialMode: SmithMode = SmithMode.NORMAL) {
    this.state = {
      currentMode: initialMode,
      lastChanged: new Date()
    };
  }

  /**
   * Get current mode
   */
  getCurrentMode(): SmithMode {
    return this.state.currentMode;
  }

  /**
   * Get current mode configuration
   */
  getCurrentConfig(): ModeConfig {
    return getModeConfig(this.state.currentMode);
  }

  /**
   * Switch to next mode in cycle (normal -> plan -> yolo -> normal)
   */
  toggleMode(): SmithMode {
    const currentIndex = this.modes.indexOf(this.state.currentMode);
    const nextIndex = (currentIndex + 1) % this.modes.length;
    const nextMode = this.modes[nextIndex];
    
    this.setMode(nextMode);
    return nextMode;
  }

  /**
   * Set specific mode
   */
  setMode(mode: SmithMode): void {
    if (this.state.currentMode !== mode) {
      this.state.currentMode = mode;
      this.state.lastChanged = new Date();
    }
  }

  /**
   * Check if current mode requires confirmation
   */
  requiresConfirmation(): boolean {
    return this.getCurrentConfig().requiresConfirmation;
  }

  /**
   * Get system prompt for current mode
   */
  getSystemPrompt(): string {
    return this.getCurrentConfig().systemPrompt;
  }

  /**
   * Get display info for current mode
   */
  getDisplayInfo(): { name: string; color?: string; hint?: string } {
    const config = this.getCurrentConfig();
    return {
      name: config.displayName,
      color: config.displayColor,
      hint: config.toggleHint
    };
  }

  /**
   * Get all available modes
   */
  getAllModes(): SmithMode[] {
    return [...this.modes];
  }

  /**
   * Get mode state for debugging/logging
   */
  getState(): ModeState {
    return { ...this.state };
  }
}