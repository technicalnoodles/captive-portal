const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { copyFile, mkdir, mkdtemp, realpath, rm, stat, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');
const { test } = require('node:test');

const project = resolve(__dirname, '..');

async function readConfig(t, dotenv, env = {}, prepare) {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'portal-pm2-')));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await copyFile(join(project, 'ecosystem.config.js'), join(directory, 'ecosystem.config.js'));
  if (dotenv) await writeFile(join(directory, '.env'), dotenv);
  if (prepare) await prepare(directory);

  const result = spawnSync(process.execPath, ['-e', `
    const { apps } = require('./ecosystem.config.js');
    console.log(JSON.stringify({ app: apps[0], mongoExported: process.env.MONGO_URI !== undefined }));
  `], {
    cwd: directory,
    env: { NODE_PATH: join(project, 'node_modules'), ...env },
    encoding: 'utf8'
  });
  assert.equal(result.status, 0, result.stderr);
  return { directory, ...JSON.parse(result.stdout) };
}

test('PM2 defaults to a single portal.log in the project logs directory', async (t) => {
  const { app, directory } = await readConfig(t);
  assert.equal(app.cwd, directory);
  assert.match(app.name, /^captive-portal-[a-f0-9]{12}$/);
  assert.equal(app.log_file, join(directory, 'logs', 'portal.log'));
  assert.equal(app.merge_logs, true);
  assert.equal((await stat(join(directory, 'logs'))).isDirectory(), true);
});

test('PM2 reads a relative log directory from .env without exporting MongoDB credentials', async (t) => {
  const { app, directory, mongoExported } = await readConfig(t, 'PORTAL_LOG_DIR="event logs"\nMONGO_URI=fixture\n');
  assert.equal(app.log_file, join(directory, 'event logs', 'portal.log'));
  assert.equal(mongoExported, false);
});

test('a process environment log directory takes precedence over .env', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'portal-logs-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const { app } = await readConfig(t, 'PORTAL_LOG_DIR=from-file\n', { PORTAL_LOG_DIR: directory });
  assert.equal(app.log_file, join(directory, 'portal.log'));
});

test('separate checkouts register different PM2 process names', async (t) => {
  const first = await readConfig(t);
  const second = await readConfig(t);
  assert.notEqual(first.app.name, second.app.name);
});

test('startup preflight fails when portal.log is a directory', async (t) => {
  await assert.rejects(readConfig(t, null, {}, directory =>
    mkdir(join(directory, 'logs', 'portal.log'), { recursive: true })
  ), /portal\.log must be a regular file/);
});
