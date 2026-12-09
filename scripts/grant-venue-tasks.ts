import { PrismaClient } from "@prisma/client"

// Existing spaces do not record the creator reliably. Only grant explicitly
// selected venue memberships. Default to preview, preserving other rights.
async function main() {
  const args = process.argv.slice(2);
  const apply = args.includes("--apply");
  const edit = args.includes("--edit");
  const ids = [...new Set(args.filter(x => !x.startsWith("--")))];
  if (!ids.length || args.some(x => x.startsWith("--") && !["--apply", "--edit"].includes(x))) {
    throw new Error("Informe IDs de UserVenuePermission e, opcionalmente, --edit e --apply.");
  }
  const db = new PrismaClient();
  try {
    const rows = await db.userVenuePermission.findMany({
      where: { id: { in: ids } },
      select: { id: true, venueId: true, permissions: true },
    });
    if (rows.length !== ids.length) throw new Error("Vínculo desconhecido. Nenhuma alteração aplicada.");
    const changes = rows.map(row => {
      const existing = new Set(row.permissions.split(",").map(p => p.trim()));
      const add = ["VIEW_VENUE_TASKS", ...(edit ? ["EDIT_VENUE_TASKS"] : [])].filter(p => !existing.has(p));
      return { ...row, add };
    }).filter(row => row.add.length);
    console.table(changes.map(({ id, venueId, add }) => ({ id, venueId, adicionar: add.join(",") })));
    if (!apply) return console.log("Simulação. Use --apply para gravar.");
    await db.$transaction(async tx => {
      for (const { id, venueId, permissions, add } of changes) {
        const result = await tx.userVenuePermission.updateMany({
          where: { id, venueId, permissions },
          data: { permissions: [permissions, ...add].filter(Boolean).join(",") },
        });
        if (!result.count) throw new Error("Permissões alteradas durante a operação. Revise a simulação.");
      }
    });
  } finally {
    await db.$disconnect();
  }
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
