import * as fs from 'node:fs';
import * as path from 'node:path';

/**
 * Encrypts/decrypts a string. In the app this is Electron's safeStorage (Windows DPAPI, tied to the
 * user's Windows account). Injected so the vault can be unit-tested without Electron.
 */
export interface Cipher {
  isAvailable(): boolean;
  encrypt(plain: string): Buffer;
  decrypt(data: Buffer): string;
}

/**
 * Stores API keys encrypted on disk. Refuses to store anything if no real encryption is available:
 * we never fall back to plain text.
 */
export class CredentialVault {
  private data: Record<string, string> = {};

  constructor(private readonly file: string, private readonly cipher: Cipher) {
    this.load();
  }

  get available(): boolean {
    return this.cipher.isAvailable();
  }

  private load(): void {
    try {
      this.data = JSON.parse(fs.readFileSync(this.file, 'utf8')) as Record<string, string>;
    } catch {
      this.data = {};
    }
  }

  private save(): void {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(this.data), { mode: 0o600 });
    fs.renameSync(tmp, this.file);
  }

  set(id: string, secret: string): void {
    if (!this.cipher.isAvailable()) {
      throw new Error('Criptografia segura indisponível neste sistema; a chave não foi salva.');
    }
    this.data[id] = this.cipher.encrypt(secret).toString('base64');
    this.save();
  }

  get(id: string): string | undefined {
    const enc = this.data[id];
    if (!enc || !this.cipher.isAvailable()) return undefined;
    try {
      return this.cipher.decrypt(Buffer.from(enc, 'base64'));
    } catch {
      return undefined;
    }
  }

  has(id: string): boolean {
    return id in this.data;
  }

  delete(id: string): void {
    delete this.data[id];
    this.save();
  }

  deleteAll(): void {
    this.data = {};
    this.save();
  }
}
