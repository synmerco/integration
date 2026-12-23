import { readFileSync } from 'node:fs';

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
  const source = readFileSync('src/server.ts', 'utf8');
  const tools = [...source.matchAll(/server\.tool\(\s*'([a-z_0-9]+)'/g)];
  const calls = [];

  for (let index = 0; index < tools.length; index++) {
    const tool = tools[index];
    const end = tools[index + 1]?.index ?? source.length;
    const block = source.slice(tool.index, end);
    for (const match of block.matchAll(
      /\bcall\('(GET|POST|PUT|PATCH|DELETE)',\s*(?:'([^']+)'|`([^`]+)`)/g,
    )) {
      calls.push({ name: tool[1], method: match[1], singleQuotedPath: match[2], templatePath: match[3] });
    }
  }

  if (calls.length === 0) throw new Error('No MCP API calls found in src/server.ts');

  let dead = 0;
  for (const { name, method, singleQuotedPath, templatePath } of calls) {
    const path = (singleQuotedPath ?? templatePath.replace(
      /\$\{([^}]+)\}/g, (_, expression) => expression.includes('?') ? '?' : 'X',
    )).split('?')[0];
    if (!routes.some(([routeMethod, pattern]) => routeMethod === method && pattern.test(path))) {
      dead++;
      console.error(`UNDOCUMENTED  ${name.padEnd(24)} ${method} ${path}`);
    }
  }

  console.log(`check-routes: ${calls.length} tool calls checked against OpenAPI, ${dead} unmatched`);
  if (dead) process.exitCode = 1;
}

main().catch((error) => {
  console.error(`check-routes: ${error.message}`);
  if (error.cause) console.error(error.cause);
  process.exitCode = 1;
});
