import type { DesignNode, DesignNodeContent } from "@/lib/canvas/design-node";

export type BillingRowFixture = {
  id: string;
  invoiceId: string;
  customer: string;
  longCustomer: string;
  email: string;
  plan: string;
  amount: string;
  status: string;
  date: string;
};

export type FixtureGenerator = {
  nextFloat: () => number;
  name: () => string;
  longName: () => string;
  email: () => string;
  amount: () => string;
  date: () => string;
  billingRow: (index: number) => BillingRowFixture;
};

/** Deterministic mulberry32 PRNG. */
function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const FIRST_NAMES = [
  "Elena",
  "Kenji",
  "Amara",
  "Soren",
  "Priya",
  "Mateo",
  "Nadia",
  "Henrik",
  "Mei-Ling",
  "Tariq",
  "Camille",
  "Chiara",
] as const;

const LAST_NAMES = [
  "Morales",
  "Takahashi",
  "Okafor",
  "Lindqvist",
  "Subramanian",
  "Alvarez",
  "Benali",
  "Solberg",
  "Chatterjee",
  "Kowalski",
  "Haddad",
  "Ferraz",
] as const;

const LONG_NAMES = [
  "Alexandrina-Bartholomea von Schwerin-Krosigk-Habsburg",
  "Maximiliano Christopher-Valenzuela de la Torre y Mendoza",
  "Chidiogo Oluwaseyi-Babatunde Nwosu-Adekunle-Olawale",
  "Anastasiya Vladimirovna Konstantinopolskaya-Sokolova",
  "Thiruvananthapuram Venkatasubramanian-Krishnamurthy",
  "Marguerite-Antoinette Beaumont-Montmorency-Delacroix",
] as const;

const EMAIL_DOMAINS = [
  "northstar-ventures.io",
  "atelier-kurokawa.jp",
  "meridian-cloud.co.uk",
  "helvetia-systems.ch",
  "solstice-labs.dev",
  "international-billing-operations.example.com",
] as const;

const PLANS = [
  "Studio Pro Annual",
  "Enterprise Seat Pack",
  "Team Workspace",
  "Design Systems Add-on",
] as const;

const STATUSES = ["Paid", "Pending", "Scheduled", "Overdue"] as const;

const MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

function pick<T>(rng: () => number, list: readonly T[]): T {
  const index = Math.floor(rng() * list.length) % list.length;
  return list[index]!;
}

function formatCurrency(cents: number): string {
  const dollars = (cents / 100).toFixed(2);
  const [whole, frac] = dollars.split(".");
  const grouped = (whole ?? "0").replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `$${grouped}.${frac ?? "00"}`;
}

/**
 * Create a strictly deterministic fixture generator from an integer seed.
 */
export function createFixtureGenerator(seed = 42): FixtureGenerator {
  const rng = mulberry32(seed);

  const name = (): string => `${pick(rng, FIRST_NAMES)} ${pick(rng, LAST_NAMES)}`;

  const longName = (): string => pick(rng, LONG_NAMES);

  const email = (): string => {
    const first = pick(rng, FIRST_NAMES).toLowerCase().replace(/[^a-z]/g, "");
    const last = pick(rng, LAST_NAMES).toLowerCase().replace(/[^a-z]/g, "");
    const tag = Math.floor(rng() * 90 + 10);
    const domain = pick(rng, EMAIL_DOMAINS);
    return `${first}.${last}.${tag}@${domain}`;
  };

  const amount = (): string => {
    // Generates realistic SaaS/enterprise billing amounts between $19.00 and $48,999.00.
    const tier = rng();
    const cents =
      tier < 0.45
        ? Math.floor(rng() * 48_000 + 1_900)
        : tier < 0.85
          ? Math.floor(rng() * 450_000 + 50_000)
          : Math.floor(rng() * 4_400_000 + 500_000);
    return formatCurrency(cents);
  };

  const date = (): string => {
    const month = pick(rng, MONTHS);
    const day = String(Math.floor(rng() * 28) + 1).padStart(2, "0");
    const year = 2025 + Math.floor(rng() * 2);
    return `${month} ${day}, ${year}`;
  };

  const billingRow = (index: number): BillingRowFixture => {
    const rowNumber = index + 1;
    const customer = name();
    const longCustomer = longName();
    return {
      id: `row-${rowNumber}`,
      invoiceId: `INV-2026-${String(1000 + rowNumber).padStart(4, "0")}`,
      customer,
      longCustomer,
      email: email(),
      plan: pick(rng, PLANS),
      amount: amount(),
      status: pick(rng, STATUSES),
      date: date(),
    };
  };

  return {
    nextFloat: rng,
    name,
    longName,
    email,
    amount,
    date,
    billingRow,
  };
}

const PSEUDO_MAP: Record<string, string> = {
  a: "å",
  b: "ƀ",
  c: "ç",
  d: "ð",
  e: "é",
  f: "ƒ",
  g: "ĝ",
  h: "ĥ",
  i: "î",
  j: "ĵ",
  k: "ķ",
  l: "ļ",
  m: "ɱ",
  n: "ñ",
  o: "ö",
  p: "þ",
  q: "ǫ",
  r: "ŕ",
  s: "š",
  t: "ţ",
  u: "ü",
  v: "ṽ",
  w: "ŵ",
  x: "ẋ",
  y: "ÿ",
  z: "ž",
  A: "Å",
  B: "Ɓ",
  C: "Ç",
  D: "Ð",
  E: "É",
  F: "Ƒ",
  G: "Ĝ",
  H: "Ĥ",
  I: "Î",
  J: "Ĵ",
  K: "Ķ",
  L: "Ļ",
  M: "Ɱ",
  N: "Ñ",
  O: "Ö",
  P: "Þ",
  Q: "Ǫ",
  R: "Ŕ",
  S: "Š",
  T: "Ţ",
  U: "Ü",
  V: "Ṽ",
  W: "Ŵ",
  X: "Ẋ",
  Y: "Ÿ",
  Z: "Ž",
};

const PSEUDO_FILLER = " ··· ëñđ ···";

/**
 * Deterministic accented pseudo-localization with >= 35% length expansion and `[... ]` brackets.
 * Preserves `{placeholder}` and `{{placeholder}}` tokens intact.
 */
export function pseudoLocalize(text: string): string {
  if (!text) return text;
  const trimmed = text.trim();
  if (!trimmed) return text;

  // Split around {{...}} and {...} placeholders so tokens stay untouched.
  const segments = trimmed.split(/(\{\{[^}]+\}\}|\{[^}]+\})/g);
  const transformed = segments
    .map((segment) => {
      if (/^\{.*\}$/.test(segment)) return segment;
      let out = "";
      for (const ch of segment) {
        out += PSEUDO_MAP[ch] ?? ch;
      }
      return out;
    })
    .join("");

  // Target >= 38% length expansion to comfortably clear the 35% localization stress threshold.
  const targetMinLength = Math.ceil(trimmed.length * 1.38) + 2;
  let core = transformed;
  while (core.length + 3 < targetMinLength) {
    core += PSEUDO_FILLER;
  }

  return `[${core} ]`;
}

const RTL_PHRASES: Record<string, string> = {
  billing: "الفوترة",
  "billing & invoices": "الفوترة والفواتير",
  "billing overview": "نظرة عامة على الفوترة",
  invoices: "الفواتير",
  "recent invoices": "الفواتير الأخيرة",
  plan: "الخطة",
  "current plan": "الخطة الحالية",
  "pro plan": "خطة المحترفين",
  "studio pro": "ستوديو برو",
  "enterprise plan": "خطة المؤسسات",
  "upgrade plan": "ترقية الخطة",
  upgrade: "ترقية",
  "manage billing": "إدارة الفوترة",
  "manage subscription": "إدارة الاشتراك",
  download: "تحميل",
  "download pdf": "تحميل PDF",
  paid: "مدفوع",
  pending: "قيد الانتظار",
  scheduled: "مجدول",
  overdue: "متأخر",
  failed: "فشل",
  active: "نشط",
  save: "حفظ",
  cancel: "إلغاء",
  retry: "إعادة المحاولة",
  continue: "متابعة",
  submit: "إرسال",
  settings: "الإعدادات",
  dashboard: "لوحة التحكم",
  overview: "نظرة عامة",
  total: "الإجمالي",
  subtotal: "المجموع الفرعي",
  amount: "المبلغ",
  date: "التاريخ",
  status: "الحالة",
  email: "البريد الإلكتروني",
  customer: "العميل",
  "next billing date": "تاريخ الفوترة القادم",
  "payment method": "طريقة الدفع",
  "no invoices yet": "لا توجد فواتير بعد",
  "request access": "طلب الصلاحية",
};

const RTL_WORDS: Record<string, string> = {
  billing: "الفوترة",
  invoice: "فاتورة",
  invoices: "الفواتير",
  plan: "خطة",
  pro: "المحترفين",
  team: "الفريق",
  enterprise: "المؤسسات",
  monthly: "شهري",
  annual: "سنوي",
  total: "الإجمالي",
  paid: "مدفوع",
  pending: "معلق",
  overdue: "متأخر",
  active: "نشط",
  account: "الحساب",
  payment: "الدفع",
  card: "بطاقة",
  upgrade: "ترقية",
  manage: "إدارة",
  download: "تحميل",
  view: "عرض",
  edit: "تعديل",
  save: "حفظ",
  cancel: "إلغاء",
  retry: "إعادة المحاولة",
  next: "التالي",
  date: "التاريخ",
  status: "الحالة",
  summary: "ملخص",
  seats: "مقاعد",
  usage: "الاستخدام",
  workspace: "مساحة العمل",
  settings: "الإعدادات",
  security: "الأمان",
  support: "الدعم",
  access: "الوصول",
  restricted: "مقيد",
  confirmed: "تم التأكيد",
  updated: "تم التحديث",
  loading: "جارٍ التحميل",
};

const ARABIC_FALLBACK_NOUNS = [
  "تفاصيل الحساب",
  "ملخص الاشتراك",
  "سجل الفواتير",
  "إعدادات الدفع",
  "حالة الخدمة",
  "بيانات العميل",
] as const;

function stableStringHash(input: string): number {
  let hash = 2166136261;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

/**
 * Deterministically map UI labels/headings/body copy to realistic Arabic strings for RTL testing.
 */
export function toRtlText(text: string): string {
  if (!text) return text;
  const trimmed = text.trim();
  if (!trimmed) return text;

  const lower = trimmed.toLowerCase();
  const exact = RTL_PHRASES[lower];
  if (exact) return exact;

  // Keep currency / invoice code prefixes readable while wrapping with Arabic context.
  if (/^\$[\d,.]+/.test(trimmed)) {
    return `${trimmed} ر.س`;
  }
  if (/^INV-\d+/i.test(trimmed)) {
    return `فاتورة ${trimmed}`;
  }
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) {
    return `البريد: ${trimmed}`;
  }

  const tokens = trimmed.split(/\s+/);
  const translated: string[] = [];
  let matchedWord = false;
  for (const token of tokens) {
    const clean = token.toLowerCase().replace(/[^a-z0-9]/g, "");
    const mapped = RTL_WORDS[clean];
    if (mapped) {
      translated.push(mapped);
      matchedWord = true;
    } else if (/^\d+([.,]\d+)?%?$/.test(token)) {
      translated.push(token);
    }
  }

  if (matchedWord) {
    // Preserve approximate phrase length so RTL layout stresses wrapping realistically.
    if (tokens.length > 4 && translated.length < 3) {
      const extra = ARABIC_FALLBACK_NOUNS[stableStringHash(trimmed) % ARABIC_FALLBACK_NOUNS.length]!;
      translated.push(extra);
    }
    return translated.join(" ");
  }

  const fallback = ARABIC_FALLBACK_NOUNS[stableStringHash(trimmed) % ARABIC_FALLBACK_NOUNS.length]!;
  return tokens.length > 3 ? `${fallback} — ${ARABIC_FALLBACK_NOUNS[(stableStringHash(trimmed) + 2) % ARABIC_FALLBACK_NOUNS.length]!}` : fallback;
}

const CONTENT_TEXT_FIELDS = [
  "text",
  "subtext",
  "kicker",
  "label",
  "placeholder",
  "value",
  "alt",
  "price",
  "badge",
  "meta",
] as const;

const PLACEHOLDER_RE = /\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g;

function substituteTemplate(value: string, row: Record<string, string>): string {
  return value.replace(PLACEHOLDER_RE, (full, key: string) =>
    Object.prototype.hasOwnProperty.call(row, key) ? row[key]! : full,
  );
}

function hasPlaceholderInNode(node: DesignNode): boolean {
  if (node.content) {
    for (const field of CONTENT_TEXT_FIELDS) {
      const val = node.content[field];
      if (typeof val === "string" && /\{\{\s*[a-zA-Z0-9_.-]+\s*\}\}/.test(val)) {
        return true;
      }
    }
  }
  return Boolean(node.children?.some(hasPlaceholderInNode));
}

function cloneNodeForRow(node: DesignNode, rowIndex: number, row: Record<string, string>): DesignNode {
  let nextContent: DesignNodeContent | undefined;
  if (node.content) {
    nextContent = { ...node.content };
    for (const field of CONTENT_TEXT_FIELDS) {
      const val = nextContent[field];
      if (typeof val === "string") {
        nextContent[field] = substituteTemplate(val, row);
      }
    }
  }

  return {
    ...node,
    id: `${node.id}__row_${rowIndex}`,
    style: {
      ...node.style,
      ...(node.style.padding ? { padding: { ...node.style.padding } } : {}),
    },
    ...(nextContent ? { content: nextContent } : {}),
    ...(node.children
      ? { children: node.children.map((child) => cloneNodeForRow(child, rowIndex, row)) }
      : {}),
    ...(node.responsiveOverrides
      ? {
          responsiveOverrides: Object.fromEntries(
            Object.entries(node.responsiveOverrides).map(([bp, st]) => [bp, { ...st }]),
          ) as DesignNode["responsiveOverrides"],
        }
      : {}),
    ...(node.hidden ? { hidden: { ...node.hidden } } : {}),
  };
}

function nodeHasOwnPlaceholder(node: DesignNode): boolean {
  if (!node.content) return false;
  for (const field of CONTENT_TEXT_FIELDS) {
    const val = node.content[field];
    if (typeof val === "string" && /\{\{\s*[a-zA-Z0-9_.-]+\s*\}\}/.test(val)) {
      return true;
    }
  }
  return false;
}

function findAutoRepeatContainerId(root: DesignNode): string | null {
  const visit = (node: DesignNode): string | null => {
    const children = node.children ?? [];
    if (children.length === 0) return null;

    // If a child frame itself contains another child frame with placeholders, keep descending
    // (e.g. root -> listContainer -> rowTemplate -> textCells).
    for (const child of children) {
      if (child.type === "frame" && hasPlaceholderInNode(child)) {
        const hasNestedTemplateFrame = (child.children ?? []).some(
          (grand) => grand.type === "frame" && hasPlaceholderInNode(grand),
        );
        if (hasNestedTemplateFrame) {
          const deeper = visit(child);
          if (deeper) return deeper;
        }
        // `child` is the template row frame, so `node` is the repeat container.
        return node.id;
      }
    }

    // Fallback: direct leaf children hold placeholders (flat list of text/button templates).
    if (children.some(nodeHasOwnPlaceholder)) {
      return node.id;
    }

    for (const child of children) {
      const deeper = visit(child);
      if (deeper) return deeper;
    }
    return null;
  };
  return visit(root);
}

/**
 * Immutably expand a list/table container's template child into `rows.length` clones,
 * substituting `{{key}}` placeholders with values from each row and assigning unique
 * deterministic node IDs (`${baseId}__row_${i}`).
 */
export function expandFixtureRepeats(
  tree: DesignNode,
  rows: Record<string, string>[],
  repeatNodeId?: string,
): DesignNode {
  const targetId = repeatNodeId ?? findAutoRepeatContainerId(tree);
  if (!targetId) return tree;

  const transform = (node: DesignNode): DesignNode => {
    if (node.id === targetId) {
      const children = node.children ?? [];
      const templateIndex = children.findIndex(hasPlaceholderInNode);
      const resolvedIndex = templateIndex >= 0 ? templateIndex : 0;
      const template = children[resolvedIndex];
      if (!template) {
        return { ...node, children: [] };
      }
      const expanded = rows.map((row, index) => cloneNodeForRow(template, index, row));
      const nextChildren =
        templateIndex >= 0
          ? [
              ...children.slice(0, templateIndex),
              ...expanded,
              ...children.slice(templateIndex + 1),
            ]
          : expanded;
      return {
        ...node,
        style: {
          ...node.style,
          ...(node.style.padding ? { padding: { ...node.style.padding } } : {}),
        },
        children: nextChildren,
      };
    }

    if (!node.children || node.children.length === 0) return node;
    let changed = false;
    const nextChildren = node.children.map((child) => {
      const next = transform(child);
      if (next !== child) changed = true;
      return next;
    });
    return changed ? { ...node, children: nextChildren } : node;
  };

  return transform(tree);
}
