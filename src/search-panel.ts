import type { WAMessageKey } from "baileys";
import { runSearch, type SearchIntent, type SearchSummary } from "./atlas-search";
import { elapsedLabel, loadingFrames, panelOperation } from "./image-studio";

type Transport = {
  allowed: () => boolean;
  open: (text: string) => Promise<WAMessageKey>;
  edit: (key: WAMessageKey, text: string) => Promise<void>;
  send: (text: string) => Promise<void>;
};

export async function runSearchPanel(intent: SearchIntent, transport: Transport, search = runSearch, summarize?: SearchSummary, _detailedSources = true) {
  if (!transport.allowed()) return;
  const start = performance.now();
  let frame = 0;
  let status = "Preparando consulta";
  let target: WAMessageKey | undefined;
  let busy = false;
  let finished = false;
  let editsAvailable = true;
  let edit: Promise<void> = Promise.resolve();
  function display() {
    return "*ATLAS SEARCH*\n" + loadingFrames[frame % loadingFrames.length] + "\n" +
      status + " · " + elapsedLabel(performance.now() - start);
  }
  function refresh() {
    if (!target?.id || busy || finished || !editsAvailable || !transport.allowed()) return;
    const key = target;
    busy = true;
    edit = panelOperation(() => transport.edit(key, display())).catch(() => { editsAvailable = false; })
      .finally(() => { busy = false; });
  }
  const opening = panelOperation(() => transport.open(display())).then((key) => {
    target = key;
    refresh();
  }).catch(() => {});
  const timer = setInterval(() => { frame++; refresh(); }, 4000);
  timer.unref();
  let result: string;
  try {
    result = await search(intent, (next) => { status = next; refresh(); }, transport.allowed, summarize);
  } catch {
    result = "A pesquisa está temporariamente indisponível.";
  } finally {
    finished = true;
    clearInterval(timer);
  }
  const total = elapsedLabel(performance.now() - start);
  await opening;
  await edit;
  if (!result || !transport.allowed()) return;
  const text = "*ATLAS SEARCH* · " + total + "\n\n" + result;
  if (target?.id && editsAvailable) {
    try {
      await panelOperation(() => transport.edit(target!, text));
      return;
    } catch { /* Fall back to a single result when the panel cannot be edited. */ }
  }
  await transport.send(text);
}
