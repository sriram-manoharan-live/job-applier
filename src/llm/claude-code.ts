import { execFile } from 'node:child_process';
import { tmpdir } from 'node:os';
import { z } from 'zod';
import {
  LlmError, type DraftInput, type DraftOutput, type ExtractInput, type LlmProvider, type LlmUsage, type StructuredInput,
  type StructuredOutput,
} from './provider.ts';

export interface RunResult { stdout: string; code: number | null; missing?: boolean; timedOut?: boolean }

/** Runs `claude` with the given arguments and text on stdin. Tests pass a fake; the default spawns the real binary. */
export type ClaudeRunner = (args: string[], stdin: string) => Promise<RunResult>;

export const CLAUDE_TIMEOUT_MS = 10 * 60 * 1000;
const MAX_OUTPUT = 16 * 1024 * 1024;

export const spawnClaude = (binary: string, timeout = CLAUDE_TIMEOUT_MS): ClaudeRunner => (args, stdin) => new Promise((resolve) => {
  // No shell, and a neutral working directory so no project's own instructions are loaded.
  const child = execFile(binary, args, { cwd: tmpdir(), timeout, maxBuffer: MAX_OUTPUT, encoding: 'utf8' }, (error, stdout) => {
    const failure = error as (NodeJS.ErrnoException & { killed?: boolean }) | null;
    if (failure?.code === 'ENOENT') resolve({ stdout: '', code: null, missing: true });
    else if (failure?.killed) resolve({ stdout: '', code: null, timedOut: true });
    else resolve({ stdout, code: failure ? 1 : 0 });
  });
  child.stdin?.on('error', () => undefined);
  child.stdin?.end(stdin);
});

export interface ClaudeCodeOptions {
  model: string;
  run?: ClaudeRunner;
}

/**
 * Headless Claude Code (`claude -p`) for a candidate signed in to Claude without an API key. It has no tools, so it
 * cannot read files: it gets the resume's extracted text on stdin, and answers in the extraction's JSON schema.
 */
interface Reply {
  is_error?: boolean;
  structured_output?: unknown;
  usage?: { input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number };
}

export function createClaudeCodeProvider({ model, run = spawnClaude('claude') }: ClaudeCodeOptions): LlmProvider {
  /** Runs `claude -p` with the given extra flags (fixed text only: argv is visible to other processes). */
  async function call(extra: string[], stdin: string, jsonSchema: Record<string, unknown>): Promise<Reply> {
    const args = ['-p', '--output-format', 'json', '--json-schema', JSON.stringify(jsonSchema), '--tools', '', '--no-session-persistence', '--model', model, ...extra];
    const result = await run(args, stdin);
    if (result.missing) throw new LlmError('failed', 'the `claude` command is not installed; install Claude Code or set llm.provider to "anthropic"');
    if (result.timedOut) throw new LlmError('unavailable', 'Claude Code took too long');
    let reply: Reply;
    try {
      reply = JSON.parse(result.stdout) as Reply;
    } catch {
      throw new LlmError(result.code === 0 ? 'bad-output' : 'failed', result.code === 0 ? undefined : 'Claude Code exited with an error');
    }
    if (result.code !== 0 || reply.is_error) throw new LlmError('failed', 'Claude Code reported an error: is it signed in? Run `claude` once to check');
    if (reply.structured_output === undefined || reply.structured_output === null) throw new LlmError('bad-output');
    return reply;
  }

  const usageOf = (usage: Reply['usage']): { usage?: LlmUsage } => usage ? {
    usage: {
      input: usage.input_tokens ?? 0, output: usage.output_tokens ?? 0,
      cacheRead: usage.cache_read_input_tokens ?? 0, cacheWrite: usage.cache_creation_input_tokens ?? 0,
    },
  } : {};

  return {
    label: `Claude Code (${model})`,
    kind: 'claude-code',
    async structured<T>({ instructions, context, prompt, schema }: StructuredInput<T>): Promise<StructuredOutput<T>> {
      // It cannot read the PDF: the resume's text is already among the sources in `context`.
      const jsonSchema = z.toJSONSchema(schema as unknown as z.ZodType, { target: 'draft-7' }) as Record<string, unknown>;
      const reply = await call(['--system-prompt', instructions], `${context}\n\n${prompt}\n`, jsonSchema);
      const parsed = schema.safeParse(reply.structured_output);
      if (!parsed.success) throw new LlmError('bad-output');
      return { output: parsed.data, ...usageOf(reply.usage) };
    },
    async extractResume({ text, jsonSchema, instructions }: ExtractInput): Promise<unknown> {
      return (await call([], `${instructions}\n\n<resume>\n${text}\n</resume>\n`, jsonSchema)).structured_output;
    },
    async draftAnswer({ instructions, context, question, jsonSchema }: DraftInput): Promise<DraftOutput> {
      // The fixed instructions replace Claude Code's own system prompt; the candidate's sources and the question go on stdin.
      const reply = await call(['--system-prompt', instructions], `${context}\n\n${question}\n`, jsonSchema);
      return { output: reply.structured_output, ...usageOf(reply.usage) };
    },
  };
}
