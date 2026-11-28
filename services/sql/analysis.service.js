import pool from '../../config/postgresDB.js';

export const getAnalysisOverviewService = async({
    startDate,endDate,
    division = "ALL",
    orderType="CUSTOMER"
})=>{
const query = `
WITH filtered_orders AS (
SELECT 
so.id,
so.customer,
so.order_type
FROM sales_orders so
WHERE 
so.order_date >= $1::date
AND so.order_date <= $2::date
AND (
$4 = 'CUSTOMER'
OR UPPER(so.order_type) = UPPER($4)
)
AND EXISTS (
SELECT 1 
FROM sales_items si
WHERE si.sales_order_id = so.id
AND (
$3 = 'ALL'
OR LOWER(si.division) = LOWER($3)
)
)
),
item_summary AS (
SELECT fo.id AS sales_order_id,
fo.customer,
COUNT(si.id) AS total_sales_items,
COALESCE(SUM(si.item_qty_meter),0) AS ordered_qty,
COALESCE(SUM(si.dispatched_qty),0) AS dispatched_qty,
COALESCE(SUM(si.cancelled_qty),0) AS cancelled_qty,
COALESCE(SUM(si.item_amount), 0) AS expected_sales
FROM filtered_orders fo
INNER JOIN sales_items si
ON si.sales_order_id = fo.id
WHERE 
$3 = 'ALL'
OR LOWER(si.division) = LOWER($3)
GROUP BY fo.id,fo.customer 
)
SELECT 
COUNT(*) AS total_orders,
COALESCE(SUM(total_sales_items), 0) AS total_sales_items,
COALESCE(SUM(expected_sales), 0) AS expected_sales,
COALESCE(SUM(ordered_qty), 0) AS total_received_qty,
COALESCE(SUM(dispatched_qty), 0) AS total_dispatched_qty,
COALESCE(SUM(
GREATEST(
ordered_qty - dispatched_qty - cancelled_qty,0
)),
0
) AS pending_dispatch_qty,
 COALESCE(SUM(cancelled_qty), 0) AS total_cancelled_qty,
 COUNT(DISTINCT NULLIF(TRIM(customer), ''))
 AS total_customers,
 COUNT(*) FILTER (
 WHERE cancelled_qty > 0
 AND cancelled_qty < ordered_qty
 ) AS partially_cancelled_orders,
  COUNT(*) FILTER (
  WHERE dispatched_qty > 0
  AND dispatched_qty + cancelled_qty >= ordered_qty
  AND cancelled_qty < ordered_qty
  ) AS partially_cancelled_orders,
   COUNT(*) FILTER(
   WHERE dispatched_qty + cancelled_qty < ordered_qty ) AS pending_orders
   FROM item_summary;  
`;
const values = [
    startDate,
    endDate,
    division,
    orderType
];

const rows = await pool.query(query,values);
return rows.rows;
}