import { getProviderManager } from '../llm/provider-manager.js';

export async function diagnoseProviders() {
  // Use the new ProviderManager for comprehensive diagnostics
  const manager = getProviderManager();
  await manager.initialize();
  
  // Validate all providers
  const validationResults = await manager.validateAllProviders();
  
  // Get available models
  const availableModels = await manager.getAllAvailableModels();
  
  // Get available providers
  const availableProviders = manager.getAvailableProviders();
  
  // Test with default model
  const defaultModel = process.env.DEFAULT_MODEL || 'gemini-2.0-flash';
  let testResult = null;
  let usedProvider = null;
  
  try {
    const response = await manager.chatCompletion({
      model: defaultModel,
      messages: [
        { role: 'system', content: 'You are a diagnostic echo bot.' },
        { role: 'user', content: 'Say: PROVIDER_OK' },
      ],
      temperature: 0,
      maxTokens: 50
    });
    testResult = response.content;
    usedProvider = manager.detectProviderFromModel(defaultModel);
  } catch (error: any) {
    testResult = `Error: ${error.message}`;
  }
  
  return {
    ok: availableProviders.length > 0,
    providers: validationResults,
    availableProviders,
    availableModels,
    defaultModel,
    usedProvider,
    testResult
  };
}
