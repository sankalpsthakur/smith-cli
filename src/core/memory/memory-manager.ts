import { EventEmitter } from 'events';
import { encoding_for_model, Tiktoken } from 'tiktoken';
import crypto from 'crypto';

export interface MemoryEntry {
  id: string;
  content: string;
  role: 'system' | 'user' | 'assistant' | 'function';
  timestamp: number;
  tokens?: number;
  importance?: number;
  category?: string;
  metadata?: any;
  embedding?: number[];
  references?: string[];
}

export interface MemoryConfig {
  maxWorkingMemory?: number;
  maxLongTermMemory?: number;
  maxEpisodicMemory?: number;
  model?: string;
  compressionThreshold?: number;
  importanceThreshold?: number;
  consolidationInterval?: number;
  embeddingDimension?: number;
}

export interface MemoryStats {
  workingMemory: {
    entries: number;
    tokens: number;
    capacity: number;
  };
  longTermMemory: {
    entries: number;
    tokens: number;
    categories: number;
  };
  episodicMemory: {
    episodes: number;
    totalEntries: number;
  };
  semantic: {
    embeddings: number;
    clusters: number;
  };
}

export class MemoryManager extends EventEmitter {
  private config: Required<MemoryConfig>;
  private encoder: Tiktoken;
  
  // Memory stores
  private workingMemory: Map<string, MemoryEntry> = new Map();
  private longTermMemory: Map<string, MemoryEntry> = new Map();
  private episodicMemory: Map<string, MemoryEntry[]> = new Map();
  private semanticIndex: Map<string, number[]> = new Map();
  
  // Memory organization
  private categories: Map<string, Set<string>> = new Map();
  private importanceScores: Map<string, number> = new Map();
  private accessPatterns: Map<string, number> = new Map();
  private consolidationTimer?: NodeJS.Timeout;

  constructor(config: MemoryConfig = {}) {
    super();
    this.config = {
      maxWorkingMemory: 4096,
      maxLongTermMemory: 32768,
      maxEpisodicMemory: 100,
      model: 'gpt-4',
      compressionThreshold: 0.8,
      importanceThreshold: 0.6,
      consolidationInterval: 60000,
      embeddingDimension: 1536,
      ...config
    };

    this.encoder = encoding_for_model(this.config.model as any);
    this.startConsolidation();
  }

  // Add memory entry
  async add(entry: Omit<MemoryEntry, 'id' | 'timestamp'>): Promise<string> {
    const id = this.generateId();
    const timestamp = Date.now();
    const tokens = this.countTokens(entry.content);

    const memoryEntry: MemoryEntry = {
      ...entry,
      id,
      timestamp,
      tokens
    };

    // Calculate importance
    memoryEntry.importance = await this.calculateImportance(memoryEntry);

    // Add to working memory first
    this.addToWorkingMemory(memoryEntry);

    // Track access pattern
    this.accessPatterns.set(id, 1);

    this.emit('memory:added', {
      id,
      type: 'working',
      entry: memoryEntry
    });

    return id;
  }

  private addToWorkingMemory(entry: MemoryEntry): void {
    // Check capacity
    const currentTokens = this.getWorkingMemoryTokens();
    if (currentTokens + (entry.tokens || 0) > this.config.maxWorkingMemory) {
      // Trigger consolidation
      this.consolidateWorkingMemory();
    }

    this.workingMemory.set(entry.id, entry);
  }

  // Consolidate working memory to long-term
  private consolidateWorkingMemory(): void {
    const entries = Array.from(this.workingMemory.values());
    
    // Sort by importance and recency
    entries.sort((a, b) => {
      const scoreA = (a.importance || 0) + (a.timestamp / Date.now());
      const scoreB = (b.importance || 0) + (b.timestamp / Date.now());
      return scoreB - scoreA;
    });

    // Move less important items to long-term memory
    const threshold = this.config.maxWorkingMemory * this.config.compressionThreshold;
    let currentTokens = 0;
    const toMove: MemoryEntry[] = [];

    for (const entry of entries) {
      if (currentTokens < threshold) {
        currentTokens += entry.tokens || 0;
      } else {
        toMove.push(entry);
      }
    }

    // Move to long-term memory
    for (const entry of toMove) {
      this.moveToLongTermMemory(entry);
      this.workingMemory.delete(entry.id);
    }

    this.emit('memory:consolidated', {
      moved: toMove.length,
      workingSize: this.workingMemory.size,
      longTermSize: this.longTermMemory.size
    });
  }

  private moveToLongTermMemory(entry: MemoryEntry): void {
    // Compress if needed
    const compressed = this.compressEntry(entry);
    
    // Categorize
    const category = this.categorizeEntry(compressed);
    compressed.category = category;

    // Add to long-term memory
    this.longTermMemory.set(compressed.id, compressed);

    // Update category index
    if (!this.categories.has(category)) {
      this.categories.set(category, new Set());
    }
    this.categories.get(category)!.add(compressed.id);

    // Update semantic index if embedding exists
    if (compressed.embedding) {
      this.semanticIndex.set(compressed.id, compressed.embedding);
    }
  }

  private compressEntry(entry: MemoryEntry): MemoryEntry {
    // Simple compression - summarize if too long
    if ((entry.tokens || 0) > 500) {
      return {
        ...entry,
        content: this.summarizeContent(entry.content),
        tokens: this.countTokens(entry.content),
        metadata: {
          ...entry.metadata,
          compressed: true,
          originalTokens: entry.tokens
        }
      };
    }
    return entry;
  }

  private categorizeEntry(entry: MemoryEntry): string {
    // Simple categorization based on content patterns
    const content = entry.content.toLowerCase();
    
    if (content.includes('error') || content.includes('exception')) {
      return 'errors';
    } else if (content.includes('function') || content.includes('tool')) {
      return 'functions';
    } else if (entry.role === 'user') {
      return 'user-requests';
    } else if (entry.role === 'system') {
      return 'system';
    } else {
      return 'general';
    }
  }

  private summarizeContent(content: string): string {
    // Simple summarization - take first and last parts
    const words = content.split(' ');
    if (words.length > 100) {
      const start = words.slice(0, 30).join(' ');
      const end = words.slice(-20).join(' ');
      return `${start} [...summarized...] ${end}`;
    }
    return content;
  }

  // Retrieve memories
  async retrieve(query: string, options: {
    limit?: number;
    minImportance?: number;
    categories?: string[];
    timeRange?: { start: number; end: number };
    includeWorkingMemory?: boolean;
    includeLongTermMemory?: boolean;
  } = {}): Promise<MemoryEntry[]> {
    const {
      limit = 10,
      minImportance = 0,
      categories = [],
      timeRange,
      includeWorkingMemory = true,
      includeLongTermMemory = true
    } = options;

    let candidates: MemoryEntry[] = [];

    // Collect from working memory
    if (includeWorkingMemory) {
      candidates.push(...Array.from(this.workingMemory.values()));
    }

    // Collect from long-term memory
    if (includeLongTermMemory) {
      if (categories.length > 0) {
        // Filter by categories
        for (const category of categories) {
          const categoryIds = this.categories.get(category) || new Set();
          for (const id of categoryIds) {
            const entry = this.longTermMemory.get(id);
            if (entry) candidates.push(entry);
          }
        }
      } else {
        candidates.push(...Array.from(this.longTermMemory.values()));
      }
    }

    // Apply filters
    candidates = candidates.filter(entry => {
      if (entry.importance && entry.importance < minImportance) return false;
      if (timeRange) {
        if (entry.timestamp < timeRange.start || entry.timestamp > timeRange.end) {
          return false;
        }
      }
      return true;
    });

    // Calculate relevance scores
    const scored = await this.scoreRelevance(candidates, query);
    
    // Sort by relevance and importance
    scored.sort((a, b) => b.score - a.score);

    // Update access patterns
    for (const item of scored.slice(0, limit)) {
      const currentAccess = this.accessPatterns.get(item.entry.id) || 0;
      this.accessPatterns.set(item.entry.id, currentAccess + 1);
    }

    return scored.slice(0, limit).map(item => item.entry);
  }

  private async scoreRelevance(
    entries: MemoryEntry[],
    query: string
  ): Promise<Array<{ entry: MemoryEntry; score: number }>> {
    const queryTokens = new Set(query.toLowerCase().split(/\s+/));
    
    return entries.map(entry => {
      let score = 0;
      
      // Text similarity
      const entryTokens = new Set(entry.content.toLowerCase().split(/\s+/));
      const intersection = new Set([...queryTokens].filter(x => entryTokens.has(x)));
      const textSimilarity = intersection.size / Math.max(queryTokens.size, 1);
      score += textSimilarity * 0.4;

      // Importance weight
      score += (entry.importance || 0) * 0.3;

      // Recency weight
      const age = Date.now() - entry.timestamp;
      const recencyScore = Math.exp(-age / (7 * 24 * 60 * 60 * 1000)); // Decay over a week
      score += recencyScore * 0.2;

      // Access frequency weight
      const accessCount = this.accessPatterns.get(entry.id) || 0;
      const accessScore = Math.min(accessCount / 10, 1);
      score += accessScore * 0.1;

      return { entry, score };
    });
  }

  // Episodic memory management
  async createEpisode(name: string, entries: string[]): Promise<void> {
    const episode: MemoryEntry[] = [];
    
    for (const id of entries) {
      const entry = this.workingMemory.get(id) || this.longTermMemory.get(id);
      if (entry) {
        episode.push(entry);
      }
    }

    if (episode.length > 0) {
      this.episodicMemory.set(name, episode);
      
      // Limit episodic memory size
      if (this.episodicMemory.size > this.config.maxEpisodicMemory) {
        const oldest = Array.from(this.episodicMemory.keys())[0];
        this.episodicMemory.delete(oldest);
      }

      this.emit('episode:created', {
        name,
        entries: episode.length
      });
    }
  }

  async recallEpisode(name: string): Promise<MemoryEntry[] | null> {
    return this.episodicMemory.get(name) || null;
  }

  // Semantic search using embeddings
  async semanticSearch(
    embedding: number[],
    limit: number = 10
  ): Promise<MemoryEntry[]> {
    const similarities: Array<{ id: string; similarity: number }> = [];

    for (const [id, storedEmbedding] of this.semanticIndex) {
      const similarity = this.cosineSimilarity(embedding, storedEmbedding);
      similarities.push({ id, similarity });
    }

    similarities.sort((a, b) => b.similarity - a.similarity);

    const results: MemoryEntry[] = [];
    for (const { id } of similarities.slice(0, limit)) {
      const entry = this.longTermMemory.get(id) || this.workingMemory.get(id);
      if (entry) {
        results.push(entry);
      }
    }

    return results;
  }

  private cosineSimilarity(a: number[], b: number[]): number {
    if (a.length !== b.length) return 0;
    
    let dotProduct = 0;
    let normA = 0;
    let normB = 0;
    
    for (let i = 0; i < a.length; i++) {
      dotProduct += a[i] * b[i];
      normA += a[i] * a[i];
      normB += b[i] * b[i];
    }
    
    return dotProduct / (Math.sqrt(normA) * Math.sqrt(normB));
  }

  // Importance calculation
  private async calculateImportance(entry: MemoryEntry): Promise<number> {
    let importance = 0;

    // Role-based importance
    if (entry.role === 'system') {
      importance += 0.3;
    } else if (entry.role === 'user') {
      importance += 0.2;
    }

    // Content-based importance
    const keywords = ['error', 'important', 'critical', 'todo', 'remember'];
    const content = entry.content.toLowerCase();
    for (const keyword of keywords) {
      if (content.includes(keyword)) {
        importance += 0.1;
      }
    }

    // Length-based importance (longer might be more detailed)
    const tokens = entry.tokens || 0;
    if (tokens > 100) {
      importance += 0.1;
    }

    // Metadata-based importance
    if (entry.metadata?.priority === 'high') {
      importance += 0.2;
    }

    return Math.min(importance, 1.0);
  }

  // Memory consolidation
  private startConsolidation(): void {
    this.consolidationTimer = setInterval(() => {
      this.performConsolidation();
    }, this.config.consolidationInterval);
  }

  private performConsolidation(): void {
    // Move important working memories to long-term
    for (const [id, entry] of this.workingMemory) {
      const age = Date.now() - entry.timestamp;
      const accessCount = this.accessPatterns.get(id) || 0;
      
      // Consolidate if old enough and accessed multiple times
      if (age > 300000 && accessCount > 2) { // 5 minutes old, accessed 3+ times
        this.moveToLongTermMemory(entry);
        this.workingMemory.delete(id);
      }
    }

    // Prune unimportant long-term memories
    const ltmTokens = this.getLongTermMemoryTokens();
    if (ltmTokens > this.config.maxLongTermMemory) {
      this.pruneLongTermMemory();
    }

    this.emit('memory:consolidation', this.getStats());
  }

  private pruneLongTermMemory(): void {
    const entries = Array.from(this.longTermMemory.values());
    
    // Sort by importance and access frequency
    entries.sort((a, b) => {
      const scoreA = (a.importance || 0) + (this.accessPatterns.get(a.id) || 0) / 10;
      const scoreB = (b.importance || 0) + (this.accessPatterns.get(b.id) || 0) / 10;
      return scoreA - scoreB;
    });

    // Remove least important until under threshold
    let currentTokens = this.getLongTermMemoryTokens();
    const threshold = this.config.maxLongTermMemory * 0.9;

    for (const entry of entries) {
      if (currentTokens <= threshold) break;
      
      this.longTermMemory.delete(entry.id);
      currentTokens -= entry.tokens || 0;
      
      // Remove from category index
      if (entry.category) {
        const categorySet = this.categories.get(entry.category);
        if (categorySet) {
          categorySet.delete(entry.id);
        }
      }
      
      // Remove from semantic index
      this.semanticIndex.delete(entry.id);
    }
  }

  // Utility methods
  private generateId(): string {
    return crypto.randomUUID();
  }

  private countTokens(content: string): number {
    return this.encoder.encode(content).length;
  }

  private getWorkingMemoryTokens(): number {
    let total = 0;
    for (const entry of this.workingMemory.values()) {
      total += entry.tokens || 0;
    }
    return total;
  }

  private getLongTermMemoryTokens(): number {
    let total = 0;
    for (const entry of this.longTermMemory.values()) {
      total += entry.tokens || 0;
    }
    return total;
  }

  // Public API
  getStats(): MemoryStats {
    return {
      workingMemory: {
        entries: this.workingMemory.size,
        tokens: this.getWorkingMemoryTokens(),
        capacity: this.config.maxWorkingMemory
      },
      longTermMemory: {
        entries: this.longTermMemory.size,
        tokens: this.getLongTermMemoryTokens(),
        categories: this.categories.size
      },
      episodicMemory: {
        episodes: this.episodicMemory.size,
        totalEntries: Array.from(this.episodicMemory.values())
          .reduce((sum, episode) => sum + episode.length, 0)
      },
      semantic: {
        embeddings: this.semanticIndex.size,
        clusters: 0 // Would need clustering implementation
      }
    };
  }

  clear(type?: 'working' | 'longterm' | 'episodic' | 'all'): void {
    switch (type) {
      case 'working':
        this.workingMemory.clear();
        break;
      case 'longterm':
        this.longTermMemory.clear();
        this.categories.clear();
        this.semanticIndex.clear();
        break;
      case 'episodic':
        this.episodicMemory.clear();
        break;
      case 'all':
      default:
        this.workingMemory.clear();
        this.longTermMemory.clear();
        this.episodicMemory.clear();
        this.categories.clear();
        this.semanticIndex.clear();
        this.accessPatterns.clear();
        this.importanceScores.clear();
        break;
    }

    this.emit('memory:cleared', { type });
  }

  destroy(): void {
    if (this.consolidationTimer) {
      clearInterval(this.consolidationTimer);
    }
    this.encoder.free();
    this.clear('all');
    this.removeAllListeners();
  }
}