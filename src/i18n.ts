import { setLocale } from "nook-ai-core/i18n";
import { en } from "./en";
export type Lang = "zh" | "en";
export type Language = "system" | Lang;
let lang: Lang = "zh";
// Chinese systems get Chinese; every other system language gets English.
export const systemLang = (): Lang =>
  /^zh\b/i.test(navigator.languages?.[0] || navigator.language || "")
    ? "zh"
    : "en";
export function setLanguage(pref: Language | undefined) {
  lang = !pref || pref === "system" ? systemLang() : pref;
  document.documentElement.lang = lang === "zh" ? "zh-CN" : "en";
  document.title = lang === "zh" ? "Nook · 间白" : "Nook";
  return lang;
}
export const current = () => lang;
export const pick = (zh: string, en: string) => (lang === "zh" ? zh : en);
export const locale = () => (lang === "zh" ? "zh-CN" : "en-US");
// Chinese source text is the key, so untranslated text stays readable.
export function t(text: string, vars?: Record<string, string | number>) {
  const s = lang === "en" ? (en[text] ?? text) : text;
  return vars ? s.replace(/\{(\w+)\}/g, (_, k: string) => String(vars[k])) : s;
}
// English counts take a plural noun: n("{n} 项", 3) -> "3 items".
export function n(text: string, count: number) {
  const plural = lang === "en" && count !== 1 ? en[text + "#"] : undefined;
  return t(plural ? text + "#" : text, { n: count });
}

setLocale(current, t);
