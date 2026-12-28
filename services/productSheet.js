import pool from "../config/postgresDB.js";



export const generateSKUCode = async(division)=>{
  const prefix = String(division).toLowerCase() === "woven" ? "WV" : "CR";
  const query = `
  SELECT COALESCE(
  MAX(CAST(SUBSTRING(sku_code FROM 3) AS INTEGER)),
  0) AS "lastNumber" FROM product_master
  WHERE sku_code LIKE $1
  `;

  const {rows} = await pool.query(query,[`${prefix}%`]);
  const lastNumber = Number(rows[0].lastNumber);
  return `${prefix}${String(lastNumber + 1).padStart(4,"0")}`;
}







