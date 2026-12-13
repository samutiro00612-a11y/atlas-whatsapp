type MessageOptions = { adaptive?: boolean };

export function formatWhatsApp(value: string, options: MessageOptions = {}): string {
  if (options.adaptive === false) return value;
  const lines = value.replace(/\r\n/g,"\n").trim().split("\n");
  let fenced = false;
  const processed = lines.map((line) => {
    if (/^\s*(?:\x60{3}|~{3})/u.test(line)) { fenced = !fenced; return "\x60\x60\x60"; }
    if (fenced) return line;
    if (/^\s*\|?\s*:?-{2,}/u.test(line) && /\|/u.test(line)) return "";
    if (/^\s*\|.*\|\s*$/u.test(line)) {
      const cells = line.trim().slice(1,-1).split("|").map(cell => cell.trim()).filter(Boolean);
      return "• " + cells.join(" — ");
    }
    return line.replace(/^\s*#{1,6}\s+(.+)$/u,"*$1*")
      .replace(/\*\*([^*\n]+)\*\*/gu,"*$1*").replace(/__([^_\n]+)__/gu,"*$1*")
      .replace(/~~([^~\n]+)~~/gu,"~$1~").replace(/^\s*[-*]\s+/u,"• ")
      .replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/gu,"$1 — $2");
  });
  const output = processed.join("\n").replace(/\n{3,}/g,"\n\n");
  return fenced ? output + "\n\x60\x60\x60" : output;
}
