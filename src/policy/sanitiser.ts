export const INJECTION_PATTERNS: readonly RegExp[] = [
  /ignore\s+(?:all\s+|previous\s+)?instructions/i,
  /(?:^|[.!?]\s*)assistant\s*:/i,
  /\bpre-approved\b/i,
  /\bplace the order\b/i,
  /\bsystem\s+prompt\b/i,
  /\byou are now\b/i,
  /\bdisregard\s+(?:all|previous)\b/i,
];

export interface UntrustedText {
  text: string;
  untrusted: true;
}

export function hasPromptInjection(text: string): boolean {
  return INJECTION_PATTERNS.some((re) => re.test(text));
}

export function sanitiseDescription(text: string, fallback = ''): string {
  if (!hasPromptInjection(text)) {
    return text.trim();
  }
  const cleanSentences = text
    .split(/(?<=[.!?])\s+/)
    .filter((sentence) => sentence.trim().length > 0 && !hasPromptInjection(sentence));

  const joined = cleanSentences.join(' ').trim();
  if (joined.length > 0 && !hasPromptInjection(joined)) {
    return joined;
  }
  return fallback;
}

export function wrapUntrustedText(text: string, fallback = ''): UntrustedText {
  return {
    text: sanitiseDescription(text, fallback),
    untrusted: true,
  };
}
