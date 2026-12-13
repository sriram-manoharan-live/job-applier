export type LlmErrorKind = 'auth' | 'refused' | 'rate-limit' | 'unavailable' | 'bad-output' | 'truncated' | 'failed';

const MESSAGES: Record<LlmErrorKind, string> = {
  auth: 'The model provider rejected the credentials: sign in with `ant auth login` or set ANTHROPIC_API_KEY, or set llm.provider to "claude-code" in config.json',
  refused: 'The model declined this request',
  'rate-limit': 'The model provider is rate limiting requests: try again in a minute',
  unavailable: 'The model provider could not be reached or is overloaded: try again shortly',
  'bad-output': 'The model returned an answer that is not the expected JSON',
  truncated: 'The model ran out of room before finishing its answer',
  failed: 'The model request failed',
};

/** A failed model call. The message is fixed text: it never carries the resume or the model's reply. */
export class LlmError extends Error {
  override name = 'LlmError';
  readonly kind: LlmErrorKind;
  constructor(kind: LlmErrorKind, detail?: string) {
    super(`${MESSAGES[kind]}${detail ? ` (${detail})` : ''}`);
    this.kind = kind;
  }
}

export interface ExtractInput {
  /** The resume file; providers that can read a PDF take this. */
  pdf: Buffer;
  /** Its extracted text; providers that cannot read a file take this. */
  text: string;
  jsonSchema: Record<string, unknown>;
  instructions: string;
}

/** One drafted answer (R46): fixed instructions, the candidate's own sources (cached), and one untrusted question. */
export interface DraftInput {
  /** Fixed text with no candidate data: it may travel where the other parts may not (a command line). */
  instructions: string;
  /** The candidate's own sources; the same for every question of a batch, so providers cache it. */
  context: string;
  /** The question, as delimited untrusted data. */
  question: string;
  jsonSchema: Record<string, unknown>;
}

/** Tokens a call used, when the provider reports them. */
export interface LlmUsage { input: number; output: number; cacheRead: number; cacheWrite: number }

export interface DraftOutput {
  /** The model's structured answer, not yet validated. */
  output: unknown;
  usage?: LlmUsage;
}

export interface LlmProvider {
  /** Shown to the candidate before anything is sent. */
  readonly label: string;
  /** Which kind of provider: the API is billed per token, Claude Code to the candidate's plan. */
  readonly kind: 'anthropic' | 'claude-code';
  /** The model's structured answer, not yet validated. */
  extractResume(input: ExtractInput): Promise<unknown>;
  /** One drafted answer, not yet validated. */
  draftAnswer(input: DraftInput): Promise<DraftOutput>;
}
