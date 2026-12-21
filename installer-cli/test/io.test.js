import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  writeSkillFiles,
  removeSkillDirs,
  assertSafeRelPath,
  SAFE_REL_PATH,
  uploadServerCommand,
  pinUploadServerToLatest,
  uploadPinNotice,
  UPLOAD_PACKAGE_SPEC,
} from '../src/io.js';

/**
 * These cover the skill-directory DEPTH contract: a skill is no longer a flat bag of files but a
 * spine plus `references/`, and three separate flows have to agree on that — install writes the
 * nested files, a re-sync drops the ones upstream removed, uninstall takes the whole tree.
 *
 * `manifest.test.js` already asserts the BUILD side (a subdirectory yields nested keys). Nothing
 * asserted the WRITE side, which is the half that fails silently: a dropped `references/` file
 * leaves the spine pointing at a page that is not on disk, and a stale one leaves the agent
 * reading a superseded copy alongside the current one. Neither raises an error anywhere.
 */

const withTmp = (fn) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'weegloo-io-'));
  try {
    return fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
};

/** Every file under `dir`, as sorted POSIX-relative paths. */
function tree(dir, prefix = '') {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .flatMap((e) => {
      const key = prefix ? `${prefix}/${e.name}` : e.name;
      return e.isDirectory() ? tree(path.join(dir, e.name), key) : [key];
    })
    .sort();
}

test('writeSkillFiles: nested manifest keys become nested files', () => {
  withTmp((root) => {
    const skillsDir = path.join(root, 'skills');
    const written = writeSkillFiles(skillsDir, {
      id: 'weegloo-x',
      files: {
        'SKILL.md': 'spine',
        'metadata.json': '{}',
        'references/a.md': 'A',
        'references/b.md': 'B',
      },
    });

    assert.equal(written, true);
    assert.deepEqual(tree(path.join(skillsDir, 'weegloo-x')), [
      'SKILL.md',
      'metadata.json',
      'references/a.md',
      'references/b.md',
    ]);
    assert.equal(fs.readFileSync(path.join(skillsDir, 'weegloo-x', 'references', 'a.md'), 'utf-8'), 'A');
  });
});

test('writeSkillFiles: clean-sync drops files AND directories the manifest no longer ships', () => {
  withTmp((root) => {
    const skillsDir = path.join(root, 'skills');
    writeSkillFiles(skillsDir, {
      id: 'weegloo-x',
      files: { 'SKILL.md': 'v1', 'references/a.md': 'A v1', 'references/gone.md': 'stale' },
    });
    // Upstream reorganises: `a.md` is renamed and `gone.md` is folded back into the spine.
    writeSkillFiles(skillsDir, {
      id: 'weegloo-x',
      files: { 'SKILL.md': 'v2', 'references/renamed.md': 'A v2' },
    });

    assert.deepEqual(tree(path.join(skillsDir, 'weegloo-x')), ['SKILL.md', 'references/renamed.md']);
    assert.equal(fs.readFileSync(path.join(skillsDir, 'weegloo-x', 'SKILL.md'), 'utf-8'), 'v2');
  });
});

test('writeSkillFiles: a skill that loses its references/ entirely leaves no empty directory', () => {
  withTmp((root) => {
    const skillsDir = path.join(root, 'skills');
    writeSkillFiles(skillsDir, { id: 'weegloo-x', files: { 'SKILL.md': 'v1', 'references/a.md': 'A' } });
    writeSkillFiles(skillsDir, { id: 'weegloo-x', files: { 'SKILL.md': 'v2' } });

    assert.equal(fs.existsSync(path.join(skillsDir, 'weegloo-x', 'references')), false);
  });
});

test('writeSkillFiles: an unsafe file key throws instead of writing outside the skill dir', () => {
  withTmp((root) => {
    const skillsDir = path.join(root, 'skills');
    assert.throws(
      () => writeSkillFiles(skillsDir, { id: 'weegloo-x', files: { '../../escaped.md': 'nope' } }),
      /unsafe file path/
    );
    assert.equal(fs.existsSync(path.join(root, 'escaped.md')), false);
    assert.equal(fs.existsSync(path.join(path.dirname(root), 'escaped.md')), false);
  });
});

test('writeSkillFiles: an unsafe skill id is skipped, not written', () => {
  withTmp((root) => {
    const skillsDir = path.join(root, 'skills');
    assert.equal(writeSkillFiles(skillsDir, { id: '../evil', files: { 'SKILL.md': 'x' } }), false);
    assert.deepEqual(tree(skillsDir), []);
  });
});

test('SAFE_REL_PATH: the key shapes the corpus may and may not use', () => {
  const accepted = ['SKILL.md', 'metadata.json', 'references/master-detail.md', 'references/UPPER_Case-1.md'];
  const rejected = [
    '../../.bashrc',
    'references/../../x.md',
    '/abs.md',
    'references\\win.md', // a Windows separator must not slip through as one segment
    'references/two.dots.md', // one dot-extension per segment — the builder rejects this at build time
    'references/with space.md',
    'references/한글.md',
    '',
  ];
  for (const key of accepted) assert.ok(SAFE_REL_PATH.test(key), `should accept ${JSON.stringify(key)}`);
  for (const key of rejected) assert.ok(!SAFE_REL_PATH.test(key), `should reject ${JSON.stringify(key)}`);
  assert.throws(() => assertSafeRelPath('references/../x.md', 'weegloo-x'), /unsafe file path/);
});

test('removeSkillDirs: takes the whole nested tree, and only the ids it was given', () => {
  withTmp((root) => {
    const skillsDir = path.join(root, 'skills');
    writeSkillFiles(skillsDir, { id: 'weegloo-x', files: { 'SKILL.md': 'x', 'references/a.md': 'A' } });
    writeSkillFiles(skillsDir, { id: 'weegloo-keep', files: { 'SKILL.md': 'k', 'references/b.md': 'B' } });

    assert.deepEqual(removeSkillDirs(skillsDir, ['weegloo-x', 'weegloo-never-installed']), ['weegloo-x']);
    assert.equal(fs.existsSync(path.join(skillsDir, 'weegloo-x')), false);
    assert.deepEqual(tree(path.join(skillsDir, 'weegloo-keep')), ['SKILL.md', 'references/b.md']);
  });
});

// ── weegloo-upload launch spec ───────────────────────────────────────────────
// A bare `npx -y weegloo-upload` is served from npx's first cached copy forever (no registry
// check), so a machine that first launched it a year ago keeps running that year-old version.
// The installer writes `@latest`, and installs/updates migrate the bare entries older installs left.

/** A standard Windows Node.js install, injected so the win32 cases do not depend on the host. */
const WIN_NODE = 'C:\\Program Files\\nodejs\\node.exe';
const hasWinNpx = (p) => p === 'C:\\Program Files\\nodejs\\npx.cmd';
const PLAIN_WIN_ARGS = ['/c', 'npx', '-y', 'weegloo-upload@latest'];

test('uploadServerCommand: every platform launches weegloo-upload@latest, never the bare name', () => {
  assert.equal(UPLOAD_PACKAGE_SPEC, 'weegloo-upload@latest');
  const launches = {
    darwin: uploadServerCommand({ platform: 'darwin' }),
    linux: uploadServerCommand({ platform: 'linux' }),
    'win32 (node fallback)': uploadServerCommand({ platform: 'win32', execPath: WIN_NODE, exists: hasWinNpx }),
    'win32 (plain)': uploadServerCommand({ platform: 'win32', execPath: WIN_NODE, exists: () => false }),
  };
  for (const [label, { args }] of Object.entries(launches)) {
    // the tag ends the launch, as its own arg or as the tail of the Windows cmd line
    assert.match(args.at(-1), /(^|\s)weegloo-upload@latest$/, label);
    assert.ok(!args.some((arg) => /(^|\s)weegloo-upload$/.test(arg)), label);
  }
});

// ── Windows: Node.js installed after the MCP client started ─────────────────
// A client hands the server the PATH IT started with, and Windows never refreshes a running
// process's environment. An agent that installs Node.js and then runs the installer in the same
// session leaves the client with no node on PATH: a bare `cmd /c npx` fails ("'npx' is not
// recognized") until the client restarts, and an absolute npx.cmd is no cure (the package's
// `.bin` shim looks `node` up on PATH). The launch line appends the installer's node dir instead.

test('uploadServerCommand (win32): appends the installer node dir to the client PATH, never replaces it', () => {
  const { command, args, env } = uploadServerCommand({ platform: 'win32', execPath: WIN_NODE, exists: hasWinNpx });
  assert.equal(command, 'cmd');
  assert.deepEqual(args, [
    '/v:on',
    '/d',
    '/s',
    '/c',
    'set PATH=!PATH!;C:\\Program Files\\nodejs&& npx -y weegloo-upload@latest',
  ]);
  // client PATH first, read with delayed expansion: `%PATH%` is expanded before cmd parses
  // operators, so a PATH folder like `R&D` would split the line for clients that work today
  assert.ok(args.at(-1).startsWith('set PATH=!PATH!;'));
  assert.ok(!args.at(-1).includes('%PATH%'));
  // no env.PATH: it would REPLACE the client PATH and pin every install to this node
  assert.deepEqual(env, {});
});

test('uploadServerCommand (win32): injectPath does not apply — the launch line already carries the fallback', () => {
  const base = { platform: 'win32', execPath: WIN_NODE, exists: hasWinNpx };
  assert.deepEqual(uploadServerCommand({ ...base, injectPath: true }), uploadServerCommand(base));
});

test('uploadServerCommand (win32): keeps the plain `cmd /c npx` launch when the node dir cannot be baked in', () => {
  // no npx.cmd next to the node that ran the installer (another runtime, an unusual layout)
  assert.deepEqual(uploadServerCommand({ platform: 'win32', execPath: WIN_NODE, exists: () => false }).args, PLAIN_WIN_ARGS);
  // a node dir holding a character cmd would interpret inside the line
  for (const dir of ['C:\\R&D\\nodejs', 'C:\\Users\\a!b\\nodejs', 'C:\\50%\\nodejs', 'C:\\x^y\\nodejs', 'C:\\a;b\\nodejs']) {
    const { args } = uploadServerCommand({ platform: 'win32', execPath: `${dir}\\node.exe`, exists: () => true });
    assert.deepEqual(args, PLAIN_WIN_ARGS, dir);
  }
});

test('uploadServerCommand (win32): a node dir with spaces or parentheses is baked in as-is', () => {
  const x86 = 'C:\\Program Files (x86)\\nodejs';
  const { args } = uploadServerCommand({ platform: 'win32', execPath: `${x86}\\node.exe`, exists: () => true });
  assert.equal(args.at(-1), `set PATH=!PATH!;${x86}&& npx -y weegloo-upload@latest`);
});

test('pinUploadServerToLatest (json): bare arg → @latest, every other server and key kept', () => {
  withTmp((dir) => {
    const file = path.join(dir, 'mcp.json');
    const config = {
      projects: { '/p': { mcpServers: {} } },
      mcpServers: {
        weegloo: { type: 'http', url: 'https://ai.weegloo.com/mcp' },
        'weegloo-upload': { command: 'cmd', args: ['/c', 'npx', '-y', 'weegloo-upload'], env: { UPLOAD_API_URL: 'x' } },
        other: { command: 'node', args: ['weegloo-upload'] },
      },
    };
    fs.writeFileSync(file, JSON.stringify(config), 'utf-8');

    const res = pinUploadServerToLatest({ kind: 'json', file, container: 'mcpServers' });
    assert.equal(res.status, 'migrated');
    const after = JSON.parse(fs.readFileSync(file, 'utf-8'));
    assert.deepEqual(after.mcpServers['weegloo-upload'].args, ['/c', 'npx', '-y', 'weegloo-upload@latest']);
    assert.deepEqual(after.mcpServers['weegloo-upload'].env, { UPLOAD_API_URL: 'x' });
    assert.deepEqual(after.mcpServers.weegloo, config.mcpServers.weegloo);
    assert.deepEqual(after.mcpServers.other, config.mcpServers.other, 'another server is never ours');
    assert.deepEqual(after.projects, config.projects);

    // Idempotent: nothing bare left → current, and the file is not rewritten.
    const before = fs.readFileSync(file, 'utf-8');
    assert.equal(pinUploadServerToLatest({ kind: 'json', file, container: 'mcpServers' }).status, 'current');
    assert.equal(fs.readFileSync(file, 'utf-8'), before);
  });
});

test('pinUploadServerToLatest (json): a deliberate pin, no entry, no file, corrupt file', () => {
  withTmp((dir) => {
    const file = path.join(dir, 'mcp.json');
    const mcp = { kind: 'json', file, container: 'mcpServers' };

    assert.equal(pinUploadServerToLatest(mcp).status, 'absent', 'no file');
    assert.equal(pinUploadServerToLatest(null).status, 'absent', 'no descriptor');

    fs.writeFileSync(file, JSON.stringify({ mcpServers: { weegloo: { url: 'u' } } }), 'utf-8');
    assert.equal(pinUploadServerToLatest(mcp).status, 'absent', 'no upload entry');

    const pinned = JSON.stringify({ mcpServers: { 'weegloo-upload': { command: 'npx', args: ['-y', 'weegloo-upload@1.5.0'] } } });
    fs.writeFileSync(file, pinned, 'utf-8');
    assert.equal(pinUploadServerToLatest(mcp).status, 'current', 'a user pin is not ours to change');
    assert.equal(fs.readFileSync(file, 'utf-8'), pinned);

    fs.writeFileSync(file, '{ not json', 'utf-8');
    const res = pinUploadServerToLatest(mcp);
    assert.equal(res.status, 'failed');
    assert.ok(res.error);
    assert.equal(fs.readFileSync(file, 'utf-8'), '{ not json', 'an unreadable file is left alone');
  });
});

test('pinUploadServerToLatest (toml): only the upload table args change, CRLF preserved', () => {
  withTmp((dir) => {
    const file = path.join(dir, 'config.toml');
    const lines = [
      '[mcp_servers.weegloo]',
      'url = "https://ai.weegloo.com/mcp"',
      '',
      '[mcp_servers.weegloo-upload]',
      'command = "cmd"',
      'args = ["/c", "npx", "-y", "weegloo-upload"]',
      '',
      '[mcp_servers.weegloo-upload.env]',
      'UPLOAD_API_URL = "x"',
      '',
      '[mcp_servers.other]',
      'args = ["weegloo-upload"]',
      '',
    ];
    fs.writeFileSync(file, lines.join('\r\n'), 'utf-8');

    const res = pinUploadServerToLatest({ kind: 'toml', file });
    assert.equal(res.status, 'migrated');
    const expected = [...lines];
    expected[5] = 'args = ["/c", "npx", "-y", "weegloo-upload@latest"]';
    assert.equal(fs.readFileSync(file, 'utf-8'), expected.join('\r\n'), 'one line changed, other table and CRLF kept');

    assert.equal(pinUploadServerToLatest({ kind: 'toml', file }).status, 'current');

    fs.writeFileSync(file, '[mcp_servers.weegloo]\nurl = "u"\n', 'utf-8');
    assert.equal(pinUploadServerToLatest({ kind: 'toml', file }).status, 'absent');
  });
});

test('uploadPinNotice: speaks only when something changed or could not be checked', () => {
  assert.equal(uploadPinNotice({ status: 'absent', file: null }), null);
  assert.equal(uploadPinNotice({ status: 'current', file: 'f' }), null);
  const migrated = uploadPinNotice({ status: 'migrated', file: 'f' });
  assert.equal(migrated.warn, false);
  assert.ok(migrated.text.includes('weegloo-upload@latest') && migrated.text.includes('f'));
  const failed = uploadPinNotice({ status: 'failed', file: 'f', error: 'boom' });
  assert.equal(failed.warn, true);
  assert.ok(failed.text.includes('boom'));
});
