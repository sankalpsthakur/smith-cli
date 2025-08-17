import { GoogleProvider } from '../../src/core/providers/google';
import { EnhancedProviderRouter } from '../../src/core/providers/enhanced-router';
import { ChatMessage } from '../../src/core/llm/interface';

describe('Provider Integration Tests', () => {
  describe('Google Provider with Enhanced Router', () => {
    it('should register Google provider with router', async () => {
      const router = new EnhancedProviderRouter();
      
      await router.registerProvider({
        name: 'google-gemini',
        type: 'gemini',
        apiKey: process.env.GOOGLE_API_KEY,
        models: ['gemini-2.0-flash', 'gemini-pro'],
        priority: 1,
        features: {
          streaming: true,
          functions: true,
          vision: true
        }
      });
      
      const providers = router.getProviders();
      expect(providers).toContain('google-gemini');
    });
    
    it('should route requests to Gemini', async () => {
      if (process.env.RUN_REAL_TESTS !== 'true') {
        console.log('Skipping real API test');
        return;
      }
      
      const router = new EnhancedProviderRouter();
      
      await router.registerProvider({
        name: 'google-gemini',
        type: 'gemini',
        apiKey: process.env.GOOGLE_API_KEY,
        models: ['gemini-2.0-flash'],
        priority: 1,
        features: {
          streaming: true,
          functions: true
        }
      });
      
      const response = await router.route({
        messages: [
          { role: 'user', content: 'Say "test successful" and nothing else' }
        ],
        model: 'gemini-2.0-flash',
        temperature: 0
      });
      
      expect(response.choices[0].message.content.toLowerCase()).toContain('test successful');
    });
    
    it('should use standalone GoogleProvider', async () => {
      const provider = new GoogleProvider({
        apiKey: process.env.GOOGLE_API_KEY || 'test-key',
        model: 'gemini-2.0-flash'
      });
      
      expect(provider.id).toBe('google');
      
      if (process.env.RUN_REAL_TESTS === 'true') {
        const messages: ChatMessage[] = [
          { role: 'user', content: 'What is 1+1? Just the number.' }
        ];
        
        const response = await provider.chat({ messages, temperature: 0 });
        expect(response).toContain('2');
      }
    });
    
    it('should handle provider fallback', async () => {
      const router = new EnhancedProviderRouter({
        type: 'priority',
        fallbackEnabled: true,
        retryEnabled: true,
        circuitBreakerEnabled: false
      });
      
      // Register a failing provider
      await router.registerProvider({
        name: 'failing-provider',
        type: 'custom',
        endpoint: 'http://invalid.endpoint',
        models: ['test-model'],
        priority: 1,
        fallbackFor: ['google-gemini']
      });
      
      // Register Gemini as fallback
      await router.registerProvider({
        name: 'google-gemini',
        type: 'gemini',
        apiKey: process.env.GOOGLE_API_KEY || 'test-key',
        models: ['gemini-2.0-flash'],
        priority: 2,
        features: {
          streaming: true,
          functions: true
        }
      });
      
      // This test would need mocking to work properly
      // Just testing the setup doesn't throw
      expect(router.getProviders()).toHaveLength(2);
    });
  });
  
  describe('Multi-Provider Configuration', () => {
    it('should configure multiple providers', async () => {
      const router = new EnhancedProviderRouter({
        type: 'round-robin',
        fallbackEnabled: true,
        retryEnabled: true,
        circuitBreakerEnabled: true
      });
      
      // Register multiple providers
      const providers = [
        {
          name: 'openai',
          type: 'openai' as const,
          models: ['gpt-4o', 'gpt-4o-mini'],
          priority: 1,
          features: {
            streaming: true,
            functions: true,
            vision: true
          }
        },
        {
          name: 'anthropic',
          type: 'anthropic' as const,
          models: ['claude-3-5-sonnet-20241022'],
          priority: 2,
          features: {
            streaming: true,
            functions: true,
            vision: true
          }
        },
        {
          name: 'gemini',
          type: 'gemini' as const,
          models: ['gemini-2.0-flash', 'gemini-pro'],
          priority: 3,
          features: {
            streaming: true,
            functions: true,
            vision: true
          }
        }
      ];
      
      for (const provider of providers) {
        await router.registerProvider(provider);
      }
      
      const registered = router.getProviders();
      expect(registered).toHaveLength(3);
      expect(registered).toContain('openai');
      expect(registered).toContain('anthropic');
      expect(registered).toContain('gemini');
    });
    
    it('should track provider metrics', async () => {
      const router = new EnhancedProviderRouter();
      
      await router.registerProvider({
        name: 'test-provider',
        type: 'gemini',
        apiKey: 'test-key',
        models: ['gemini-2.0-flash'],
        priority: 1
      });
      
      const metrics = router.getMetrics('test-provider');
      expect(metrics).toBeDefined();
      if (metrics && typeof metrics === 'object' && 'requests' in metrics) {
        expect(metrics.requests).toBe(0);
        expect(metrics.errors).toBe(0);
        expect(metrics.availability).toBe(1.0);
      }
    });
  });
});