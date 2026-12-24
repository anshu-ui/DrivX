import { cpSync } from 'node:fs';
import { basename, resolve } from 'node:path';

const source = resolve('public-site');
const destination = resolve('.firebase/live-site');

// Merge the marketing files into Hosting without removing the app builds.
cpSync(source, destination, {
  recursive: true,
  filter: (path) => path === source || !basename(path).startsWith('.'),
});
console.log('Staged DrivX public website files.');
