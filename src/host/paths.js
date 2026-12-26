// DSH 数据目录解析（内联实现，不依赖 app.asar 内部包）。
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

export function resolveDshHome(configured, env = process.env) {
  const configuredText = typeof configured === 'string' ? configured.trim() : '';
  const envText = env && env.DSH_HOME !== undefined && env.DSH_HOME !== null ? String(env.DSH_HOME).trim() : '';
  const selected = configuredText || envText || join(homedir(), '.dsh');
  const text = selected;
  return resolve(text.startsWith('~') ? join(homedir(), text.replace(/^~[/\\]?/, '')) : text);
}

export function resolveImageStudioDataDir({ dataDir, dshHome, env = process.env } = {}) {
  if (typeof dataDir === 'string' && dataDir.trim().length > 0) {
    const text = dataDir.trim();
    return resolve(text.startsWith('~') ? join(homedir(), text.replace(/^~[/\\]?/, '')) : text);
  }
  return join(resolveDshHome(dshHome, env), 'image-studio');
}
