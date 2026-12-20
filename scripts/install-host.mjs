// Keep the actual n8n engine in a separate directory and lockfile.
// Installation never runs dependency lifecycle scripts.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, realpathSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { parseArgs } from 'node:util';

const { values } = parseArgs({ options: { out: { type: 'string', default: '.build/runtime' } } });
const runtime = resolve(values.out);
const npm = realpathSync(process.env.npm_execpath);
const gyp = resolve(dirname(npm), '../node_modules/node-gyp/bin/node-gyp.js');
const node = dirname(dirname(process.execPath));
assert.ok(existsSync(gyp), 'Use the npm distribution bundled with Node.js');
assert.ok(
	existsSync(resolve(node, 'include/node/node.h')),
	'Install Node.js with its matching headers',
);
mkdirSync(dirname(runtime), { recursive: true });
mkdirSync(runtime);
for (const name of ['package.json', 'package-lock.json']) {
	copyFileSync(resolve(import.meta.dirname, 'runtime', name), resolve(runtime, name));
}
execFileSync(
	process.execPath,
	[
		npm,
		'ci',
		'--prefix',
		runtime,
		'--legacy-peer-deps',
		'--ignore-scripts',
		'--no-fund',
		'--no-audit',
	],
	{ cwd: runtime, stdio: 'inherit' },
);
// The n8n command line needs a native SQLite driver. Compile the locked
// sources using locally installed headers instead of fetching a binary.
execFileSync(process.execPath, [gyp, 'rebuild', '--nodedir=' + node, '--jobs=2'], {
	cwd: resolve(runtime, 'node_modules/sqlite3'),
	stdio: 'inherit',
});
execFileSync(process.execPath, ['-e', "require('sqlite3')"], { cwd: runtime, stdio: 'inherit' });
console.log('Installed the pinned test host.');
