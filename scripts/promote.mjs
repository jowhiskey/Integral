// promote.mjs — the Node entry for `pnpm promote`. Node 22 cannot resolve the
// repo's `.js`→`.ts` import specifiers directly, so this runner boots a
// middleware-mode vite server (no config file, repo root as root) and loads
// scripts/promote.ts through ssrLoadModule, then closes the server.
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

const root = fileURLToPath(new URL('..', import.meta.url));
const server = await createServer({
  configFile: false,
  root,
  logLevel: 'warn',
  server: { middlewareMode: true },
});
try {
  const mod = await server.ssrLoadModule('/scripts/promote.ts');
  mod.main(process.argv.slice(2));
} finally {
  await server.close();
}
