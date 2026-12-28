import express from "express";

import { challanHistory, confirmDispatch, getPendingDispatches } from "../controller/sql/dispatch.controller.js";
import { authMiddleware } from "../middleware/auth.middleware.js";

const router = express.Router();

// GET ALL DISPATCH
router.get("/", authMiddleware, getPendingDispatches);


// Completed dispatch orders
router.get(
  "/completed",

  challanHistory,
);


router.post('/confirm',authMiddleware,confirmDispatch)

export default router;
