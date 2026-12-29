// The settings the tests run under: a workspace marked by .agent-workspace, whose repositories sit under acme/. The
// processes a test starts read the same file.
import { fileURLToPath } from 'node:url';
import { dispatch } from '../hooks/dispatch.ts';
import { loadSettings, type HookInput, type PreToolUseOutput } from '../hooks/lib.ts';
import { HOOKS } from '../hooks/run.ts';

process.env['SKIPPY_CONFIG'] = fileURLToPath(new URL('settings.json', import.meta.url));
delete process.env['CLAUDE_PROJECT_DIR'];
loadSettings();

/** Every hook of the package's table on a call, the opt-in ones included. */
export const run = (data: HookInput): PreToolUseOutput | null => dispatch(data, HOOKS);
