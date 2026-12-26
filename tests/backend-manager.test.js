import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { promises as fsp } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  DEFAULT_BACKEND_CONFIG,
  PID_RECORD_FILE,
  UPLOAD_MAX_AGE_MS,
  UPLOAD_SUBDIR_PREFIX,
  buildStartArgs,
  createBackendManager,
  createProcessTreeKiller,
  findComfyInstall,
  isOwnedProcessRecord,
  parseProcessCreationDate,
  resolveDirsFromSystemStats,
  uploadSubfolderFor,
} from '../src/host/backend-manager.js';
import { ERROR_CODES, ImageStudioError } from '../src/host/errors.js';

const T0 = Date.parse('2026-12-25T08:00:00.000Z');
const CREATED = T0 + 1234;
const MAIN_PY = '\x44:\\Comfy\\ComfyUI\\main.py';
const PYTHON = '\x44:\\Comfy\\ComfyUI\\.venv\\Scripts\\python.exe';
// 故意使用奇数 PID：Windows 进程 PID 都是 4 的倍数，即使误触 process.kill 也不会命中真实进程。
const PID_STARTED = 4321001;
const PID_ORPHAN = 5555001;
const PID_STALE = 6666001;
const PID_MISMATCH = 7777001;

const tempRoots = [];

after(async () => {
  for (const dir of tempRoots) {
    await fsp.rm(dir, { recursive: true, force: true });
  }
});

async function makeTempDir(prefix = 'dsh-backend-') {
  const dir = await fsp.mkdtemp(join(tmpdir(), prefix));
  tempRoots.push(dir);
  return dir;
}

async function exists(target) {
  try {
    await fsp.access(target);
    return true;
  } catch {
    return false;
  }
}

async function writeWithMtime(filePath, content, mtime) {
  await fsp.mkdir(dirname(filePath), { recursive: true });
  await fsp.writeFile(filePath, content, 'utf8');
  await fsp.utimes(filePath, mtime, mtime);
}

function jsonResponse(body, status = 200) {
  const text = JSON.stringify(body);
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: {
      get: (name) => (String(name).toLowerCase() === 'content-type' ? 'application/json' : null),
    },
    text: async () => text,
    arrayBuffer: async () => new TextEncoder().encode(text).buffer,
  };
}

function urlPort(url) {
  return Number(new URL(String(url)).port);
}

function createSpyFs(overrides = {}) {
  const calls = [];
  const proxy = new Proxy(fsp, {
    get(target, prop) {
      const original = target[prop];
      if (typeof original !== 'function') return original;
      return async (...args) => {
        calls.push({ method: String(prop), args });
        if (typeof overrides[prop] === 'function') return overrides[prop](original, ...args);
        return original.apply(target, args);
      };
    },
  });
  return { fs: proxy, calls };
}

function createFakeChild(pid) {
  const listeners = new Map();
  const child = {
    pid,
    killCalls: 0,
    on(event, listener) {
      if (!listeners.has(event)) listeners.set(event, []);
      listeners.get(event).push(listener);
      return child;
    },
    once(event, listener) {
      const wrapped = (...args) => {
        const current = listeners.get(event) ?? [];
        listeners.set(event, current.filter((fn) => fn !== wrapped));
        listener(...args);
      };
      return child.on(event, wrapped);
    },
    emit(event, ...args) {
      for (const listener of [...(listeners.get(event) ?? [])]) listener(...args);
    },
    kill() {
      child.killCalls += 1;
      return true;
    },
  };
  return child;
}

function createClock(startMs = T0) {
  const clock = { ms: startMs, sleepCalls: [] };
  clock.now = () => clock.ms;
  clock.sleep = async (ms) => {
    clock.sleepCalls.push(ms);
    clock.ms += ms;
  };
  return clock;
}

async function createInstall(installsDir, name = 'InstanceA') {
  const instanceDir = join(installsDir, name);
  const comfyRoot = join(instanceDir, 'ComfyUI');
  const mainPy = join(comfyRoot, 'main.py');
  const pythonPath = join(comfyRoot, '.venv', 'Scripts', 'python.exe');
  await fsp.mkdir(join(comfyRoot, '.venv', 'Scripts'), { recursive: true });
  await fsp.writeFile(mainPy, '# fake main.py\n', 'utf8');
  await fsp.writeFile(pythonPath, '', 'utf8');
  return Object.freeze({ instanceDir, comfyRoot, mainPy, pythonPath });
}

async function waitUntil(predicate, maxTicks = 1000) {
  for (let i = 0; i < maxTicks; i += 1) {
    if (predicate()) return;
    await new Promise((resolve) => setImmediate(resolve));
  }
  throw new Error('等待条件超时');
}

function baseRecord(overrides = {}) {
  return {
    pid: PID_ORPHAN,
    port: 8188,
    mainPy: MAIN_PY,
    processCreationTime: new Date(CREATED).toISOString(),
    ...overrides,
  };
}

function baseProcessInfo(overrides = {}) {
  return {
    pid: PID_ORPHAN,
    commandLine: `"${PYTHON}" "${MAIN_PY}" --port 8188 --listen 127.0.0.1`,
    creationDateMs: CREATED,
    ...overrides,
  };
}

test('uploadSubfolderFor：仅保留字母数字、下划线与连字符并加上 image-studio-tmp/ 前缀', () => {
  assert.equal(UPLOAD_SUBDIR_PREFIX, 'image-studio-tmp');
  assert.equal(uploadSubfolderFor('run_123-ABC'), 'image-studio-tmp/run_123-ABC');
  assert.equal(uploadSubfolderFor('../../etc/passwd'), 'image-studio-tmp/etcpasswd');
  assert.equal(uploadSubfolderFor('..\\..\\Windows'), 'image-studio-tmp/Windows');
  assert.equal(
    uploadSubfolderFor('a b/c\\d.e:f!g?h@i#j$k%l^m&n*o(p)q'),
    'image-studio-tmp/abcdefghijklmnopq',
  );
  assert.equal(uploadSubfolderFor('蒙版 文件!.png'), 'image-studio-tmp/png');
  assert.equal(uploadSubfolderFor(''), 'image-studio-tmp/');
  assert.equal(uploadSubfolderFor(12345), 'image-studio-tmp/12345');
});

test('parseProcessCreationDate：解析有限数字、/Date(...)/ 风格、ISO 字符串与 value 包装对象，无效输入返回 null', () => {
  const iso = '2026-12-25T08:00:00.000Z';
  assert.equal(parseProcessCreationDate(0), 0);
  assert.equal(parseProcessCreationDate(1798185600000), 1798185600000);
  assert.equal(parseProcessCreationDate(-123.5), -123.5);
  assert.equal(parseProcessCreationDate('/Date(123)/'), 123);
  assert.equal(parseProcessCreationDate('/Date(-456)/'), -456);
  assert.equal(parseProcessCreationDate('/Date(1798185600000)/'), T0);
  assert.equal(parseProcessCreationDate('前缀/Date(789)/后缀'), 789);
  assert.equal(parseProcessCreationDate(iso), T0);
  assert.equal(parseProcessCreationDate('2026-12-25T16:00:00.000+08:00'), T0);
  assert.equal(parseProcessCreationDate({ value: 123 }), 123);
  assert.equal(parseProcessCreationDate({ value: '/Date(321)/' }), 321);
  assert.equal(parseProcessCreationDate({ value: { value: iso } }), T0);

  const invalidInputs = [
    NaN,
    Infinity,
    -Infinity,
    'not-a-date',
    '',
    '   ',
    {},
    { value: null },
    { value: 'bad' },
    { value: undefined },
    null,
    undefined,
    true,
    [],
  ];
  for (const invalid of invalidInputs) {
    assert.equal(parseProcessCreationDate(invalid), null);
  }
});

test('isOwnedProcessRecord：PID、mainPy、--port 与创建时间均匹配时返回 true', () => {
  assert.equal(isOwnedProcessRecord(baseRecord(), baseProcessInfo()), true);
  assert.equal(
    isOwnedProcessRecord(
      baseRecord(),
      baseProcessInfo({
        commandLine: `"\x44:/COMFY/comfyui/.venv/Scripts/python.exe" "\x64:/comfy/comfyui/MAIN.PY" --port=8188`,
      }),
    ),
    true,
  );
  assert.equal(
    isOwnedProcessRecord(
      baseRecord({ processCreationTime: `/Date(${CREATED})/` }),
      baseProcessInfo({ creationDateMs: undefined, creationDate: `/Date(${CREATED + 1500})/` }),
    ),
    true,
  );
  assert.equal(
    isOwnedProcessRecord(baseRecord(), baseProcessInfo({ creationDateMs: CREATED + 2000 })),
    true,
  );
  assert.equal(
    isOwnedProcessRecord(baseRecord(), baseProcessInfo({ creationDateMs: CREATED - 2000 })),
    true,
  );
  assert.equal(
    isOwnedProcessRecord(
      baseRecord({ processCreationTime: null }),
      baseProcessInfo({ creationDateMs: null, creationDate: null }),
    ),
    false,
  );
  assert.equal(
    isOwnedProcessRecord(
      baseRecord({ processCreationTime: undefined }),
      baseProcessInfo({ creationDateMs: null, creationDate: null }),
    ),
    false,
  );
  // 即使进程侧创建时间有效，记录缺少创建时间也必须拒绝接管。
  assert.equal(isOwnedProcessRecord(baseRecord({ processCreationTime: null }), baseProcessInfo()), false);
  assert.equal(isOwnedProcessRecord(baseRecord({ processCreationTime: undefined }), baseProcessInfo()), false);
  assert.equal(isOwnedProcessRecord(baseRecord(), baseProcessInfo({ pid: String(PID_ORPHAN) })), true);
  assert.equal(isOwnedProcessRecord(baseRecord(), baseProcessInfo({ pid: undefined })), true);
  assert.equal(
    isOwnedProcessRecord(
      baseRecord(),
      baseProcessInfo({ creationDateMs: null, creationDate: new Date(CREATED + 2000).toISOString() }),
    ),
    true,
  );
});

test('isOwnedProcessRecord：命令行、端口、PID、创建时间或记录字段不满足时返回 false', () => {
  assert.equal(isOwnedProcessRecord(null, baseProcessInfo()), false);
  assert.equal(isOwnedProcessRecord(undefined, baseProcessInfo()), false);
  assert.equal(isOwnedProcessRecord(baseRecord(), null), false);
  assert.equal(isOwnedProcessRecord(baseRecord(), undefined), false);

  const invalidRecordCases = [
    baseRecord({ pid: undefined }),
    baseRecord({ pid: '5555001' }),
    baseRecord({ pid: null }),
    baseRecord({ mainPy: undefined }),
    baseRecord({ mainPy: '' }),
    baseRecord({ mainPy: 123 }),
    baseRecord({ port: undefined }),
    baseRecord({ port: null }),
    baseRecord({ port: 0 }),
    baseRecord({ port: -8188 }),
    baseRecord({ port: 8188.5 }),
    baseRecord({ port: 'abc' }),
  ];
  for (const record of invalidRecordCases) {
    assert.equal(isOwnedProcessRecord(record, baseProcessInfo()), false);
  }

  for (const commandLine of ['', undefined, null, 123, '   ']) {
    assert.equal(isOwnedProcessRecord(baseRecord(), baseProcessInfo({ commandLine })), false);
  }
  assert.equal(
    isOwnedProcessRecord(
      baseRecord(),
      baseProcessInfo({ commandLine: `"${PYTHON}" --port 8188 --listen 127.0.0.1` }),
    ),
    false,
  );
  assert.equal(
    isOwnedProcessRecord(baseRecord(), baseProcessInfo({ commandLine: `"\x44:\\Other\\main.py" --port 8188` })),
    false,
  );
  assert.equal(
    isOwnedProcessRecord(
      baseRecord(),
      baseProcessInfo({ commandLine: `"${PYTHON}" "${MAIN_PY}" --listen 127.0.0.1` }),
    ),
    false,
  );
  assert.equal(
    isOwnedProcessRecord(
      baseRecord(),
      baseProcessInfo({ commandLine: `"${PYTHON}" "${MAIN_PY}" --port 8189` }),
    ),
    false,
  );
  assert.equal(
    isOwnedProcessRecord(
      baseRecord(),
      baseProcessInfo({ commandLine: `"${PYTHON}" "${MAIN_PY}" --port=8189` }),
    ),
    false,
  );
  assert.equal(
    isOwnedProcessRecord(
      baseRecord(),
      baseProcessInfo({ commandLine: `"${PYTHON}" "${MAIN_PY}" --port 81880` }),
    ),
    false,
  );
  assert.equal(
    isOwnedProcessRecord(
      baseRecord(),
      baseProcessInfo({ commandLine: `"${PYTHON}" "${MAIN_PY}" --port8188` }),
    ),
    false,
  );
  assert.equal(isOwnedProcessRecord(baseRecord(), baseProcessInfo({ pid: PID_ORPHAN + 1 })), false);
  assert.equal(
    isOwnedProcessRecord(baseRecord(), baseProcessInfo({ pid: String(PID_ORPHAN + 1) })),
    false,
  );
  assert.equal(
    isOwnedProcessRecord(baseRecord(), baseProcessInfo({ creationDateMs: CREATED + 2001 })),
    false,
  );
  assert.equal(
    isOwnedProcessRecord(baseRecord(), baseProcessInfo({ creationDateMs: CREATED - 2001 })),
    false,
  );
  assert.equal(
    isOwnedProcessRecord(baseRecord({ processCreationTime: 'invalid-date' }), baseProcessInfo()),
    false,
  );
  assert.equal(
    isOwnedProcessRecord(
      baseRecord(),
      baseProcessInfo({ creationDateMs: null, creationDate: 'invalid-date' }),
    ),
    false,
  );
  assert.equal(
    isOwnedProcessRecord(
      baseRecord(),
      baseProcessInfo({ creationDateMs: null, creationDate: undefined }),
    ),
    false,
  );
  assert.equal(
    isOwnedProcessRecord(baseRecord({ processCreationTime: '' }), baseProcessInfo()),
    false,
  );
});

test('buildStartArgs：按固定顺序生成启动 main.py 的参数数组', () => {
  assert.deepEqual(
    buildStartArgs({
      mainPy: MAIN_PY,
      port: 8188,
      host: '127.0.0.1',
      inputDirectory: '\x44:\\shared\\input',
      outputDirectory: '\x44:\\shared\\output',
    }),
    [
      MAIN_PY,
      '--port',
      '8188',
      '--listen',
      '127.0.0.1',
      '--disable-auto-launch',
      '--input-directory',
      '\x44:\\shared\\input',
      '--output-directory',
      '\x44:\\shared\\output',
    ],
  );
  assert.deepEqual(
    buildStartArgs({
      mainPy: '/opt/ComfyUI/main.py',
      port: '8190',
      host: '0.0.0.0',
      inputDirectory: '/srv/in',
      outputDirectory: '/srv/out',
    }),
    [
      '/opt/ComfyUI/main.py',
      '--port',
      '8190',
      '--listen',
      '0.0.0.0',
      '--disable-auto-launch',
      '--input-directory',
      '/srv/in',
      '--output-directory',
      '/srv/out',
    ],
  );
});

test('findComfyInstall：按目录名排序并返回首个同时包含 main.py 与虚拟环境 python.exe 的安装', async () => {
  const installsDir = '\x46:\\fake-installs';
  const firstMain = join(installsDir, 'b-ready', 'ComfyUI', 'main.py');
  const firstPython = join(installsDir, 'b-ready', 'ComfyUI', '.venv', 'Scripts', 'python.exe');
  const laterMain = join(installsDir, 'c-ready', 'ComfyUI', 'main.py');
  const laterPython = join(installsDir, 'c-ready', 'ComfyUI', '.venv', 'Scripts', 'python.exe');
  const existing = new Set([firstMain, firstPython, laterMain, laterPython]);
  const readdirCalls = [];
  const accessed = [];
  const fakeFs = {
    async readdir(dir, options) {
      readdirCalls.push({ dir, options });
      return [
        { name: 'z-empty', isDirectory: () => true },
        { name: 'b-ready', isDirectory: () => true },
        { name: 'a-file.txt', isDirectory: () => false },
        { name: 'c-ready', isDirectory: () => true },
        { name: 'a-broken', isDirectory: () => true },
      ];
    },
    async access(target) {
      accessed.push(target);
      if (!existing.has(target)) {
        const error = new Error('ENOENT');
        error.code = 'ENOENT';
        throw error;
      }
    },
  };

  const found = await findComfyInstall(installsDir, fakeFs);
  assert.deepEqual(found, {
    instanceDir: join(installsDir, 'b-ready'),
    comfyRoot: join(installsDir, 'b-ready', 'ComfyUI'),
    mainPy: firstMain,
    pythonPath: firstPython,
  });
  assert.equal(Object.isFrozen(found), true);
  assert.deepEqual(readdirCalls, [{ dir: installsDir, options: { withFileTypes: true } }]);
  assert.deepEqual(accessed, [
    join(installsDir, 'a-broken', 'ComfyUI', 'main.py'),
    firstMain,
    firstPython,
  ]);
});

test('findComfyInstall：缺少完整安装或读取安装目录失败时返回 null', async () => {
  const installsDir = '\x46:\\fake-installs';
  const brokenMain = join(installsDir, 'broken', 'ComfyUI', 'main.py');
  const incompleteFs = {
    async readdir() {
      return [
        { name: 'broken', isDirectory: () => true },
        { name: 'not-dir', isDirectory: () => false },
      ];
    },
    async access(target) {
      if (target === brokenMain) return;
      const error = new Error('ENOENT');
      error.code = 'ENOENT';
      throw error;
    },
  };
  assert.equal(await findComfyInstall(installsDir, incompleteFs), null);

  const failingFs = {
    async readdir() {
      const error = new Error('EACCES');
      error.code = 'EACCES';
      throw error;
    },
    async access() {
      throw new Error('readdir 失败时不应继续检查文件');
    },
  };
  assert.equal(await findComfyInstall(installsDir, failingFs), null);
});

test('resolveDirsFromSystemStats：解析绝对路径与相对 main.py 所在目录的路径，无 argv 时返回 null', () => {
  const noArgvCases = [
    null,
    undefined,
    {},
    { system: null },
    { system: {} },
    { system: { argv: [] } },
    { system: { argv: 'not-array' } },
  ];
  for (const stats of noArgvCases) {
    assert.equal(resolveDirsFromSystemStats(stats), null);
  }

  const windowsAbs = resolveDirsFromSystemStats({
    system: {
      argv: [
        '\x44:\\Comfy\\python.exe',
        '\x44:\\Comfy\\ComfyUI\\main.py',
        '--port',
        '8189',
        '--input-directory',
        '\x45:\\Shared\\input',
        '--output-directory=\x46:\\Shared\\output',
      ],
    },
  });
  assert.deepEqual(windowsAbs, {
    mainPy: '\x44:\\Comfy\\ComfyUI\\main.py',
    comfyRoot: '\x44:/Comfy/ComfyUI',
    inputDir: '\x45:\\Shared\\input',
    outputDir: '\x46:\\Shared\\output',
  });
  assert.equal(Object.isFrozen(windowsAbs), true);

  const unixAbs = resolveDirsFromSystemStats({
    system: {
      argv: [
        '/usr/bin/python3',
        '/opt/ComfyUI/main.py',
        '--input-directory',
        '/srv/input',
        '--output-directory',
        '/srv/output',
      ],
    },
  });
  assert.deepEqual(unixAbs, {
    mainPy: '/opt/ComfyUI/main.py',
    comfyRoot: '/opt/ComfyUI',
    inputDir: '/srv/input',
    outputDir: '/srv/output',
  });

  const uncDirs = resolveDirsFromSystemStats({
    system: {
      argv: [
        'python.exe',
        '\x44:\\Comfy\\ComfyUI\\main.py',
        '--input-directory',
        '\\\\nas\\share\\input',
        '--output-directory=\\\\nas\\share\\output',
      ],
    },
  });
  assert.deepEqual(uncDirs, {
    mainPy: '\x44:\\Comfy\\ComfyUI\\main.py',
    comfyRoot: '\x44:/Comfy/ComfyUI',
    inputDir: '\\\\nas\\share\\input',
    outputDir: '\\\\nas\\share\\output',
  });

  const relWin = resolveDirsFromSystemStats({
    system: {
      argv: [
        'python.exe',
        '\x44:\\Comfy\\ComfyUI\\main.py',
        '--input-directory',
        'shared\\input',
        '--output-directory=out/sub',
      ],
    },
  });
  assert.deepEqual(relWin, {
    mainPy: '\x44:\\Comfy\\ComfyUI\\main.py',
    comfyRoot: '\x44:/Comfy/ComfyUI',
    inputDir: '\x44:/Comfy/ComfyUI/shared/input',
    outputDir: '\x44:/Comfy/ComfyUI/out/sub',
  });

  const relUnix = resolveDirsFromSystemStats({
    system: {
      argv: [
        'python3',
        '/opt/ComfyUI/main.py',
        '--input-directory',
        'inputs',
        '--output-directory',
        'outputs',
      ],
    },
  });
  assert.deepEqual(relUnix, {
    mainPy: '/opt/ComfyUI/main.py',
    comfyRoot: '/opt/ComfyUI',
    inputDir: '/opt/ComfyUI/inputs',
    outputDir: '/opt/ComfyUI/outputs',
  });

  assert.deepEqual(
    resolveDirsFromSystemStats({
      system: { argv: ['python.exe', '\x44:\\Comfy\\ComfyUI\\main.py', '--input-directory'] },
    }),
    {
      mainPy: '\x44:\\Comfy\\ComfyUI\\main.py',
      comfyRoot: '\x44:/Comfy/ComfyUI',
      inputDir: null,
      outputDir: null,
    },
  );
  assert.deepEqual(
    resolveDirsFromSystemStats({
      system: { argv: ['\x44:\\Comfy\\ComfyUI\\main.py', '--output-directory='] },
    }),
    {
      mainPy: '\x44:\\Comfy\\ComfyUI\\main.py',
      comfyRoot: '\x44:/Comfy/ComfyUI',
      inputDir: null,
      outputDir: null,
    },
  );
  assert.deepEqual(
    resolveDirsFromSystemStats({
      system: { argv: ['python.exe', '--input-directory', '\x45:\\In'] },
    }),
    {
      mainPy: null,
      comfyRoot: null,
      inputDir: '\x45:\\In',
      outputDir: null,
    },
  );
  assert.deepEqual(
    resolveDirsFromSystemStats({
      system: { argv: ['python.exe', '--input-directory', 'relative-in'] },
    }),
    {
      mainPy: null,
      comfyRoot: null,
      inputDir: null,
      outputDir: null,
    },
  );
});

test('createBackendManager：dataDir 必填，默认配置冻结且 pidFile 指向 dataDir 下的 backend.pid', async () => {
  assert.equal(PID_RECORD_FILE, 'backend.pid');
  assert.equal(UPLOAD_MAX_AGE_MS, 24 * 60 * 60 * 1000);
  assert.equal(Object.isFrozen(DEFAULT_BACKEND_CONFIG), true);
  assert.equal(Object.isFrozen(DEFAULT_BACKEND_CONFIG.ports), true);
  assert.deepEqual([...DEFAULT_BACKEND_CONFIG.ports], [8189, 8188]);
  assert.equal(DEFAULT_BACKEND_CONFIG.host, '127.0.0.1');
  assert.equal(DEFAULT_BACKEND_CONFIG.startPort, 8188);
  assert.equal(DEFAULT_BACKEND_CONFIG.autoStart, true);

  for (const args of [undefined, {}, { dataDir: '' }, { dataDir: 123 }, { dataDir: null }]) {
    assert.throws(
      () => createBackendManager(args),
      (error) => error instanceof TypeError && error.message === 'dataDir 必填',
    );
  }

  const dataDir = await makeTempDir();
  const manager = createBackendManager({
    dataDir,
    config: { ports: [9001], uploadMaxAgeMs: 5000 },
  });
  assert.equal(manager.pidFile, join(dataDir, 'backend.pid'));
  assert.equal(Object.isFrozen(manager.config), true);
  assert.equal(manager.config.host, '127.0.0.1');
  assert.deepEqual([...manager.config.ports], [9001]);
  assert.equal(manager.config.uploadMaxAgeMs, 5000);
  assert.equal(manager.config.startPort, 8188);
  assert.equal(manager.getCurrent(), null);
  for (const method of [
    'ensureBackend',
    'probe',
    'probePort',
    'stopOwned',
    'gcUploads',
    'readPidRecord',
    'deletePidRecord',
    'invalidate',
  ]) {
    assert.equal(typeof manager[method], 'function');
  }
  manager.invalidate();
  assert.equal(manager.getCurrent(), null);
});

test('probe：按 8189→8188 顺序探测并返回首个可用实例，全部不可达时返回 null', async () => {
  const dataDir = await makeTempDir();
  const availablePorts = new Set();
  const urls = [];
  const statsByPort = {
    8189: { system: { argv: ['\x44:\\Comfy\\ComfyUI\\main.py', '--port', '8189'] }, tag: 'p8189' },
    8188: { system: { argv: ['\x44:\\Comfy\\ComfyUI\\main.py', '--port', '8188'] }, tag: 'p8188' },
  };
  const spawnCalls = [];
  const manager = createBackendManager({
    dataDir,
    config: { ports: [8189, 8188] },
    fetchImpl: async (url) => {
      urls.push(String(url));
      const port = urlPort(url);
      if (!availablePorts.has(port)) throw new Error(`connect ECONNREFUSED 127.0.0.1:${port}`);
      return jsonResponse(statsByPort[port]);
    },
    spawnImpl: (...args) => {
      spawnCalls.push(args);
      throw new Error('probe 不应启动子进程');
    },
  });

  assert.equal(await manager.probe(), null);
  assert.deepEqual(urls, [
    'http://127.0.0.1:8189/system_stats',
    'http://127.0.0.1:8188/system_stats',
  ]);
  assert.equal(manager.getCurrent(), null);

  urls.length = 0;
  availablePorts.add(8188);
  const found = await manager.probe();
  assert.equal(found.port, 8188);
  assert.equal(found.baseUrl, 'http://127.0.0.1:8188');
  assert.deepEqual(found.stats, statsByPort[8188]);
  assert.equal(typeof found.client.systemStats, 'function');
  assert.deepEqual(urls, [
    'http://127.0.0.1:8189/system_stats',
    'http://127.0.0.1:8188/system_stats',
  ]);

  urls.length = 0;
  availablePorts.add(8189);
  const first = await manager.probe();
  assert.equal(first.port, 8189);
  assert.equal(first.baseUrl, 'http://127.0.0.1:8189');
  assert.deepEqual(first.stats, statsByPort[8189]);
  assert.deepEqual(urls, ['http://127.0.0.1:8189/system_stats']);
  assert.equal(manager.getCurrent(), null);
  assert.equal(spawnCalls.length, 0);
});

test('ensureBackend：外部实例可达时返回 owned:false、不写 backend.pid，并优先使用 8189 且从 system_stats 解析目录', async () => {
  const dataDir = await makeTempDir();
  const urls = [];
  const stats8189 = {
    system: {
      argv: [
        '\x44:\\ComfyUI\\python.exe',
        '\x44:\\Comfy\\ComfyUI\\main.py',
        '--port',
        '8189',
        '--input-directory',
        'shared/input',
        '--output-directory=\x45:\\ComfyData\\output',
      ],
    },
    version: '0.3.0',
  };
  const stats8188 = {
    system: {
      argv: [
        '\x45:\\other\\main.py',
        '--input-directory',
        '\x45:\\other\\in',
        '--output-directory',
        '\x45:\\other\\out',
      ],
    },
  };
  const spawnCalls = [];
  const fsSpy = createSpyFs();
  const manager = createBackendManager({
    dataDir,
    fs: fsSpy.fs,
    config: {
      ports: [8189, 8188],
      inputDirectory: '\x44:\\CfgInput',
      outputDirectory: '\x44:\\CfgOutput',
    },
    fetchImpl: async (url) => {
      urls.push(String(url));
      const port = urlPort(url);
      if (port === 8189) return jsonResponse(stats8189);
      if (port === 8188) return jsonResponse(stats8188);
      throw new Error('unexpected port');
    },
    spawnImpl: (...args) => {
      spawnCalls.push(args);
      throw new Error('外部实例可达时不应启动子进程');
    },
  });

  const result = await manager.ensureBackend();
  assert.deepEqual(urls, ['http://127.0.0.1:8189/system_stats']);
  assert.equal(result.baseUrl, 'http://127.0.0.1:8189');
  assert.equal(result.port, 8189);
  assert.equal(result.owned, false);
  assert.equal(result.pid, null);
  assert.equal(result.inputDir, '\x44:/Comfy/ComfyUI/shared/input');
  assert.equal(result.outputDir, '\x45:\\ComfyData\\output');
  assert.deepEqual(result.stats, stats8189);
  assert.equal(typeof result.client.systemStats, 'function');
  assert.equal(Object.isFrozen(result), true);
  assert.deepEqual(manager.getCurrent(), result);
  assert.equal(Object.isFrozen(manager.getCurrent()), true);
  assert.equal(spawnCalls.length, 0);
  assert.equal(await exists(manager.pidFile), false);
  assert.equal(await manager.readPidRecord(), null);
  assert.deepEqual(await fsp.readdir(dataDir), []);
  assert.equal(
    fsSpy.calls.some((call) => call.method === 'writeFile' || call.method === 'rename'),
    false,
  );
});

test('ensureBackend：8189 不可达时回退到 8188 并解析该端口 system_stats 的目录', async () => {
  const dataDir = await makeTempDir();
  const urls = [];
  const stats8188 = {
    system: {
      argv: [
        'python.exe',
        '\x44:\\Comfy\\ComfyUI\\main.py',
        '--input-directory=\x45:\\Shared\\input',
        '--output-directory',
        '\x46:\\Shared\\output',
      ],
    },
    version: '0.3.1',
  };
  const spawnCalls = [];
  const manager = createBackendManager({
    dataDir,
    fs: fsp,
    config: {
      ports: [8189, 8188],
      inputDirectory: '\x44:\\CfgInput',
      outputDirectory: '\x44:\\CfgOutput',
    },
    fetchImpl: async (url) => {
      urls.push(String(url));
      if (urlPort(url) === 8188) return jsonResponse(stats8188);
      throw new Error('connect ECONNREFUSED 127.0.0.1:8189');
    },
    spawnImpl: (...args) => {
      spawnCalls.push(args);
      throw new Error('外部实例可达时不应启动子进程');
    },
  });

  const result = await manager.ensureBackend();
  assert.deepEqual(urls, [
    'http://127.0.0.1:8189/system_stats',
    'http://127.0.0.1:8188/system_stats',
  ]);
  assert.equal(result.owned, false);
  assert.equal(result.pid, null);
  assert.equal(result.port, 8188);
  assert.equal(result.baseUrl, 'http://127.0.0.1:8188');
  assert.equal(result.inputDir, '\x45:\\Shared\\input');
  assert.equal(result.outputDir, '\x46:\\Shared\\output');
  assert.deepEqual(result.stats, stats8188);
  assert.equal(spawnCalls.length, 0);
  assert.equal(await exists(manager.pidFile), false);
});

test('ensureBackend：autoStart 为 false 且所有端口不可达时抛出 BACKEND_UNAVAILABLE 且不启动子进程', async () => {
  const dataDir = await makeTempDir();
  const urls = [];
  const spawnCalls = [];
  const manager = createBackendManager({
    dataDir,
    fs: createSpyFs().fs,
    config: {
      autoStart: false,
      ports: [8189, 8188],
      comfyInstallsDir: '\x5a:\\should-not-be-used',
    },
    fetchImpl: async (url) => {
      urls.push(String(url));
      throw new Error(`connect ECONNREFUSED ${url}`);
    },
    spawnImpl: (...args) => {
      spawnCalls.push(args);
      throw new Error('未开启自动启动时不应启动子进程');
    },
    inspectProcess: async () => {
      throw new Error('无 pid 记录时不应检查进程');
    },
    now: () => T0,
    sleep: async () => {
      throw new Error('不应等待');
    },
    generateNonce: () => 'fixed-nonce',
  });

  await assert.rejects(manager.ensureBackend(), (error) => {
    assert.ok(error instanceof ImageStudioError);
    assert.equal(error.code, ERROR_CODES.BACKEND_UNAVAILABLE);
    assert.equal(
      error.message,
      '未检测到可用的 ComfyUI 后端（127.0.0.1:8189、127.0.0.1:8188 均不可达），且未开启自动启动。请先打开 ComfyUI Desktop 或检查插件配置。',
    );
    assert.equal(error.details, undefined);
    assert.equal(error.cause, undefined);
    return true;
  });
  assert.deepEqual(urls, [
    'http://127.0.0.1:8189/system_stats',
    'http://127.0.0.1:8188/system_stats',
  ]);
  assert.equal(spawnCalls.length, 0);
  assert.equal(manager.getCurrent(), null);
  assert.equal(await exists(manager.pidFile), false);
});

test('ensureBackend：自启动成功时返回 owned:true，并以完整字段写入 backend.pid', async () => {
  const root = await makeTempDir();
  const dataDir = join(root, 'data');
  const installsDir = join(root, 'installs');
  await fsp.mkdir(dataDir, { recursive: true });
  const install = await createInstall(installsDir, 'InstanceA');
  const IN_DIR = '\x44:\\Shared\\input';
  const OUT_DIR = '\x44:\\Shared\\output';
  const clock = createClock();
  const urls = [];
  const spawnCalls = [];
  const inspectPids = [];
  const nonceCalls = [];
  const child = createFakeChild(PID_STARTED);
  const successStats = { system: { argv: ['python.exe', install.mainPy, '--port', '8188'] }, started: true };
  let stats8188Calls = 0;
  const fsSpy = createSpyFs();
  const manager = createBackendManager({
    dataDir,
    fs: fsSpy.fs,
    config: {
      ports: [8189, 8188],
      autoStart: true,
      startPort: 8188,
      startupTimeoutMs: 5000,
      startupPollMs: 1000,
      comfyInstallsDir: installsDir,
      inputDirectory: IN_DIR,
      outputDirectory: OUT_DIR,
    },
    fetchImpl: async (url) => {
      urls.push(String(url));
      const port = urlPort(url);
      if (port === 8189) throw new Error('connect ECONNREFUSED 127.0.0.1:8189');
      if (port !== 8188) throw new Error('unexpected port');
      stats8188Calls += 1;
      if (stats8188Calls <= 2) throw new Error('connect ECONNREFUSED 127.0.0.1:8188');
      return jsonResponse(successStats);
    },
    spawnImpl: (command, args, options) => {
      spawnCalls.push({ command, args, options });
      return child;
    },
    inspectProcess: async (pid) => {
      inspectPids.push(pid);
      return {
        pid,
        commandLine: `"${install.pythonPath}" "${install.mainPy}" --port 8188 --listen 127.0.0.1`,
        creationDateMs: CREATED,
      };
    },
    now: clock.now,
    sleep: clock.sleep,
    generateNonce: () => {
      nonceCalls.push('fixed-nonce');
      return 'fixed-nonce';
    },
  });

  const result = await manager.ensureBackend();
  assert.equal(result.owned, true);
  assert.equal(result.pid, PID_STARTED);
  assert.equal(result.port, 8188);
  assert.equal(result.baseUrl, 'http://127.0.0.1:8188');
  assert.equal(result.inputDir, IN_DIR);
  assert.equal(result.outputDir, OUT_DIR);
  assert.deepEqual(result.stats, successStats);
  assert.equal(typeof result.client.systemStats, 'function');
  assert.equal(Object.isFrozen(result), true);
  assert.deepEqual(manager.getCurrent(), result);
  assert.equal(spawnCalls.length, 1);
  assert.equal(spawnCalls[0].command, install.pythonPath);
  assert.deepEqual(
    spawnCalls[0].args,
    buildStartArgs({
      mainPy: install.mainPy,
      port: 8188,
      host: '127.0.0.1',
      inputDirectory: IN_DIR,
      outputDirectory: OUT_DIR,
    }),
  );
  assert.deepEqual(spawnCalls[0].options, {
    cwd: install.comfyRoot,
    windowsHide: true,
    stdio: 'ignore',
  });
  assert.deepEqual(urls, [
    'http://127.0.0.1:8189/system_stats',
    'http://127.0.0.1:8188/system_stats',
    'http://127.0.0.1:8188/system_stats',
    'http://127.0.0.1:8188/system_stats',
  ]);
  assert.deepEqual(clock.sleepCalls, [1000]);
  assert.deepEqual(inspectPids, [PID_STARTED]);
  assert.deepEqual(nonceCalls, ['fixed-nonce', 'fixed-nonce']);
  assert.equal(child.killCalls, 0);
  const expectedRecord = {
    pid: PID_STARTED,
    port: 8188,
    instanceDir: install.instanceDir,
    pythonPath: install.pythonPath,
    mainPy: install.mainPy,
    startedAt: new Date(T0 + 1000).toISOString(),
    processCreationTime: new Date(CREATED).toISOString(),
    nonce: 'fixed-nonce',
  };
  assert.deepEqual(JSON.parse(await fsp.readFile(manager.pidFile, 'utf8')), expectedRecord);
  assert.deepEqual(await manager.readPidRecord(), expectedRecord);
  assert.deepEqual(await fsp.readdir(dataDir), ['backend.pid']);
  assert.equal(fsSpy.calls.some((call) => call.method === 'rename'), true);
});

test('ensureBackend：自启动子进程提前退出时抛出 BACKEND_START_FAILED 且不写 pid 记录', async () => {
  const root = await makeTempDir();
  const dataDir = join(root, 'data');
  const installsDir = join(root, 'installs');
  await fsp.mkdir(dataDir, { recursive: true });
  await createInstall(installsDir, 'InstanceExit');
  const child = createFakeChild(PID_STARTED);
  const clock = createClock();
  const urls = [];
  const spawnCalls = [];
  const nonceCalls = [];
  let fetchCount = 0;
  let inspectCalls = 0;
  const manager = createBackendManager({
    dataDir,
    fs: fsp,
    config: {
      ports: [8189, 8188],
      startPort: 8188,
      startupTimeoutMs: 10000,
      startupPollMs: 1000,
      comfyInstallsDir: installsDir,
      inputDirectory: '\x44:\\in',
      outputDirectory: '\x44:\\out',
    },
    fetchImpl: async (url) => {
      urls.push(String(url));
      fetchCount += 1;
      if (fetchCount === 3) child.emit('exit', 3, null);
      throw new Error('connect ECONNREFUSED');
    },
    spawnImpl: (...args) => {
      spawnCalls.push(args);
      return child;
    },
    inspectProcess: async () => {
      inspectCalls += 1;
      return null;
    },
    now: clock.now,
    sleep: clock.sleep,
    generateNonce: () => {
      nonceCalls.push('fixed-nonce');
      return 'fixed-nonce';
    },
  });

  await assert.rejects(manager.ensureBackend(), (error) => {
    assert.ok(error instanceof ImageStudioError);
    assert.equal(error.code, ERROR_CODES.BACKEND_START_FAILED);
    assert.equal(
      error.message,
      'ComfyUI 启动进程提前退出（退出码 3），请检查端口占用与模型配置。',
    );
    assert.equal(error.details, undefined);
    return true;
  });
  assert.deepEqual(urls, [
    'http://127.0.0.1:8189/system_stats',
    'http://127.0.0.1:8188/system_stats',
    'http://127.0.0.1:8188/system_stats',
  ]);
  assert.equal(spawnCalls.length, 1);
  assert.equal(child.killCalls, 0);
  assert.deepEqual(clock.sleepCalls, [1000]);
  assert.equal(inspectCalls, 0);
  assert.deepEqual(nonceCalls, []);
  assert.equal(manager.getCurrent(), null);
  assert.equal(await exists(manager.pidFile), false);
});

test('ensureBackend：等待自启动超时时结束子进程并抛出 BACKEND_START_FAILED', async () => {
  const root = await makeTempDir();
  const dataDir = join(root, 'data');
  const installsDir = join(root, 'installs');
  await fsp.mkdir(dataDir, { recursive: true });
  await createInstall(installsDir, 'InstanceTimeout');
  const child = createFakeChild(PID_STARTED);
  const clock = createClock();
  const urls = [];
  const spawnCalls = [];
  let inspectCalls = 0;
  const manager = createBackendManager({
    dataDir,
    fs: fsp,
    config: {
      ports: [8189, 8188],
      startPort: 8188,
      startupTimeoutMs: 3000,
      startupPollMs: 1000,
      comfyInstallsDir: installsDir,
      inputDirectory: '\x44:\\in',
      outputDirectory: '\x44:\\out',
    },
    fetchImpl: async (url) => {
      urls.push(String(url));
      throw new Error('connect ECONNREFUSED');
    },
    spawnImpl: (...args) => {
      spawnCalls.push(args);
      return child;
    },
    inspectProcess: async () => {
      inspectCalls += 1;
      return null;
    },
    now: clock.now,
    sleep: clock.sleep,
    generateNonce: () => 'fixed-nonce',
  });

  await assert.rejects(manager.ensureBackend(), (error) => {
    assert.ok(error instanceof ImageStudioError);
    assert.equal(error.code, ERROR_CODES.BACKEND_START_FAILED);
    assert.equal(error.message, '等待 ComfyUI 启动超时（3 秒）。');
    assert.equal(error.details, undefined);
    return true;
  });
  assert.equal(spawnCalls.length, 1);
  assert.equal(child.killCalls, 1);
  assert.deepEqual(clock.sleepCalls, [1000, 1000, 1000]);
  assert.equal(clock.ms, T0 + 3000);
  assert.deepEqual(urls, [
    'http://127.0.0.1:8189/system_stats',
    'http://127.0.0.1:8188/system_stats',
    'http://127.0.0.1:8188/system_stats',
    'http://127.0.0.1:8188/system_stats',
    'http://127.0.0.1:8188/system_stats',
    'http://127.0.0.1:8188/system_stats',
  ]);
  assert.equal(inspectCalls, 0);
  assert.equal(manager.getCurrent(), null);
  assert.equal(await exists(manager.pidFile), false);
});

test('ensureBackend：并发调用共享同一次探测与自启动，只启动一个子进程', async () => {
  const root = await makeTempDir();
  const dataDir = join(root, 'data');
  const installsDir = join(root, 'installs');
  await fsp.mkdir(dataDir, { recursive: true });
  const install = await createInstall(installsDir, 'InstanceConcurrent');
  const child = createFakeChild(PID_STARTED);
  const clock = createClock();
  const urls = [];
  const spawnCalls = [];
  const inspectPids = [];
  const nonceCalls = [];
  const successStats = { system: { argv: ['python.exe', install.mainPy] }, concurrent: true };
  let stats8188Calls = 0;
  let gated = false;
  let releaseFirstFetch;
  const firstFetchGate = new Promise((resolve) => {
    releaseFirstFetch = resolve;
  });
  const manager = createBackendManager({
    dataDir,
    fs: fsp,
    config: {
      ports: [8189, 8188],
      startPort: 8188,
      startupTimeoutMs: 5000,
      startupPollMs: 1000,
      comfyInstallsDir: installsDir,
      inputDirectory: '\x44:\\in',
      outputDirectory: '\x44:\\out',
    },
    fetchImpl: async (url) => {
      urls.push(String(url));
      if (!gated) {
        gated = true;
        await firstFetchGate;
      }
      const port = urlPort(url);
      if (port === 8189) throw new Error('connect ECONNREFUSED 127.0.0.1:8189');
      stats8188Calls += 1;
      if (stats8188Calls <= 2) throw new Error('connect ECONNREFUSED 127.0.0.1:8188');
      return jsonResponse(successStats);
    },
    spawnImpl: (...args) => {
      spawnCalls.push(args);
      return child;
    },
    inspectProcess: async (pid) => {
      inspectPids.push(pid);
      return {
        pid,
        commandLine: `"${install.pythonPath}" "${install.mainPy}" --port 8188`,
        creationDateMs: CREATED,
      };
    },
    now: clock.now,
    sleep: clock.sleep,
    generateNonce: () => {
      nonceCalls.push('fixed-nonce');
      return 'fixed-nonce';
    },
  });

  const first = manager.ensureBackend();
  const second = manager.ensureBackend();
  assert.equal(second, first);
  await waitUntil(() => urls.length === 1);
  assert.equal(spawnCalls.length, 0);
  const third = manager.ensureBackend();
  assert.equal(third, first);
  releaseFirstFetch();
  const [r1, r2, r3] = await Promise.all([first, second, third]);
  assert.equal(r2, r1);
  assert.equal(r3, r1);
  assert.equal(r1.owned, true);
  assert.equal(r1.pid, PID_STARTED);
  assert.equal(r1.port, 8188);
  assert.equal(spawnCalls.length, 1);
  assert.deepEqual(urls, [
    'http://127.0.0.1:8189/system_stats',
    'http://127.0.0.1:8188/system_stats',
    'http://127.0.0.1:8188/system_stats',
    'http://127.0.0.1:8188/system_stats',
  ]);
  assert.deepEqual(inspectPids, [PID_STARTED]);
  assert.deepEqual(clock.sleepCalls, [1000]);
  assert.deepEqual(nonceCalls, ['fixed-nonce', 'fixed-nonce']);
  assert.deepEqual(await manager.readPidRecord(), {
    pid: PID_STARTED,
    port: 8188,
    instanceDir: install.instanceDir,
    pythonPath: install.pythonPath,
    mainPy: install.mainPy,
    startedAt: new Date(T0 + 1000).toISOString(),
    processCreationTime: new Date(CREATED).toISOString(),
    nonce: 'fixed-nonce',
  });
});

test('ensureBackend：存活且匹配的自家孤儿进程端口可达时接管为 owned:true 并保留记录', async () => {
  const dataDir = await makeTempDir();
  const orphanCreated = Date.parse('2026-12-24T10:00:00.000Z');
  const orphanMainPy = '\x44:\\Comfy\\ComfyUI\\main.py';
  const orphanPython = '\x44:\\Comfy\\ComfyUI\\.venv\\Scripts\\python.exe';
  const record = {
    pid: PID_ORPHAN,
    port: 8188,
    instanceDir: '\x44:\\Comfy-Desktop\\ComfyUI-Installs\\OrphanInstance',
    pythonPath: orphanPython,
    mainPy: orphanMainPy,
    startedAt: '2026-12-24T09:59:00.000Z',
    processCreationTime: new Date(orphanCreated).toISOString(),
    nonce: 'orphan-nonce',
  };
  const stats = { system: { argv: ['python.exe', orphanMainPy, '--port', '8188'] }, adopted: true };
  const urls = [];
  const inspected = [];
  const spawnCalls = [];
  const nonceCalls = [];
  const fsSpy = createSpyFs();
  const manager = createBackendManager({
    dataDir,
    fs: fsSpy.fs,
    config: {
      ports: [8189, 8188],
      startPort: 8188,
      inputDirectory: '\x44:\\CfgInput',
      outputDirectory: '\x44:\\CfgOutput',
      comfyInstallsDir: '\x5a:\\unused-installs',
    },
    fetchImpl: async (url) => {
      urls.push(String(url));
      if (urlPort(url) === 8188) return jsonResponse(stats);
      throw new Error(`connect ECONNREFUSED ${url}`);
    },
    spawnImpl: (...args) => {
      spawnCalls.push(args);
      throw new Error('接管孤儿进程时不应启动子进程');
    },
    inspectProcess: async (pid) => {
      inspected.push(pid);
      return {
        pid,
        commandLine: `"${orphanPython}" "${orphanMainPy}" --port 8188 --listen 127.0.0.1`,
        creationDateMs: orphanCreated,
      };
    },
    now: () => T0,
    sleep: async () => {
      throw new Error('接管孤儿进程时不应等待');
    },
    generateNonce: () => {
      nonceCalls.push('unused');
      return 'unused';
    },
  });
  await fsp.writeFile(manager.pidFile, JSON.stringify(record), 'utf8');

  const result = await manager.ensureBackend();
  assert.deepEqual(inspected, [PID_ORPHAN]);
  assert.deepEqual(urls, ['http://127.0.0.1:8188/system_stats']);
  assert.equal(result.baseUrl, 'http://127.0.0.1:8188');
  assert.equal(result.port, 8188);
  assert.equal(result.owned, true);
  assert.equal(result.pid, PID_ORPHAN);
  assert.equal(result.inputDir, '\x44:\\CfgInput');
  assert.equal(result.outputDir, '\x44:\\CfgOutput');
  assert.deepEqual(result.stats, stats);
  assert.equal(typeof result.client.systemStats, 'function');
  assert.equal(Object.isFrozen(result), true);
  assert.deepEqual(manager.getCurrent(), result);
  assert.equal(spawnCalls.length, 0);
  assert.deepEqual(nonceCalls, []);
  assert.equal(await exists(manager.pidFile), true);
  assert.deepEqual(JSON.parse(await fsp.readFile(manager.pidFile, 'utf8')), record);
  assert.deepEqual(await manager.readPidRecord(), record);
  assert.equal(
    fsSpy.calls.some(
      (call) =>
        (call.method === 'unlink' || call.method === 'rename') && call.args[0] === manager.pidFile,
    ),
    false,
  );
});

test('ensureBackend：陈旧记录对应 PID 不存在时先删除记录，再探测并连接外部实例', async () => {
  const dataDir = await makeTempDir();
  const staleRecord = {
    pid: PID_STALE,
    port: 8188,
    mainPy: MAIN_PY,
    processCreationTime: new Date(CREATED).toISOString(),
    nonce: 'stale-nonce',
  };
  const stats8188 = {
    system: {
      argv: [
        'python.exe',
        MAIN_PY,
        '--port',
        '8188',
        '--input-directory',
        '\x44:\\Ext\\in',
        '--output-directory',
        '\x44:\\Ext\\out',
      ],
    },
    external: true,
  };
  const urls = [];
  const inspectPids = [];
  const spawnCalls = [];
  let pidFileGoneBeforeFirstProbe = false;
  const manager = createBackendManager({
    dataDir,
    fs: createSpyFs().fs,
    config: { ports: [8189, 8188], startPort: 8188, comfyInstallsDir: '\x5a:\\unused' },
    fetchImpl: async (url) => {
      urls.push(String(url));
      if (urls.length === 1) pidFileGoneBeforeFirstProbe = !(await exists(manager.pidFile));
      if (urlPort(url) === 8188) return jsonResponse(stats8188);
      throw new Error(`connect ECONNREFUSED ${url}`);
    },
    spawnImpl: (...args) => {
      spawnCalls.push(args);
      throw new Error('存在外部实例时不应启动子进程');
    },
    inspectProcess: async (pid) => {
      inspectPids.push(pid);
      return null;
    },
  });
  await fsp.writeFile(manager.pidFile, JSON.stringify(staleRecord), 'utf8');

  const result = await manager.ensureBackend();
  assert.deepEqual(inspectPids, [PID_STALE]);
  assert.equal(pidFileGoneBeforeFirstProbe, true);
  assert.deepEqual(urls, [
    'http://127.0.0.1:8189/system_stats',
    'http://127.0.0.1:8188/system_stats',
  ]);
  assert.equal(result.owned, false);
  assert.equal(result.pid, null);
  assert.equal(result.port, 8188);
  assert.equal(result.inputDir, '\x44:\\Ext\\in');
  assert.equal(result.outputDir, '\x44:\\Ext\\out');
  assert.equal(spawnCalls.length, 0);
  assert.equal(await exists(manager.pidFile), false);
  assert.equal(await manager.readPidRecord(), null);
});

test('ensureBackend：PID 存活但记录与进程不匹配时只删除记录，不接管也不启动', async () => {
  const dataDir = await makeTempDir();
  const recordCreation = Date.parse('2026-12-24T10:00:00.000Z');
  const record = {
    pid: PID_MISMATCH,
    port: 8188,
    mainPy: MAIN_PY,
    processCreationTime: new Date(recordCreation).toISOString(),
    nonce: 'mismatch-nonce',
  };
  const stats8188 = { system: { argv: ['python.exe', MAIN_PY, '--port', '8188'] }, external: true };
  const urls = [];
  const inspectPids = [];
  const spawnCalls = [];
  const nonceCalls = [];
  let pidFileGoneBeforeFirstProbe = false;
  const fsSpy = createSpyFs();
  const manager = createBackendManager({
    dataDir,
    fs: fsSpy.fs,
    config: { ports: [8189, 8188], startPort: 8188, comfyInstallsDir: '\x5a:\\unused' },
    fetchImpl: async (url) => {
      urls.push(String(url));
      if (urls.length === 1) pidFileGoneBeforeFirstProbe = !(await exists(manager.pidFile));
      if (urlPort(url) === 8188) return jsonResponse(stats8188);
      throw new Error(`connect ECONNREFUSED ${url}`);
    },
    spawnImpl: (...args) => {
      spawnCalls.push(args);
      throw new Error('不匹配记录分支不应启动子进程');
    },
    inspectProcess: async (pid) => {
      inspectPids.push(pid);
      return {
        pid,
        commandLine: `"${PYTHON}" "${MAIN_PY}" --port 8188 --listen 127.0.0.1`,
        creationDateMs: recordCreation + 5000,
      };
    },
    now: () => T0,
    sleep: async () => {
      throw new Error('不应等待');
    },
    generateNonce: () => {
      nonceCalls.push('unused');
      return 'unused';
    },
  });
  await fsp.writeFile(manager.pidFile, JSON.stringify(record), 'utf8');

  const result = await manager.ensureBackend();
  assert.deepEqual(inspectPids, [PID_MISMATCH]);
  assert.equal(pidFileGoneBeforeFirstProbe, true);
  assert.deepEqual(urls, [
    'http://127.0.0.1:8189/system_stats',
    'http://127.0.0.1:8188/system_stats',
  ]);
  assert.equal(result.owned, false);
  assert.equal(result.pid, null);
  assert.equal(result.port, 8188);
  assert.equal(spawnCalls.length, 0);
  assert.deepEqual(nonceCalls, []);
  assert.equal(await exists(manager.pidFile), false);
  assert.equal(await manager.readPidRecord(), null);
  const unlinkCalls = fsSpy.calls.filter((call) => call.method === 'unlink');
  assert.equal(unlinkCalls.length, 1);
  assert.equal(unlinkCalls[0].args[0], manager.pidFile);
  assert.equal(
    fsSpy.calls.some((call) => call.method === 'rename' || call.method === 'writeFile'),
    false,
  );
});

test('ensureBackend：陈旧 PID 记录对应进程不存在时删除旧记录，并在探测失败后完成自启动', async () => {
  const root = await makeTempDir();
  const dataDir = join(root, 'data');
  const installsDir = join(root, 'installs');
  await fsp.mkdir(dataDir, { recursive: true });
  const install = await createInstall(installsDir, 'InstanceAfterStale');
  const child = createFakeChild(PID_STARTED);
  const staleRecord = {
    pid: PID_STALE,
    port: 8188,
    instanceDir: '\x44:\\old-instance',
    pythonPath: PYTHON,
    mainPy: MAIN_PY,
    startedAt: '2026-12-20T00:00:00.000Z',
    processCreationTime: new Date(CREATED).toISOString(),
    nonce: 'stale-old-nonce',
  };
  const clock = createClock();
  const urls = [];
  const inspectPids = [];
  const spawnCalls = [];
  const nonceCalls = [];
  let stats8188Calls = 0;
  let pidGoneBeforeFirstProbe = false;
  const successStats = { system: { argv: ['python.exe', install.mainPy, '--port', '8188'] } };
  const manager = createBackendManager({
    dataDir,
    fs: fsp,
    config: {
      ports: [8189, 8188],
      startPort: 8188,
      startupTimeoutMs: 5000,
      startupPollMs: 1000,
      comfyInstallsDir: installsDir,
      inputDirectory: '\x44:\\in',
      outputDirectory: '\x44:\\out',
    },
    fetchImpl: async (url) => {
      urls.push(String(url));
      if (urls.length === 1) pidGoneBeforeFirstProbe = !(await exists(manager.pidFile));
      const port = urlPort(url);
      if (port === 8189) throw new Error('connect ECONNREFUSED 127.0.0.1:8189');
      stats8188Calls += 1;
      if (stats8188Calls <= 2) throw new Error('connect ECONNREFUSED 127.0.0.1:8188');
      return jsonResponse(successStats);
    },
    spawnImpl: (...args) => {
      spawnCalls.push(args);
      return child;
    },
    inspectProcess: async (pid) => {
      inspectPids.push(pid);
      if (pid === PID_STALE) return null;
      return {
        pid,
        commandLine: `"${install.pythonPath}" "${install.mainPy}" --port 8188`,
        creationDateMs: CREATED,
      };
    },
    now: clock.now,
    sleep: clock.sleep,
    generateNonce: () => {
      nonceCalls.push('fixed-nonce');
      return 'fixed-nonce';
    },
  });
  await fsp.writeFile(manager.pidFile, JSON.stringify(staleRecord), 'utf8');

  const result = await manager.ensureBackend();
  assert.equal(pidGoneBeforeFirstProbe, true);
  assert.deepEqual(inspectPids, [PID_STALE, PID_STARTED]);
  assert.equal(result.owned, true);
  assert.equal(result.pid, PID_STARTED);
  assert.equal(result.port, 8188);
  assert.equal(spawnCalls.length, 1);
  assert.deepEqual(urls, [
    'http://127.0.0.1:8189/system_stats',
    'http://127.0.0.1:8188/system_stats',
    'http://127.0.0.1:8188/system_stats',
    'http://127.0.0.1:8188/system_stats',
  ]);
  assert.deepEqual(clock.sleepCalls, [1000]);
  assert.deepEqual(nonceCalls, ['fixed-nonce', 'fixed-nonce']);
  assert.deepEqual(JSON.parse(await fsp.readFile(manager.pidFile, 'utf8')), {
    pid: PID_STARTED,
    port: 8188,
    instanceDir: install.instanceDir,
    pythonPath: install.pythonPath,
    mainPy: install.mainPy,
    startedAt: new Date(T0 + 1000).toISOString(),
    processCreationTime: new Date(CREATED).toISOString(),
    nonce: 'fixed-nonce',
  });
});

test('stopOwned：无当前实例或当前实例为外部实例时返回 false 且不清理记录', async () => {
  const dataDir = await makeTempDir();
  const stats8188 = { system: { argv: ['python.exe', MAIN_PY, '--port', '8188'] } };
  const spawnCalls = [];
  const manager = createBackendManager({
    dataDir,
    fs: fsp,
    config: { ports: [8189, 8188] },
    fetchImpl: async (url) => {
      if (urlPort(url) === 8188) return jsonResponse(stats8188);
      throw new Error('connect ECONNREFUSED');
    },
    spawnImpl: (...args) => {
      spawnCalls.push(args);
      throw new Error('stopOwned 不应启动子进程');
    },
  });

  assert.equal(await manager.stopOwned(), false);
  assert.equal(manager.getCurrent(), null);
  assert.equal(await exists(manager.pidFile), false);

  const external = await manager.ensureBackend();
  assert.equal(external.owned, false);
  assert.equal(await manager.stopOwned(), false);
  assert.deepEqual(manager.getCurrent(), external);
  assert.equal(manager.getCurrent().owned, false);
  assert.equal(await exists(manager.pidFile), false);
  assert.equal(spawnCalls.length, 0);
});

test('gcUploads：删除 image-studio-tmp 下过期文件、保留新文件并移除空目录，非前缀目录不受影响', async () => {
  const root = await makeTempDir();
  const dataDir = join(root, 'data');
  const inputDir = join(root, 'input');
  await fsp.mkdir(dataDir, { recursive: true });
  const nowMs = T0;
  const staleTime = new Date(nowMs - UPLOAD_MAX_AGE_MS - 60 * 60 * 1000);
  const freshTime = new Date(nowMs - 60 * 60 * 1000);
  const uploadRoot = join(inputDir, UPLOAD_SUBDIR_PREFIX);
  const files = {
    oldA: join(uploadRoot, 'old-run', 'old-a.png'),
    oldB: join(uploadRoot, 'old-run', 'old-b.png'),
    freshInOld: join(uploadRoot, 'old-run', 'fresh.png'),
    staleOnly: join(uploadRoot, 'stale-run', 'stale.png'),
    freshOnly: join(uploadRoot, 'fresh-run', 'fresh.png'),
    loose: join(uploadRoot, 'loose.tmp'),
    outsidePrefixDir: join(inputDir, 'other-dir', 'stale-outside.txt'),
    outsidePrefixSibling: join(inputDir, 'image-studio-tmp-old', 'stale-sibling.txt'),
    outsidePrefixFile: join(inputDir, 'keep-at-root.txt'),
  };
  await fsp.mkdir(join(uploadRoot, 'empty-run'), { recursive: true });
  await fsp.mkdir(join(uploadRoot, 'nested-run', 'child'), { recursive: true });
  await writeWithMtime(files.oldA, 'old', staleTime);
  await writeWithMtime(files.oldB, 'old', staleTime);
  await writeWithMtime(files.freshInOld, 'fresh', freshTime);
  await writeWithMtime(files.staleOnly, 'stale', staleTime);
  await writeWithMtime(files.freshOnly, 'fresh', freshTime);
  await writeWithMtime(files.loose, 'loose', staleTime);
  await writeWithMtime(files.outsidePrefixDir, 'outside', staleTime);
  await writeWithMtime(files.outsidePrefixSibling, 'outside', staleTime);
  await writeWithMtime(files.outsidePrefixFile, 'outside', staleTime);

  const manager = createBackendManager({ dataDir, fs: fsp });
  const result = await manager.gcUploads({ nowMs, inputDir });

  assert.deepEqual(result, { skipped: false, scannedFiles: 5, removedFiles: 3, removedDirs: 2 });
  assert.equal(await exists(files.oldA), false);
  assert.equal(await exists(files.oldB), false);
  assert.equal(await exists(files.freshInOld), true);
  assert.equal(await exists(join(uploadRoot, 'old-run')), true);
  assert.equal(await exists(files.staleOnly), false);
  assert.equal(await exists(join(uploadRoot, 'stale-run')), false);
  assert.equal(await exists(files.freshOnly), true);
  assert.equal(await exists(join(uploadRoot, 'fresh-run')), true);
  assert.equal(await exists(join(uploadRoot, 'empty-run')), false);
  assert.equal(await exists(join(uploadRoot, 'nested-run')), true);
  assert.equal(await exists(join(uploadRoot, 'nested-run', 'child')), true);
  assert.equal(await exists(files.loose), true);
  assert.equal(await exists(uploadRoot), true);
  assert.equal(await exists(files.outsidePrefixDir), true);
  assert.equal(await exists(files.outsidePrefixSibling), true);
  assert.equal(await exists(files.outsidePrefixFile), true);
});

test('gcUploads：未提供 inputDir 或 inputDir 为空时返回 skipped:true', async () => {
  const dataDir = await makeTempDir();
  const manager = createBackendManager({ dataDir, fs: fsp });
  const emptyResult = { skipped: true, scannedFiles: 0, removedFiles: 0, removedDirs: 0 };
  assert.deepEqual(await manager.gcUploads({ nowMs: T0 }), emptyResult);
  assert.deepEqual(await manager.gcUploads({ nowMs: T0, inputDir: '' }), emptyResult);
  assert.deepEqual(await manager.gcUploads({ nowMs: T0, inputDir: null }), emptyResult);
  assert.equal(manager.getCurrent(), null);
});

test('gcUploads：输入目录或 image-studio-tmp 根目录不存在时返回零计数且 skipped 为 false', async () => {
  const root = await makeTempDir();
  const dataDir = join(root, 'data');
  await fsp.mkdir(dataDir, { recursive: true });
  const manager = createBackendManager({ dataDir, fs: fsp });
  const zero = { skipped: false, scannedFiles: 0, removedFiles: 0, removedDirs: 0 };
  assert.deepEqual(await manager.gcUploads({ nowMs: T0, inputDir: join(root, 'not-exists') }), zero);
  const existingInput = join(root, 'input');
  await fsp.mkdir(existingInput, { recursive: true });
  assert.deepEqual(await manager.gcUploads({ nowMs: T0, inputDir: existingInput }), zero);
});

test('createProcessTreeKiller：Windows 下用 taskkill /T /F 终止整棵进程树', async () => {
  const calls = [];
  let fallbackCalls = 0;
  const killer = createProcessTreeKiller((file, args, options, cb) => {
    calls.push({ file, args, options });
    cb(null, '', '');
  }, () => {
    fallbackCalls += 1;
    return true;
  }, 'win32');
  assert.equal(await killer(12345), true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].file, 'taskkill.exe');
  assert.deepEqual(calls[0].args, ['/PID', '12345', '/T', '/F']);
  assert.equal(calls[0].options.timeout, 15000);
  assert.equal(calls[0].options.windowsHide, true);
  assert.equal(fallbackCalls, 0);
});

test('createProcessTreeKiller：taskkill 失败或抛错时回退到单 PID 终止；非 Windows 直接回退；非法 PID 不执行命令', async () => {
  let fallbackPids = [];
  const failing = createProcessTreeKiller((file, args, options, cb) => {
    cb(new Error('taskkill failed'));
  }, (pid) => {
    fallbackPids.push(pid);
    return true;
  }, 'win32');
  assert.equal(await failing(2222), true);
  assert.deepEqual(fallbackPids, [2222]);
  const throwing = createProcessTreeKiller(() => {
    throw new Error('spawn failed');
  }, (pid) => {
    fallbackPids.push(pid);
    return false;
  }, 'win32');
  assert.equal(await throwing(3333), false);
  assert.deepEqual(fallbackPids, [2222, 3333]);
  let posixExecCalled = false;
  const posix = createProcessTreeKiller(() => {
    posixExecCalled = true;
  }, (pid) => pid === 4444, 'linux');
  assert.equal(await posix(4444), true);
  assert.equal(await posix(5555), false);
  assert.equal(posixExecCalled, false);
  assert.equal(await posix(0), false);
  assert.equal(await posix(-5), false);
  assert.equal(await posix(1.5), false);
  assert.equal(await posix('4444'), false);
});

test('stopOwned：等待 killTreeImpl 终止自家进程树后清理 pid 记录并清空当前实例', async () => {
  const root = await makeTempDir();
  const dataDir = join(root, 'data');
  const installsDir = join(root, 'installs');
  await fsp.mkdir(dataDir, { recursive: true });
  const install = await createInstall(installsDir, 'InstanceOwnedStop');
  const clock = createClock();
  const child = createFakeChild(PID_STARTED);
  const stats = { system: { argv: ['python.exe', install.mainPy, '--port', '8188'] }, owned: true };
  let statsCalls = 0;
  const killCalls = [];
  let killCompleted = false;
  const manager = createBackendManager({
    dataDir,
    fs: fsp,
    config: {
      ports: [8189, 8188],
      autoStart: true,
      startPort: 8188,
      startupTimeoutMs: 5000,
      startupPollMs: 1000,
      comfyInstallsDir: installsDir,
      inputDirectory: join(root, 'input'),
      outputDirectory: join(root, 'output'),
    },
    fetchImpl: async (url) => {
      if (urlPort(url) === 8189) throw new Error('connect ECONNREFUSED 127.0.0.1:8189');
      statsCalls += 1;
      if (statsCalls <= 2) throw new Error('connect ECONNREFUSED 127.0.0.1:8188');
      return jsonResponse(stats);
    },
    spawnImpl: () => child,
    inspectProcess: async (pid) => ({
      pid,
      commandLine: `"${install.pythonPath}" "${install.mainPy}" --port 8188`,
      creationDateMs: CREATED,
    }),
    now: clock.now,
    sleep: clock.sleep,
    generateNonce: () => 'nonce-stop-owned',
    killTreeImpl: async (pid) => {
      killCalls.push(pid);
      await new Promise((resolvePromise) => setTimeout(resolvePromise, 10));
      killCompleted = true;
      return true;
    },
  });
  const started = await manager.ensureBackend();
  assert.equal(started.owned, true);
  assert.equal(await exists(manager.pidFile), true);

  assert.equal(await manager.stopOwned(), true);
  assert.deepEqual(killCalls, [PID_STARTED]);
  assert.equal(killCompleted, true);
  assert.equal(await exists(manager.pidFile), false);
  assert.equal(manager.getCurrent(), null);
  assert.equal(await manager.stopOwned(), false);
  assert.deepEqual(killCalls, [PID_STARTED]);
});
