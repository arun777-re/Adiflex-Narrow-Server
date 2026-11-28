import express from "express";


import { getAllOverView } from "../controller/sql/analytics.controller.js";

const router = express.Router();

router.get(
  "/overview",
  getAllOverView,
);


export default router;