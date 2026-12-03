# Contributing

Thanks for your interest in contributing to Social Analytics MCP Server!

## Development Setup

1. Clone the repository:
   ```bash
   git clone <repository-url>
   cd social-analytics-mcp
   ```

2. Install dependencies:
   ```bash
   npm install
   ```

3. Copy the environment template:
   ```bash
   cp .env.example .env
   ```

4. Build:
   ```bash
   npm run build
   ```

5. Run in development mode:
   ```bash
   npm run dev
   ```

## Project Structure

```
src/
├── index.ts          # stdio entry point (loads .env, builds the server)
├── server.ts         # createServer(): registers toolsets and prompts
├── config.ts         # env parsing, toolsets, token precedence
├── prompts.ts        # pre-built analysis prompts
├── catalog/          # metric catalog (status, periods, breakdowns) and validation
├── core/             # graph client, pagination, dates/chunking, errors, rate limits, tokens
└── tools/            # meta.ts, instagram.ts, facebook.ts, ads.ts, summary.ts
test/
├── unit/             # catalog, dates, errors, config, paging...
├── e2e/              # real server over in-memory transport against the mock
├── helpers/          # startHarness
└── mock-graph/       # node:http mock Graph API and fixtures
scripts/
├── mock.ts           # npm run mock
└── smoke-live.ts     # npm run smoke (live, read-only)
```

## Testing

```bash
npm test             # vitest: unit and e2e against the mock Graph API
npm run typecheck    # tsc over src, test and scripts
npm run build        # tsc, must finish with 0 errors
npm run mock         # mock Graph API on http://localhost:8787
npm run smoke        # live read-only smoke test (needs a real token in .env)
```

Tests never call Meta. Run the smoke script only with your own token.

## Code Style

- TypeScript strict mode is enabled
- Use ESM imports (`.js` extensions in import paths)
- MCP servers must not write to stdout; use `logger` (writes to stderr)
- Every tool is read-only and registered with `annotations: READ_ONLY`
- Tool handlers are wrapped in `tool(ctx, ...)` and return `ok(...)`; errors become `MetaApiError` and pass through `redact()`
- Never put a token or `META_APP_SECRET` in output, logs or errors

## Adding a New Tool

1. Register it in the right file under `src/tools/` with `server.registerTool` and a zod `inputSchema`
2. Validate metrics with the catalog (`src/catalog/`); add new metrics there
3. Add an e2e test in `test/e2e/` and any mock route it needs in `test/mock-graph/fixtures.ts`
4. Document it in `README.md` and `CHANGELOG.md`

## Pull Request Process

1. Create a feature branch from `main`
2. Make your changes
3. Ensure `npm run build` passes with zero errors
4. Update `CHANGELOG.md` if adding features or fixing bugs
5. Submit a PR with a clear description of the changes

## License

By contributing, you agree that your contributions will be licensed under the MIT License.
