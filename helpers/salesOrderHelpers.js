import { SALES_COLUMN_LETTERS, SALES_COLUMNS } from "../constants/salesColumns.js";





// CONVERT SO QTY TO METER 
export const convertToMeter = ({
  qty,
  unit,
  basicUnit="METER",
  meterPerRoll,
  meterPerKg,
}) => {
  const normalizedUnit = String(unit).trim().toUpperCase();
  const normalizedBasicUnit = String(basicUnit).trim().toUpperCase();

  if (normalizedUnit === "METER") {
    return qty;
  }

  if (normalizedUnit === "ROLL") {
    if (!meterPerRoll) {
      throw new Error("METER/ROLL conversion is missing");
    }

    return qty * Number(meterPerRoll);
  }

  if (normalizedUnit === "KG") {
    if (!meterPerKg) {
      throw new Error("METER/KG conversion is missing");
    }

    return qty * Number(meterPerKg);
  }

  throw new Error(`Unsupported unit: ${unit}`);
};

export const generateNextSoNo = async () => {
  const rows = await getSalesOrders();

  console.log("🔥 TOTAL SALES ORDER ROWS:", rows.length);

  let maxNumber = 0;

  for (const row of rows) {
    const so = String(row[0] || "").trim();

    if (!so.startsWith("ANF")) continue;

    const number = parseInt(so.slice(3), 10);

    console.log("🔥 FOUND SO:", so, "NUMBER:", number);

    if (!Number.isNaN(number) && number > maxNumber) {
      maxNumber = number;
    }
  }

  const nextSo = `ANF${String(maxNumber + 1).padStart(5, "0")}`;

  console.log("🔥 MAX SO NUMBER:", maxNumber);
  console.log("🔥 GENERATED SO:", nextSo);

  return nextSo;
};




// =========================================================
// SALES ORDER UPDATE FIELD MAP
// column letter -> update object field
// =========================================================

const SALES_UPDATE_FIELDS = {
  [SALES_COLUMN_LETTERS.SO_QTY]: "soQty",
  [SALES_COLUMN_LETTERS.SO_QTY_IN_METER]: "soQtyInMeter",
  [SALES_COLUMN_LETTERS.STANDARD_RATE]: "rate",
  [SALES_COLUMN_LETTERS.RATE_ADJUSTMENT]: "rateadjustment",
  [SALES_COLUMN_LETTERS.FINAL_RATE]: "finalrate",
  [SALES_COLUMN_LETTERS.UNIT]: "unit",
  [SALES_COLUMN_LETTERS.JOB_WORK]: "jobWork",
  [SALES_COLUMN_LETTERS.SHIPPING_LOCATION]: "shippinglocation",
  [SALES_COLUMN_LETTERS.BILLING_LOCATION]: "billinglocation",
  [SALES_COLUMN_LETTERS.ROUTE]: "route",
  [SALES_COLUMN_LETTERS.SKU_CODE]: "skucode",
};


