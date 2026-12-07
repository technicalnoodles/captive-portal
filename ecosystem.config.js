const { createHash } = require('node:crypto');
const { closeSync, mkdirSync, openSync, readFileSync, statSync } = require('node:fs');
const { join, resolve } = require('node:path');
const { parse } = require('dotenv');

function configuredLogDirectory() {
  if (process.env.PORTAL_LOG_DIR !== undefined) return process.env.PORTAL_LOG_DIR;

  try {
    return parse(readFileSync(join(__dirname, '.env'))).PORTAL_LOG_DIR;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}

const logDirectory = resolve(__dirname, configuredLogDirectory()?.trim() || 'logs');
mkdirSync(logDirectory, { recursive: true, mode: 0o750 });
const logFile = join(logDirectory, 'portal.log');
const existingLog = statSync(logFile, { throwIfNoEntry: false });
if (existingLog && !existingLog.isFile()) throw new Error('portal.log must be a regular file');
closeSync(openSync(logFile, 'a', 0o640));

// PM2 identifies apps by name within a user daemon, so include the checkout identity.
const checkoutId = createHash('sha256').update(__dirname).digest('hex').slice(0, 12);

module.exports = {
  apps: [{
    name: `captive-portal-${checkoutId}`,
    script: 'index.js',
    cwd: __dirname,
    instances: 1,
    exec_mode: 'fork',
    merge_logs: true,
    log_file: logFile,
    out_file: '/dev/null',
    error_file: '/dev/null'
  }]
};
