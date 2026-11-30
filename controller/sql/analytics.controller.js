
import { sendResponse } from "../../helpers/sql/global.helper.js";
import { getAnalysisOverviewService, getCustomerPerformanceService, getSalesTrendsService } from "../../services/sql/analysis.service.js";

export const getAllOverView = async (req, res) => {
  try {
    const {
      startDate,
      endDate,
      division = "ALL",
      orderType = "ALL",
    } = req.query;

    // Date filters are mandatory
    if (!startDate || !endDate) {
      return sendResponse({
        res,
        message: "Start date and end date are required.",
        statusCode: 400,
        success: false,
      });
    }

    // Validate date format
    const isValidDate = (date) => {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;

      const parsedDate = new Date(`${date}T00:00:00.000Z`);

      return (
        !Number.isNaN(parsedDate.getTime()) &&
        parsedDate.toISOString().slice(0, 10) === date
      );
    };

    if (!isValidDate(startDate) || !isValidDate(endDate)) {
      return sendResponse({
        res,
        message: "Invalid date format. Use YYYY-MM-DD.",
        statusCode: 400,
        success: false,
      });
    }

    if (startDate > endDate) {
      return sendResponse({
        res,
        message: "Start date cannot be greater than end date.",
        statusCode: 400,
        success: false,
      });
    }

    const allowedDivisions = ["ALL", "WOVEN", "CROCHET"];
    const allowedOrderTypes = ["CUSTOMER", "INTERNAL"];

    const normalizedDivision = String(division).toUpperCase();
    const normalizedOrderType = String(orderType).toUpperCase();

    if (!allowedDivisions.includes(normalizedDivision)) {
      return sendResponse({
        res,
        message: "Invalid division filter.",
        statusCode: 400,
        success: false,
      });
    }

    if (!allowedOrderTypes.includes(normalizedOrderType)) {
      return sendResponse({
        res,
        message: "Invalid order type filter.",
        statusCode: 400,
        success: false,
      });
    }

    const data = await getAnalysisOverviewService({
      startDate,
      endDate,
      division: normalizedDivision,
      orderType: normalizedOrderType,
    });

    console.log("datratatatat",data);
    return sendResponse({
      res,
      data,
      message: "Analysis overview fetched successfully.",
      statusCode: 200,
      success: true,
    });

  } catch (error) {
    console.error("Error during get all overview:", error);

    return sendResponse({
      res,
      statusCode: 500,
      message: "Failed to fetch analysis overview.",
      success: false,
    });
  }
};

export const getTopCustomersOverview = async(req,res)=>{
  try {
    const {startDate,endDate,division,orderType} = req.query;
 
    if(!startDate || !endDate || !division || !orderType){
      return sendResponse({
        res,
        message:"Provide all filters",
        statusCode:400
      })
    }

    const result = await getCustomerPerformanceService({startDate,endDate,division,orderType});

    return sendResponse({
      res,
      message:"Analysis of top 10 customers on the filter basis is successfull",
      statusCode:200,
      success:true,
      data:result
    });


  } catch (error) {
    console.error("Error during get performance of top 10 customers:",error);
    return sendResponse({
      res,
      success:false,
      message:error.message,
      statusCode:500
    });
  }
}

export const getSalesTrends = async(req,res)=>{
  try{
const {startDate,endDate,division,period} = req.query;

const result = await getSalesTrendsService({startDate,endDate,period,division});


return sendResponse({
  res,
  data:result,
 message:"Successfull",
 statusCode:200,
 success:true
})
  }catch(error){
console.error("Error during get sales-trends:",error);
    return sendResponse({
      res,
      success:false,
      message:error.message,
      statusCode:500
    });
  }
}
