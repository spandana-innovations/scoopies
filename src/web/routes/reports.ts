import { Router } from "express";
import { requireAuth } from "../auth";
import {
  revenueSummary,
  revenueByDay,
  topProducts,
  topCustomers,
  largestOrder,
} from "../../db/stats";

export const reportsRouter = Router();
reportsRouter.use(requireAuth);

/** Revenue + stats dashboard (online orders). */
reportsRouter.get("/reports", (_req, res) => {
  const byDay = revenueByDay(14);
  const peak = byDay.reduce((m, d) => Math.max(m, d.paise), 0);
  res.render("reports", {
    title: "Reports",
    summary: revenueSummary(),
    byDay,
    peak,
    products: topProducts(10),
    customers: topCustomers(10),
    largest: largestOrder(),
  });
});
