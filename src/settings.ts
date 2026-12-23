import * as vscode from 'vscode';
import { SessionSettings } from './chat/session';
import { ApiStyle } from './providers/types';
import { Appearance } from './ui/protocol';

const API_STYLES = ['auto', 'ollama', 'openai', 'anthropic'] as const;

function clamp(value: unknown, min: number, max: number, fallback: number): number {
  const n = typeof value === 'number' && Number.isFinite(value) ? value : fallback;
  return Math.min(max, Math.max(min, n));
}

/**
 * server.url, server.apiStyle and network.allowedHosts are machine-scoped in package.json,
 * so a workspace's .vscode/settings.json can't redirect AutomCode to another host.
 */
export function readSettings(): SessionSettings {
  const c = vscode.workspace.getConfiguration('automcode');
  const style = c.get<string>('server.apiStyle', 'auto');
  const hosts = c.get<unknown>('network.allowedHosts', []);
  return {
    serverUrl: (c.get<string>('server.url', '') ?? '').trim(),
    apiStyle: (API_STYLES as readonly string[]).includes(style) ? (style as ApiStyle | 'auto') : 'auto',
    model: (c.get<string>('model', '') ?? '').trim(),
    contextWindow: Math.round(clamp(c.get('contextWindow'), 2048, 1_048_576, 32768)),
    temperature: clamp(c.get('temperature'), 0, 2, 0.2),
    timeoutSec: clamp(c.get('timeoutSec'), 10, 3600, 120),
    allowedHosts: Array.isArray(hosts) ? hosts.filter((h): h is string => typeof h === 'string') : [],
  };
}

export function readAppearance(): Appearance {
  const c = vscode.workspace.getConfiguration('automcode');
  return {
    look: c.get<string>('appearance.theme') === 'vscode' ? 'vscode' : 'claude',
    font: c.get<string>('appearance.font') === 'serif' ? 'serif' : 'sans',
  };
}
