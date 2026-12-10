/** Keep a readable preview of long descriptions, preserving all remaining text. */
export function splitSettingHelp(description: string): { summary: string; details: string } {
  if (description.length <= 200) return { summary: description, details: "" };
  const sentences = /[.!?]\s+(?=[A-Z])/g;
  for (const match of description.matchAll(sentences)) {
    const end = match.index + 1;
    const prefix = description.slice(0, end);
    if (/\b(?:e\.g|i\.e|etc|vs|mr|mrs|dr)\.$/i.test(prefix) || /\b[A-Z]\.$/.test(prefix)) continue;
    return { summary: prefix, details: description.slice(end).trimStart() };
  }
  const end = description.lastIndexOf(" ", 200);
  if (end < 1) return { summary: description, details: "" };
  return { summary: description.slice(0, end), details: description.slice(end).trimStart() };
}
