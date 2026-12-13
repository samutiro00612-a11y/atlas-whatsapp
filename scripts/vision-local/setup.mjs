import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { copyFile, mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const folder = fileURLToPath(new URL("./node_modules/.atlas-tessdata", import.meta.url));
await mkdir(folder,{recursive:true});
for (const code of ["por","eng"]) {
  const pkg = require("@tesseract.js-data/" + code);
  await copyFile(join(dirname(pkg.langPath),"4.0.0_best_int",code+".traineddata.gz"),join(folder,code+".traineddata.gz"));
}
