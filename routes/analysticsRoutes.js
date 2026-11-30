import express from "express";
import { requireAdmin, authMiddleware } from "../middleware/auth.middleware.js";

import {
  getAllOverView,
  getSalesTrends,
  getTopCustomersOverview,
} from "../controller/sql/analytics.controller.js";

const router = express.Router();

router.get("/overview",authMiddleware,requireAdmin,getAllOverView);
router.get(
  "/customer-performance",
  authMiddleware,
  requireAdmin,
  getTopCustomersOverview,
);
router.get(
  "/sales-trends",
  authMiddleware,
  requireAdmin,
  getSalesTrends,
);

export default router;
