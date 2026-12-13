const dateTime = /^\[?(\d{1,4}[./-]\d{1,2}[./-]\d{1,4}),?\s+(\d{1,2}:\d{2}(?::\d{2})?)(?:\s*(a\.?\s*m\.?|p\.?\s*m\.?))?\]?(?:\s*[-–—]\s*|\s+)(.*)$/iu;
const omitted = /^(?:[<[]\s*)?(?:(?:m[ií]dia|imagem|v[ií]deo|[áa]udio|figurinha|documento|contato|localiza[çc][ãa]o|gif|sticker|media|image|video|audio|document)\s+(?:ocult[oa]s?|omitid[oa]s?|omitted|indispon[ií]vel)|(?:esta mensagem|mensagem) (?:foi )?apagada|voc[eê] apagou esta mensagem|this message was deleted|you deleted this message|mensagem exclu[ií]da)(?:\s*[>\]])?[.!]?$/iu;
const system = /^(?:as mensagens e (?:as )?(?:chamadas|ligações)|messages and calls|you were added|voc[eê] (?:foi adicionad[oa]|entrou usando)|.+ (?:adicionou|removeu|saiu do grupo|mudou (?:o nome|a imagem|a descrição)|criou o grupo|entrou usando|joined using|changed the group|left the group|was added)|.+ (?:alterou|mudou) (?:seu )?(?:código de segurança|número de telefone))/iu;
const studio = /^\s*[*_~]*ATLAS (?:IMAGE STUDIO|SEARCH|GUARDIAN)\b/iu;

export type ExportedTurn = { author: string; at: number; text: string; bot: boolean };
type Outgoing = { timestampISO: string; text: string; role: string; manualOutbound?: boolean };

export function hasWhatsAppHeaders(raw: string) {
  return raw.split(/\r?\n/u, 100).some(line => dateTime.test(cleanLine(line)));
}

function cleanLine(line: string) {
  return line.replace(/[\uFEFF\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu, "");
}

function timeOf(match: RegExpExecArray, monthFirst: boolean) {
  const parts = match[1].split(/[./-]/u);
  const nums = parts.map(Number);
  const [year, month, day] = parts[0].length === 4 ? nums :
    [nums[2] < 100 ? 2000 + nums[2] : nums[2], nums[monthFirst ? 0 : 1], nums[monthFirst ? 1 : 0]];
  const [hours, minutes, seconds = 0] = match[2].split(":").map(Number);
  const meridiem = match[3]?.[0].toLowerCase();
  if (month < 1 || month > 12 || day < 1 || day > 31 || minutes > 59 || seconds > 59 ||
      (meridiem ? hours < 1 || hours > 12 : hours > 23)) return;
  const time = new Date(Date.UTC(year, month - 1, day, meridiem ? hours % 12 + (meridiem === "p" ? 12 : 0) : hours, minutes, seconds));
  if (time.getUTCMonth() === month - 1 && time.getUTCDate() === day) return time.getTime();
}

function normalized(text: string) {
  return cleanLine(text).normalize("NFC").replace(/\s+/gu, " ").trim();
}

export function parseWhatsAppExport(raw: string, maxTurns: number, botName = "Atlas", history: Outgoing[] = []) {
  const lines = raw.split(/\r?\n/u);
  const dates = lines.flatMap(line => {
    const match = dateTime.exec(cleanLine(line));
    return match ? [match] : [];
  });
  const layout = (monthFirst: boolean) => {
    let invalid = 0, backwards = 0, first = Infinity, last = -Infinity, previous = -Infinity;
    for (const match of dates) {
      const at = timeOf(match, monthFirst);
      if (at === undefined) { invalid++; continue; }
      if (at < previous) backwards++;
      previous = at;
      first = Math.min(first, at);
      last = Math.max(last, at);
    }
    return { invalid, backwards, span: last - first };
  };
  const dayFirstLayout = layout(false);
  const monthFirstLayout = layout(true);
  const compactCommaDate = dates.some(match => /^(?:\d\/\d{1,2}|\d{1,2}\/\d)\/\d{2}$/u.test(match[1]) &&
    match[0].startsWith(match[1] + ","));
  const monthFirst = monthFirstLayout.invalid < dayFirstLayout.invalid ||
    (monthFirstLayout.invalid === dayFirstLayout.invalid && (monthFirstLayout.backwards < dayFirstLayout.backwards ||
      (monthFirstLayout.backwards === dayFirstLayout.backwards && (monthFirstLayout.span < dayFirstLayout.span || (monthFirstLayout.span === dayFirstLayout.span && compactCommaDate)))));
  const botAliases = new Set(["atlas", "atlas ai", botName.normalize("NFC").trim().toLowerCase()]);
  const sent = new Map<string, number[]>();
  for (const row of history) {
    if (row.role !== "outgoing" || row.manualOutbound) continue;
    const key = normalized(row.text);
    const at = Date.parse(row.timestampISO);
    if (!key || !Number.isFinite(at)) continue;
    const existing = sent.get(key) ?? [];
    existing.push(at);
    sent.set(key, existing);
  }
  const turns: ExportedTurn[] = [];
  const participants = new Map<string, { name: string; count: number; bot: boolean; excluded: number }>();
  let oldest = Infinity;
  let latest = -Infinity;
  let skipped = 0;
  let current: ExportedTurn | undefined;
  let limitReached = false;
  function flush() {
    if (!current) return;
    const turn = current;
    current = undefined;
    oldest = Math.min(oldest, turn.at);
    latest = Math.max(latest, turn.at);
    const key = normalized(turn.text);
    const info = participants.get(turn.author) ?? { name: turn.author, count: 0, bot: turn.bot, excluded: 0 };
    participants.set(turn.author, info);
    if (!key || omitted.test(key) || /\(arquivo anexado\)$/iu.test(key) || /\(file attached\)$/iu.test(key)) { skipped++; return; }
    // TXT exports timestamps in the phone's local time. Match confirmed outgoing history
    // against UTC and Bahia time, allowing for exports with only minute precision.
    const match = sent.get(key)?.some(at => Math.abs(at - turn.at) < 90_000 || Math.abs(at - turn.at - 10_800_000) < 90_000);
    if (turn.bot || studio.test(key) || match) { info.excluded++; skipped++; return; }
    info.count++;
    if (turns.length < maxTurns) turns.push(turn);
    else limitReached = true;
  }
  for (const rawLine of lines) {
    const line = cleanLine(rawLine);
    const match = dateTime.exec(line);
    if (!match) {
      if (current && current.text.length < 6000) current.text += "\n" + line.slice(0, Math.max(0, 5999 - current.text.length));
      continue;
    }
    flush();
    const at = timeOf(match, monthFirst);
    const payload = match[4];
    const entry = /^(.{1,160}?):\s+(.*)$/u.exec(payload);
    if (at === undefined || !entry || system.test(entry[1])) { skipped++; continue; }
    const author = entry[1].trim().normalize("NFC");
    if (!author) { skipped++; continue; }
    current = { author, at, text: entry[2].slice(0, 6000), bot: botAliases.has(author.toLowerCase()) };
  }
  flush();
  if (!participants.size) throw new Error("O TXT não contém mensagens com datas e participantes reconhecíveis. Exporte a conversa pelo menu do WhatsApp, sem mídia.");
  return { turns, participants: [...participants.values()], skipped, limitReached,
    firstDate: new Date(oldest).toISOString().slice(0, 10), lastDate: new Date(latest).toISOString().slice(0, 10) };
}
