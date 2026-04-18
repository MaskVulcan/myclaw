export type RecallLineAnchor = {
  path: string;
  from?: number;
  lines?: number;
};

export function stripRecallPathAnchor(value: string): string {
  const trimmed = value
    .trim()
    .replace(/\\/g, "/")
    .replace(/^\.\/+/u, "");
  const hashIndex = trimmed.indexOf("#");
  return hashIndex >= 0 ? trimmed.slice(0, hashIndex) : trimmed;
}

export function normalizeRecallPath(value: string): string {
  return stripRecallPathAnchor(value);
}

export function parseRecallLineAnchor(value: string): RecallLineAnchor {
  const trimmed = value
    .trim()
    .replace(/\\/g, "/")
    .replace(/^\.\/+/u, "");
  const hashIndex = trimmed.indexOf("#");
  if (hashIndex < 0) {
    return { path: trimmed };
  }
  const path = trimmed.slice(0, hashIndex);
  const anchor = trimmed.slice(hashIndex + 1).trim();
  const match = /^L(\d+)(?:-L(\d+))?$/iu.exec(anchor);
  if (!match) {
    return { path };
  }
  const start = Number(match[1]);
  const end = Number(match[2] ?? match[1]);
  if (!Number.isInteger(start) || !Number.isInteger(end) || start <= 0 || end < start) {
    return { path };
  }
  return {
    path,
    from: start,
    lines: Math.max(1, end - start + 1),
  };
}
