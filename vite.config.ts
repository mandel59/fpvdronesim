import { readFileSync } from 'node:fs';
import { defineConfig, type Plugin } from 'vite';

/** The licenses of the bundled packages (three.js), shown in the app's about tab. */
const LICENSE_FILE = 'third-party-licenses.txt';

/**
 * The build writes LICENSE_FILE from what it actually bundled (build.license). The dev server bundles
 * nothing, so it answers with the licenses of the packages in `dependencies`, in the same format.
 */
function devLicenses(): Plugin {
  const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
  return {
    name: 'dev-licenses',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use(`/${LICENSE_FILE}`, (_req, res) => {
        const sections = Object.keys(JSON.parse(read('package.json')).dependencies).map((name) => {
          const pkg = JSON.parse(read(`node_modules/${name}/package.json`));
          return `## ${name} - ${pkg.version} (${pkg.license})\n\n${read(`node_modules/${name}/LICENSE`).trim()}\n`;
        });
        res.setHeader('Content-Type', 'text/plain; charset=utf-8');
        res.end(`# Licenses\n\nThe app bundles dependencies which contain the following licenses:\n\n${sections.join('\n')}`);
      });
    },
  };
}

export default defineConfig({
  base: './',
  plugins: [devLicenses()],
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 1500,
    license: { fileName: LICENSE_FILE },
  },
});
