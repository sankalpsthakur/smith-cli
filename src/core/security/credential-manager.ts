import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { EventEmitter } from 'events';

/**
 * Credential Manager for secure API key storage and access
 * Implements encryption, validation, rotation, and audit logging
 */

export interface Credential {
  id: string;
  provider: string;
  apiKey: string;
  createdAt: Date;
  lastUsed?: Date;
  rotatedAt?: Date;
  expiresAt?: Date;
  metadata?: Record<string, any>;
}

export interface CredentialUsage {
  credentialId: string;
  provider: string;
  timestamp: Date;
  success: boolean;
  requestId?: string;
  error?: string;
}

export interface CredentialRotation {
  credentialId: string;
  provider: string;
  oldKeyHash: string;
  newKeyHash: string;
  rotatedAt: Date;
  reason: string;
}

export interface CredentialManagerOptions {
  storageDir?: string;
  encryptionKey?: string;
  auditLogPath?: string;
  validateOnLoad?: boolean;
  autoRotate?: boolean;
  rotationIntervalDays?: number;
  dangerouslySkipPermissions?: boolean;
}

interface EncryptedCredential {
  iv: string;
  authTag: string;
  encrypted: string;
  algorithm: string;
  keyDerivation: string;
}

export class CredentialManager extends EventEmitter {
  private credentials: Map<string, Credential> = new Map();
  private encryptionKey: Buffer;
  private storageDir: string;
  private auditLogPath: string;
  private usageLog: CredentialUsage[] = [];
  private rotationLog: CredentialRotation[] = [];
  private readonly algorithm = 'aes-256-gcm';
  private readonly saltLength = 32;
  private readonly ivLength = 16;
  private readonly tagLength = 16;
  private readonly keyDerivationIterations = 100000;
  private options: CredentialManagerOptions;

  constructor(options: CredentialManagerOptions = {}) {
    super();
    this.options = {
      validateOnLoad: true,
      autoRotate: false,
      rotationIntervalDays: 90,
      ...options
    };

    // Set up storage directory
    this.storageDir = options.storageDir || path.join(os.homedir(), '.smith', 'credentials');
    this.ensureDirectory(this.storageDir);

    // Set up audit log path
    this.auditLogPath = options.auditLogPath || path.join(this.storageDir, 'audit.log');

    // Initialize or derive encryption key
    this.encryptionKey = this.deriveEncryptionKey(options.encryptionKey);

    // Load existing credentials
    this.loadCredentials();

    // Set up auto-rotation if enabled
    if (this.options.autoRotate) {
      this.setupAutoRotation();
    }
  }

  /**
   * Derive encryption key from password or generate new one
   */
  private deriveEncryptionKey(password?: string): Buffer {
    const keyFile = path.join(this.storageDir, '.key');
    
    if (password) {
      // Derive key from password using PBKDF2
      const salt = crypto.randomBytes(this.saltLength);
      return crypto.pbkdf2Sync(password, salt, this.keyDerivationIterations, 32, 'sha256');
    }

    // Try to load existing key or generate new one
    try {
      if (fs.existsSync(keyFile)) {
        const keyData = fs.readFileSync(keyFile);
        return keyData;
      }
    } catch (error) {
      // Key file doesn't exist or can't be read
    }

    // Generate new random key
    const newKey = crypto.randomBytes(32);
    
    // Save key with restricted permissions
    try {
      fs.writeFileSync(keyFile, newKey, { mode: 0o600 });
    } catch (error) {
      this.emit('error', new Error(`Failed to save encryption key: ${error}`));
    }

    return newKey;
  }

  /**
   * Store a credential securely
   */
  async storeCredential(provider: string, apiKey: string, metadata?: Record<string, any>): Promise<string> {
    // Validate API key format
    this.validateApiKey(provider, apiKey);

    const credentialId = this.generateCredentialId(provider);
    
    const credential: Credential = {
      id: credentialId,
      provider,
      apiKey,
      createdAt: new Date(),
      metadata
    };

    // Encrypt and store
    const encrypted = this.encryptCredential(credential);
    const filePath = path.join(this.storageDir, `${provider}.enc`);
    
    try {
      fs.writeFileSync(filePath, JSON.stringify(encrypted, null, 2), { mode: 0o600 });
      this.credentials.set(provider, credential);
      
      // Audit log
      this.auditLog('STORE', provider, credentialId, true);
      
      this.emit('credentialStored', { provider, credentialId });
      return credentialId;
    } catch (error) {
      this.auditLog('STORE', provider, credentialId, false, String(error));
      throw new Error(`Failed to store credential: ${error}`);
    }
  }

  /**
   * Retrieve a credential
   */
  async getCredential(provider: string): Promise<string | null> {
    try {
      // Check in-memory cache first
      if (this.credentials.has(provider)) {
        const credential = this.credentials.get(provider)!;
        
        // Update last used
        credential.lastUsed = new Date();
        
        // Check if rotation is needed
        if (this.shouldRotate(credential)) {
          this.emit('rotationNeeded', { provider, credentialId: credential.id });
        }
        
        // Record usage
        this.recordUsage(credential.id, provider, true);
        
        return this.maskApiKey(credential.apiKey, false);
      }

      // Try to load from disk
      const filePath = path.join(this.storageDir, `${provider}.enc`);
      if (!fs.existsSync(filePath)) {
        return null;
      }

      const encrypted = JSON.parse(fs.readFileSync(filePath, 'utf-8')) as EncryptedCredential;
      const credential = this.decryptCredential(encrypted);
      
      // Validate if required
      if (this.options.validateOnLoad) {
        await this.validateCredentialWithoutApi(provider, credential.apiKey);
      }

      // Cache in memory
      this.credentials.set(provider, credential);
      
      // Update last used
      credential.lastUsed = new Date();
      
      // Record usage
      this.recordUsage(credential.id, provider, true);
      
      return this.maskApiKey(credential.apiKey, false);
    } catch (error) {
      this.recordUsage('unknown', provider, false, String(error));
      this.emit('error', new Error(`Failed to retrieve credential for ${provider}: ${error}`));
      return null;
    }
  }

  /**
   * Mask API key for display
   */
  maskApiKey(apiKey: string, fullMask: boolean = true): string {
    if (!apiKey) return '';
    
    if (fullMask) {
      return '*'.repeat(apiKey.length);
    }

    // Show first 4 and last 4 characters
    if (apiKey.length <= 12) {
      return '*'.repeat(apiKey.length);
    }

    const prefix = apiKey.substring(0, 4);
    const suffix = apiKey.substring(apiKey.length - 4);
    const masked = '*'.repeat(apiKey.length - 8);
    
    return `${prefix}${masked}${suffix}`;
  }

  /**
   * Validate API key format without making API calls
   */
  private validateApiKey(provider: string, apiKey: string): void {
    // Skip validation if dangerous mode is enabled
    if (this.options.dangerouslySkipPermissions) {
      this.emit('warning', `API key validation bypassed for ${provider} (dangerous mode enabled)`);
      return;
    }
    
    const patterns: Record<string, RegExp> = {
      openai: /^sk-[a-zA-Z0-9]{48,}$/,
      anthropic: /^sk-ant-[a-zA-Z0-9-]{40,}$/,
      google: /^[a-zA-Z0-9_-]{39}$/,
      gemini: /^[a-zA-Z0-9_-]{39}$/,
      xai: /^xai-[a-zA-Z0-9]{40,}$/,
      grok: /^[a-zA-Z0-9-]{32,}$/,
      azure: /^[a-f0-9]{32}$/
    };

    const pattern = patterns[provider.toLowerCase()];
    if (pattern && !pattern.test(apiKey)) {
      throw new Error(`Invalid API key format for provider ${provider}`);
    }

    // Check for common mistakes
    if (apiKey.includes(' ') || apiKey.includes('\n') || apiKey.includes('\t')) {
      throw new Error('API key contains whitespace characters');
    }

    if (apiKey.startsWith('"') || apiKey.endsWith('"') || 
        apiKey.startsWith("'") || apiKey.endsWith("'")) {
      throw new Error('API key contains quotes - please remove them');
    }
  }

  /**
   * Validate credential without making costly API calls
   */
  private async validateCredentialWithoutApi(provider: string, apiKey: string): Promise<boolean> {
    try {
      // Skip validation if dangerous mode is enabled
      if (this.options.dangerouslySkipPermissions) {
        this.emit('warning', `Credential validation bypassed for ${provider} (dangerous mode enabled)`);
        return true;
      }
      
      // Basic format validation
      this.validateApiKey(provider, apiKey);

      // Check key entropy (should be high for secure keys)
      const entropy = this.calculateEntropy(apiKey);
      if (entropy < 3.5) {
        this.emit('warning', `Low entropy detected for ${provider} API key`);
      }

      // Check for test/development keys
      const testPatterns = [
        /test/i,
        /demo/i,
        /sample/i,
        /example/i,
        /dev/i,
        /staging/i
      ];

      for (const pattern of testPatterns) {
        if (pattern.test(apiKey)) {
          this.emit('warning', `Possible test/development key detected for ${provider}`);
        }
      }

      return true;
    } catch (error) {
      return false;
    }
  }

  /**
   * Calculate Shannon entropy of a string
   */
  private calculateEntropy(str: string): number {
    const freq: Record<string, number> = {};
    for (const char of str) {
      freq[char] = (freq[char] || 0) + 1;
    }

    let entropy = 0;
    const len = str.length;
    for (const count of Object.values(freq)) {
      const probability = count / len;
      entropy -= probability * Math.log2(probability);
    }

    return entropy;
  }

  /**
   * Rotate an API key
   */
  async rotateCredential(provider: string, newApiKey: string): Promise<void> {
    const oldCredential = this.credentials.get(provider);
    if (!oldCredential) {
      throw new Error(`No credential found for provider ${provider}`);
    }

    // Validate new key
    this.validateApiKey(provider, newApiKey);

    // Create rotation log entry
    const rotation: CredentialRotation = {
      credentialId: oldCredential.id,
      provider,
      oldKeyHash: this.hashApiKey(oldCredential.apiKey),
      newKeyHash: this.hashApiKey(newApiKey),
      rotatedAt: new Date(),
      reason: 'Manual rotation'
    };

    // Update credential
    oldCredential.apiKey = newApiKey;
    oldCredential.rotatedAt = new Date();

    // Re-encrypt and save
    const encrypted = this.encryptCredential(oldCredential);
    const filePath = path.join(this.storageDir, `${provider}.enc`);
    
    try {
      fs.writeFileSync(filePath, JSON.stringify(encrypted, null, 2), { mode: 0o600 });
      
      // Log rotation
      this.rotationLog.push(rotation);
      this.auditLog('ROTATE', provider, oldCredential.id, true);
      
      this.emit('credentialRotated', { provider, credentialId: oldCredential.id });
    } catch (error) {
      this.auditLog('ROTATE', provider, oldCredential.id, false, String(error));
      throw new Error(`Failed to rotate credential: ${error}`);
    }
  }

  /**
   * Check if credential should be rotated
   */
  private shouldRotate(credential: Credential): boolean {
    if (!this.options.autoRotate) return false;

    const rotationInterval = this.options.rotationIntervalDays! * 24 * 60 * 60 * 1000;
    const lastRotation = credential.rotatedAt || credential.createdAt;
    const timeSinceRotation = Date.now() - lastRotation.getTime();

    return timeSinceRotation > rotationInterval;
  }

  /**
   * Set up automatic rotation
   */
  private setupAutoRotation(): void {
    const checkInterval = 24 * 60 * 60 * 1000; // Check daily

    setInterval(() => {
      for (const [provider, credential] of this.credentials) {
        if (this.shouldRotate(credential)) {
          this.emit('rotationRequired', { 
            provider, 
            credentialId: credential.id,
            lastRotation: credential.rotatedAt || credential.createdAt
          });
        }
      }
    }, checkInterval);
  }

  /**
   * Encrypt a credential
   */
  private encryptCredential(credential: Credential): EncryptedCredential {
    const iv = crypto.randomBytes(this.ivLength);
    const cipher = crypto.createCipheriv(this.algorithm, this.encryptionKey, iv);

    const credentialJson = JSON.stringify({
      ...credential,
      apiKey: credential.apiKey // Store in plain within encrypted envelope
    });

    const encrypted = Buffer.concat([
      cipher.update(credentialJson, 'utf8'),
      cipher.final()
    ]);

    const authTag = cipher.getAuthTag();

    return {
      iv: iv.toString('base64'),
      authTag: authTag.toString('base64'),
      encrypted: encrypted.toString('base64'),
      algorithm: this.algorithm,
      keyDerivation: 'pbkdf2'
    };
  }

  /**
   * Decrypt a credential
   */
  private decryptCredential(encrypted: EncryptedCredential): Credential {
    const iv = Buffer.from(encrypted.iv, 'base64');
    const authTag = Buffer.from(encrypted.authTag, 'base64');
    const encryptedData = Buffer.from(encrypted.encrypted, 'base64');

    const decipher = crypto.createDecipheriv(this.algorithm, this.encryptionKey, iv);
    decipher.setAuthTag(authTag);

    const decrypted = Buffer.concat([
      decipher.update(encryptedData),
      decipher.final()
    ]);

    const credential = JSON.parse(decrypted.toString('utf8'));
    
    // Convert date strings back to Date objects
    credential.createdAt = new Date(credential.createdAt);
    if (credential.lastUsed) credential.lastUsed = new Date(credential.lastUsed);
    if (credential.rotatedAt) credential.rotatedAt = new Date(credential.rotatedAt);
    if (credential.expiresAt) credential.expiresAt = new Date(credential.expiresAt);

    return credential;
  }

  /**
   * Load credentials from disk
   */
  private loadCredentials(): void {
    try {
      const files = fs.readdirSync(this.storageDir);
      
      for (const file of files) {
        if (file.endsWith('.enc')) {
          const provider = file.replace('.enc', '');
          const filePath = path.join(this.storageDir, file);
          
          try {
            const encrypted = JSON.parse(fs.readFileSync(filePath, 'utf-8')) as EncryptedCredential;
            const credential = this.decryptCredential(encrypted);
            this.credentials.set(provider, credential);
          } catch (error) {
            this.emit('error', new Error(`Failed to load credential for ${provider}: ${error}`));
          }
        }
      }
    } catch (error) {
      this.emit('error', new Error(`Failed to load credentials: ${error}`));
    }
  }

  /**
   * Generate a unique credential ID
   */
  private generateCredentialId(provider: string): string {
    return `${provider}-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
  }

  /**
   * Hash an API key for logging
   */
  private hashApiKey(apiKey: string): string {
    return crypto.createHash('sha256').update(apiKey).digest('hex').substring(0, 16);
  }

  /**
   * Record credential usage
   */
  private recordUsage(credentialId: string, provider: string, success: boolean, error?: string): void {
    const usage: CredentialUsage = {
      credentialId,
      provider,
      timestamp: new Date(),
      success,
      requestId: crypto.randomUUID(),
      error
    };

    this.usageLog.push(usage);
    
    // Keep only last 1000 entries in memory
    if (this.usageLog.length > 1000) {
      this.usageLog = this.usageLog.slice(-1000);
    }

    // Write to audit log
    this.writeAuditLog(usage);
  }

  /**
   * Write audit log entry
   */
  private auditLog(action: string, provider: string, credentialId: string, success: boolean, error?: string): void {
    const entry = {
      timestamp: new Date().toISOString(),
      action,
      provider,
      credentialId,
      success,
      error
    };

    this.writeAuditLog(entry);
  }

  /**
   * Write to audit log file
   */
  private writeAuditLog(entry: any): void {
    try {
      const logLine = JSON.stringify(entry) + '\n';
      fs.appendFileSync(this.auditLogPath, logLine, { mode: 0o600 });
    } catch (error) {
      // Silently fail audit logging to not disrupt operations
      this.emit('warning', `Failed to write audit log: ${error}`);
    }
  }

  /**
   * Ensure directory exists with proper permissions
   */
  private ensureDirectory(dir: string): void {
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    }
  }

  /**
   * Get usage statistics
   */
  getUsageStats(provider?: string): {
    total: number;
    successful: number;
    failed: number;
    lastUsed?: Date;
  } {
    const filtered = provider 
      ? this.usageLog.filter(u => u.provider === provider)
      : this.usageLog;

    const successful = filtered.filter(u => u.success).length;
    const failed = filtered.filter(u => !u.success).length;
    const lastUsed = filtered.length > 0 
      ? filtered[filtered.length - 1].timestamp 
      : undefined;

    return {
      total: filtered.length,
      successful,
      failed,
      lastUsed
    };
  }

  /**
   * List all stored providers
   */
  listProviders(): string[] {
    return Array.from(this.credentials.keys());
  }

  /**
   * Remove a credential
   */
  async removeCredential(provider: string): Promise<void> {
    const credential = this.credentials.get(provider);
    if (!credential) {
      throw new Error(`No credential found for provider ${provider}`);
    }

    // Remove from memory
    this.credentials.delete(provider);

    // Remove from disk
    const filePath = path.join(this.storageDir, `${provider}.enc`);
    try {
      if (fs.existsSync(filePath)) {
        fs.unlinkSync(filePath);
      }
      
      this.auditLog('REMOVE', provider, credential.id, true);
      this.emit('credentialRemoved', { provider, credentialId: credential.id });
    } catch (error) {
      this.auditLog('REMOVE', provider, credential.id, false, String(error));
      throw new Error(`Failed to remove credential: ${error}`);
    }
  }

  /**
   * Clear all credentials
   */
  async clearAll(): Promise<void> {
    for (const provider of this.credentials.keys()) {
      await this.removeCredential(provider);
    }
  }

  /**
   * Export usage report
   */
  exportUsageReport(): string {
    const report: string[] = [];
    report.push('Credential Usage Report');
    report.push('=' .repeat(50));
    report.push(`Generated: ${new Date().toISOString()}`);
    report.push('');

    for (const provider of this.credentials.keys()) {
      const stats = this.getUsageStats(provider);
      report.push(`Provider: ${provider}`);
      report.push(`  Total Requests: ${stats.total}`);
      report.push(`  Successful: ${stats.successful}`);
      report.push(`  Failed: ${stats.failed}`);
      report.push(`  Success Rate: ${stats.total > 0 ? ((stats.successful / stats.total) * 100).toFixed(2) : 0}%`);
      report.push(`  Last Used: ${stats.lastUsed ? stats.lastUsed.toISOString() : 'Never'}`);
      report.push('');
    }

    if (this.rotationLog.length > 0) {
      report.push('Recent Rotations:');
      for (const rotation of this.rotationLog.slice(-5)) {
        report.push(`  ${rotation.provider}: ${rotation.rotatedAt.toISOString()} - ${rotation.reason}`);
      }
    }

    return report.join('\n');
  }
}

// Export singleton instance for global use
let credentialManager: CredentialManager | null = null;

export function getCredentialManager(options?: CredentialManagerOptions): CredentialManager {
  if (!credentialManager) {
    credentialManager = new CredentialManager(options);
  }
  return credentialManager;
}