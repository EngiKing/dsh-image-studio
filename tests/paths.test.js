import { test } from 'node:test';
import assert from 'node:assert/strict';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { resolveDshHome, resolveImageStudioDataDir } from '../src/host/paths.js';

test('resolveDshHome：配置优先于环境变量，其次使用 DSH_HOME，最后回退 ~/.dsh', () => {
  assert.equal(resolveDshHome('\x44:\\configured\\dsh', { DSH_HOME: '\x45:\\env-dsh' }), '\x44:\\configured\\dsh');
  assert.equal(resolveDshHome('\x46:/configured/../dsh-data', { DSH_HOME: '\x45:\\env-dsh' }), '\x46:\\dsh-data');
  assert.equal(resolveDshHome('\x44:\\explicit'), '\x44:\\explicit', '显式配置时不依赖真实 process.env');

  assert.equal(resolveDshHome(undefined, { DSH_HOME: '\x45:\\env-dsh' }), '\x45:\\env-dsh');
  assert.equal(resolveDshHome(null, { DSH_HOME: '\x45:\\env-dsh' }), '\x45:\\env-dsh');
  assert.equal(resolveDshHome(undefined, { DSH_HOME: '\x45:/env-dsh' }), '\x45:\\env-dsh');

  const fallback = resolve(join(homedir(), '.dsh'));
  assert.equal(resolveDshHome(undefined, {}), fallback);
  assert.equal(resolveDshHome(undefined, { DSH_HOME: undefined }), fallback);
  assert.equal(resolveDshHome(undefined, { DSH_HOME: '' }), fallback);
  assert.equal(resolveDshHome(undefined, { DSH_HOME: '   ' }), fallback);
  assert.equal(resolveDshHome(null, { DSH_HOME: '\t\n ' }), fallback);
});

test('resolveDshHome：支持 ~ 展开为当前用户主目录', () => {
  assert.equal(resolveDshHome('~/.dsh', {}), resolve(homedir(), '.dsh'));
  assert.equal(resolveDshHome('~\\custom-dsh', {}), resolve(homedir(), 'custom-dsh'));
  assert.equal(resolveDshHome('~', {}), resolve(homedir()));
  assert.equal(resolveDshHome(undefined, { DSH_HOME: '~/env-dsh' }), resolve(homedir(), 'env-dsh'));
  assert.equal(resolveDshHome(undefined, { DSH_HOME: '~\\env-dsh' }), resolve(homedir(), 'env-dsh'));

  // 源码边界：只要以 ~ 开头就走 ~ 展开（~foo 也会被当作主目录下的 foo）
  assert.equal(resolveDshHome('~foo', {}), resolve(homedir(), 'foo'));
});

test('resolveDshHome：空字符串或纯空白配置按未配置处理并回退 DSH_HOME 或默认目录', () => {
  assert.equal(resolveDshHome('', { DSH_HOME: '\x45:\\env-dsh' }), '\x45:\\env-dsh');
  assert.equal(resolveDshHome('   ', { DSH_HOME: '\x45:\\env-dsh' }), '\x45:\\env-dsh');
  assert.equal(resolveDshHome('\t\n ', { DSH_HOME: '\x45:\\env-dsh' }), '\x45:\\env-dsh');
  const fallback = resolve(join(homedir(), '.dsh'));
  assert.equal(resolveDshHome('', {}), fallback);
  assert.equal(resolveDshHome('   ', { DSH_HOME: '   ' }), fallback);
  // 有空白包裹的有效配置仍应 trim 后使用。
  assert.equal(resolveDshHome('  \x44:\\cfg-dsh  ', { DSH_HOME: '\x45:\\env-dsh' }), '\x44:\\cfg-dsh');
});

test('resolveImageStudioDataDir：显式 dataDir 优先并规范化路径', () => {
  assert.equal(
    resolveImageStudioDataDir({ dataDir: '\x46:/studio/data', dshHome: '\x44:\\dsh', env: { DSH_HOME: '\x45:\\env' } }),
    '\x46:\\studio\\data',
  );
  assert.equal(resolveImageStudioDataDir({ dataDir: '\x46:/studio/sub/../data', env: {} }), '\x46:\\studio\\data');
  assert.equal(resolveImageStudioDataDir({ dataDir: 'relative-data' }), resolve('relative-data'));
  // 源码行为：显式 dataDir 会 trim 并像 resolveDshHome 一样展开 ~
  assert.equal(resolveImageStudioDataDir({ dataDir: '~/studio-data', env: {} }), resolve(homedir(), 'studio-data'));
  assert.equal(resolveImageStudioDataDir({ dataDir: '  ~/studio-data  ', env: {} }), resolve(homedir(), 'studio-data'));
  assert.equal(resolveImageStudioDataDir({ dataDir: '~\\studio-data', env: {} }), resolve(homedir(), 'studio-data'));
  assert.equal(resolveImageStudioDataDir({ dataDir: '~', env: {} }), resolve(homedir()));
});

test('resolveImageStudioDataDir：dataDir 缺失、空白或非字符串时回退到 DSH 目录下的 image-studio', () => {
  const homeDefault = resolve(homedir(), '.dsh', 'image-studio');
  assert.equal(
    resolveImageStudioDataDir({ dshHome: '\x44:\\my-dsh', env: { DSH_HOME: '\x45:\\env-dsh' } }),
    '\x44:\\my-dsh\\image-studio',
  );
  assert.equal(
    resolveImageStudioDataDir({ dshHome: '\x46:/my-dsh/../alt-dsh', env: { DSH_HOME: '\x45:\\env-dsh' } }),
    '\x46:\\alt-dsh\\image-studio',
  );
  assert.equal(
    resolveImageStudioDataDir({ dshHome: undefined, env: { DSH_HOME: '\x45:\\env-dsh' } }),
    '\x45:\\env-dsh\\image-studio',
  );
  assert.equal(resolveImageStudioDataDir({ env: {} }), homeDefault);
  assert.equal(resolveImageStudioDataDir({ env: { DSH_HOME: '   ' } }), homeDefault);
  assert.equal(resolveImageStudioDataDir({ dshHome: null, env: { DSH_HOME: '' } }), homeDefault);

  assert.equal(resolveImageStudioDataDir({ dataDir: '', dshHome: '\x44:\\my-dsh', env: {} }), '\x44:\\my-dsh\\image-studio');
  assert.equal(resolveImageStudioDataDir({ dataDir: '   ', dshHome: '\x44:\\my-dsh', env: {} }), '\x44:\\my-dsh\\image-studio');
  assert.equal(
    resolveImageStudioDataDir({ dataDir: null, env: { DSH_HOME: '\x45:\\env-dsh' } }),
    '\x45:\\env-dsh\\image-studio',
  );
  assert.equal(
    resolveImageStudioDataDir({ dataDir: 123, env: { DSH_HOME: '\x45:\\env-dsh' } }),
    '\x45:\\env-dsh\\image-studio',
  );
  assert.equal(
    resolveImageStudioDataDir({ dshHome: '~/alt-dsh', env: {} }),
    resolve(homedir(), 'alt-dsh', 'image-studio'),
  );
  assert.equal(
    resolveImageStudioDataDir({ dshHome: '~/alt-dsh', env: { DSH_HOME: '\x45:\\env-dsh' } }),
    resolve(homedir(), 'alt-dsh', 'image-studio'),
  );
});
