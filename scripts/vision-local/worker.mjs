import { fileURLToPath } from "node:url";




const [task, format] = process.argv.slice(2);
const chunks = [];
let size = 0;
for await (const chunk of process.stdin) {
  size += chunk.length;
  if (size > 8 * 1024 * 1024) process.exit(2);
  chunks.push(chunk);
}
const bytes = Buffer.concat(chunks);
const maxText = 60_000;
async function preview(bytes) {
  const { createCanvas, loadImage } = await import("@napi-rs/canvas");
  const image = await loadImage(bytes);
  const scale = Math.min(1, 2048 / Math.max(image.width, image.height));
  const canvas = createCanvas(Math.max(1,Math.round(image.width*scale)), Math.max(1,Math.round(image.height*scale)));
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#fff";
  ctx.fillRect(0,0,canvas.width,canvas.height);
  ctx.drawImage(image,0,0,canvas.width,canvas.height);
  return canvas.toBuffer("image/jpeg", 85).toString("base64");
}

async function ocr(image) {
  const { createWorker } = await import("tesseract.js");
  const langPath = fileURLToPath(new URL("./node_modules/.atlas-tessdata",import.meta.url));
  const worker = await createWorker("por+eng", 1, { langPath, gzip: true, cacheMethod: "none" });
  try { return (await worker.recognize(image)).data.text; }
  finally { await worker.terminate(); }
}

async function pdf() {
  const { getDocumentProxy, renderPageAsImage } = await import("unpdf");
  const doc = await getDocumentProxy(new Uint8Array(bytes), { isEvalSupported: false, useSystemFonts: false, disableFontFace: true });
  try {
    let text = "";
    let scanned = 0;
    const limit = Math.min(40, doc.numPages);
    for (let i = 1; i <= limit && text.length < maxText; i++) {
      const page = await doc.getPage(i);
      try {
        const content = await page.getTextContent();
        let line = content.items.map(item => "str" in item ? item.str + (item.hasEOL ? "\n" : " ") : "").join("").trim();
        if (!line && scanned < 3) {
          scanned++;
          const width = page.getViewport({ scale: 1 }).width;
          const height = page.getViewport({ scale: 1 }).height;
          if (width > 0 && height > 0) {
            try {
              const scale = Math.min(2, 1400 / Math.max(width, height));
              const raster = await renderPageAsImage(doc, i, { scale, canvasImport: () => import("@napi-rs/canvas") });
              line = await ocr(Buffer.from(raster));
            } catch {}
          }
        }
        if (line.trim()) text += "\nPágina " + i + "\n" + line + "\n";
      } finally { page.cleanup(); }
    }
    return text && doc.numPages > limit ? text + "\nExtração limitada às primeiras " + limit + " páginas." : text;
  } finally { await doc.cleanup(); }
}

async function docx() {
  const { unzipSync } = await import("fflate");
  const files = unzipSync(bytes, { filter: file =>
    file.name === "word/document.xml" && file.originalSize <= 3 * 1024 * 1024 });
  const xml = files["word/document.xml"];
  if (!xml) throw Error("DOCX inválido.");
  const entities = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
  return Buffer.from(xml).toString("utf8").replace(/<\/w:p>/gu, "\n")
    .replace(/<w:tab\b[^>]*\/>/gu,"\t").replace(/<[^>]*>/gu,"")
    .replace(/&(amp|lt|gt|quot|apos);/gu, (_, key) => entities[key]);
}

function plain() {
  const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  if (text.includes("\0")) throw Error("Formato textual inválido.");
  if (format === "json") JSON.parse(text);
  return text;
}

try {
  let image = bytes;
  if (task === "selftest") {
    const { createCanvas } = await import("@napi-rs/canvas");
    const canvas = createCanvas(660,150);
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#fff";
    ctx.fillRect(0,0,660,150);
    ctx.fillStyle = "#111";
    ctx.font = "bold 45px Arial";
    ctx.fillText("ATLAS OCR 2026", 25,95);
    image = canvas.toBuffer("image/png");
  }
  const result = task === "preview" ? await preview(bytes) : task === "ocr" || task === "selftest" ? await ocr(image) :
    format === "pdf" ? await pdf() : format === "docx" ? await docx() : plain();
  const text = result.trim();
  process.stdout.write(task !== "preview" && text.length > maxText ? text.slice(0, maxText - 50) + "\nExtração limitada a 60 mil caracteres." : text);
} catch (error) {

  process.exitCode = 2;
}
