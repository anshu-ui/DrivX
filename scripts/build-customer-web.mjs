import { cpSync, rmSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const mobile = resolve(root, 'apps/mobile');
const output = resolve(mobile, 'dist-customer-web');
const destination = resolve(root, '.firebase/live-site/customer');
const executable = process.platform === 'win32' ? 'npx.cmd' : 'npx';

const build = spawnSync(
  executable,
  ['expo', 'export', '--platform', 'web', '--output-dir', 'dist-customer-web'],
  {
    cwd: mobile,
    env: { ...process.env, DRIVX_APP_VARIANT: 'customer', DRIVX_WEB_BASE_URL: 'true' },
    stdio: 'inherit',
  },
);

if (build.error) throw build.error;
if (build.status !== 0) process.exit(build.status ?? 1);

rmSync(destination, { recursive: true, force: true });
cpSync(output, destination, { recursive: true });
console.log('Built and staged the latest DrivX Customer web app.');
