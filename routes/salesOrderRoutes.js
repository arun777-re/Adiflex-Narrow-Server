import express from "express";
import {authMiddleware} from '../middleware/auth.middleware.js';
import {  createCancellationRequest, createSalesOrder,
     getAllSalesOrders,updateSalesOrder } from "../controller/sql/salesOrder.controller.js";
const router = express.Router();


router.patch("/update/:soNo",authMiddleware,updateSalesOrder);
router.post('/create',authMiddleware,createSalesOrder);
router.get('/get',authMiddleware,getAllSalesOrders);
router.patch("/cancel-order",authMiddleware,createCancellationRequest);


export default router;