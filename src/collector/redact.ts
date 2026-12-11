const REDACTED = '[redacted]';

const SECRET_PATTERNS: RegExp[] = [
  /\borca:\/\/pair\?[^\s"'<>)\]]+/gi,
  /\bBearer\s+[A-Za-z0-9._~+/=-]+/gi,
  /\beyJ[A-Za-z0-9_-]*\.eyJ[A-Za-z0-9_-]*\.[A-Za-z0-9_-]*\b/g,
  /\bgithub_pat_[A-Za-z0-9_]+\b/g,
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9_]+\b/g,
  /\bsk-(?:ant-|proj-)?[A-Za-z0-9][A-Za-z0-9_-]*\b/g,
  /\bxox[abprs]-[A-Za-z0-9-]+\b/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /(?<![A-Za-z0-9])[0-9a-fA-F]{32,}(?![A-Za-z0-9])/g,
];

function hasLettersAndDigits(value: string): boolean {
  return /[A-Za-z]/.test(value) && /\d/.test(value);
}

function looksLikePath(value: string): boolean {
  return value.startsWith('/') || /^[A-Za-z]:[\\/]/.test(value) || value.includes('\\') || (value.match(/\//g)?.length ?? 0) >= 2;
}

function redactBase64Like(text: string): string {
  const withoutUrlSafeRuns = text.replace(/(?<![A-Za-z0-9_-])[A-Za-z0-9_-]{40,}(?![A-Za-z0-9_-])/g, (candidate) => {
    if (!hasLettersAndDigits(candidate)) {
      return candidate;
    }
    return REDACTED;
  });

  return withoutUrlSafeRuns.replace(/(?<![A-Za-z0-9+/])[A-Za-z0-9+/]{40,}={0,2}(?![A-Za-z0-9+/=])/g, (candidate) => {
    if (!hasLettersAndDigits(candidate) || looksLikePath(candidate)) {
      return candidate;
    }
    if (candidate.includes('/') && !candidate.includes('+') && !candidate.endsWith('=')) {
      return candidate;
    }
    return REDACTED;
  });
}

export function redact(text: string | null | undefined): string {
  if (!text) {
    return '';
  }

  let output = text;
  for (const pattern of SECRET_PATTERNS) {
    output = output.replace(pattern, REDACTED);
  }
  return redactBase64Like(output);
}
