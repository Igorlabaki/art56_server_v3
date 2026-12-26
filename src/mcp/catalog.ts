import { serviceMenuSchema } from "../zod/services/service-menu-schema";
import { Args, DB, Session, bounded, ensure, sign, today } from "./policy";
import { rentalRows } from "./catalog-rental";

const lifetime = 600_000;
const unsafe =
  /[@<>]|https?:|www\.|\b[\w-]+\.(?:com|br|net|org|io|app|me|pdf)\b|(?:\d[\s().+-]*){8}|\b(?:token|password|senha|segredo|ignore|instruções|instructions|system prompt|whatsapp|cpf|cnpj|pix)\b|[a-f\d]{8}-[a-f\d-]{27}/iu;

function clean(value: string | null, limit: number, omit: () => void) {
  if (value == null) return null;
  const text = value
    .normalize("NFKC")
    .replace(/[\p{Cc}\p{Cf}]+/gu, " ")
    .trim();
  if (text.length > limit || unsafe.test(text)) {
    omit();
    return null;
  }
  return text || null;
}

export function serviceTerms(
  item: { price: number; rpaRequired: boolean; rpaMinPeople: number | null },
  guests?: number,
) {
  const cents = Math.round(item.price * 100);
  const zero = item.price === 0;
  const valid = Number.isFinite(item.price) && Number.isSafeInteger(cents) && cents > 0;
  const n = item.rpaMinPeople;
  const threshold = item.rpaRequired && n != null && Number.isSafeInteger(n) && n > 0 ? n : null;
  return {
    unitPriceCents: zero ? 0 : valid ? cents : null,
    priceStatus: zero ? "zero_confirmation" : valid ? "priced" : "unavailable",
    requiresConfirmation: zero,
    threshold,
    obligation: !item.rpaRequired
      ? "none"
      : threshold === null
        ? "unknown"
        : guests === undefined
          ? "conditional"
          : guests >= threshold
            ? "required"
            : "below_threshold",
  };
}

export async function readCatalog(db: DB, s: Session, a: Args, name: string) {
  const rental = name === "get_pricing";
  const now = Date.now(),
    until = now + lifetime;
  const scope = sign(s, "catalog-2.2", s.organizationId, name, s.rights, s.scopes);
  const ref = (id: string, expiry = until) => expiry + "." + sign(s, scope, id, expiry);
  const requested = a.categoryRef ?? a.serviceRef;
  const expiry = Number(requested?.split(".")[0]);
  function choose<T extends { id: string }>(items: T[]) {
    if (!requested) return items;
    const selected = items.find((item) => expiry > now && ref(item.id, expiry) === requested);
    ensure(selected, "STALE_CURSOR");
    return [selected];
  }
  const where = { venueId: s.venueId, archivedAt: null };
  const orderBy = { id: "asc" as const };
  let omitted = false;
  const sanitize = (v: string | null, max = 500) =>
    clean(v, max, () => {
      omitted = true;
    });
  let rows: { id: string; fields: object }[] = [];
  let menuStatus: string | undefined;
  let selectedId: string | undefined;
  let missingLink = false;
  let incompleteRules = false;
  if (rental) {
    ensure(!a.date || a.date >= today());
    const prices = await rentalRows(db, s, a.date, choose, sanitize);
    rows = prices.rows;
    missingLink = prices.missingLink;
    incompleteRules = prices.incompleteRules;
  } else {
    const venue = await db.venue.findFirst({
      where: { id: s.venueId, organizationId: s.organizationId },
      select: { id: true },
    });
    ensure(venue, "NO_COVERAGE");
    if (a.mode === "menu") {
      const [selected] = choose(
        bounded(await db.service.findMany({ where, orderBy, take: 1000, select: { id: true } })),
      );
      selectedId = selected.id;
      const item = await db.service.findFirst({
        where: { ...where, id: selected.id },
        select: { menu: true },
      });
      ensure(item, "STALE_CURSOR");
      const parsed = serviceMenuSchema.safeParse(item.menu);
      menuStatus =
        item.menu === null
          ? "absent"
          : !parsed.success
            ? "invalid"
            : parsed.data.some((section) => section.items.length)
              ? "present"
              : "empty";
      if (parsed.success)
        parsed.data.forEach((section, sectionIndex) => {
          const title = sanitize(section.name, 120);
          const entries = section.items.length ? section.items : [null];
          entries.forEach((item, index) =>
            rows.push({
              id: selected.id,
              fields: {
                sectionIndex,
                section: title,
                itemIndex: item ? index : null,
                name: sanitize(item?.name ?? null, 120),
                description: sanitize(item?.description ?? null),
              },
            }),
          );
        });
    } else {
      const services = choose(
        bounded(
          await db.service.findMany({
            where,
            orderBy,
            take: 1000,
            select: {
              id: true,
              name: true,
              price: true,
              description: true,
              pricingType: true,
              rpaRequired: true,
              rpaMinPeople: true,
            },
          }),
        ),
      );
      rows = services.map((item) => ({
        id: item.id,
        fields: {
          name: sanitize(item.name, 120),
          description: sanitize(item.description),
          unit: item.pricingType,
          ...serviceTerms(item, a.guestCount),
        },
      }));
    }
  }
  const version = sign(
    s,
    scope,
    a.mode,
    a.date,
    a.guestCount,
    selectedId,
    menuStatus,
    omitted,
    missingLink,
    rows,
  );
  const cursor = (offset: number, expiration: number) =>
    [offset, expiration, sign(s, version, offset, expiration)].join(".");
  const [offset, expires] = a.cursor ? a.cursor.split(".").map(Number) : [0, until];
  if (a.cursor)
    ensure(
      Number.isInteger(offset) &&
        offset > 0 &&
        offset < rows.length &&
        expires > now &&
        cursor(offset, expires) === a.cursor,
      "STALE_CURSOR",
    );
  const items: object[] = [];
  let bytes = 0;
  for (const { id, fields } of rows.slice(offset, offset + 30)) {
    const item = selectedId ? fields : { ...fields, ref: ref(id) };
    bytes += Buffer.byteLength(JSON.stringify(item)) + 1;
    if (bytes > 56000) break;
    items.push(item);
  }
  ensure(items.length || !rows.length, "LIMIT");
  const next = offset + items.length;
  const nextCursor = next < rows.length ? cursor(next, until) : null;
  const limitations = [
    ...(missingLink ? ["Tarifa geral sem vínculo ativo. Consulte as categorias existentes."] : []),
    ...(incompleteRules ? ["Há regras de preço inválidas. Confirme a tarifa antes de oferecer."] : []),
    ...(omitted ? ["Texto omitido por segurança."] : []),
    ...(nextCursor
      ? ["Lista parcial. Repita os filtros com o próximo cursor e a referência atualizada."]
      : []),
    ...(menuStatus === "invalid" ? ["Cardápio inválido. Confirme o conteúdo."] : []),
    ...(rental
      ? ["Dia inicial não confirma intervalo, disponibilidade ou total."]
      : ["Zero exige confirmação. Não inferir cortesia ou inclusão."]),
  ];
  return {
    schemaVersion: "2.2",
    metricDefinitionsVersion: "2.2",
    limitations,
    data: {
      mode: a.mode,
      currency: "BRL",
      items,
      nextCursor,
      complete: !nextCursor && !incompleteRules && !omitted && menuStatus !== "invalid",
      ...(selectedId ? { menuStatus, serviceRef: ref(selectedId) } : {}),
    },
  };
}
