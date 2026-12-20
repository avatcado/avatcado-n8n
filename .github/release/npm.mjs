// Release jobs consume an approved tarball. Never check out a PR, rebuild the
// package in the publisher, run its scripts or pass it registry credentials.
import assert from 'node:assert/strict';
import { gunzipSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import {
	lstatSync,
	readFileSync,
	readdirSync,
	mkdtempSync,
	writeFileSync,
	rmSync,
	realpathSync,
} from 'node:fs';
import { join, dirname } from 'node:path';

const repository = 'avatcado/avatcado-n8n';
const repoId = 1503270474;
const ownerId = 295582348;
const packageName = '@avatcado/n8n-nodes-avatcado';
const registry = 'https://registry.npmjs.org';

const escapedName = packageName.replace('/', '%2f');
const sha = /^[a-f0-9]{40}$/;
const hash = (data) => createHash('sha256').update(data).digest('hex');
const fileFor = ({ version }) => 'avatcado-n8n-nodes-avatcado-' + version + '.tgz';
const maxSize = 1024 * 1024;

function id(value) {
	assert.match(value, /^[1-9]\d{0,15}$/);
	assert.ok(Number.isSafeInteger(Number(value)));
	return Number(value);
}
export function parseRelease(env) {
	assert.equal(env.RELEASE_ENABLED, 'true');
	assert.equal(env.GITHUB_ACTIONS, 'true');
	assert.equal(env.RUNNER_ENVIRONMENT, 'github-hosted');
	assert.equal(env.GITHUB_SERVER_URL, 'https://github.com');
	id(env.GITHUB_RUN_ID);
	assert.equal(env.GITHUB_REPOSITORY, repository);
	assert.equal(id(env.GITHUB_REPOSITORY_ID), repoId);
	assert.equal(id(env.GITHUB_REPOSITORY_OWNER_ID), ownerId);
	assert.equal(env.GITHUB_REF, 'refs/heads/main');
	assert.equal(
		env.GITHUB_WORKFLOW_REF,
		repository + '/.github/workflows/publish.yml@refs/heads/main',
	);
	assert.equal(env.GITHUB_EVENT_NAME, 'workflow_dispatch');
	assert.equal(env.GITHUB_RUN_ATTEMPT, '1');
	assert.equal(id(env.GITHUB_ACTOR_ID), id(env.RELEASE_ACTOR_ID));
	assert.equal(id(env.RELEASE_APPROVER_ID), 371061741);
	assert.equal(id(env.RELEASE_ACTOR_ID), 371108637);
	assert.equal(env.GITHUB_REF_PROTECTED, 'true');
	assert.equal(env.GITHUB_WORKFLOW_SHA, env.GITHUB_SHA);
	const input = JSON.parse(env.RELEASE_INPUTS);
	assert.deepEqual(Object.keys(input).sort(), [
		'artifact',
		'commit',
		'digest',
		'pr',
		'run',
		'version',
	]);
	for (const name of ['run', 'artifact', 'pr']) id(input[name]);
	assert.match(input.commit, sha);
	assert.equal(input.commit, env.GITHUB_SHA);
	assert.match(input.digest, /^[0-9a-f]{64}$/);
	assert.equal(input.version, '0.1.0');
	assert.ok(Object.values(input).every((value) => typeof value === 'string'));
	return input;
}

export function grant(input) {
	return hash(
		[
			'v1',
			'npm-stage',
			repoId,
			input.commit,
			input.pr,
			input.run,
			input.artifact,
			input.digest,
			input.version,
		].join('\n'),
	);
}

function checkRepo(repo) {
	assert.equal(repo.id, repoId);
	assert.equal(repo.private, false);
	assert.equal(repo.owner.id, ownerId);
	assert.equal(repo.full_name, repository);
}

export async function authorize(env, read, now) {
	const input = parseRelease(env);
	const { commit, pr, run, artifact, digest } = input;
	const [main, pull, build, record, statuses] = await Promise.all([
		read('commits/main'),
		read('pulls/' + pr),
		read('actions/runs/' + run),
		read('actions/artifacts/' + artifact),
		read('commits/' + commit + '/statuses?per_page=100'),
	]);
	assert.equal(main.sha, commit);
	assert.match(main.commit.tree.sha, sha);
	checkRepo(pull.base.repo);
	assert.equal(pull.base.ref, 'main');
	assert.equal(pull.number, id(pr));
	assert.equal(pull.merged, true);
	assert.equal(pull.merge_commit_sha, commit);
	assert.match(pull.head.sha, sha);
	checkRepo(pull.head.repo);
	checkRepo(build.head_repository);
	checkRepo(build.repository);
	assert.equal(main.parents.length, 1);
	assert.match(main.parents[0].sha, sha);
	assert.equal(record.workflow_run.head_repository_id, repoId);
	assert.equal(build.workflow_id, 460384281);
	assert.equal(build.path, '.github/workflows/ci.yml');
	assert.equal(build.event, 'pull_request');
	assert.equal(build.id, id(run));
	assert.equal(build.head_sha, pull.head.sha);
	assert.equal(build.run_attempt, 1);
	assert.equal(build.status, 'completed');
	assert.equal(build.conclusion, 'success');
	assert.equal(record.id, id(artifact));
	assert.equal(record.expired, false);
	assert.ok(
		Number.isSafeInteger(record.size_in_bytes) &&
			record.size_in_bytes > 0 &&
			record.size_in_bytes <= maxSize,
	);
	assert.match(record.digest, /^sha256:[a-f0-9]{64}$/);
	assert.equal(record.workflow_run.id, build.id);
	assert.equal(record.workflow_run.head_sha, pull.head.sha);
	assert.equal(record.workflow_run.repository_id, repoId);
	const filename = fileFor(input);
	const tested = record.name.slice(10, 50);
	assert.match(tested, sha);
	assert.equal(record.name, 'candidate-' + tested + '-' + digest + '-' + filename);
	const merge = await read('git/commits/' + tested);
	assert.equal(merge.sha, tested);
	assert.equal(merge.tree.sha, main.commit.tree.sha);
	assert.equal(merge.parents.length, 2);
	assert.equal(merge.parents[1].sha, pull.head.sha);
	assert.equal(merge.parents[0].sha, main.parents[0].sha);

	// The chosen CI run produces exactly one archive. Its tested merge must
	// have both expected parents and exactly the protected squash tree.
	const artifacts = await read('actions/runs/' + run + '/artifacts?per_page=100');
	assert.equal(artifacts.total_count, 1);
	assert.equal(artifacts.artifacts.length, 1);
	const [listed] = artifacts.artifacts;
	for (const key of ['id', 'name', 'size_in_bytes', 'expired', 'digest', 'workflow_run'])
		assert.deepEqual(listed[key], record[key]);

	// A direct publish grant, ambiguous history or a different attempt cannot
	// authorize the initial stage. One permanent ref binds this version to the
	// exact Reporter status that the Maintainer reserved before dispatch.
	assert.ok(Array.isArray(statuses) && statuses.length < 100);
	const approvals = statuses.filter((s) =>
		s.context.toLowerCase().startsWith('avatcado release / npm'),
	);
	assert.equal(approvals.length, 1);
	const [approval] = approvals;
	assert.equal(approval.context, 'Avatcado release / npm-stage');
	assert.equal(approval.state, 'success');
	assert.equal(approval.creator.id, id(env.RELEASE_APPROVER_ID));
	assert.equal(approval.creator.login, 'avatcado-sdk-reporter[bot]');
	assert.equal(approval.creator.type, 'Bot');
	assert.equal(approval.url, 'https://api.github.com/repos/' + repository + '/statuses/' + commit);
	assert.equal(approval.description, 'npm-stage ' + grant(input));
	assert.ok(Number.isSafeInteger(approval.id) && approval.id > 0);

	const prefix = 'avatcado/releases/' + hash(repository + '@' + input.version) + '/';
	const [claims, page] = await Promise.all([
		read('git/matching-refs/' + prefix),
		read('actions/workflows/publish.yml/runs?event=workflow_dispatch&branch=main&per_page=100'),
	]);
	assert.equal(claims.length, 1);
	assert.equal(claims[0].ref, 'refs/' + prefix + approval.id);
	assert.equal(claims[0].object.type, 'commit');
	assert.equal(claims[0].object.sha, commit);
	assert.equal(page.total_count, 1);
	assert.equal(page.workflow_runs.length, 1);
	const [attempt] = page.workflow_runs;
	assert.equal(attempt.id, id(env.GITHUB_RUN_ID));
	assert.equal(attempt.run_attempt, 1);
	assert.equal(attempt.status, 'in_progress');
	assert.equal(attempt.path, '.github/workflows/publish.yml');
	assert.equal(attempt.event, 'workflow_dispatch');
	assert.equal(attempt.head_sha, commit);
	assert.equal(attempt.head_branch, 'main');
	checkRepo(attempt.repository);
	checkRepo(attempt.head_repository);
	assert.equal(attempt.actor.id, 371108637);
	assert.equal(attempt.triggering_actor.id, 371108637);
	const issued = timestamp(approval.created_at),
		started = timestamp(attempt.created_at);
	const time = now ?? Date.now();
	assert.ok(issued <= started && started <= time && time - issued < 3600000);
	return { ...input, filename };
}
function timestamp(text) {
	const n = Date.parse(text);
	assert.equal(new Date(n).toISOString().replace('.000Z', 'Z'), text);
	return n;
}
function verifyBytes(input, data) {
	assert.ok(data.length > 0 && data.length <= maxSize);
	assert.equal(hash(data), input.digest);
}

export function checkPackage(input, data, pkg) {
	verifyBytes(input, data);
	assert.equal(pkg.name, packageName);
	assert.equal(pkg.version, input.version);
	assert.ok(!pkg.private);
	assert.equal(pkg.repository.type, 'git');
	assert.equal(pkg.repository.url, 'https://github.com/' + repository + '.git');
	assert.deepEqual(pkg.publishConfig, { access: 'public', provenance: true });
}

// The unprivileged verification job decodes the short, plain USTAR paths
// emitted by npm pack. No member is ever extracted or executed.
export function contents(data) {
	const tar = gunzipSync(data, { maxOutputLength: 4 * 1024 * 1024 });
	const entries = [];
	let pos = 0;
	while (pos + 1024 < tar.length) {
		const header = tar.subarray(pos, pos + 512);
		const octal = (offset, length) => {
			const field = header.subarray(offset, offset + length).toString('latin1');
			assert.match(field, /^[0-7]+ \0$/);
			return parseInt(field, 8);
		};
		assert.equal(header.subarray(257, 265).toString('latin1'), 'ustar\0' + '00');
		assert.equal(header[156], 48);
		assert.ok(header.subarray(157, 257).every((b) => b === 0));
		assert.ok(header.subarray(345).every((b) => b === 0));
		const end = header.indexOf(0);
		assert.ok(end > 0 && end < 100 && header.subarray(end, 100).every((b) => b === 0));
		const name = header.subarray(0, end).toString('latin1');
		assert.equal(
			octal(148, 8),
			header.reduce((s, n, i) => s + (i >= 148 && i < 156 ? 32 : n), 0),
		);
		assert.ok([420, 493].includes(octal(100, 8)));
		const size = octal(124, 12);
		pos += 512;
		const next = pos + 512 * Math.ceil(size / 512);
		assert.ok(entries.length < 64 && size > 0 && next <= tar.length - 1024);
		assert.ok(tar.subarray(pos + size, next).every((b) => b === 0));
		entries.push([name, tar.subarray(pos, pos + size)]);
		pos = next;
	}
	assert.equal(pos + 1024, tar.length);
	assert.ok(tar.subarray(pos).every((b) => b === 0));
	return entries;
}

export function checkCopy(readme, notes) {
	const start = '# Changelog\n\n## Unreleased\n\n## 0.1.0\n\n';
	assert.ok(notes.startsWith(start));
	const body = notes.slice(start.length);
	assert.ok(body.trim() && !/^## /m.test(body));
	assert.ok(readme.includes(packageName));
	assert.doesNotMatch(
		readme + '\n' + body,
		/candidate|unreleased|after publication|in preparation|not (?:yet )?published|unpublished|(?:release|publication|listing|distribution|package) (?:is |are )?pending/i,
	);
}

export function checkContents(entries, notes) {
	const files = new Map(entries);
	assert.equal(files.size, entries.length);
	const text = (name) =>
		new TextDecoder('utf-8', { fatal: true }).decode(files.get('package/' + name));
	const readme = text('README.md');
	checkCopy(readme, notes);
	const expected = ['README.md', 'LICENSE', 'package.json'];
	const pkg = JSON.parse(text('package.json'));
	assert.equal(pkg.license, 'MIT');
	assert.equal(pkg.optionalDependencies, undefined);
	assert.equal(pkg.bin, undefined);
	assert.equal(pkg.tag, undefined);
	assert.equal(pkg.workspaces, undefined);
	assert.equal(pkg.scripts.prepublishOnly, 'npm run check');
	for (const script of [
		'preinstall',
		'install',
		'postinstall',
		'prepare',
		'publish',
		'postpublish',
		'prepack',
		'postpack',
		'prepublish',
	])
		assert.ok(!Object.hasOwn(pkg.scripts ?? {}, script));
	assert.equal(pkg.author.name, 'Remco de Jongh');
	assert.equal(pkg.dependencies, undefined);
	assert.deepEqual(pkg.peerDependencies, { 'n8n-workflow': '*' });
	assert.ok(pkg.keywords.includes('n8n-community-node-package'));
	const credentials = [
		'dist/credentials/AvatcadoApi.credentials.js',
		'dist/credentials/AvatcadoWebhookApi.credentials.js',
	];
	const nodes = ['dist/nodes/Avatcado/Avatcado.node.js'];
	assert.deepEqual(pkg.n8n, { n8nNodesApiVersion: 1, strict: true, credentials, nodes });
	expected.push(...credentials, ...nodes, 'dist/icons/avatcado.svg');
	for (const name of ['description', 'request', 'response', 'webhook'])
		expected.push('dist/nodes/Avatcado/' + name + '.js');
	assert.deepEqual([...files.keys()].sort(), expected.map((n) => 'package/' + n).sort());
	return pkg;
}

// A previous stage can have created a public placeholder even if its client
// never received a result. Stop on any occupied or uncertain registry state.
export async function unclaimed(input, request = fetch) {
	const base = registry + '/' + escapedName;
	for (const url of [base, base + '/' + input.version]) {
		const response = await request(url, {
			method: 'GET',
			credentials: 'omit',
			redirect: 'error',
			cache: 'no-store',
			signal: AbortSignal.timeout(15000),
		});
		await response.body?.cancel();
		assert.ok(!response.redirected && (!response.url || response.url === url));
		assert.equal(response.status, 404);
	}
}

// The hosted runner supplies a fixed Node distribution and npm 11.21.3.
// Check the stage dispatcher, provenance and registry code before use.
export function reviewedCli(root) {
	const pins = {
		'package.json': '7a9fb7144e75e759b715ed56a7bfb102382bb3282b96ecc2c6a3436336881c94',
		'bin/npm-cli.js': '8e5f6f3429f8cdbe693cdc29904e9d5a7b127a494bd15c804bd54c7403bfcbe7',
		'lib/commands/stage/index.js':
			'd537953882c62fd813784529129e21d7bf91e950bc0124e30a088c45f912368a',
		'lib/commands/stage/publish.js':
			'c2fc55789ad3ff18afdb659ff19807504ac95f51211996ea0ece1d9339d26a6f',
		'lib/commands/publish.js': '67fab59036786a0e9e101d8e59a479726064427f6dc82dd22a7e359be0e5d721',
		'lib/utils/oidc.js': '9903d2d222077d776220cb7ccfa58b28dfee8224fccc9f7974a9d85edf936398',
		'node_modules/sigstore/package.json':
			'f793d1839fefb34a51abc41403240e4d32a9b4e31aeb3612f32dd0a24a9a8d50',
		'node_modules/libnpmpublish/lib/publish.js':
			'cd7ff0efeae3c1d7f343400eec4434f938e8a4f698a6f792316db828437572bc',
		'node_modules/libnpmpublish/lib/provenance.js':
			'ee9b1bc8e3f636fbaf5138a3e183ce3c6d42bb5dd57ab004578e534dd08da46b',
	};
	for (const [file, digest] of Object.entries(pins))
		assert.equal(hash(readFileSync(join(root, file))), digest);
	return join(root, 'bin/npm-cli.js');
}

export function hostedCli() {
	assert.equal(process.version, 'v24.24.0');
	const bin = dirname(process.execPath);
	const cli = reviewedCli(join(bin, '../lib/node_modules/npm'));
	assert.equal(realpathSync(join(bin, 'npm')), cli);
	return cli;
}

export function invocation(env, path, home) {
	const input = parseRelease(env);
	assert.equal(env.GITHUB_JOB, 'publish');
	assert.ok(path.endsWith('/' + fileFor(input)));
	assert.ok(env.ACTIONS_ID_TOKEN_REQUEST_URL && env.ACTIONS_ID_TOKEN_REQUEST_TOKEN);
	assert.ok(!env.NPM_TOKEN && !env.NODE_AUTH_TOKEN && !env.GITHUB_TOKEN);
	assert.ok(
		typeof env.NPM_STAGE_TOKEN === 'string' && /^[A-Za-z0-9._-]{8,512}$/.test(env.NPM_STAGE_TOKEN),
	);
	// Do not inherit workflow command files, a GitHub access token, package
	// settings, extra scripts, proxies, or credentials from the parent.
	const cliEnv = { HOME: home, CI: 'true', TMPDIR: home, PATH: '/usr/bin:/bin' };
	for (const key of [
		'GITHUB_ACTIONS',
		'GITHUB_SERVER_URL',
		'GITHUB_REPOSITORY',
		'GITHUB_REPOSITORY_ID',
		'GITHUB_REPOSITORY_OWNER_ID',
		'GITHUB_WORKFLOW_REF',
		'GITHUB_REF',
		'GITHUB_SHA',
		'GITHUB_EVENT_NAME',
		'GITHUB_RUN_ID',
		'GITHUB_RUN_ATTEMPT',
		'RUNNER_ENVIRONMENT',
		'ACTIONS_ID_TOKEN_REQUEST_URL',
		'ACTIONS_ID_TOKEN_REQUEST_TOKEN',
		'NPM_STAGE_TOKEN',
	])
		cliEnv[key] = env[key];
	return {
		env: cliEnv,
		args: [
			'stage',
			'publish',
			path,
			'--ignore-scripts',
			'--access=public',
			'--provenance',
			'--tag=latest',
			'--registry=' + registry,
			'--fetch-retries=0',
			'--fetch-timeout=30000',
			'--logs-max=0',
			'--no-update-notifier',
			'--json',
			'--loglevel=silent',
			'--globalconfig=/dev/null',
			'--userconfig=' + join(home, 'stage.npmrc'),
			'--cache=' + join(home, 'cache'),
		],
	};
}

export function stageProof(input, bytes, output) {
	verifyBytes(input, bytes);
	const object = JSON.parse(output);
	assert.deepEqual(Object.keys(object), [packageName]);
	const result = object[packageName];
	assert.equal(result.name, packageName);
	assert.equal(result.id, packageName + '@' + input.version);
	assert.equal(result.version, input.version);
	assert.equal(result.filename, fileFor(input));
	assert.equal(result.size, bytes.length);
	assert.equal(result.integrity, 'sha512-' + createHash('sha512').update(bytes).digest('base64'));
	assert.match(result.stageId, /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i);
	return hash(result.stageId);
}

export async function stageOnce(env, bytes, read, request, submit, now) {
	const input = parseRelease(env);
	assert.equal(env.GITHUB_JOB, 'publish');
	verifyBytes(input, bytes);
	await unclaimed(input, request);
	await authorize(env, read, now);
	return stageProof(input, bytes, submit());
}

async function main(env, action) {
	const input = parseRelease(env);
	const read = async (path) => {
		assert.ok(env.GH_TOKEN);
		const response = await fetch('https://api.github.com/repos/' + repository + '/' + path, {
			headers: { authorization: 'Bearer ' + env.GH_TOKEN, accept: 'application/vnd.github+json' },
			redirect: 'error',
			cache: 'no-store',
			signal: AbortSignal.timeout(20000),
		});
		assert.equal(response.status, 200);
		return response.json();
	};
	if (action === 'authorize') {
		hostedCli();
		return authorize(env, read);
	}
	const cwd = join(env.RUNNER_TEMP, 'npm-release');
	assert.ok(lstatSync(cwd).isDirectory());
	const file = fileFor(input);
	assert.deepEqual(readdirSync(cwd), [file]);
	const path = join(cwd, file);
	const info = lstatSync(path);
	assert.ok(info.isFile() && info.nlink === 1 && info.size > 0 && info.size <= maxSize);
	const bytes = readFileSync(path);
	verifyBytes(input, bytes);
	if (action === 'inspect') {
		assert.equal(env.GITHUB_JOB, 'verify');
		assert.ok(!env.NPM_STAGE_TOKEN);
		const notes = readFileSync(join(env.GITHUB_WORKSPACE, 'CHANGELOG.md'), 'utf8');
		checkPackage(input, bytes, checkContents(contents(bytes), notes));
		await unclaimed(input);
		return;
	}
	assert.equal(action, 'stage');
	const cli = hostedCli();
	const home = mkdtempSync(join(env.RUNNER_TEMP, 'stage-'));
	try {
		const command = invocation(env, path, home);
		// Keep only an environment reference on disk. The short-lived token is
		// consumed by a single stage command and never placed in arguments.
		writeFileSync(
			join(home, 'stage.npmrc'),
			'//registry.npmjs.org/:_authToken=${NPM_STAGE_TOKEN}\n',
			{ mode: 0o600, flag: 'wx' },
		);
		const result = await stageOnce(env, bytes, read, fetch, () => {
			assert.ok(readFileSync(path).equals(bytes));
			return execFileSync(process.execPath, [cli, ...command.args], {
				cwd: home,
				env: command.env,
				timeout: 120000,
				encoding: 'utf8',
				maxBuffer: 131072,
				stdio: ['ignore', 'pipe', 'ignore'],
			});
		});
		console.log('Awaiting owner review. Stage ID SHA-256', result);
	} finally {
		rmSync(home, { recursive: true, force: true });
	}
}

if (import.meta.main) {
	main(process.env, process.argv[2]).catch(() => {
		console.error('Staging stopped. Check the registry and the original run. Do not retry.');
		process.exitCode = 1;
	});
}
