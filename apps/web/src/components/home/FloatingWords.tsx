/**
 * Everyday words from many languages, fading in and out as faint background
 * texture. They never land on the controls or the globe: elements inside
 * the same positioned container marked `data-words-avoid` are kept clear,
 * and so is the circle of the one marked `data-words-globe`.
 */
import { useEffect, useRef } from "react";

const WORDS: Record<string, string[]> = {
  es: ["Hola", "Gracias", "Amigo", "Buenos días", "Por favor", "Salud", "Vamos"],
  fr: ["Bonjour", "Merci", "Bienvenue", "Bon voyage", "Enchanté", "À bientôt"],
  de: ["Hallo", "Danke", "Willkommen", "Prost", "Guten Morgen", "Freund"],
  it: ["Ciao", "Grazie", "Bellissimo", "Prego", "Andiamo", "Buongiorno"],
  pt: ["Olá", "Obrigado", "Saudade", "Tudo bem?", "Bem-vindo"],
  nl: ["Dank je", "Gezellig"],
  ja: ["こんにちは", "ありがとう", "ようこそ", "おはよう", "友達", "いただきます"],
  zh: ["你好", "谢谢", "欢迎", "朋友", "加油"],
  ko: ["안녕하세요", "감사합니다", "사랑해", "환영합니다", "화이팅"],
  ar: ["مرحبا", "شكرا", "أهلاً وسهلاً", "صديق"],
  fa: ["سلام", "ممنون"],
  hi: ["नमस्ते", "धन्यवाद", "स्वागत है", "दोस्त"],
  ru: ["Привет", "Спасибо", "Добро пожаловать", "Друг"],
  tr: ["Merhaba", "Teşekkürler", "Hoş geldiniz"],
  el: ["Γεια σου", "Ευχαριστώ", "Καλημέρα"],
  he: ["שלום", "תודה"],
  sw: ["Jambo", "Asante", "Karibu", "Hakuna matata"],
  vi: ["Xin chào", "Cảm ơn"],
  th: ["สวัสดี", "ขอบคุณ"],
  sv: ["Hej", "Tack", "Fika"],
  da: ["Hygge"],
  fi: ["Kiitos"],
  pl: ["Cześć", "Dziękuję"],
  id: ["Selamat datang", "Terima kasih"],
  tl: ["Kumusta", "Salamat"],
  zu: ["Sawubona", "Ngiyabonga"],
  ga: ["Dia dhuit", "Sláinte"],
  haw: ["Aloha", "Mahalo"],
};
const WORD_LIST: [string, string][] = Object.entries(WORDS).flatMap(([lang, list]) => list.map((w) => [w, lang] as [string, string]));

interface Box {
  l: number;
  t: number;
  r: number;
  b: number;
}
type WordEl = HTMLSpanElement & { _box: Box; _c: { x: number; y: number } };

export function FloatingWords() {
  const layerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const layer = layerRef.current;
    const app = layer?.parentElement;
    if (!layer || !app) return;
    const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;
    const live = new Set<WordEl>();
    const recent: { x: number; y: number }[] = []; // centres of the last few words, so new ones land elsewhere
    let deck: [string, string][] = [];
    const nextWord = () => {
      if (!deck.length) deck = WORD_LIST.slice().sort(() => Math.random() - 0.5);
      return deck.pop()!;
    };

    // Areas the words must stay out of, in container coordinates.
    const blocked = () => {
      const a = app.getBoundingClientRect();
      const pad = 18;
      const rects: Box[] = [];
      app.querySelectorAll<HTMLElement>("[data-words-avoid]").forEach((el) => {
        if (el.hidden || !el.offsetParent) return;
        const r = el.getBoundingClientRect();
        rects.push({ l: r.left - a.left - pad, t: r.top - a.top - pad, r: r.right - a.left + pad, b: r.bottom - a.top + pad });
      });
      live.forEach((w) => rects.push(w._box));
      const globe = app.querySelector<HTMLElement>("[data-words-globe]")?.getBoundingClientRect();
      const circle = globe
        ? {
            x: globe.left - a.left + globe.width / 2,
            y: globe.top - a.top + globe.height / 2 - 4,
            r: Math.min(globe.width * 0.42, globe.height * 0.45) + 30,
          }
        : null;
      return { rects, circle };
    };
    const hits = (b: Box, { rects, circle }: ReturnType<typeof blocked>) => {
      if (rects.some((o) => b.l < o.r && b.r > o.l && b.t < o.b && b.b > o.t)) return true;
      if (!circle) return false;
      const nx = Math.max(b.l, Math.min(circle.x, b.r));
      const ny = Math.max(b.t, Math.min(circle.y, b.b));
      return Math.hypot(nx - circle.x, ny - circle.y) < circle.r;
    };

    /** startAt: fraction of the word's life already elapsed (staggers the first frame). */
    const spawn = (startAt = 0) => {
      const [word, lang] = nextWord();
      const el = document.createElement("span") as WordEl;
      el.className = "floating-word";
      el.lang = lang;
      el.textContent = word;
      const size = 18 + Math.round(Math.random() * 8); // 18–26px
      el.style.fontSize = `${size}px`;
      layer.appendChild(el);
      const w = el.offsetWidth;
      const h = el.offsetHeight;
      const W = app.clientWidth;
      const H = app.clientHeight;
      const avoid = blocked();

      // Best of many: among free spots, take the one farthest from recent and current words.
      const others = recent.concat([...live].map((x) => x._c));
      let best: { x: number; y: number; b: Box; c: { x: number; y: number } } | null = null;
      let bestD = -1;
      for (let i = 0; i < 60; i++) {
        const x = 12 + Math.random() * (W - w - 24);
        const y = 60 + Math.random() * (H - h - 80);
        const b = { l: x - 12, t: y - 12, r: x + w + 12, b: y + h + 12 };
        if (x < 0 || hits(b, avoid)) continue;
        const c = { x: x + w / 2, y: y + h / 2 };
        const d = others.length ? Math.min(...others.map((o) => Math.hypot(o.x - c.x, o.y - c.y))) : Infinity;
        if (d > bestD) {
          bestD = d;
          best = { x, y, b, c };
        }
      }
      if (!best) {
        el.remove(); // no free spot right now; the next tick tries again
        return;
      }

      el.style.left = `${best.x}px`;
      el.style.top = `${best.y}px`;
      el._box = best.b;
      el._c = best.c;
      live.add(el);
      recent.push(best.c);
      if (recent.length > 10) recent.shift();

      const peak = 0.2 + ((size - 18) / 8) * 0.12; // larger words a touch brighter
      const life = 6000 + Math.random() * 2500; // 6–8.5 s from fade-in to gone
      const drift = reduceMotion ? 0 : 6;
      el.animate(
        [
          { opacity: 0, transform: `translateY(${drift}px)` },
          { opacity: peak, offset: 0.25 },
          { opacity: peak, offset: 0.7 },
          { opacity: 0, transform: `translateY(${-drift}px)` },
        ],
        { duration: life, delay: -startAt * life, easing: "ease-in-out", fill: "forwards" },
      ).onfinish = () => {
        live.delete(el);
        el.remove();
      };
    };

    // Endless: a new word roughly every 0.8 s, so one is always fading in while another fades out.
    const maxLive = () => (app.clientWidth < 720 ? 5 : 9);
    const n = maxLive();
    for (let i = 0; i < n; i++) spawn(i / n);
    const timer = setInterval(() => {
      if (!document.hidden && live.size < maxLive()) spawn();
    }, 800);

    return () => {
      clearInterval(timer);
      live.forEach((el) => el.remove());
      live.clear();
    };
  }, []);

  return <div ref={layerRef} aria-hidden className="pointer-events-none absolute inset-0 z-0 overflow-hidden" />;
}
