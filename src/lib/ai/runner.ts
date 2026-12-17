import { generateText } from 'ai';
import { getModel, type AITask } from '@/lib/ai';
import type { BackendId } from '@/lib/ai/cli-backends';
export interface RunPromptOptions {
  task: AITask;
  prompt: string;
  system?: string;
  maxOutputTokens?: number;
  /** Legacy preferences are ignored. Inference runs via the provider API. */
  backend?: BackendId;
  workspaceId?: string;
}

export { QuotaExceededError } from './quota';

export async function runPrompt(opts: RunPromptOptions): Promise<{ text: string; backend: BackendId }> {
  const { text } = await generateText({
    model: getModel(opts.task, opts.workspaceId),
    system: opts.system,
    prompt: opts.prompt,
    maxOutputTokens: opts.maxOutputTokens,
    abortSignal: AbortSignal.timeout(45_000),
    maxRetries: 0,
  });
  return { text, backend: 'sdk' };
}
