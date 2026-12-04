// Files the runner gives every step: the job summary page and the step outputs other steps can read.
import { appendFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';

type Env = Readonly<Record<string, string | undefined>>;

/** Append `markdown` to the job summary (`GITHUB_STEP_SUMMARY`); returns false when the runner provides none. */
export function writeStepSummary(env: Env, markdown: string): boolean {
  const file = env['GITHUB_STEP_SUMMARY'];
  if (!file) return false;
  appendFileSync(file, `${markdown.trimEnd()}\n`);
  return true;
}

/**
 * Append step outputs to `GITHUB_OUTPUT`. Values containing line breaks use the runner's heredoc syntax with a
 * random delimiter, so a value can never end the block early. Returns false when the runner provides no file.
 */
export function writeOutputs(env: Env, outputs: Readonly<Record<string, string | number | boolean>>): boolean {
  const file = env['GITHUB_OUTPUT'];
  if (!file) return false;
  let text = '';
  for (const [name, raw] of Object.entries(outputs)) {
    if (!/^[A-Za-z_][\w-]*$/.test(name)) throw new Error(`invalid output name "${name}"`);
    const value = String(raw);
    if (/[\r\n]/.test(value)) {
      const delimiter = `ghadelimiter_${randomBytes(8).toString('hex')}`;
      text += `${name}<<${delimiter}\n${value}\n${delimiter}\n`;
    } else {
      text += `${name}=${value}\n`;
    }
  }
  appendFileSync(file, text);
  return true;
}
