// Legacy config loader - maintained for backward compatibility
// All new code should use UnifiedConfigManager from './unified-config-manager.js'

import { 
  unifiedConfig, 
  SmithConfig, 
  ProviderConfig, 
  loadSmithConfig as unifiedLoadSmithConfig 
} from './unified-config-manager.js';

/**
 * @deprecated Use UnifiedConfigManager instead
 * Legacy function that proxies to UnifiedConfigManager for backward compatibility
 */
export async function loadSmithConfig(cwd: string = process.cwd()): Promise<SmithConfig> {
  return unifiedLoadSmithConfig(cwd);
}

// Re-export types for compatibility
export { ProviderConfig, SmithConfig };
