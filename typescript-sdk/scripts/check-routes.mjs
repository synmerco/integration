import { readFileSync, readdirSync } from 'node:fs';

const openApiUrl = process.env.SYNMERCO_OPENAPI_URL ?? 'https://synmerco.com/openapi.json';
const methods = new Set(['get', 'post', 'put', 'patch', 'delete']);

async function loadOpenApi() {
  const specPath = process.env.SYNMERCO_OPENAPI_SPEC;
  if (specPath) return JSON.parse(readFileSync(specPath, 'utf8'));

  const response = await fetch(openApiUrl, { signal: AbortSignal.timeout(15_000) });
  if (!response.ok) throw new Error(`OpenAPI request failed: ${response.status} ${response.statusText}`);
  return response.json();
}

function routePattern(path) {
  const escaped = path
    .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    .replace(/\\\{[^{}]+\\\}/g, '[^/]+');
  return new RegExp(`^${escaped}$`);
}

function pathsFromSpec(spec) {
  if (!spec || typeof spec.paths !== 'object' || !spec.paths) {
    throw new Error('OpenAPI spec is missing its paths object');
  }
  return Object.entries(spec.paths).flatMap(([path, operations]) =>
    Object.keys(operations)
      .filter((method) => methods.has(method.toLowerCase()))
      .map((method) => [method.toUpperCase(), routePattern(path)]),
  );
}

async function main() {
  const spec = await loadOpenApi();
  const routes = pathsFromSpec(spec);
  const files = readdirSync('src').filter((file) => file.endsWith('.ts') && !file.endsWith('.test.ts'));
  const calls = [];

  for (const file of files) {
    const source = readFileSync(`src/${file}`, 'utf8');
    for (const match of source.matchAll(
      /request\('(GET|POST|PUT|PATCH|DELETE)',\s*(?:'([^']+)'|`([^`]+)`)/g,
    )) {
      const path = (match[2] ?? match[3].replace(
        /\$\{([^}]+)\}/g, (_, expression) => expression.includes('?') ? '?' : 'X',
      )).split('?')[0];
      if (path.startsWith('/v1/')) calls.push({ file, method: match[1], path });
    }
  }

  if (calls.length === 0) throw new Error('No /v1 API calls found in TypeScript SDK src');

  let dead = 0;
  for (const { file, method, path } of calls) {
    if (!routes.some(([routeMethod, pattern]) => routeMethod === method && pattern.test(path))) {
      dead++;
      console.error(`UNDOCUMENTED  ${file}  ${method} ${path}`);
    }
  }

  console.log(`check-routes: ${calls.length} SDK calls checked against OpenAPI, ${dead} unmatched`);
  if (dead) process.exitCode = 1;
}

main().catch((error) => {
  console.error(`check-routes: ${error.message}`);
  if (error.cause) console.error(error.cause);
  process.exitCode = 1;
});
