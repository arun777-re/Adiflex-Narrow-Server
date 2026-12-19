import {
  getSalesOrdersService,
  updateSalesOrderService,
  createSalesOrderService,
  createCancellationRequestService,
} from "../../services/sql/salesOrder.service.js";
import { sendResponse } from "../../helpers/sql/global.helper.js";

// get all sales orders
export const getAllSalesOrders = async (req, res) => {
  try {
    const { startDate=null, endDate=null, division="ALL", customer="ALL" ,soNo="ALL",route="ALL",
      status="ALL"
    } = req.query;
 
    console.log("query...",req.query)
    const orders = await getSalesOrdersService({ startDate, endDate, division, customer,soNo,route,status });
    return res.status(200).json({
      success: true,
      message: "Sales Orders fetched successfully",
      data: orders,
    });
  } catch (error) {
    console.error("Error fetching sales orders:", error);
    return sendResponse({
      res,
      statusCode: 500,
      message:
        error.message || "An error occurred while fetching sales orders.",
      success: false,
    });
  }
};


export const updateSalesOrder = async (req, res) => {
  try {
    const { soNo } = req.params;
       const {userID} = req.user;

    if (!soNo) {
      return sendResponse({
        res,
        statusCode: 400,
        message: "Sales order number (soNo) is required.",
        success: false,
      });
    }
  

    const {
      sales_items_id,
      soQty,
      rate,
      rateadjustment,
      finalrate,
      unit,
      jobWork,
      shippinglocation,
      billinglocation,
      route,
      skucode,
      orderReceivedBy,
      remarks,
      customer,
      party_po,
    } = req.body;
    console.log("Update Sales Order Request:", req.body);
    // sales_items_id is mandatory to identify the exact item
    if (!sales_items_id) {
      return sendResponse({
        res,
        statusCode: 400,
        message: "sales_items_id is required.",
        success: false,
      });
    }

    const updateData = {
      soQty,
      rate,
      rateadjustment,
      finalrate,
      unit,
      jobWork,
      shippinglocation,
      billinglocation,
      route,
      skucode,
      orderReceivedBy,
      remarks,
      customer,
      party_po,
      rateAdjustedBy:userID
    };

    const hasNoValue = Object.values(updateData).every(
      (value) =>
        value === undefined ||
        value === null ||
        (typeof value === "string" && value.trim() === ""),
    );

    if (hasNoValue) {
      return sendResponse({
        res,
        statusCode: 400,
        message: "At least one field must be provided.",
        success: false,
      });
    }

    console.log("Update Sales Order Request:", req.body,"soNo",soNo,"sales_items_id",sales_items_id);

    const result = await updateSalesOrderService({
      soNo,
      sales_items_id,
      soQty,
      rate,
      rateadjustment,
      finalrate,
      unit,
      jobWork,
      shippinglocation,
      billinglocation,
      route,
      skucode,
      orderReceivedBy,
      remarks,
      customer,
      party_po,
      rateAdjustedBy: userID
    });

    return sendResponse({
      res,
      statusCode: 200,
      success: true,
      message: result.message,
      data: result,
    });

  } catch (error) {
    console.error("Error updating sales order:", error);

    const statusCode = error.statusCode || 400;

    return sendResponse({
      res,
      statusCode,
      message: error.message || "An error occurred while updating the sales order.",
      success: false,
    });
  }
};



export const createSalesOrder = async (req, res) => {
  try {
    const result = await createSalesOrderService(req);
    return sendResponse({
      success: true,
      statusCode: 201,
      data: result,
      res,
    });
  } catch (error) {
    console.error("Create Sales order error:", error);
    return sendResponse({
      res,
      success: false,
      statusCode: 500,
      message: error.message || "Internal Server Error",
    });
  }
};




export const createCancellationRequest = async (req, res) => {
  try {
    console.log("Received cancellation request:", req.body);
    const result = await createCancellationRequestService({
      payload: req.body,
      user: req.user,
    });
    return res.status(200).json(result);
  } catch (error) {
    console.error("Direct Sales Order cancellation error:", error);

    return res.status(error.statusCode || 500).json({
      success: false,
      message: error.message || "Sales Order cancellation failed.",
    });
  }
};


