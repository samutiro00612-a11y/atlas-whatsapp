import { Resolver } from "node:dns/promises";
import { get as httpGet } from "node:http";
import { get as httpsGet } from "node:https";
import { isIP } from "node:net";
import { checkServerIdentity } from "node:tls";

export function publicUrl(value: string): URL {
  let url: URL;
  try { url = new URL(value); }
  catch { throw new Error("Informe um endereço completo com https:// ou http://."); }
  if (!["https:", "http:"].includes(url.protocol) || url.username || url.password ||
      url.port || !url.hostname.includes(".") || url.hostname.endsWith(".local") ||
      url.hostname.endsWith(".localhost") || [...url.searchParams.keys()].some((key) =>
        /(?:token|secret|password|senha|signature|credential|api.?key|session|auth|^code$)/i.test(key))) {
    throw new Error("Use um endereço público sem credenciais, tokens ou portas alternativas.");
  }
  url.hash = "";
  return url;
}

export function publicIPv4(ip: string): boolean {
  if (isIP(ip) !== 4) return false;
  const [a = 0, b = 0, c = 0] = ip.split(".").map(Number);
  return a > 0 && a < 224 && ![10, 127, 169].includes(a) &&
    !(a === 100 && b >= 64 && b < 128) && !(a === 172 && b >= 16 && b <= 31) &&
    !(a === 192 && (b === 0 || b === 168 || (b === 88 && c === 99))) &&
    !(a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) &&
    !(a === 203 && b === 0 && c === 113);
}

const maxBytes = 256 * 1024;

export async function fetchPublicPage(raw: string): Promise<{ url: URL; body: string }> {
  const signal = AbortSignal.timeout(10_000);
  let url = publicUrl(raw);
  for (let hop = 0; hop < 4; hop++) {
    signal.throwIfAborted();
    const resolver = new Resolver({ timeout: 1500, tries: 1 });
    const cancel = () => resolver.cancel();
    signal.addEventListener("abort", cancel, { once: true });
    let addresses: string[];
    try { addresses = isIP(url.hostname) ? [url.hostname] : await resolver.resolve4(url.hostname); }
    catch { throw new Error("Não consegui encontrar o endereço público deste site."); }
    finally { signal.removeEventListener("abort", cancel); }
    const address = addresses[0];
    if (!address || !addresses.every(publicIPv4)) throw new Error("O endereço não pertence à internet pública.");
    const page = await new Promise<{ redirect?: string; body?: string }>((resolve, reject) => {
      const client = url.protocol === "https:" ? httpsGet : httpGet;
      const request = client({
        hostname: address, path: url.pathname + url.search, agent: false, signal,
        ...(url.protocol === "https:" ? { servername: isIP(url.hostname) ? undefined : url.hostname,
          checkServerIdentity: (_host: string, cert: Parameters<typeof checkServerIdentity>[1]) => checkServerIdentity(url.hostname, cert) } : {}),
        headers: { Host: url.host, "User-Agent": "AtlasSearch/1.0", Accept: "text/html,text/plain", "Accept-Encoding": "identity" }
      }, (response) => {
        response.on("error", reject);
        if ([301, 302, 303, 307, 308].includes(response.statusCode ?? 0) && response.headers.location) {
          resolve({ redirect: response.headers.location });
          response.destroy();
          return;
        }
        if (response.statusCode !== 200 || !/^(?:text\/(?:html|plain)|application\/xhtml\+xml)(?:;|$)/i.test(response.headers["content-type"] ?? "") ||
            !["", "identity"].includes(response.headers["content-encoding"] ?? "")) {
          reject(new Error("O site não retornou uma página de texto acessível."));
          response.destroy();
          return;
        }
        const chunks: Buffer[] = [];
        let bytes = 0;
        response.on("data", (chunk: Buffer) => {
          const remaining = maxBytes - bytes;
          if (remaining > 0) chunks.push(chunk.subarray(0, remaining));
          bytes += chunk.length;
          if (bytes >= maxBytes) {
            resolve({ body: Buffer.concat(chunks).toString("utf8") });
            response.destroy();
          }
        });
        response.on("end", () => resolve({ body: Buffer.concat(chunks).toString("utf8") }));
        response.on("aborted", () => reject(new Error("A leitura do site foi interrompida.")));
      });
      request.on("error", reject);
    });
    if (page.body !== undefined) return { url, body: page.body };
    url = publicUrl(new URL(page.redirect!, url).href);
  }
  throw new Error("O site retornou redirecionamentos demais.");
}
