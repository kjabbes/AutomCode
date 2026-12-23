import * as vscode from 'vscode';

const SECRET = 'automcode.apiKeys';

/** API keys per server base URL, kept in VS Code's secret storage (never in settings). */
export class ApiKeyStore {
  constructor(private readonly secrets: vscode.SecretStorage) {}

  async all(): Promise<Record<string, string>> {
    const raw = await this.secrets.get(SECRET);
    if (!raw) return {};
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (typeof parsed !== 'object' || parsed === null) return {};
      return Object.fromEntries(
        Object.entries(parsed as Record<string, unknown>).filter((e): e is [string, string] => typeof e[1] === 'string'),
      );
    } catch {
      return {};
    }
  }

  async set(baseUrl: string, key: string): Promise<void> {
    const keys = await this.all();
    keys[baseUrl] = key;
    await this.secrets.store(SECRET, JSON.stringify(keys));
  }

  async delete(baseUrl: string): Promise<void> {
    const keys = await this.all();
    delete keys[baseUrl];
    await this.secrets.store(SECRET, JSON.stringify(keys));
  }
}
