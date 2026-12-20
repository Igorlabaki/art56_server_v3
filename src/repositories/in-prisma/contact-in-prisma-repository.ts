import { Prisma, PrismaClient, Contact, PartnerCategory } from "@prisma/client";
import { ContactDetails, ContactListDbQuery, ContactListSummary, ContactRepositoryInterface } from "../interface/contact-repository-interface";
import { CreateContactRequestParams } from "../../zod/contact/create-contact-params-schema";
import { UpdateContactRequestParams } from "../../zod/contact/update-contact-params-schema";
import { PartnerLinkError } from "../../functions/partner-link";
import { HttpConflictError } from "../../errors/errors-type/htttp-conflict-error";
import { teamAccessStatus } from "../../use-cases/venue-access/team";

function contactDetails({ linkedUserId: _linkedUserId, ...details }: Contact): ContactDetails {
  return details;
}

async function lockContact(tx: Prisma.TransactionClient, id: string) {
  const [row] = await tx.$queryRaw<Array<Pick<Contact, "type" | "linkedUserId">>>`
    SELECT type, linkedUserId FROM contact WHERE id = ${id} FOR UPDATE
  `;
  return row;
}

function asPartnerCategory(category: string | null): PartnerCategory | null {
  return category as PartnerCategory;
}

export class PrismaContactRepository implements ContactRepositoryInterface {
  constructor(private readonly prisma: PrismaClient) { }

  async create(params: CreateContactRequestParams): Promise<ContactDetails> {
    const { venueId, category, ...rest } = params
    return contactDetails(await this.prisma.contact.create({
      data: {
        venue:{
          connect:{
            id: venueId
          }
        },
        ...rest,
        ...(category !== undefined ? { category: asPartnerCategory(category) } : {}),
      },
    }));
  }

  async delete(reference: string): Promise<ContactDetails> {
    return this.prisma.$transaction(async (tx) => {
      if ((await lockContact(tx, reference))?.linkedUserId) throw new HttpConflictError("Membro vinculado a uma conta");
      if (await this.partnerHistory(tx, reference)) throw new PartnerLinkError("HISTORY");
      return contactDetails(await tx.contact.delete({ where: { id: reference } }));
    });
  }

  async getById(reference: string): Promise<ContactDetails | null> {
    const contact = await this.prisma.contact.findFirst({
      where: {
        id: reference,
      },
    });
    return contact && contactDetails(contact);
  }

  async update({ data, contactId }: UpdateContactRequestParams): Promise<ContactDetails> {
    return this.prisma.$transaction(async (tx) => {
      const current = await lockContact(tx, contactId);
      if (current && data.type && data.type !== current.type) {
        if (current.linkedUserId) throw new HttpConflictError("Membro vinculado a uma conta");
        if (await this.partnerHistory(tx, contactId)) throw new PartnerLinkError("HISTORY");
      }
      const { category, ...rest } = data;
      if ((data.type ?? current?.type) === "TEAM_MEMBER" && rest.whatsapp?.trim() === "") rest.whatsapp = null;
      return contactDetails(await tx.contact.update({
        where: { id: contactId },
        data: { ...rest, ...(category !== undefined ? { category: asPartnerCategory(category) } : {}) },
      }));
    });
  }

  async list(query: ContactListDbQuery): Promise<{ items: ContactDetails[]; total: number }> {
    const where = contactListWhere(query);
    const orderBy = [{ name: "asc" as const }, { id: "asc" as const }];

    if (query.take === undefined) {
      const items = await this.prisma.contact.findMany({ where, orderBy });
      return { items: await this.withAccessStatus(query.venueId, items), total: items.length };
    }

    const [total, items] = await Promise.all([
      this.prisma.contact.count({ where }),
      this.prisma.contact.findMany({
        where,
        orderBy,
        skip: query.skip ?? 0,
        take: query.take,
      }),
    ]);

    return { items: await this.withAccessStatus(query.venueId, items), total };
  }

  private async withAccessStatus(venueId: string, contacts: Contact[]): Promise<ContactDetails[]> {
    const userIds = contacts.flatMap((contact) => contact.type === "TEAM_MEMBER" && contact.linkedUserId ? [contact.linkedUserId] : []);
    const venue = userIds.length
      ? await this.prisma.venue.findUnique({ where: { id: venueId }, select: { organizationId: true } })
      : null;
    const access = venue ? await this.prisma.userVenuePermission.findMany({
      where: { venueId, userOrganization: { organizationId: venue.organizationId, userId: { in: userIds } } },
      select: { permissions: true, userOrganization: { select: { userId: true } } },
    }) : [];
    const permissions = new Map(access.map((row) => [row.userOrganization.userId, row.permissions]));
    return contacts.map((contact) => ({
      ...contactDetails(contact),
      ...(contact.type === "TEAM_MEMBER" && { accessStatus: teamAccessStatus(permissions.get(contact.linkedUserId ?? "")) }),
    }));
  }
  async summarize(query: ContactListDbQuery): Promise<ContactListSummary> {
    const rows = await this.prisma.$queryRaw<Array<{ total: bigint; withLogo: bigint; withDescription: bigint }>>(Prisma.sql`
      SELECT COUNT(*) AS total,
             COALESCE(SUM(CASE WHEN \`logoUrl\` IS NOT NULL AND CHAR_LENGTH(TRIM(\`logoUrl\`)) > 0 THEN 1 ELSE 0 END), 0) AS withLogo,
             COALESCE(SUM(CASE WHEN \`description\` IS NOT NULL AND CHAR_LENGTH(TRIM(\`description\`)) > 0 THEN 1 ELSE 0 END), 0) AS withDescription
      FROM \`contact\`
      WHERE ${Prisma.join(contactListSqlFilters(query), " AND ")}
    `);
    const row = rows[0];
    return {
      total: Number(row?.total ?? 0),
      withLogo: Number(row?.withLogo ?? 0),
      withDescription: Number(row?.withDescription ?? 0),
    };
  }

  private async partnerHistory(tx: Prisma.TransactionClient, contactId: string): Promise<boolean> {
    const row = await tx.partnership.findUnique({
      where: { contactId },
      select: { id: true },
    });
    return Boolean(row);
  }
}

function contactListWhere(query: ContactListDbQuery): Prisma.ContactWhereInput {
  return {
    venueId: query.venueId,
    ...(query.name ? { name: { contains: query.name } } : {}),
    ...(query.type ? { type: query.type } : {}),
    ...(query.category ? { category: query.category } : {}),
    ...(query.q ? {
      OR: [
        { name: { contains: query.q } },
        { role: { contains: query.q } },
        { whatsapp: { contains: query.q } },
        { email: { contains: query.q } },
      ],
    } : {}),
  };
}

function containsLike(value: string): string {
  return `%${value.replace(/[\\%_]/g, (char) => `\\${char}`)}%`;
}

function contactListSqlFilters(query: ContactListDbQuery): Prisma.Sql[] {
  const filters: Prisma.Sql[] = [Prisma.sql`venueId = ${query.venueId}`];
  if (query.name) filters.push(Prisma.sql`name LIKE ${containsLike(query.name)}`);
  if (query.type) filters.push(Prisma.sql`type = ${query.type}`);
  if (query.category) filters.push(Prisma.sql`category = ${query.category}`);
  if (query.q) {
    const like = containsLike(query.q);
    filters.push(Prisma.sql`(name LIKE ${like} OR IFNULL(role, '') LIKE ${like} OR whatsapp LIKE ${like} OR IFNULL(email, '') LIKE ${like})`);
  }
  return filters;
}
