import chalk from 'chalk';
import crypto from 'crypto';

/**
 * Multi-level cache hierarchy for TUI rendering performance
 * Based on deep analysis of production CLI architectures
 */

interface CachedMessage {
  id: string;
  raw: string;
  rendered: string;
  width: number;
  timestamp: number;
  hash: string;
}

interface LayoutCache {
  termWidth: number;
  termHeight: number;
  visibleLines: number;
  messageHeights: Map<string, number>;
  timestamp: number;
}

export class RenderCache {
  // L1: Rendered ANSI strings per message
  private renderedCache = new Map<string, CachedMessage>();
  
  // L2: Truncated text cache 
  private truncationCache = new Map<string, string>();
  
  // L3: Color code cache
  private colorCache = new Map<string, string>();
  
  // L4: Layout calculations
  private layoutCache: LayoutCache | null = null;
  
  // Cache stats for monitoring
  private stats = {
    hits: 0,
    misses: 0,
    evictions: 0
  };
  
  // Max cache sizes to prevent memory bloat
  private readonly MAX_RENDERED = 1000;
  private readonly MAX_TRUNCATION = 5000;
  private readonly MAX_COLOR = 500;
  
  /**
   * Get or compute rendered message with caching
   */
  getRenderedMessage(
    id: string,
    role: 'user' | 'assistant',
    content: string,
    width: number
  ): string {
    const cacheKey = `${id}-${width}`;
    const contentHash = this.hash(content);
    
    // Check L1 cache
    const cached = this.renderedCache.get(cacheKey);
    if (cached && cached.hash === contentHash && cached.width === width) {
      this.stats.hits++;
      return cached.rendered;
    }
    
    this.stats.misses++;
    
    // Compute rendered version
    const truncated = this.getTruncatedText(content, width - 10);
    const colored = this.getColoredText(role, truncated);
    const rendered = colored;
    
    // Store in L1 cache
    this.renderedCache.set(cacheKey, {
      id,
      raw: content,
      rendered,
      width,
      timestamp: Date.now(),
      hash: contentHash
    });
    
    // Evict old entries if cache is full
    if (this.renderedCache.size > this.MAX_RENDERED) {
      this.evictOldest(this.renderedCache);
    }
    
    return rendered;
  }
  
  /**
   * Get or compute truncated text with ellipsis
   */
  private getTruncatedText(text: string, maxWidth: number): string {
    const cacheKey = `${text.substring(0, 50)}-${maxWidth}`;
    
    // Check L2 cache
    const cached = this.truncationCache.get(cacheKey);
    if (cached) {
      return cached;
    }
    
    // Remove newlines and trim
    const cleaned = text.replace(/\n/g, ' ').trim();
    
    // Truncate if needed
    const truncated = cleaned.length > maxWidth 
      ? cleaned.substring(0, maxWidth - 3) + '...'
      : cleaned;
    
    // Store in L2 cache
    this.truncationCache.set(cacheKey, truncated);
    
    // Evict if full
    if (this.truncationCache.size > this.MAX_TRUNCATION) {
      this.evictOldest(this.truncationCache);
    }
    
    return truncated;
  }
  
  /**
   * Get or compute colored text
   */
  private getColoredText(role: 'user' | 'assistant', text: string): string {
    const cacheKey = `${role}-${text.substring(0, 50)}`;
    
    // Check L3 cache
    const cached = this.colorCache.get(cacheKey);
    if (cached) {
      return cached;
    }
    
    // Apply colors
    const prefix = role === 'user' 
      ? chalk.cyan('You: ')
      : chalk.green('Smith: ');
    const colored = prefix + text;
    
    // Store in L3 cache
    this.colorCache.set(cacheKey, colored);
    
    // Evict if full
    if (this.colorCache.size > this.MAX_COLOR) {
      this.evictOldest(this.colorCache);
    }
    
    return colored;
  }
  
  /**
   * Get or compute layout calculations
   */
  getLayout(termWidth: number, termHeight: number): LayoutCache {
    // Check if layout cache is valid
    if (this.layoutCache && 
        this.layoutCache.termWidth === termWidth && 
        this.layoutCache.termHeight === termHeight &&
        Date.now() - this.layoutCache.timestamp < 100) { // 100ms validity
      return this.layoutCache;
    }
    
    // Recompute layout
    const reservedLines = 8; // For mode, compose, borders
    const visibleLines = Math.max(5, termHeight - reservedLines - 5);
    
    this.layoutCache = {
      termWidth,
      termHeight,
      visibleLines,
      messageHeights: new Map(),
      timestamp: Date.now()
    };
    
    return this.layoutCache;
  }
  
  /**
   * Invalidate caches based on event type
   */
  invalidate(type: 'resize' | 'theme' | 'all'): void {
    switch (type) {
      case 'resize':
        // Terminal resize invalidates L1 and L4
        this.renderedCache.clear();
        this.layoutCache = null;
        break;
      case 'theme':
        // Theme change invalidates L3
        this.colorCache.clear();
        break;
      case 'all':
        // Full invalidation
        this.renderedCache.clear();
        this.truncationCache.clear();
        this.colorCache.clear();
        this.layoutCache = null;
        break;
    }
  }
  
  /**
   * Get cache statistics for monitoring
   */
  getStats() {
    const hitRate = this.stats.hits / (this.stats.hits + this.stats.misses) || 0;
    return {
      ...this.stats,
      hitRate: (hitRate * 100).toFixed(2) + '%',
      sizes: {
        rendered: this.renderedCache.size,
        truncation: this.truncationCache.size,
        color: this.colorCache.size
      }
    };
  }
  
  /**
   * Reset statistics
   */
  resetStats(): void {
    this.stats = { hits: 0, misses: 0, evictions: 0 };
  }
  
  /**
   * Compute hash for content comparison
   */
  private hash(content: string): string {
    return crypto.createHash('md5').update(content).digest('hex').substring(0, 8);
  }
  
  /**
   * Evict oldest entries from a cache
   */
  private evictOldest<T>(cache: Map<string, T>): void {
    const toEvict = Math.floor(cache.size * 0.2); // Evict 20%
    const keys = Array.from(cache.keys()).slice(0, toEvict);
    keys.forEach(key => cache.delete(key));
    this.stats.evictions += toEvict;
  }
}

// Singleton instance
let cacheInstance: RenderCache | null = null;

export function getRenderCache(): RenderCache {
  if (!cacheInstance) {
    cacheInstance = new RenderCache();
  }
  return cacheInstance;
}

export function resetRenderCache(): void {
  cacheInstance = null;
}