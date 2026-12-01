import { PrismaClient } from "@prisma/client";

type Pagination = { q: string; page: number; pageSize: number };

function searchTerm(q: string) {
  return q.replace(/[\\%_]/g, "\\$&");
}

export class AdminDashboardRepository {
  constructor(private readonly prisma: PrismaClient) {}

  async hasAccess(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { platformAdmin: { select: { userId: true } } },
    });
    return Boolean(user?.platformAdmin);
  }

  async venues({ q, page, pageSize }: Pagination) {
    const contains = searchTerm(q);
    const [total, rows] = await this.prisma.$transaction([
      this.prisma.venue.count(),
      this.prisma.venue.findMany({
        where: q ? { OR: [{ name: { contains } }, { organization: { name: { contains } } }] } : undefined,
        orderBy: [{ name: "asc" }, { id: "asc" }],
        skip: (page - 1) * pageSize,
        take: pageSize + 1,
        select: { id: true, name: true, createdAt: true, organization: { select: { name: true } } },
      }),
    ]);
    const items = rows.slice(0, pageSize).map(({ organization, ...venue }) => ({
      ...venue,
      organizationName: organization.name,
    }));
    return { total, items, page, pageSize, hasNextPage: rows.length > pageSize };
  }

  async users({ q, page, pageSize }: Pagination) {
    const contains = searchTerm(q);
    const [total, rows] = await this.prisma.$transaction([
      this.prisma.user.count(),
      this.prisma.user.findMany({
        where: q ? { OR: [{ username: { contains } }, { email: { contains } }] } : undefined,
        orderBy: [{ username: "asc" }, { id: "asc" }],
        skip: (page - 1) * pageSize,
        take: pageSize + 1,
        select: { id: true, username: true, email: true },
      }),
    ]);
    const items = rows.slice(0, pageSize).map((user) => ({ ...user, createdAt: null }));
    return { total, items, page, pageSize, hasNextPage: rows.length > pageSize };
  }
}
