import { readFileSync, mkdirSync, writeFileSync, renameSync } from "node:fs";
import { join } from "node:path";

export type Identity = {
  mode: "legacy" | "business";
  bot: string;
  owner?: string;
  administrators: string[];
};
const file = join(process.cwd(),"data","atlas-identity.json");
export function phone(value: unknown) {
  if (typeof value !== "string" || !/^[+\d ()-]+$/u.test(value)) return;
  const digits = value.replace(/\D/gu,"");
  return /^\d{10,15}$/u.test(digits) ? digits : undefined;
}
export function loadIdentity(): Identity | undefined {
  let value: Identity;
  try { value = JSON.parse(readFileSync(file,"utf8")); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
  const bot = phone(value.bot);
  if (!["legacy","business"].includes(value.mode) || !bot) {
    throw new Error("Configure o número esperado do Atlas.");
  }
  const owner = phone(value.owner);
  const validOwner = owner && !phoneAliases(bot).includes(owner) ? owner : undefined;
  const administrators = Array.isArray(value.administrators) ? value.administrators.map(phone)
    .filter((number): number is string => !!number && !phoneAliases(bot).includes(number) && (!validOwner || !phoneAliases(validOwner).includes(number))) : [];
  return {mode:value.mode,bot,owner:validOwner,administrators:[...new Set(administrators)]};
}

export function phoneAliases(number: string) {
  const mobile = /^(55\d{2})9([6-9]\d{7})$/u.exec(number);
  const short = /^(55\d{2})([6-9]\d{7})$/u.exec(number);
  return mobile ? [number, mobile[1] + mobile[2]] : short ? [number, short[1] + "9" + short[2]] : [number];
}

export function assessBusinessPhone(expected: string, jid: string, resolvedPn?: string | null) {
  const direct = /^(\d+)(?::\d+)?@s\.whatsapp\.net$/u;
  const candidate = direct.exec(jid)?.[1] ?? direct.exec(resolvedPn ?? "")?.[1];
  if (!candidate) return { status:"pending" } as const;
  return {status:phoneAliases(expected).includes(candidate) ? "verified" : "mismatch",phone:candidate} as const;
}

export const businessSession = loadIdentity()?.mode === "business";
export const identityData = businessSession ? "-business" : "";
export function updateIdentity(mode: unknown, administrators: unknown) {
  const current = loadIdentity();
  if (!current) throw new Error("Identidade Business indisponível.");
  if (mode !== "legacy" && mode !== "business") throw new Error("Modo de sessão inválido.");
  if (!Array.isArray(administrators) || administrators.length > 20) throw new Error("Informe até 20 números de administradores.");
  const normalized = administrators.map(phone);
  if (normalized.some(value => !value || phoneAliases(current.bot).includes(value) || (current.owner && phoneAliases(current.owner).includes(value)))) {
    throw new Error("Use números completos e distintos do bot e do proprietário.");
  }
  const next: Identity = {...current,mode,administrators:[...new Set(normalized as string[])]};
  mkdirSync(join(process.cwd(),"data"),{recursive:true});
  const temporary = file + "." + crypto.randomUUID();
  writeFileSync(temporary,JSON.stringify(next,null,2),{flag:"wx",mode:0o600});
  renameSync(temporary,file);
  return next;
}
