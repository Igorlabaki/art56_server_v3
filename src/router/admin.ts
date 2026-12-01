import { NextFunction, Request, Response, Router } from "express";
import { z } from "zod";
import { ensureAuthenticate } from "../middleware/ensureAuthenticate";
import { AdminDashboardRepository } from "../repositories/in-prisma/admin-dashboard-repository";
import prisma from "../services/prisma-client";
import { AuthenticatedRequest } from "../types/authenticated-request";

const pagination = z.object({
  q: z.string().trim().max(254).default(""),
  page: z.coerce.number().int().min(1).max(1_000_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});

export function createAdminRoutes(repository: Pick<AdminDashboardRepository, "hasAccess" | "venues" | "users">) {
  const router = Router();
  router.use((_req, res, next) => {
    res.set("Cache-Control", "no-store");
    next();
  });
  router.use(ensureAuthenticate);
  router.use(async (req, res, next) => {
    try {
      if (!(await repository.hasAccess((req as AuthenticatedRequest).user.id))) {
        res.status(403).json({ message: "Acesso negado." });
        return;
      }
      next();
    } catch (error) {
      next(error);
    }
  });

  router.get("/access", (_req, res) => {
    res.json({ allowed: true });
  });

  function list(kind: "venues" | "users") {
    return async (req: Request, res: Response, next: NextFunction) => {
      const parsed = pagination.safeParse(kind === "venues" ? req.query : req.body);
      if (!parsed.success) {
        res.status(400).json({ message: "Parâmetros de consulta inválidos." });
        return;
      }
      try {
        res.json(await repository[kind](parsed.data));
      } catch (error) {
        next(error);
      }
    };
  }

  router.get("/venues", list("venues"));
  router.post("/users/search", list("users"));
  router.use((_error: unknown, _req: Request, res: Response, _next: NextFunction) => {
    res.status(500).json({ message: "Não foi possível consultar o painel." });
  });
  return router;
}

export const adminRoutes = createAdminRoutes(new AdminDashboardRepository(prisma));
