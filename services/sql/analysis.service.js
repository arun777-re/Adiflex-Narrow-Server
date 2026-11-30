import pool from "../../config/postgresDB.js";

export const getAnalysisOverviewService = async ({
  startDate,
  endDate,
  division = "ALL",
  orderType = "CUSTOMER",
}) => {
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
  const values = [startDate, endDate, division, orderType];

  const rows = await pool.query(query, values);
  return rows.rows;
};

export const getCustomerPerformanceService = async ({
  startDate,
  endDate,
  division = "ALL",
  orderType = "CUSTOMER",
}) => {
  try {
    const query = `
      WITH filtered_items AS (
        SELECT
          so.id AS sales_order_id,
          so.customer,
          si.id AS sales_item_id,
          si.item_qty_meter,
          si.dispatched_qty,
          si.cancelled_qty,
          si.item_amount
        FROM sales_orders so
        INNER JOIN sales_items si
          ON si.sales_order_id = so.id
        WHERE
          so.order_date >= $1::date
          AND so.order_date <= $2::date
          AND (
            $3 = 'ALL'
            OR UPPER(si.division) = UPPER($3)
          )
          AND (
            $4 = 'ALL'
            OR UPPER(so.order_type) = UPPER($4)
          )
      ),

      order_summary AS (
        SELECT
          sales_order_id,
          COALESCE(
            NULLIF(TRIM(customer), ''),
            'Unknown'
          ) AS customer,

          COUNT(sales_item_id) AS total_sales_items,

          COALESCE(SUM(item_amount), 0) AS expected_sales,
          COALESCE(SUM(item_qty_meter), 0) AS ordered_qty,
          COALESCE(SUM(dispatched_qty), 0) AS dispatched_qty,
          COALESCE(SUM(cancelled_qty), 0) AS cancelled_qty

        FROM filtered_items
        GROUP BY
          sales_order_id,
          customer
      ),

      customer_performance AS (
        SELECT
          customer,

          COUNT(*) AS total_orders,
          SUM(total_sales_items) AS total_sales_items,

          SUM(expected_sales) AS expected_sales,
          SUM(ordered_qty) AS ordered_qty,
          SUM(dispatched_qty) AS dispatched_qty,
          SUM(cancelled_qty) AS cancelled_qty,

          SUM(
            GREATEST(
              ordered_qty - dispatched_qty - cancelled_qty,
              0
            )
          ) AS pending_dispatch_qty

        FROM order_summary
        GROUP BY customer
      )

      SELECT
        customer,
        total_orders,
        total_sales_items,
        expected_sales,
        ordered_qty,
        dispatched_qty,
        cancelled_qty,
        pending_dispatch_qty

      FROM customer_performance
      ORDER BY
        expected_sales DESC,
        customer ASC
      LIMIT 10;
    `;

    const values = [startDate, endDate, division, orderType];

    const { rows } = await pool.query(query, values);

    return rows;
  } catch (error) {
    console.error("Error fetching customer performance:", error);
    throw error;
  }
};


export const getSalesTrendsService = async ( {
  startDate,
  endDate,
  division = "ALL",
  period = "MONTHLY",
}) => {
  const allowedPeriods = [
    "WEEKLY",
    "MONTHLY",
    "HALFYEARLY",
    "YEARLY",
  ];

  const allowedDivisions = ["ALL", "WOVEN", "CROCHET"];

  if (!startDate || !endDate) {
    throw new Error("Start date and end date are required.");
  }

  if (new Date(startDate) > new Date(endDate)) {
    throw new Error("Start date cannot be greater than end date.");
  }

  if (!allowedPeriods.includes(period)) {
    throw new Error("Invalid trend period.");
  }

  if (!allowedDivisions.includes(division.toUpperCase())) {
    throw new Error("Invalid division.");
  }

  const query = `
    WITH params AS (
      SELECT
        $1::date AS start_date,
        $2::date AS end_date,
        UPPER($3::text) AS division,
        UPPER($4::text) AS period
    ),

    period_config AS (
      SELECT
        *,
        CASE period
          WHEN 'WEEKLY' THEN INTERVAL '1 week'
          WHEN 'MONTHLY' THEN INTERVAL '1 month'
          WHEN 'HALFYEARLY' THEN INTERVAL '6 months'
          WHEN 'YEARLY' THEN INTERVAL '1 year'
        END AS period_interval,

        CASE period
          WHEN 'WEEKLY' THEN DATE_TRUNC('week', start_date)
          WHEN 'MONTHLY' THEN DATE_TRUNC('month', start_date)
          WHEN 'HALFYEARLY' THEN
            DATE_TRUNC('year', start_date)
            + CASE
                WHEN EXTRACT(MONTH FROM start_date) > 6
                THEN INTERVAL '6 months'
                ELSE INTERVAL '0 months'
              END
          WHEN 'YEARLY' THEN DATE_TRUNC('year', start_date)
        END AS first_period,

        CASE period
          WHEN 'WEEKLY' THEN DATE_TRUNC('week', end_date)
          WHEN 'MONTHLY' THEN DATE_TRUNC('month', end_date)
          WHEN 'HALFYEARLY' THEN
            DATE_TRUNC('year', end_date)
            + CASE
                WHEN EXTRACT(MONTH FROM end_date) > 6
                THEN INTERVAL '6 months'
                ELSE INTERVAL '0 months'
              END
          WHEN 'YEARLY' THEN DATE_TRUNC('year', end_date)
        END AS last_period

      FROM params
    ),

    period_calendar AS (
      SELECT
        GENERATE_SERIES(
          first_period - period_interval,
          last_period,
          period_interval
        ) AS period_start,
        period
      FROM period_config
    ),

    filtered_sales AS (
      SELECT
        so.id AS sales_order_id,
        so.order_date,
        si.id AS sales_item_id,
        si.item_amount,
        si.item_qty_meter,
        si.dispatched_qty,
        si.cancelled_qty

      FROM sales_orders so

      INNER JOIN sales_items si
        ON si.sales_order_id = so.id

      CROSS JOIN period_config pc

      WHERE
        so.order_type = 'CUSTOMER'

        AND so.order_date >= (
          pc.first_period - pc.period_interval
        )

        AND so.order_date < (
          pc.last_period + pc.period_interval
        )

        AND (
          pc.division = 'ALL'
          OR UPPER(si.division) = pc.division
        )
    ),

    period_sales AS (
      SELECT
        CASE pc.period

          WHEN 'WEEKLY' THEN
            DATE_TRUNC('week', fs.order_date)

          WHEN 'MONTHLY' THEN
            DATE_TRUNC('month', fs.order_date)

          WHEN 'HALFYEARLY' THEN
            DATE_TRUNC('year', fs.order_date)
            + CASE
                WHEN EXTRACT(MONTH FROM fs.order_date) > 6
                THEN INTERVAL '6 months'
                ELSE INTERVAL '0 months'
              END

          WHEN 'YEARLY' THEN
            DATE_TRUNC('year', fs.order_date)

        END AS period_start,

        COUNT(DISTINCT fs.sales_order_id) AS total_orders,
        COUNT(fs.sales_item_id) AS total_sales_items,

        SUM(COALESCE(fs.item_amount, 0)) AS expected_sales,

        SUM(COALESCE(fs.item_qty_meter, 0)) AS ordered_qty,

        SUM(COALESCE(fs.dispatched_qty, 0)) AS dispatched_qty,

        SUM(COALESCE(fs.cancelled_qty, 0)) AS cancelled_qty,

        SUM(
          GREATEST(
            COALESCE(fs.item_qty_meter, 0)
            - COALESCE(fs.dispatched_qty, 0)
            - COALESCE(fs.cancelled_qty, 0),
            0
          )
        ) AS pending_dispatch_qty

      FROM filtered_sales fs
      CROSS JOIN period_config pc

      GROUP BY 1
    ),

    complete_periods AS (
      SELECT
        cal.period_start,

        COALESCE(ps.total_orders, 0) AS total_orders,
        COALESCE(ps.total_sales_items, 0) AS total_sales_items,
        COALESCE(ps.expected_sales, 0) AS expected_sales,
        COALESCE(ps.ordered_qty, 0) AS ordered_qty,
        COALESCE(ps.dispatched_qty, 0) AS dispatched_qty,
        COALESCE(ps.cancelled_qty, 0) AS cancelled_qty,
        COALESCE(ps.pending_dispatch_qty, 0) AS pending_dispatch_qty

      FROM period_calendar cal

      LEFT JOIN period_sales ps
        ON ps.period_start = cal.period_start
    ),

    comparison AS (
      SELECT
        *,

        LAG(expected_sales) OVER (
          ORDER BY period_start
        ) AS previous_expected_sales,

        LAG(total_orders) OVER (
          ORDER BY period_start
        ) AS previous_total_orders,

        LAG(ordered_qty) OVER (
          ORDER BY period_start
        ) AS previous_ordered_qty,

        LAG(dispatched_qty) OVER (
          ORDER BY period_start
        ) AS previous_dispatched_qty

      FROM complete_periods
    )

    SELECT
      period_start,

      total_orders,
      total_sales_items,
      expected_sales,
      ordered_qty,
      dispatched_qty,
      cancelled_qty,
      pending_dispatch_qty,

      previous_expected_sales,
      previous_total_orders,
      previous_ordered_qty,
      previous_dispatched_qty,

      CASE
        WHEN previous_expected_sales IS NULL THEN NULL
        WHEN previous_expected_sales = 0 THEN NULL
        ELSE ROUND(
          (
            (expected_sales - previous_expected_sales)
            / previous_expected_sales
          ) * 100,
          2
        )
      END AS sales_growth_percentage

    FROM comparison

    WHERE period_start >= (
      SELECT first_period FROM period_config
    )

    ORDER BY period_start;
  `;

  const result = await pool.query(query, [
    startDate,
    endDate,
    division,
    period,
  ]);

  return result.rows;
};

