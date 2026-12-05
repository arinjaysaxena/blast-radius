// The report formats the CLI, the config file and the Action accept, kept in one place so that they cannot drift apart.

export const OUTPUT_FORMATS = ['text', 'md', 'json', 'sarif', 'html', 'github', 'junit', 'codequality', 'csv', 'checkstyle', 'sonarqube', 'azure', 'teamcity'] as const;

export type OutputFormat = (typeof OUTPUT_FORMATS)[number];

export const isOutputFormat = (value: string): value is OutputFormat => (OUTPUT_FORMATS as readonly string[]).includes(value);

/** `a, b, c or d`, for error messages. */
export const formatChoices = (): string => `${OUTPUT_FORMATS.slice(0, -1).join(', ')} or ${OUTPUT_FORMATS[OUTPUT_FORMATS.length - 1]}`;

/** Formats that people read in a terminal or paste into a comment; every other format is parsed by a tool. */
const READABLE: readonly OutputFormat[] = ['text', 'md'];

/** True when stdout must stay parseable, so diagnostics and diffs belong on stderr. */
export const isMachineFormat = (format: OutputFormat): boolean => !READABLE.includes(format);
