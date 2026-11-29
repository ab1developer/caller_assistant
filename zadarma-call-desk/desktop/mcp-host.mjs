import { runMcp } from '../src/mcp.mjs';

runMcp(process.argv[2]).catch(() => {
  process.stderr.write('Start Call Desk and copy its current MCP configuration from Settings.\n');
  process.exitCode = 1;
});
