import pool from "../../config/postgresDB.js";

import { convertToMeter } from "../../helpers/salesOrderHelpers.js";
import { generateNextCycleId } from "../../helpers/productionHelpers.js";
import {
  ALLOWED_DIVISIONS,
  ALLOWED_ORDER_TYPE,
} from "../../constants/divisions.js";
import { sendNotification } from "../../helpers/notificationHelper.js";
import { getCurrentDateTime } from "../../config/db.js";
import { generateNextSoNo } from "../../helpers/sql/salesOrder.helper.js";
import { USERIDS } from "../../constants/userColumns.js";
import { insertProductionProcess } from "./production.service.js";
import { reserveFinishedGoodsStock,releaseFinishedGoodsReservation } from "./fg.service.js";

export const getSalesOrdersService = async ({
  startDate = null,
  endDate = null,
  division = "ALL",
  customer = "ALL",
}) => {
  const query = `
    WITH filtered_orders AS (
      SELECT so.*
      FROM sales_orders so
      WHERE
        ($1::date IS NULL OR so.order_date >= $1::date)

        AND so.order_date < (
          COALESCE($2::date, CURRENT_DATE) + INTERVAL '1 day'
        )

        AND (
          COALESCE(NULLIF($4::text, ''), 'ALL') = 'ALL'
          OR UPPER(TRIM(so.customer)) = UPPER(TRIM($4))
        )

        AND (
          COALESCE(NULLIF($3::text, ''), 'ALL') = 'ALL'
          OR EXISTS (
            SELECT 1
            FROM sales_items si
            WHERE si.sales_order_id = so.id
              AND UPPER(TRIM(si.division)) = UPPER(TRIM($3))
          )
        )
    ),

    order_summary AS (
      SELECT
        COUNT(*) FILTER (
          WHERE LOWER(TRIM(COALESCE(overall_status, ''))) = 'completed'
        ) AS completed_orders,

        COUNT(*) FILTER (
          WHERE LOWER(TRIM(COALESCE(overall_status, ''))) <> 'completed'
        ) AS total_pending_orders

      FROM filtered_orders
    ),

    limited_orders AS (
      SELECT *
      FROM filtered_orders
      ORDER BY order_date DESC, id DESC
      LIMIT 200
    )

    SELECT
      lo.id,
      lo.so_no,
      lo.order_date,

      si.sku_code AS skucode,
      si.manufactured_qty,
      si.total_wastage_qty,
      si.dispatched_qty,

      lo.customer,
      si.item_name AS product_name,

      lo.order_type,
      lo.route,
      lo.party_po,

      si.id AS sales_items_id,
      si.division,

      si.item_qty AS so_qty,
      si.item_unit AS unit,
      si.item_qty_meter AS so_qty_in_meter,

      si.item_rate AS standard_rate,
      si.rate_adjustment,
      si.final_rate,

      si.opening_fg_qty,
      si.production_qty,
      si.cancelled_qty,

      NULL AS job_work,

      lo.order_received_by,
      lo.overall_status AS status,

      lo.billing_location,
      lo.shipping_location,

      lo.order_amount,
      lo.committed_date,

      lo.cancelled_at,
      lo.cancelled_by,
      lo.cancellation_reason,

      os.total_pending_orders,
      os.completed_orders

    FROM limited_orders lo

    LEFT JOIN sales_items si
      ON si.sales_order_id = lo.id
      AND (
        COALESCE(NULLIF($3::text, ''), 'ALL') = 'ALL'
        OR UPPER(TRIM(si.division)) = UPPER(TRIM($3))
      )

    CROSS JOIN order_summary os

    ORDER BY lo.order_date DESC, lo.id DESC, si.id;
  `;

  const { rows } = await pool.query(query, [
    startDate || null,
    endDate || null,
    division || "ALL",
    customer || "ALL",
  ]);

  return rows;
};

// update sales order service

export const updateSalesOrderService = async ({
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
}) => {
  const client = await pool.connect();

  try {
    await client.query("BEGIN");

    // 1. Find and lock Sales Order
    const orderResult = await client.query(
      `
        SELECT id, order_type
        FROM sales_orders
        WHERE so_no = $1
        FOR UPDATE
      `,
      [soNo],
    );

    if (!orderResult.rows.length) {
      const error = new Error(`Sales Order ${soNo} not found.`);
      error.statusCode = 404;
      throw error;
    }

    const order = orderResult.rows[0];
    const orderId = order.id;
    const orderType = String(order.order_type || "").toUpperCase();

    // 2. Find Sales Item using sales_items_id
    const itemResult = await client.query(
      `
        SELECT *
        FROM sales_items
        WHERE sales_order_id = $1
          AND id = $2
        FOR UPDATE
      `,
      [orderId, sales_items_id],
    );

    if (!itemResult.rows.length) {
      const error = new Error(
        `Sales Item ${sales_items_id} not found in Sales Order ${soNo}.`,
      );
      error.statusCode = 404;
      throw error;
    }

    const item = itemResult.rows[0];
    const itemId = item.id;

    const oldSku = String(item.sku_code || "").trim().toUpperCase();
    const newSku = String(skucode || oldSku).trim().toUpperCase();

    if (!newSku) {
      throw new Error("New SKU is required.");
    }

    const isSkuChanged = oldSku !== newSku;

    // 3. Calculate quantity and rate
    const selectedUnit = String(
      unit ?? item.item_unit,
    ).trim().toUpperCase();

    const quantity = Number(soQty ?? item.item_qty);

    if (!Number.isFinite(quantity) || quantity <= 0) {
      throw new Error("Invalid Sales Order quantity.");
    }

    const currentRate = Number(rate ?? item.item_rate ?? 0);
    const currentAdjustment = Number(
      rateadjustment ?? item.rate_adjustment ?? 0,
    );

    if (
      !Number.isFinite(currentRate) ||
      !Number.isFinite(currentAdjustment)
    ) {
      throw new Error("Invalid rate or rate adjustment.");
    }

    const calculatedFinalRate = currentRate + currentAdjustment;

    if (calculatedFinalRate < 0) {
      throw new Error("Final rate cannot be negative.");
    }

    // 4. Get selected SKU product master
    const productResult = await client.query(
      `
        SELECT
          id,
          sku_code,
          product_name,
          division,
          basic_unit,
          meter_per_roll,
          meter_per_kg,
          status
        FROM product_master
        WHERE UPPER(TRIM(sku_code)) = $1
        LIMIT 1
        FOR UPDATE
      `,
      [newSku],
    );

    if (!productResult.rows.length) {
      throw new Error(`Product SKU ${newSku} not found.`);
    }

    const product = productResult.rows[0];

    if (
      !["ACTIVE", "ENABLED"].includes(
        String(product.status || "").trim().toUpperCase(),
      )
    ) {
      throw new Error(`Product SKU ${newSku} is not active.`);
    }

    // 5. Validate division on SKU change
    if (
      isSkuChanged &&
      String(item.division || "").trim().toUpperCase() !==
        String(product.division || "").trim().toUpperCase()
    ) {
      throw new Error(
        "SKU change is not allowed across different divisions.",
      );
    }

    // 6. Convert quantity into meter
    let quantityInMeter = quantity;

    if (selectedUnit === "ROLL" || selectedUnit === "KG") {
      const conversionFactor =
        selectedUnit === "ROLL"
          ? Number(product.meter_per_roll || 0)
          : Number(product.meter_per_kg || 0);

      if (conversionFactor <= 0) {
        throw new Error(
          `Invalid ${selectedUnit} to meter conversion for ${newSku}.`,
        );
      }

      quantityInMeter = quantity * conversionFactor;
    } else if (selectedUnit !== "METER") {
      throw new Error(`Invalid unit: ${selectedUnit}`);
    }

    const calculatedAmount =
      quantityInMeter * calculatedFinalRate;

    let availableStock = Number(item.opening_fg_qty || 0);
    let productionQty = Number(item.production_qty || 0);

    // =====================================================
    // 7. SKU CHANGE WORKFLOW
    // =====================================================

    if (isSkuChanged) {
      // 7A. Check other sales items with same old SKU.
      // production_master currently does not have sales_item_id,
      // so multiple matching items would make cycle mapping ambiguous.
      const duplicateItemResult = await client.query(
        `
          SELECT id
          FROM sales_items
          WHERE sales_order_id = $1
            AND UPPER(TRIM(sku_code)) = $2
            AND id <> $3
        `,
        [orderId, oldSku, itemId],
      );

      if (duplicateItemResult.rows.length > 0) {
        throw new Error(
          "SKU change cannot be mapped safely because another Sales Item has the same old SKU in this Sales Order.",
        );
      }

      // 7B. Check dispatch from Sales Item
      const dispatchedQty = Number(item.dispatched_qty || 0);

      if (dispatchedQty > 0) {
        throw new Error(
          "SKU change is not allowed because dispatch has already happened.",
        );
      }

      // 7C. Lock old SKU production cycles
      const productionResult = await client.query(
        `
          SELECT *
          FROM production_master
          WHERE sales_order_id = $1
            AND UPPER(TRIM(sku_code)) = $2
          ORDER BY id
          FOR UPDATE
        `,
        [orderId, oldSku],
      );

      const productionIds = productionResult.rows.map(
        (row) => row.id,
      );

      if (productionIds.length > 0) {
        // Check whether any production has actually started
        const stageResult = await client.query(
          `
            SELECT
              COUNT(*) FILTER (
                WHERE
                  started_at IS NOT NULL
                  OR COALESCE(processed_qty, 0) > 0
                  OR COALESCE(accepted_qty, 0) > 0
                  OR COALESCE(released_qty, 0) > 0
              ) AS started_count
            FROM production_stage_runs
            WHERE production_process_id = ANY($1::BIGINT[])
          `,
          [productionIds],
        );

        const startedStageCount = Number(
          stageResult.rows[0]?.started_count || 0,
        );

        const startedCycle = productionResult.rows.some(
          (cycle) =>
            Number(cycle.actual_cycle_production_qty || 0) > 0 ||
            Number(cycle.total_production_qty || 0) > 0 ||
            ["IN_PROGRESS", "COMPLETED"].includes(
              String(cycle.status || "").trim().toUpperCase(),
            ),
        );

        if (startedStageCount > 0 || startedCycle) {
          throw new Error(
            "SKU change is not allowed because production has already started.",
          );
        }

        // Without sales_item_id in production_master, safely update
        // only one pending cycle. Multiple cycles need explicit mapping.
        if (productionResult.rows.length > 1) {
          throw new Error(
            "Multiple pending production cycles found for this SKU. Cannot safely remap them without sales_item_id mapping.",
          );
        }
      }

      // 7D. Check dispatch recorded in reservation rows too
      const reservationDispatchResult = await client.query(
        `
          SELECT COALESCE(SUM(dispatched_qty_meter), 0) AS dispatched_qty
          FROM fg_stock_reservations
          WHERE sales_item_id = $1
        `,
        [itemId],
      );

      if (
        Number(
          reservationDispatchResult.rows[0]?.dispatched_qty || 0,
        ) > 0
      ) {
        throw new Error(
          "SKU change is not allowed because reservation dispatch has already happened.",
        );
      }

      // 7E. Release old SKU reservation for CUSTOMER orders
      if (orderType === "CUSTOMER") {
        await releaseFinishedGoodsReservation({
          client,
          salesItemId: itemId,
        });
      }

      // 7F. Calculate new SKU stock and reserve using existing helper
      if (orderType === "CUSTOMER") {
        const fgResult = await client.query(
          `
            SELECT
              id,
              sku_code,
              product_name,
              division,
              available_qty_meter,
              reserved_qty_meter,
              dispatched_qty_meter
            FROM finished_goods
            WHERE UPPER(TRIM(sku_code)) = $1
              AND LOWER(division) = LOWER($2)
            FOR UPDATE
          `,
          [newSku, product.division],
        );

        if (!fgResult.rows.length) {
          throw new Error(
            `Finished Goods stock not found for new SKU ${newSku}.`,
          );
        }

        const fgStock = fgResult.rows[0];

        availableStock = Math.max(
          Number(fgStock.available_qty_meter || 0),
          0,
        );

        // Existing helper allocates available stock and creates
        // WAITING_FOR_STOCK for the remaining requested quantity.
        await reserveFinishedGoodsStock({
          client,
          salesItemId: itemId,
          finishedGoodsId: fgStock.id,
          quantity: quantityInMeter,
          skuCode: newSku,
        });

        productionQty = Math.max(
          quantityInMeter - availableStock,
          0,
        );
      } else {
        // INTERNAL order: no FG reservation
        availableStock = 0;
        productionQty = quantityInMeter;
      }

      // 7G. Update pending production cycle SKU and product name
      if (productionResult.rows.length === 1) {
        await client.query(
          `
            UPDATE production_master
            SET
              sku_code = $1,
              product_name = $2,
              production_target_qty = $3,
              cycle_remaining_production_qty = $3,
              so_qty = $4,
              available_in_stock = $5,
              updated_at = NOW()
            WHERE id = $6
          `,
          [
            newSku,
            product.product_name,
            productionQty,
            quantityInMeter,
            availableStock,
            productionResult.rows[0].id,
          ],
        );
      }
    }

    // =====================================================
    // 8. UPDATE SALES ITEM
    // =====================================================

    await client.query(
      `
        UPDATE sales_items
        SET
          sku_code = $1,
          item_name = $2,
          division = $3,
          item_qty = $4,
          item_qty_meter = $5,
          item_unit = $6,
          item_rate = $7,
          rate_adjustment = $8,
          final_rate = $9,
          item_amount = $10,
          opening_fg_qty = $11,
          production_qty = $12,
          updated_at = NOW()
        WHERE id = $13
      `,
      [
        newSku,
        product.product_name,
        product.division,
        quantity,
        quantityInMeter,
        selectedUnit,
        currentRate,
        currentAdjustment,
        calculatedFinalRate,
        calculatedAmount,
        availableStock,
        productionQty,
        itemId,
      ],
    );

    // =====================================================
    // 9. UPDATE SALES ORDER HEADER
    // =====================================================

    await client.query(
      `
        UPDATE sales_orders
        SET
          shipping_location = COALESCE($1, shipping_location),
          billing_location = COALESCE($2, billing_location),
          route = COALESCE($3, route),
          updated_at = NOW()
        WHERE id = $4
      `,
      [
        shippinglocation ?? null,
        billinglocation ?? null,
        route ?? null,
        orderId,
      ],
    );

    // =====================================================
    // 10. RECALCULATE ORDER TOTALS
    // =====================================================

    await client.query(
      `
        UPDATE sales_orders
        SET
          total_items = (
            SELECT COUNT(*)
            FROM sales_items
            WHERE sales_order_id = $1
          ),
          total_order_qty_meter = (
            SELECT COALESCE(SUM(item_qty_meter), 0)
            FROM sales_items
            WHERE sales_order_id = $1
          ),
          order_amount = (
            SELECT COALESCE(SUM(item_amount), 0)
            FROM sales_items
            WHERE sales_order_id = $1
          ),
          updated_at = NOW()
        WHERE id = $1
      `,
      [orderId],
    );

    await client.query("COMMIT");

    return {
      success: true,
      message: isSkuChanged
        ? "Sales Order SKU changed successfully."
        : "Sales Order updated successfully.",
      so_no: soNo,
      sales_items_id: itemId,
      old_sku: oldSku,
      new_sku: newSku,
      sku_changed: isSkuChanged,
      item_qty: quantity,
      item_qty_meter: quantityInMeter,
      item_rate: currentRate,
      rate_adjustment: currentAdjustment,
      final_rate: calculatedFinalRate,
      item_amount: calculatedAmount,
      available_stock: availableStock,
      production_qty: productionQty,
    };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
};

/**
 * Create Sales Order
 *
 * Flow:
 * 1. Validate request
 * 2. Generate SO number
 * 3. BEGIN transaction
 * 4. Fetch Product Master
 * 5. Lock FG Inventory rows
 * 6. Create Sales Order header
 * 7. Create Sales Order items
 * 8. Consume FG
 * 9. Create Dispatch / Production records
 * 10. COMMIT
 * 11. Send notifications
 *
 * IMPORTANT:
 * Notifications are intentionally outside the transaction.
 */

// export const createSalesOrderService = async (req) => {
//   console.log("🔥 createSalesOrderService started");

//   let client;

//   try {
//     // ========================================================
//     // REQUEST DATA
//     // ========================================================

//     const {
//       date,
//       customer,
//       ordertype,
//       jobWork,
//       orderReceivedBy,
//       products,
//       shippinglocation,
//       freight,
//       billinglocation,
//       route,
//       partyPO,
//     } = req.body;

//     // ========================================================
//     // BASIC VALIDATION
//     // ========================================================

//     if (
//       !date ||
//       !customer ||
//       !Array.isArray(products) ||
//       products.length === 0 ||
//       !shippinglocation ||
//       !billinglocation ||
//       !route
//     ) {
//       throw new Error(
//         "Date, Customer, Products, Route and Location are required"
//       );
//     }

//     // ========================================================
//     // ORDER TYPE
//     // ========================================================

//     const normalizedOrderType = String(ordertype || "")
//       .trim()
//       .toUpperCase();

//     if (!ALLOWED_ORDER_TYPE.includes(normalizedOrderType)) {
//       throw new Error("Invalid Order Type");
//     }

//     // ========================================================
//     // DIVISION VALIDATION
//     // ========================================================

//     const normalizedProducts = products.map((item, index) => {
//       const division = String(item?.division || "")
//         .trim()
//         .toLowerCase();

//       if (!ALLOWED_DIVISIONS.includes(division)) {
//         throw new Error(
//           `Invalid Division for product ${index + 1}: ${
//             item?.skucode || "Unknown SKU"
//           }`
//         );
//       }

//       if (!item?.skucode) {
//         throw new Error(
//           `SKU Code is required for product ${index + 1}`
//         );
//       }

//       return {
//         ...item,
//         division,
//       };
//     });

//     // ========================================================
//     // DB CONNECTION
//     // ========================================================

//     client = await pool.connect();

//     console.time("🔥 TOTAL SQL SALES ORDER");

//     await client.query("BEGIN");

//     console.log("🟢 SQL TRANSACTION BEGIN");

//     // ========================================================
//     // GENERATE SO NUMBER
//     // ========================================================

//     const soNo = await generateNextSoNo(client);

//     console.log("🧾 Generated SO:", soNo);

//     // ========================================================
//     // PROCESS PRODUCTS
//     // ========================================================

//     const processedProducts = [];

//     let totalOrderQtyMeter = 0;
//     let totalProductionQty = 0;
//     let totalOrderAmount = 0;

//     for (const item of normalizedProducts) {
//       const soQty = Number(item.qty) || 0;

//       if (soQty <= 0) {
//         throw new Error(
//           `Invalid quantity for SKU: ${item.skucode}`
//         );
//       }

//       // ------------------------------------------------------
//       // PRODUCT MASTER
//       // ------------------------------------------------------

//       const productResult = await client.query(
//         `
//           SELECT
//             id,
//             sku_code,
//             product_name,
//             division,
//             size,
//             color,
//             rate,
//             basic_unit,
//             meter_per_roll,
//             meter_per_kg,
//             status
//           FROM product_master
//           WHERE sku_code = $1
//           LIMIT 1
//         `,
//         [item.skucode]
//       );

//       if (!productResult.rows.length) {
//         throw new Error(
//           `Product not found in Product Master: ${item.skucode}`
//         );
//       }

//       const productMaster = productResult.rows[0];

//       // ------------------------------------------------------
//       // PRODUCT STATUS
//       // ------------------------------------------------------

//       const productStatus = String(productMaster.status || "")
//         .trim()
//         .toLowerCase();

//       if (
//         productStatus &&
//         !["active", "enabled"].includes(productStatus)
//       ) {
//         throw new Error(
//           `Product is not active: ${item.skucode}`
//         );
//       }

//       // ------------------------------------------------------
//       // RATE
//       // ------------------------------------------------------

//       const itemRate = Number(item.rate) || 0;

//       const rateAdjustment = Number(item.rateadjustment) || 0;

//       const finalRate =
//         Number(item.finalrate) || itemRate + rateAdjustment;

//       // ======================================================
//       // INTERNAL ORDER
//       // ======================================================

//       if (normalizedOrderType === "INTERNAL") {
//         const productionQty = soQty;

//         const itemAmount = finalRate * productionQty;

//         const cycleId = generateNextCycleId({
//           soNo,
//           skucode: item.skucode,
//           division: item.division,
//         });

//         processedProducts.push({
//           item,
//           productMaster,

//           soQty,
//           soMeterQty: productionQty,

//           freeStock: 0,
//           dispatchQty: 0,
//           productionQty,

//           itemRate,
//           rateAdjustment,
//           finalRate,
//           itemAmount,

//           status: "Pending Production",

//           cycleId,
//           fgStock: null,
//         });

//         totalOrderQtyMeter += productionQty;
//         totalProductionQty += productionQty;
//         totalOrderAmount += itemAmount;

//         continue;
//       }

//       // ======================================================
//       // CUSTOMER ORDER
//       // ======================================================

//       const soMeterQty = convertToMeter({
//         qty: soQty,
//         unit: item.unit,
//         basicUnit: productMaster.basic_unit,
//         meterPerRoll: productMaster.meter_per_roll,
//         meterPerKg: productMaster.meter_per_kg,
//       });

//       if (soMeterQty <= 0) {
//         throw new Error(
//           `Unable to calculate meter quantity for SKU: ${item.skucode}`
//         );
//       }

//       // ------------------------------------------------------
//       // LOCK FG STOCK
//       // ------------------------------------------------------

//       const fgResult = await client.query(
//         `
//           SELECT
//             id,
//             sku_code,
//             product_name,
//             division,
//             available_qty_meter,
//             reserved_qty_meter,
//             dispatched_qty_meter
//           FROM finished_goods
//           WHERE sku_code = $1
//             AND LOWER(division) = LOWER($2)
//           FOR UPDATE
//         `,
//         [item.skucode, item.division]
//       );

//       const fgStock = fgResult.rows[0] || null;

//       const freeStock = Math.max(Number(
//         fgStock?.available_qty_meter || 0
//       ));

//       // ------------------------------------------------------
//       // FG RESERVATION / PRODUCTION CALCULATION
//       // ------------------------------------------------------

//       const dispatchQty = Math.min(
//         freeStock,
//         soMeterQty
//       );

//       const productionQty = Math.max(
//         soMeterQty - dispatchQty,
//         0
//       );

//       const status =
//         productionQty === 0
//           ? "Ready To Dispatch"
//           : "Pending Production";

//       // ------------------------------------------------------
//       // ITEM AMOUNT
//       // ------------------------------------------------------

//       const itemAmount = finalRate * soMeterQty;

//       // ------------------------------------------------------
//       // PRODUCTION CYCLE
//       // ------------------------------------------------------

//       let cycleId = null;

//       if (productionQty > 0) {
//         cycleId = generateNextCycleId({
//           client,
//           soNo,
//           skucode: item.skucode,
//           division: item.division,
//         });
//       }

//       // ------------------------------------------------------
//       // STORE PRODUCT
//       // ------------------------------------------------------

//       processedProducts.push({
//         item,
//         productMaster,

//         soQty,
//         soMeterQty,

//         freeStock,
//         dispatchQty,
//         productionQty,

//         itemRate,
//         rateAdjustment,
//         finalRate,
//         itemAmount,

//         status,
//         cycleId,
//         fgStock,
//       });

//       totalOrderQtyMeter += soMeterQty;
//       totalProductionQty += productionQty;
//       totalOrderAmount += itemAmount;
//     }

//     // ========================================================
//     // OVERALL ORDER STATUS
//     // ========================================================

//     const hasProduction = processedProducts.some(
//       (item) => item.productionQty > 0
//     );

//     const overallStatus = hasProduction
//       ? "Pending Production"
//       : "Ready To Dispatch";

//     // ========================================================
//     // INSERT SALES ORDER HEADER
//     // ========================================================

//     const salesOrderResult = await client.query(
//       `
//         INSERT INTO sales_orders (
//           so_no,
//           order_date,
//           customer,
//           order_type,
//           route,
//           party_po,
//           order_received_by,
//           overall_status,
//           billing_location,
//           shipping_location,
//           total_items,
//           total_order_qty_meter,
//           total_manufactured_qty,
//           total_dispatched_qty,
//           order_amount,
//           committed_date
//         )
//         VALUES (
//           $1, $2, $3, $4, $5,
//           $6, $7, $8, $9, $10,
//           $11, $12, $13, $14, $15,
//           NULL
//         )
//         RETURNING *
//       `,
//       [
//         soNo,
//         date,
//         customer,
//         normalizedOrderType,
//         route,
//         partyPO || null,
//         orderReceivedBy || null,
//         overallStatus,
//         billinglocation,
//         shippinglocation,
//         normalizedProducts.length,
//         totalOrderQtyMeter,
//         0,
//         0,
//         totalOrderAmount,
//       ]
//     );

//     const salesOrder = salesOrderResult.rows[0];

//     console.log(
//       "✅ Sales order header inserted:",
//       salesOrder.id
//     );

//     // ========================================================
//     // INSERT SALES ITEMS + FG RESERVATION
//     // ========================================================

//     for (const processed of processedProducts) {
//       const {
//         item,
//         productMaster,
//         soQty,
//         soMeterQty,
//         freeStock,
//         dispatchQty,
//         productionQty,
//         itemRate,
//         rateAdjustment,
//         finalRate,
//         itemAmount,
//         fgStock,
//       } = processed;

//       const salesItemsResult = await client.query(
//         `
//           INSERT INTO sales_items (
//             sales_order_id,
//             sku_code,
//             item_name,
//             division,
//             item_unit,
//             item_qty,
//             item_qty_meter,
//             item_rate,
//             rate_adjustment,
//             final_rate,
//             item_amount,
//             opening_fg_qty,
//             production_qty,
//             manufactured_qty,
//             dispatched_qty
//           )
//           VALUES (
//             $1, $2, $3, $4, $5,
//             $6, $7, $8, $9, $10,
//             $11, $12, $13, $14, $15
//           )
//           RETURNING id
//         `,
//         [
//           salesOrder.id,
//           item.skucode,
//           item.product || productMaster.product_name || null,
//           item.division,
//           item.unit || productMaster.basic_unit,
//           soQty,
//           soMeterQty,
//           itemRate,
//           rateAdjustment,
//           finalRate,
//           itemAmount,
//           freeStock || 0,
//           productionQty,
//           0,
//           0,
//         ]
//       );

//       const salesItemId = salesItemsResult.rows[0].id;

//       // ------------------------------------------------------
//       // RESERVE FG STOCK
//       // ------------------------------------------------------

//       if (
//         normalizedOrderType === "CUSTOMER" &&
//         dispatchQty > 0
//       ) {
//         if (!fgStock) {
//           throw new Error(
//             `FG stock not found for SKU: ${item.skucode}`
//           );
//         }

//         await reserveFinishedGoodsStock({
//           client,
//           salesItemId,
//           finishedGoodsId: fgStock.id,
//           quantity: dispatchQty,
//           skuCode: item.skucode,
//         });
//       }
//     }

//     console.log(
//       `✅ ${processedProducts.length} sales items inserted`
//     );

//     // ========================================================
//     // PRODUCTION PROCESS
//     // ========================================================

//     for (const processed of processedProducts) {
//       const {
//         item,
//         productionQty,
//         cycleId,
//         soMeterQty,
//         freeStock,
//       } = processed;

//       if (productionQty <= 0) {
//         continue;
//       }

//       if (!cycleId) {
//         throw new Error(
//           `Cycle ID missing for production SKU: ${item.skucode}`
//         );
//       }

//       await insertProductionProcess({
//         client,

//         salesOrderID: salesOrder.id,
//         soNo,

//         so_qty: soMeterQty,
//         cycleId,

//         skuCode: item.skucode,

//         productName:
//           item.product || processed.productMaster.product_name,

//         customer,
//         orderType: normalizedOrderType,

//         productionQty,
//         division: item.division,

//         jobWork,

//         committedDate: null,
//         orderReceivedBy,

//         availableInStock: freeStock ?? 0,
//       });

//       console.log(
//         `Production row created: SO=${soNo}, ` +
//         `SalesOrderID=${salesOrder.id}, ` +
//         `SKU=${item.skucode}, Cycle=${cycleId}`
//       );
//     }

//     // ========================================================
//     // COMMIT
//     // ========================================================

//     await client.query("COMMIT");

//     console.log("🟢 SQL TRANSACTION COMMITTED");

//     console.timeEnd("🔥 TOTAL SQL SALES ORDER");

//     // ========================================================
//     // NOTIFICATIONS
//     // ========================================================

//     try {
//       const notifications = [];

//       if (totalProductionQty > 0) {
//         notifications.push({
//           userID: USERIDS.productionwoven,
//           role: "productionSupervisor",
//           division: "all",
//           type: "SALES_ORDER",
//           title: "New Sales Order",
//           message: `Sales Order ${soNo} requires production.`,
//           reference: soNo,
//         });
//       }

//       const totalReservedQty = processedProducts.reduce(
//         (sum, item) => sum + item.dispatchQty,
//         0
//       );

//       if (totalReservedQty > 0) {
//         notifications.push({
//           userID: USERIDS.dispatch,
//           role: "dispatch",
//           division: "all",
//           type: "SALES_ORDER",
//           title: "Sales Order Ready To Dispatch",
//           message: `Sales Order ${soNo} has FG reserved and is ready for dispatch.`,
//           reference: soNo,
//         });
//       }

//       if (notifications.length > 0) {
//         await Promise.allSettled(
//           notifications.map((notification) =>
//             sendNotification(notification)
//           )
//         );
//       }
//     } catch (notificationError) {
//       console.error(
//         "⚠️ Sales order created but notification failed:",
//         notificationError
//       );
//     }

//     // ========================================================
//     // SUCCESS RESPONSE
//     // ========================================================

//     const totalReservedQty = processedProducts.reduce(
//       (sum, item) => sum + item.dispatchQty,
//       0
//     );

//     return {
//       success: true,
//       message: "Sales Order Created Successfully",

//       soNo,
//       salesOrderId: salesOrder.id,

//       totalItems: normalizedProducts.length,

//       totalOrderQtyMeter,
//       totalProductionQty,

//       totalReservedQty,
//       totalDispatchedQty: 0,

//       totalOrderAmount,
//       overallStatus,
//     };

//   } catch (error) {
//     if (client) {
//       try {
//         await client.query("ROLLBACK");
//         console.log("🔴 SQL TRANSACTION ROLLED BACK");
//       } catch (rollbackError) {
//         console.error(
//           "❌ ROLLBACK ERROR:",
//           rollbackError
//         );
//       }
//     }

//     console.error(
//       "❌ createSalesOrderService ERROR:",
//       error
//     );

//     throw error;

//   } finally {
//     if (client) {
//       client.release();
//     }
//   }
// };

export const createSalesOrderService = async (req) => {
  console.log("🔥 createSalesOrderService started");

  let client;

  try {
    // REQUEST DATA

    const {
      date,
      customer,
      ordertype,
      jobWork,
      orderReceivedBy,
      products,
      shippinglocation,
      freight,
      billinglocation,
      route,
      partyPO,
      remarks = "",
    } = req.body;

    // BASIC VALIDATION

    if (
      !date ||
      !customer ||
      !Array.isArray(products) ||
      products.length === 0 ||
      !shippinglocation ||
      !billinglocation ||
      !route
    ) {
      throw new Error(
        "Date, Customer, Products, Route and Location are required",
      );
    }

    // ORDER TYPE

    const normalizedOrderType = String(ordertype || "")
      .trim()
      .toUpperCase();

    if (!ALLOWED_ORDER_TYPE.includes(normalizedOrderType)) {
      throw new Error("Invalid Order Type");
    }

    // DIVISION VALIDATION
    const normalizedProducts = products.map((item, index) => {
      const division = String(item?.division || "")
        .trim()
        .toLowerCase();

      if (!ALLOWED_DIVISIONS.includes(division)) {
        throw new Error(
          `Invalid Division for product ${index + 1}: ${
            item?.skucode || "Unknown SKU"
          }`,
        );
      }

      if (!item?.skucode) {
        throw new Error(`SKU Code is required for product ${index + 1}`);
      }

      return {
        ...item,
        division,
      };
    });

    // DB CONNECTION

    client = await pool.connect();

    console.time("🔥 TOTAL SQL SALES ORDER");

    await client.query("BEGIN");

    console.log("🟢 SQL TRANSACTION BEGIN");

    // GENERATE SO NUMBER

    const soNo = await generateNextSoNo(client);

    console.log("🧾 Generated SO:", soNo);

    // PROCESS PRODUCTS

    const processedProducts = [];

    let totalOrderQtyMeter = 0;
    let totalProductionQty = 0;
    let totalOrderAmount = 0;

    for (const item of normalizedProducts) {
      const soQty = Number(item.qty) || 0;

      if (soQty <= 0) {
        throw new Error(`Invalid quantity for SKU: ${item.skucode}`);
      }

      // PRODUCT MASTER

      const productResult = await client.query(
        `
          SELECT
            id,
            sku_code,
            product_name,
            division,
            size,
            color,
            rate,
            basic_unit,
            meter_per_roll,
            meter_per_kg,
            status
          FROM product_master
          WHERE sku_code = $1
          LIMIT 1
        `,
        [item.skucode],
      );

      if (!productResult.rows.length) {
        throw new Error(`Product not found in Product Master: ${item.skucode}`);
      }

      const productMaster = productResult.rows[0];

      // PRODUCT STATUS

      const productStatus = String(productMaster.status || "")
        .trim()
        .toLowerCase();

      if (productStatus && !["active", "enabled"].includes(productStatus)) {
        throw new Error(`Product is not active: ${item.skucode}`);
      }
      // RATE
      const itemRate = Number(item.rate) || 0;

      const rateAdjustment = Number(item.rateadjustment) || 0;

      const finalRate = Number(item.finalrate) || itemRate + rateAdjustment;
      // INTERNAL ORDER

      if (normalizedOrderType === "INTERNAL") {
        const productionQty = soQty;

        const itemAmount = finalRate * productionQty;

        const cycleId = generateNextCycleId({
          soNo,
          skucode: item.skucode,
          division: item.division,
        });

        processedProducts.push({
          item,
          productMaster,

          soQty,
          soMeterQty: productionQty,

          freeStock: 0,
          dispatchQty: 0,
          productionQty,

          itemRate,
          rateAdjustment,
          finalRate,
          itemAmount,

          status: "Pending Production",

          cycleId,
          fgStock: null,
        });

        totalOrderQtyMeter += productionQty;
        totalProductionQty += productionQty;
        totalOrderAmount += itemAmount;

        continue;
      }

      // CUSTOMER ORDER

      const soMeterQty = convertToMeter({
        qty: soQty,
        unit: item.unit,
        basicUnit: productMaster.basic_unit,
        meterPerRoll: productMaster.meter_per_roll,
        meterPerKg: productMaster.meter_per_kg,
      });

      if (soMeterQty <= 0) {
        throw new Error(
          `Unable to calculate meter quantity for SKU: ${item.skucode}`,
        );
      }

      // LOCK FG STOCK

      const fgResult = await client.query(
        `
          SELECT
            id,
            sku_code,
            product_name,
            division,
            available_qty_meter,
            reserved_qty_meter,
            dispatched_qty_meter
          FROM finished_goods
          WHERE sku_code = $1
            AND LOWER(division) = LOWER($2)
          FOR UPDATE
        `,
        [item.skucode, item.division],
      );

      const fgStock = fgResult.rows[0] || null;

      if (!fgStock) {
        throw new Error(`FG stock not found for SKU: ${item.skucode}`);
      }

      const freeStock = Math.max(Number(fgStock.available_qty_meter || 0), 0);

      // ------------------------------------------------------
      // FG RESERVATION / PRODUCTION CALCULATION
      // ------------------------------------------------------

      const dispatchQty = Math.min(freeStock, soMeterQty);

      const productionQty = Math.max(soMeterQty - dispatchQty, 0);

      const status =
        productionQty === 0 ? "Ready To Dispatch" : "Pending Production";

      // ------------------------------------------------------
      // ITEM AMOUNT
      // ------------------------------------------------------

      const itemAmount = finalRate * soMeterQty;

      // ------------------------------------------------------
      // PRODUCTION CYCLE
      // ------------------------------------------------------

      let cycleId = null;

      if (productionQty > 0) {
        cycleId = generateNextCycleId({
          client,
          soNo,
          skucode: item.skucode,
          division: item.division,
        });
      }

      // ------------------------------------------------------
      // STORE PRODUCT
      // ------------------------------------------------------

      processedProducts.push({
        item,
        productMaster,

        soQty,
        soMeterQty,

        freeStock,
        dispatchQty,
        productionQty,

        itemRate,
        rateAdjustment,
        finalRate,
        itemAmount,

        status,
        cycleId,
        fgStock,
        remarks,
      });

      totalOrderQtyMeter += soMeterQty;
      totalProductionQty += productionQty;
      totalOrderAmount += itemAmount;
    }

    // OVERALL ORDER STATUS

    const hasProduction = processedProducts.some(
      (item) => item.productionQty > 0,
    );

    const overallStatus = hasProduction
      ? "Pending Production"
      : "Ready To Dispatch";

    // INSERT SALES ORDER HEADER

    const salesOrderResult = await client.query(
      `
        INSERT INTO sales_orders (
          so_no,
          order_date,
          customer,
          order_type,
          route,
          party_po,
          order_received_by,
          overall_status,
          billing_location,
          shipping_location,
          total_items,
          total_order_qty_meter,
          total_manufactured_qty,
          total_dispatched_qty,
          order_amount,
          committed_date
        )
        VALUES (
          $1, $2, $3, $4, $5,
          $6, $7, $8, $9, $10,
          $11, $12, $13, $14, $15,
          NULL
        )
        RETURNING *
      `,
      [
        soNo,
        date,
        customer,
        normalizedOrderType,
        route,
        partyPO || null,
        orderReceivedBy || null,
        overallStatus,
        billinglocation,
        shippinglocation,
        normalizedProducts.length,
        totalOrderQtyMeter,
        0,
        0,
        totalOrderAmount,
      ],
    );

    const salesOrder = salesOrderResult.rows[0];

    console.log("✅ Sales order header inserted:", salesOrder.id);

    // INSERT SALES ITEMS + FG RESERVATION

    for (const processed of processedProducts) {
      const {
        item,
        productMaster,
        soQty,
        soMeterQty,
        freeStock,
        dispatchQty,
        productionQty,
        itemRate,
        rateAdjustment,
        finalRate,
        remarks,
        itemAmount,
        fgStock,
      } = processed;

      const salesItemsResult = await client.query(
        `
          INSERT INTO sales_items (
            sales_order_id,
            sku_code,
            item_name,
            division,
            item_unit,
            item_qty,
            item_qty_meter,
            item_rate,
            rate_adjustment,
            final_rate,
            item_amount,
            opening_fg_qty,
            production_qty,
            manufactured_qty,
            dispatched_qty,
            remarks

          )
          VALUES (
            $1, $2, $3, $4, $5,
            $6, $7, $8, $9, $10,
            $11, $12, $13, $14, $15,$16
          )
          RETURNING id
        `,
        [
          salesOrder.id,
          item.skucode,
          item.product || productMaster.product_name || null,
          item.division,
          item.unit || productMaster.basic_unit,
          soQty,
          soMeterQty,
          itemRate,
          rateAdjustment,
          finalRate,
          itemAmount,
          freeStock || 0,
          productionQty,
          0,
          0,
          remarks
        ],
      );

      const salesItemId = salesItemsResult.rows[0].id;

      // RESERVE FG STOCK
      if (normalizedOrderType === "CUSTOMER") {
        await reserveFinishedGoodsStock({
          client,
          salesItemId,
          finishedGoodsId: fgStock.id,
          quantity: soMeterQty, // FULL CUSTOMER DEMAND
          skuCode: item.skucode,
        });
      }
    }

    console.log(`✅ ${processedProducts.length} sales items inserted`);

    // PRODUCTION PROCESS

    for (const processed of processedProducts) {
      const { item, productionQty, cycleId, soMeterQty, freeStock } = processed;

      if (productionQty <= 0) {
        continue;
      }

      if (!cycleId) {
        throw new Error(`Cycle ID missing for production SKU: ${item.skucode}`);
      }

      await insertProductionProcess({
        client,

        salesOrderID: salesOrder.id,
        soNo,

        so_qty: soMeterQty,
        cycleId,

        skuCode: item.skucode,

        productName: item.product || processed.productMaster.product_name,

        customer,
        orderType: normalizedOrderType,

        productionQty,
        division: item.division,

        jobWork,

        committedDate: null,
        orderReceivedBy,

        availableInStock: freeStock ?? 0,
      });

      console.log(
        `Production row created: SO=${soNo}, ` +
          `SalesOrderID=${salesOrder.id}, ` +
          `SKU=${item.skucode}, Cycle=${cycleId}`,
      );
    }

    // COMMIT
    await client.query("COMMIT");

    console.log("🟢 SQL TRANSACTION COMMITTED");

    console.timeEnd("🔥 TOTAL SQL SALES ORDER");

    // NOTIFICATIONS

    try {
      const notifications = [];

      if (totalProductionQty > 0) {
        notifications.push({
          userID: USERIDS.productionwoven,
          role: "productionSupervisor",
          division: "all",
          type: "SALES_ORDER",
          title: "New Sales Order",
          message: `Sales Order ${soNo} requires production.`,
          reference: soNo,
        });
      }

      const totalReservedQty = processedProducts.reduce(
        (sum, item) => sum + item.dispatchQty,
        0,
      );

      if (totalReservedQty > 0) {
        notifications.push({
          userID: USERIDS.dispatch,
          role: "dispatch",
          division: "all",
          type: "SALES_ORDER",
          title: "Sales Order Ready To Dispatch",
          message: `Sales Order ${soNo} has FG reserved and is ready for dispatch.`,
          reference: soNo,
        });
      }

      if (notifications.length > 0) {
        await Promise.allSettled(
          notifications.map((notification) => sendNotification(notification)),
        );
      }
    } catch (notificationError) {
      console.error(
        "⚠️ Sales order created but notification failed:",
        notificationError,
      );
    }

    // SUCCESS RESPONSE

    const totalReservedQty = processedProducts.reduce(
      (sum, item) => sum + item.dispatchQty,
      0,
    );

    return {
      success: true,
      message: "Sales Order Created Successfully",

      soNo,
      salesOrderId: salesOrder.id,

      totalItems: normalizedProducts.length,

      totalOrderQtyMeter,
      totalProductionQty,

      totalReservedQty,
      totalDispatchedQty: 0,

      totalOrderAmount,
      overallStatus,
    };
  } catch (error) {
    if (client) {
      try {
        await client.query("ROLLBACK");
        console.log("🔴 SQL TRANSACTION ROLLED BACK");
      } catch (rollbackError) {
        console.error("❌ ROLLBACK ERROR:", rollbackError);
      }
    }

    console.error("❌ createSalesOrderService ERROR:", error);

    throw error;
  } finally {
    if (client) {
      client.release();
    }
  }
};

// =====================================================
// HELPERS
// =====================================================

const createCancellationError = (statusCode, message) => {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
};

const CANCELLATION_STAGE_ORDER = [
  "JOB_WORK",
  "WARPING",
  "FILLING",
  "MACHINE",
  "FINISHING",
  "QUALITY",
  "ROLLING",
  "PACKING",
];

export const createCancellationRequestService = async ({ payload, user }) => {
  const { reasonCode, reason, remarks = "", items = [] } = payload || {};

  if (!Array.isArray(items) || items.length !== 1) {
    throw createCancellationError(
      400,
      "Please cancel one Sales Order item at a time.",
    );
  }

  const itemPayload = items[0] || {};
  const salesOrderId = Number(itemPayload.salesOrderId);
  const itemId = Number(itemPayload.salesItemId);
  const requestedQty = Number(itemPayload.cancelledQtyMeter);
  const cancelledByName = String(itemPayload.cancelled_by).trim().toUpperCase();

  if (!Number.isInteger(salesOrderId) || salesOrderId <= 0) {
    throw createCancellationError(400, "Valid Sales Order ID is required.");
  }

  if (!Number.isInteger(itemId) || itemId <= 0) {
    throw createCancellationError(400, "Valid Sales Item ID is required.");
  }

  if (!Number.isFinite(requestedQty) || requestedQty <= 0) {
    throw createCancellationError(
      400,
      "Cancellation quantity must be greater than zero.",
    );
  }

  if (!reasonCode || !String(reasonCode).trim()) {
    throw createCancellationError(400, "Cancellation reason code is required.");
  }

  if (!reason || !String(reason).trim()) {
    throw createCancellationError(400, "Cancellation reason is required.");
  }
  if (!cancelledByName || !String(cancelledByName).trim()) {
    throw createCancellationError(400, "Cancellation person name is required.");
  }

  const client = await pool.connect();
  let transactionStarted = false;

  try {
    await client.query("BEGIN");
    transactionStarted = true;

    // 1. Lock Sales Order.
    const orderResult = await client.query(
      `
        SELECT id, so_no, order_type, overall_status
        FROM sales_orders
        WHERE id = $1
        FOR UPDATE
      `,
      [salesOrderId],
    );

    if (!orderResult.rowCount) {
      throw createCancellationError(404, "Sales Order not found.");
    }

    const salesOrder = orderResult.rows[0];

    if (salesOrder.order_type !== "CUSTOMER") {
      throw createCancellationError(
        400,
        "Only CUSTOMER Sales Orders can be cancelled.",
      );
    }

    // 2. Lock Sales Item.
    const itemResult = await client.query(
      `
        SELECT
          id,
          sales_order_id,
          sku_code,
          item_qty_meter,
          manufactured_qty,
          dispatched_qty,
          cancelled_qty
        FROM sales_items
        WHERE id = $1
          AND sales_order_id = $2
        FOR UPDATE
      `,
      [itemId, salesOrderId],
    );

    if (!itemResult.rowCount) {
      throw createCancellationError(
        404,
        "Sales Item does not belong to this Sales Order.",
      );
    }

    const salesItem = itemResult.rows[0];

    const orderedQty = Number(salesItem.item_qty_meter || 0);
    const dispatchedQty = Number(salesItem.dispatched_qty || 0);
    const alreadyCancelledQty = Number(salesItem.cancelled_qty || 0);

    // 3. Lock production cycles.
    const productionResult = await client.query(
      `
        SELECT
          id,
          cycle_id,
          production_target_qty,
          actual_cycle_production_qty,
          total_production_qty,
          cycle_remaining_production_qty,
          order_type,
          status
        FROM production_master
        WHERE sales_order_id = $1
          AND so_no = $2
          AND sku_code = $3
        ORDER BY created_at, id
        FOR UPDATE
      `,
      [salesOrderId, salesOrder.so_no, salesItem.sku_code],
    );

    const cycles = [];

    let packedQty = 0;
    let startedProductionQty = 0;

    for (const cycle of productionResult.rows) {
      const stageResult = await client.query(
        `
          SELECT
            id,
            stage_code,
            input_qty,
            accepted_qty,
            released_qty,
            wastage_qty,
            remaining_qty,
            pending_input_qty,
            processed_qty,
            status,
            started_at,
            completed_at
          FROM production_stage_runs
          WHERE production_process_id = $1
          ORDER BY id
          FOR UPDATE
        `,
        [cycle.id],
      );

      const stages = stageResult.rows.map((stage) => {
        const accepted = Number(stage.accepted_qty || 0);
        const released = Number(stage.released_qty || 0);

        const remaining =
          stage.remaining_qty !== null && stage.remaining_qty !== undefined
            ? Math.max(Number(stage.remaining_qty || 0), 0)
            : Math.max(accepted - released, 0);

        const pending =
          stage.pending_input_qty !== null &&
          stage.pending_input_qty !== undefined
            ? Math.max(Number(stage.pending_input_qty || 0), 0)
            : Math.max(Number(stage.input_qty || 0) - accepted, 0);

        return {
          ...stage,
          remainingQty: remaining,
          pendingInputQty: pending,
        };
      });

      const stageStarted = stages.some((stage) => {
        const status = String(stage.status || "").toUpperCase();

        return Boolean(
          stage.started_at ||
          stage.completed_at ||
          Number(stage.processed_qty || 0) > 0 ||
          Number(stage.accepted_qty || 0) > 0 ||
          Number(stage.released_qty || 0) > 0 ||
          Number(stage.wastage_qty || 0) > 0 ||
          ["IN_PROGRESS", "PARTIALLY_RELEASED", "COMPLETED"].includes(status),
        );
      });

      const allocatedQty = Number(cycle.actual_cycle_production_qty || 0);

      const isStarted = allocatedQty > 0 || stageStarted;
      const cyclePackedQty = Number(cycle.total_production_qty || 0);

      packedQty += cyclePackedQty;

      if (isStarted) {
        startedProductionQty += allocatedQty;

        cycles.push({
          ...cycle,
          stages,
          isStarted: true,
          allocatedQty:
            allocatedQty || Number(cycle.production_target_qty || 0),
          wipQty: stages.reduce((sum, stage) => sum + stage.remainingQty, 0),
        });
      } else {
        cycles.push({
          ...cycle,
          stages,
          isStarted: false,
          allocatedQty: 0,
          wipQty: 0,
        });
      }
    }

    // Packed production cannot be cancelled.
    // Dispatched quantity may already be included in packed quantity,
    // so use the greater value instead of adding both.
    const protectedQty = Math.max(packedQty, dispatchedQty);

    const cancellableQty = Math.max(
      orderedQty - alreadyCancelledQty - protectedQty,
      0,
    );

    if (requestedQty > cancellableQty + 0.001) {
      throw createCancellationError(
        400,
        `Requested cancellation ${requestedQty}m exceeds cancellable quantity ${cancellableQty}m. Packed: ${packedQty}m, dispatched: ${dispatchedQty}m, already cancelled: ${alreadyCancelledQty}m.`,
      );
    }

    let remainingToCancel = requestedQty;

    const cancelledCycles = [];
    const adjustedCycles = [];

    let totalCancelledFromWip = 0;
    let totalCancelledFromPendingCycles = 0;

    // 4. Started cycles become INTERNAL.
    // Their existing WIP must remain untouched.
    // It will be completed as internal production and added to FG.

for (const cycle of cycles.filter((item) => item.isStarted)) {
  await client.query(
    `
      UPDATE production_master
      SET
        order_type = 'INTERNAL',
        updated_at = NOW()
      WHERE id = $1
    `,
    [cycle.id],
  );

  adjustedCycles.push({
    cycleId: cycle.cycle_id,
    convertedToInternal: true,
    internalizedQty: cycle.allocatedQty,
    existingWipQty: cycle.wipQty,
  });

  await client.query(
    `UPDATE sales_orders 
    SET order_type = 'INTERNAL', updated_at = NOW()
    WHERE id = $1`,
    [salesOrderId],
  )
}

    // 5. Cancel unstarted production cycles with whatever quantity
    // remains after started-cycle WIP has been reduced.
    for (const cycle of cycles.filter((item) => !item.isStarted)) {
      if (remainingToCancel <= 0.001) break;

      const targetQty = Number(cycle.production_target_qty || 0);
      if (targetQty <= 0) continue;

      const cancelQty = Math.min(targetQty, remainingToCancel);
      const newTargetQty = Math.max(targetQty - cancelQty, 0);

      if (newTargetQty <= 0.001) {
        await client.query(
          `
            UPDATE production_master
            SET
              production_target_qty = 0,
              actual_cycle_production_qty = 0,
              cycle_remaining_production_qty = 0,
              status = 'CANCELLED',
              updated_at = NOW()
            WHERE id = $1
          `,
          [cycle.id],
        );

        await client.query(
          `
            UPDATE production_stage_runs
            SET
              status = 'CANCELLED',
              remaining_qty = 0,
              pending_input_qty = 0,
              updated_at = NOW()
            WHERE production_process_id = $1
              AND UPPER(COALESCE(status, 'PENDING')) = 'PENDING'
          `,
          [cycle.id],
        );

        cancelledCycles.push(cycle.cycle_id);
      } else {
        await client.query(
          `
            UPDATE production_master
            SET
              production_target_qty = $2,
              cycle_remaining_production_qty = $2,
              updated_at = NOW()
            WHERE id = $1
          `,
          [cycle.id, newTargetQty],
        );

        adjustedCycles.push({
          cycleId: cycle.cycle_id,
          cancelledFromPendingCycle: cancelQty,
          previousTarget: targetQty,
          newTarget: newTargetQty,
        });
      }

      totalCancelledFromPendingCycles += cancelQty;
      remainingToCancel -= cancelQty;
    }

    // 6. Release FG reservations only for the cancellation quantity
    // that was NOT absorbed by production WIP or pending cycles.
    const reservationResult = await client.query(
      `
        SELECT
          id,
          finished_goods_id,
          remaining_reserved_qty_meter
        FROM fg_stock_reservations
        WHERE sales_item_id = $1
          AND COALESCE(remaining_reserved_qty_meter, 0) > 0
        ORDER BY reserved_at, id
        FOR UPDATE
      `,
      [salesItem.id],
    );

    let reservationReleaseRemaining = Math.max(remainingToCancel, 0);
    let totalReleasedFromReservations = 0;

    for (const reservation of reservationResult.rows) {
      if (reservationReleaseRemaining <= 0.001) break;

      const remainingReserved = Number(
        reservation.remaining_reserved_qty_meter || 0,
      );

      const releaseQty = Math.min(
        remainingReserved,
        reservationReleaseRemaining,
      );

      if (releaseQty <= 0.001) continue;

      await client.query(
        `
          UPDATE fg_stock_reservations
          SET
            released_qty_meter =
              COALESCE(released_qty_meter, 0) + $2,
            remaining_reserved_qty_meter =
              GREATEST(COALESCE(remaining_reserved_qty_meter, 0) - $2, 0),
            status = CASE
              WHEN COALESCE(remaining_reserved_qty_meter, 0) - $2 <= 0.001
                THEN 'RELEASED'
              ELSE status
            END,
            updated_at = NOW()
          WHERE id = $1
        `,
        [reservation.id, releaseQty],
      );

      await client.query(
        `
          UPDATE finished_goods
          SET
            reserved_qty_meter =
              GREATEST(COALESCE(reserved_qty_meter, 0) - $2, 0),
            available_qty_meter =
              COALESCE(available_qty_meter, 0) + $2,
            updated_at = NOW()
          WHERE id = $1
        `,
        [reservation.finished_goods_id, releaseQty],
      );

      reservationReleaseRemaining -= releaseQty;
      totalReleasedFromReservations += releaseQty;
    }

    const unallocatedCancelledQty = Math.max(reservationReleaseRemaining, 0);

    // 7. Update Sales Item.
    await client.query(
      `
        UPDATE sales_items
        SET
          cancelled_qty = COALESCE(cancelled_qty, 0) + $2,
          updated_at = NOW()
        WHERE id = $1
      `,
      [salesItem.id, requestedQty],
    );

    // 8. Save cancellation details.
    // 8. Save cancellation details.

    const cancellationReason = [
      String(reasonCode).trim(),
      String(reason).trim(),
      remarks ? String(remarks).trim() : "",
    ]
      .filter(Boolean)
      .join(" | ");

    await client.query(
      `
    UPDATE sales_orders
    SET
      cancelled_at = NOW(),
      cancelled_by = $2,
      cancellation_reason = $3::TEXT,
      updated_at = NOW()
    WHERE id = $1
  `,
      [salesOrderId, cancelledByName, cancellationReason],
    );

    // 9. Close the Sales Order only when every item is dispatched
    // or cancelled. Packed but undispatched quantity is not treated
    // as dispatched here.
    const orderItemsResult = await client.query(
      `
        SELECT
          item_qty_meter,
          dispatched_qty,
          cancelled_qty
        FROM sales_items
        WHERE sales_order_id = $1
      `,
      [salesOrderId],
    );

    const allItemsClosed = orderItemsResult.rows.every((item) => {
      const itemQty = Number(item.item_qty_meter || 0);
      const dispatched = Number(item.dispatched_qty || 0);
      const cancelled = Number(item.cancelled_qty || 0);

      return dispatched + cancelled >= itemQty - 0.001;
    });

    if (allItemsClosed) {
      await client.query(
        `
          UPDATE sales_orders
          SET
            overall_status = 'Cancelled',
            updated_at = NOW()
          WHERE id = $1
        `,
        [salesOrderId],
      );
    }

    await client.query("COMMIT");
    transactionStarted = false;

    return {
      success: true,
      message: "Sales Order item cancelled successfully.",
      salesOrderId,
      salesOrderNo: salesOrder.so_no,
      salesItemId: salesItem.id,
      skuCode: salesItem.sku_code,
      cancelledQtyMeter: requestedQty,
      packedQty,
      startedProductionQty,
      cancelledFromWip: totalCancelledFromWip,
      cancelledFromPendingCycles: totalCancelledFromPendingCycles,
      cancelledCycles,
      adjustedCycles,
      releasedReservationQty: totalReleasedFromReservations,
      unallocatedCancelledQty,
      orderStatus: allItemsClosed ? "Cancelled" : salesOrder.overall_status,
    };
  } catch (error) {
    if (transactionStarted) {
      try {
        await client.query("ROLLBACK");
      } catch (rollbackError) {
        console.error("Cancellation rollback failed:", rollbackError);
      }
    }

    throw error;
  } finally {
    client.release();
  }
};
