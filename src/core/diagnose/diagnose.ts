import { loadSmithConfig } from '../config/config.js';
import { ProviderRouter } from '../providers/router.js';

export async function diagnoseProviders(cwd?: string) {
  const cfg = await loadSmithConfig(cwd);
  const router = new ProviderRouter(cfg);
  const provider = router.get();
  const model = router.getDefaultModel('gpt-4o-mini');
  const result = await provider?.chat({
    model,
    messages: [
      { role: 'system', content: 'You are a diagnostic echo bot.' },
      { role: 'user', content: 'Say: PROVIDER_OK' },
    ],
  });
  return { ok: true, providerId: provider?.id, model, sample: result };
}
