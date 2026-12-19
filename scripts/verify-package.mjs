// Validate exactly what a self-hosted n8n instance will install, offline.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { assertArchive, assertRun, assertScan, assertWorkflow, workflows } from './gates.mjs';

const root = resolve(import.meta.dirname, '..');
const { values } = parseArgs({ options: { out: { type: 'string' } } });
const read = (file) => JSON.parse(readFileSync(file, 'utf8'));
const manifest = read(resolve(root, 'package.json'));
const fixture = read(resolve(root, 'tests/fixtures/contract-v1.json'));
assert.equal(fixture.version, 1);
assert.equal(fixture.cases.length, 53);
const required = ['approved contract covers every API operation and callback kind'];
for (const item of fixture.cases) {
	required.push('contract ' + item.id);
	for (const cb of item.callbacks ?? [])
		required.push('callback ' + cb.headers['x-avatcado-delivery-id']);
}
assert.equal(new Set(required).size, 59);
required.push(
	'a response for another registration or resource cannot be linked to this item',
	'registration matching respects VAT, GST and EORI aliases and labels test decisions',
	'ambiguous provenance never becomes a positive or negative decision',
	'a batch must account for each input number in the correct position',
	'signed callback field collisions and conflicting failed numbers are rejected',
);
assert.deepEqual(
	readdirSync(resolve(root, 'workflows'))
		.filter((name) => name.endsWith('.json'))
		.sort(),
	workflows,
);
for (const file of workflows) assertWorkflow(read(resolve(root, 'workflows', file)));

const temp = mkdtempSync(resolve(tmpdir(), 'avatcado-package-'));
const run = (binary, args, options = {}) =>
	execFileSync(binary, args, { encoding: 'utf8', cwd: root, timeout: 120000, ...options });
function pack(folder) {
	const dest = resolve(temp, folder);
	mkdirSync(dest);
	const summaries = JSON.parse(
		run('npm', ['pack', '--ignore-scripts', '--offline', '--json', '--pack-destination', dest]),
	);
	assert.equal(summaries.length, 1);
	const [summary] = summaries;
	assertArchive(summary, manifest);
	const path = resolve(dest, summary.filename);
	const bytes = readFileSync(path);
	assert.equal(summary.integrity, 'sha512-' + createHash('sha512').update(bytes).digest('base64'));
	return { path, name: summary.filename, digest: createHash('sha256').update(bytes).digest('hex') };
}
try {
	const report = resolve(temp, 'scan.json');
	run(resolve(root, 'node_modules/.bin/scan-community-package'), ['.', '--output', report]);
	assertScan(read(report), manifest);
	console.log(
		'Passed the local n8n scan. Registry provenance and source checks require a published package.',
	);
	const archive = pack('first');
	assert.equal(archive.digest, pack('second').digest, 'Repeated npm packs differ');
	const consumer = resolve(temp, 'consumer');
	mkdirSync(consumer);
	run(
		'npm',
		[
			'install',
			'--prefix',
			consumer,
			'--offline',
			'--ignore-scripts',
			'--legacy-peer-deps',
			'--no-fund',
			'--no-audit',
			archive.path,
		],
		{
			cwd: consumer,
			env: { ...process.env, NPM_CONFIG_CACHE: resolve(temp, 'empty-cache') },
		},
	);
	const installed = resolve(consumer, 'node_modules', manifest.name);
	const actual = read(resolve(installed, 'package.json'));
	for (const key of ['name', 'version', 'license', 'n8n', 'peerDependencies'])
		assert.deepEqual(actual[key], manifest[key]);
	const tests = readdirSync(resolve(root, 'tests'))
		.filter((name) => name.endsWith('.test.mjs'))
		.map((file) => resolve(root, 'tests', file));
	const tap = run(process.execPath, ['--test', '--test-reporter=tap', ...tests], {
		cwd: consumer,
		// n8n supplies this peer to installed community nodes.
		env: {
			...process.env,
			NODE_PATH: resolve(root, 'node_modules'),
			AVATCADO_TEST_PACKAGE: installed,
		},
	});
	assertRun(tap, required);
	console.log(
		'Passed the installed package tests, including all 53 contract calls and five callbacks.',
	);
	if (values.out !== undefined) {
		const output = resolve(values.out);
		mkdirSync(output);
		copyFileSync(archive.path, resolve(output, archive.name));
	}
	console.log(archive.digest + '  ' + archive.name);
} finally {
	rmSync(temp, { force: true, recursive: true });
}
