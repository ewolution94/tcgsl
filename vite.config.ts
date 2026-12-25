import { defineConfig, type Plugin } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import { readFile } from 'node:fs/promises';
// @ts-expect-error: a plain .mjs module shared with the production server
import { routes } from './server/routes.mjs';

// The dev server answers /data and /img itself, with the same code as production.
function appRoutes(): Plugin {
  return {
    name: 'tcgsl-routes',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (!req.url?.startsWith('/data/') && !req.url?.startsWith('/img/')) return next();
        routes(req, res).then((handled: boolean) => handled || next(), next);
      });
    },
  };
}

// public/boot.js runs before the first paint (the language, the splash). As a file it would put a network
// round trip in front of the first pixel, which an installed app shows as a white screen, so the build
// writes it into the page (Fundus's pattern). The server allows it by its hash (server/server.mjs).
function inlineBoot(): Plugin {
  return {
    name: 'tcgsl-inline-boot',
    apply: 'build',
    transformIndexHtml: {
      order: 'post',
      async handler(html) {
        const tag = '<script src="/boot.js"></script>';
        if (!html.includes(tag)) throw new Error('index.html no longer loads /boot.js the same way');
        const code = await readFile('public/boot.js', 'utf8');
        if (/<\/script/i.test(code)) throw new Error('boot.js holds a </script and cannot be inlined');
        return html.replace(tag, () => `<script>\n${code.trimEnd()}\n    </script>`);
      },
    },
  };
}

export default defineConfig({
  plugins: [svelte(), appRoutes(), inlineBoot()],
  server: { port: 5610, strictPort: true },
  build: { target: 'es2022' },
});
