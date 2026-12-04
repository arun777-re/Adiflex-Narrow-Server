import { getCurrentDateTime } from "../../config/db.js";
import pool from "../../config/postgresDB.js";

export const addNewToFG = async ({
  product_id,
  sku_code,
  product_name,
  division,
  availableQtyInMeter,
}) => {
  if (!product_id || !sku_code || !product_name || !division) {
    throw new Error(
      "Either one of product_id, product_name, division is missing",
    );
  }

  const now = getCurrentDateTime();
  const query = `
    INSERT into finished_goods(
    product_id,
    sku_code,
    product_name,
    division,
    available_qty_meter,
    reserved_qty_meter,
    dispatched_qty_meter
    )
    VALUES ($1,$2,$3,$4,$5,$6,$7)
    RETURNING 
    id,
    product_id,
    sku_code,
    product_name,
    division,
    available_qty_meter,
    reserved_qty_meter,
    dispatched_qty_meter,
    created_at,
    updated_at
    `;

  const values = [
    product_id,
    sku_code,
    product_name,
    division,
    availableQtyInMeter,
    0,
    0,
  ];

  const { rows } = await pool.query(query, values);
  return rows[0];
};

export const getFgAvailableQtyService = async (sku) => {
  try {
    const query = `
      SELECT
        sku_code AS "sku",
        available_qty_meter AS "availableQty"
      FROM finished_goods
      WHERE sku_code = $1
      LIMIT 1
    `;

    const { rows } = await pool.query(query, [sku]);

    if (!rows.length) {
      throw new Error(`FG record not found for SKU "${sku}"`);
    }

    return rows[0];
  } catch (error) {
    console.error("getFgAvailableQtyService Error:", error);
    throw error;
  }
};

// ============================================================
// CONSUME FG STOCK
// ============================================================

export const consumeFGStockService = async ({ sku, qty, updatedBy }) => {
  const client = await pool.connect();

  try {
    await client.query("BEGIN");

    const quantity = Number(qty);

    if (!Number.isFinite(quantity) || quantity <= 0) {
      throw new Error("Invalid FG quantity");
    }

    // --------------------------------------------------------
    // Lock FG row
    // --------------------------------------------------------

    const selectQuery = `
      SELECT
        id,
        sku_code,
        available_qty_meter,
        reserved_qty_meter,
        dispatched_qty_meter
      FROM finished_goods
      WHERE UPPER(TRIM(sku_code)) = UPPER(TRIM($1))
      FOR UPDATE
    `;

    const { rows } = await client.query(selectQuery, [sku]);

    if (!rows.length) {
      throw new Error(`FG record not found for SKU "${sku}"`);
    }

    const fg = rows[0];

    const availableQty = Number(fg.available_qty_meter) || 0;

    // --------------------------------------------------------
    // Stock validation
    // --------------------------------------------------------

    if (quantity > availableQty) {
      throw new Error(
        `Insufficient FG stock. Available: ${availableQty}, Required: ${quantity}`,
      );
    }

    const newAvailableQty = availableQty - quantity;

    const newDispatchedQty = (Number(fg.dispatched_qty_meter) || 0) + quantity;

    // --------------------------------------------------------
    // Update stock
    // --------------------------------------------------------

    const updateQuery = `
      UPDATE finished_goods
      SET
        available_qty_meter = $1,
        dispatched_qty_meter = $2,
        updated_at = CURRENT_TIMESTAMP
      WHERE id = $3
      RETURNING
        id,
        sku_code AS "sku",
        product_name AS "productName",
        division,
        available_qty_meter AS "availableQty",
        reserved_qty_meter AS "reservedQty",
        dispatched_qty_meter AS "dispatchedQty",
        updated_at AS "updatedAt"
    `;

    const updateResult = await client.query(updateQuery, [
      newAvailableQty,
      newDispatchedQty,
      fg.id,
    ]);

    await client.query("COMMIT");

    return updateResult.rows[0];
  } catch (error) {
    await client.query("ROLLBACK");

    console.error("consumeFGStockService Error:", error);

    throw error;
  } finally {
    client.release();
  }
};

// ============================================================
// ADD FG STOCK
// ============================================================

export const addFGStockService = async ({ sku, qty, updatedBy }) => {
  const client = await pool.connect();

  try {
    await client.query("BEGIN");

    const quantity = Number(qty);

    if (!Number.isFinite(quantity) || quantity <= 0) {
      throw new Error("Invalid FG quantity");
    }

    // --------------------------------------------------------
    // Lock FG row
    // --------------------------------------------------------

    const selectQuery = `
      SELECT
        id,
        sku_code,
        available_qty_meter,
        reserved_qty_meter,
        dispatched_qty_meter
      FROM finished_goods
      WHERE UPPER(TRIM(sku_code)) = UPPER(TRIM($1))
      FOR UPDATE
    `;

    const { rows } = await client.query(selectQuery, [sku]);

    if (!rows.length) {
      throw new Error(`FG record not found for SKU "${sku}"`);
    }

    const fg = rows[0];

    const oldAvailableQty = Number(fg.available_qty_meter) || 0;

    const newAvailableQty = oldAvailableQty + quantity;

    // --------------------------------------------------------
    // Update stock
    // --------------------------------------------------------

    const updateQuery = `
      UPDATE finished_goods
      SET
        available_qty_meter = $1,
        updated_at = CURRENT_TIMESTAMP
      WHERE id = $2
      RETURNING
        id,
        sku_code AS "sku",
        product_name AS "productName",
        division,
        available_qty_meter AS "availableQty",
        reserved_qty_meter AS "reservedQty",
        dispatched_qty_meter AS "dispatchedQty",
        updated_at AS "updatedAt"
    `;

    const updateResult = await client.query(updateQuery, [
      newAvailableQty,
      fg.id,
    ]);

    await client.query("COMMIT");

    return updateResult.rows[0];
  } catch (error) {
    await client.query("ROLLBACK");

    console.error("addFGStockService Error:", error);

    throw error;
  } finally {
    client.release();
  }
};

// ============================================================
// GET ALL FG INVENTORY
// ============================================================

export const getFGInventoryService = async () => {
  try {
    const query = `
      SELECT
        fg.id,
        fg.product_id AS "productId",
        fg.sku_code AS "sku",
        fg.size,
        fg.product_name AS "productName",
        fg.division,
        pm.meter_per_roll AS "meterPerRoll",
        COALESCE(fg.available_qty_meter, 0) AS "availableQty",
        COALESCE(fg.reserved_qty_meter, 0) AS "reservedQty",
        COALESCE(fg.dispatched_qty_meter, 0) AS "dispatchedQty",

        COALESCE(res.total_reservations, 0) AS "totalReservations",
        COALESCE(res.active_reservations, 0) AS "activeReservations",
        COALESCE(res.pending_dispatch_qty, 0) AS "pendingDispatchQty",

        COALESCE(res.reservations, '[]'::jsonb) AS reservations,

        fg.created_at AS "createdAt",
        fg.updated_at AS "updatedAt"

      FROM finished_goods fg

      LEFT JOIN product_master pm 
      ON pm.id = fg.product_id

      LEFT JOIN (
        SELECT
          r.finished_goods_id,

          COUNT(*) AS total_reservations,

          COUNT(*) FILTER (
            WHERE r.status IN ('RESERVED', 'PARTIALLY_DISPATCHED')
          ) AS active_reservations,

          SUM(
            CASE
              WHEN r.status IN ('RESERVED', 'PARTIALLY_DISPATCHED')
              THEN r.remaining_reserved_qty_meter
              ELSE 0
            END
          ) AS pending_dispatch_qty,

          JSONB_AGG(
            JSONB_BUILD_OBJECT(
              'reservationId', r.id,
              'salesItemId', r.sales_item_id,
              'salesOrderId', si.sales_order_id,
              'soNo', so.so_no,
              'customer', so.customer,

              'reservedQty', r.reserved_qty_meter,
              'requestedQty', r.requested_qty_meter,
              'dispatchedQty', r.dispatched_qty_meter,
              'remainingQty', r.remaining_reserved_qty_meter,
              'releasedQty', r.released_qty_meter,

              'status', r.status,
              'reservedAt', r.reserved_at,
              'updatedAt', r.updated_at
            )
            ORDER BY r.id DESC
          ) AS reservations

        FROM fg_stock_reservations r

        LEFT JOIN sales_items si
          ON si.id = r.sales_item_id

        LEFT JOIN sales_orders so
          ON so.id = si.sales_order_id
       
        GROUP BY r.finished_goods_id

      ) res
        ON res.finished_goods_id = fg.id

      ORDER BY fg.id DESC
    `;

    const { rows } = await pool.query(query);

    return rows;
  } catch (error) {
    console.error("getFGInventoryService Error:", error);
    throw error;
  }
};

// ============================================================
// UPDATE FG STOCK
// ============================================================
export const updateFGInventoryService = async ({ sku, newFGQty }) => {
  const client = await pool.connect();

  try {
    await client.query("BEGIN");

    const quantity = Number(newFGQty);

    if (!Number.isFinite(quantity) || quantity < 0) {
      throw new Error("Invalid FG quantity");
    }

    // --------------------------------------------------------
    // Lock existing FG row
    // --------------------------------------------------------

    const selectQuery = `
      SELECT
        id,
        sku_code,
        available_qty_meter
      FROM finished_goods
      WHERE UPPER(TRIM(sku_code)) = UPPER(TRIM($1))
      FOR UPDATE
    `;

    const { rows } = await client.query(selectQuery, [sku]);

    if (!rows.length) {
      throw new Error(`SKU "${sku}" not found in FG Inventory`);
    }

    const fg = rows[0];

    const oldFGQty = Number(fg.available_qty_meter) || 0;

    // --------------------------------------------------------
    // Same quantity
    // --------------------------------------------------------

    if (oldFGQty === quantity) {
      await client.query("COMMIT");

      return {
        sku: fg.sku_code,
        oldFGQty,
        newFGQty: quantity,
        changed: false,
      };
    }

    // --------------------------------------------------------
    // Update
    // --------------------------------------------------------

    const updateQuery = `
      UPDATE finished_goods
      SET
        available_qty_meter = $1,
        updated_at = CURRENT_TIMESTAMP
      WHERE id = $2
      RETURNING
        id,
        sku_code AS "sku",
        product_name AS "productName",
        division,
        available_qty_meter AS "availableQty",
        reserved_qty_meter AS "reservedQty",
        dispatched_qty_meter AS "dispatchedQty",
        updated_at AS "updatedAt"
    `;

    const { rows: updatedRows } = await client.query(updateQuery, [
      quantity,
      fg.id,
    ]);

    await client.query("COMMIT");

    return {
      ...updatedRows[0],
      oldFGQty,
      newFGQty: quantity,
      changed: true,
    };
  } catch (error) {
    await client.query("ROLLBACK");

    console.error("updateFGInventoryService Error:", error);

    throw error;
  } finally {
    client.release();
  }
};

// services/fgReservationService.js
export const reserveFinishedGoodsStock = async ({
  client,
  salesItemId,
  finishedGoodsId,
  quantity,
  skuCode,
}) => {
  const requestedQty = Number(quantity);

  if (
    !salesItemId ||
    !finishedGoodsId ||
    !Number.isFinite(requestedQty) ||
    requestedQty <= 0
  ) {
    throw new Error(`Invalid FG reservation data for SKU: ${skuCode}`);
  }

  // 1. Lock FG row and read actual free stock
  const stockResult = await client.query(
    `
      SELECT
        id,
        COALESCE(available_qty_meter, 0) AS available_qty_meter
      FROM finished_goods
      WHERE id = $1
      FOR UPDATE
    `,
    [finishedGoodsId],
  );

  if (stockResult.rowCount !== 1) {
    throw new Error(`Finished goods not found for SKU: ${skuCode}`);
  }

  const availableQty = Math.max(
    Number(stockResult.rows[0].available_qty_meter),
    0,
  );

  // 2. Allocate only available stock
  const allocatedQty = Math.min(availableQty, requestedQty);

  // 3. Move allocated stock from available to reserved
  if (allocatedQty > 0) {
    const updateResult = await client.query(
      `
        UPDATE finished_goods
        SET
          available_qty_meter = available_qty_meter - $1,
          reserved_qty_meter =
            COALESCE(reserved_qty_meter, 0) + $1,
          updated_at = CURRENT_TIMESTAMP
        WHERE id = $2
          AND available_qty_meter >= $1
        RETURNING id
      `,
      [allocatedQty, finishedGoodsId],
    );

    if (updateResult.rowCount !== 1) {
      throw new Error(`FG stock allocation failed for SKU: ${skuCode}`);
    }
  }

  // 4. Always create one reservation row
  const reservationResult = await client.query(
    `
      INSERT INTO fg_stock_reservations (
        sales_item_id,
        finished_goods_id,
        requested_qty_meter,
        reserved_qty_meter,
        dispatched_qty_meter,
        released_qty_meter,
        status
      )
      VALUES (
        $1,
        $2,
        $3,
        $4,
        0,
        0,
        CASE
          WHEN $4::NUMERIC = 0::NUMERIC 
          THEN 'WAITING_FOR_STOCK'
          ELSE 'RESERVED'
        END
      )
      RETURNING *
    `,
    [salesItemId, finishedGoodsId, requestedQty, allocatedQty],
  );

  return {
    reservation: reservationResult.rows[0],
    requestedQty,
    reservedQty: allocatedQty,
    waitingQty: requestedQty - allocatedQty,
  };
};

// services/fgReservationService.js

export const releaseFinishedGoodsReservation = async ({
  client,
  salesItemId,
}) => {
  if (!salesItemId) {
    throw new Error("Sales Item ID is required.");
  }

  // Lock all reservations of this sales item
  const reservationResult = await client.query(
    `
      SELECT
        id,
        finished_goods_id,
        reserved_qty_meter,
        released_qty_meter,
        dispatched_qty_meter,
        remaining_reserved_qty_meter,
        status
      FROM fg_stock_reservations
      WHERE sales_item_id = $1
        AND status <> 'RELEASED'
      ORDER BY id
      FOR UPDATE
    `,
    [salesItemId],
  );

  for (const reservation of reservationResult.rows) {
    const reservedQty = Number(reservation.reserved_qty_meter || 0);
    const releasedQty = Number(reservation.released_qty_meter || 0);
    const dispatchedQty = Number(reservation.dispatched_qty_meter || 0);

    // Prefer maintained remaining quantity.
    // Fallback to calculated quantity if NULL.
    const remainingQty =
      reservation.remaining_reserved_qty_meter !== null &&
      reservation.remaining_reserved_qty_meter !== undefined
        ? Math.max(Number(reservation.remaining_reserved_qty_meter), 0)
        : Math.max(reservedQty - releasedQty - dispatchedQty, 0);

    if (remainingQty <= 0) {
      await client.query(
        `
    UPDATE fg_stock_reservations
    SET
      status = 'RELEASED',
      released_qty_meter = COALESCE(released_qty_meter, 0),
      updated_at = CURRENT_TIMESTAMP
    WHERE id = $1
  `,
        [reservation.id],
      );

      continue;
    }

    // SKU change is allowed only when nothing was dispatched
    if (dispatchedQty > 0) {
      throw new Error(
        `Cannot release reservation ${reservation.id}: dispatch already exists.`,
      );
    }

    // Lock old FG
    const fgResult = await client.query(
      `
        SELECT id
        FROM finished_goods
        WHERE id = $1
        FOR UPDATE
      `,
      [reservation.finished_goods_id],
    );

    if (fgResult.rowCount !== 1) {
      throw new Error(
        `Finished goods not found for reservation ${reservation.id}`,
      );
    }

    // Restore old FG stock
    const updateFgResult = await client.query(
      `
        UPDATE finished_goods
        SET
          reserved_qty_meter =
            COALESCE(reserved_qty_meter, 0) - $1,
          available_qty_meter =
            COALESCE(available_qty_meter, 0) + $1,
          updated_at = CURRENT_TIMESTAMP
        WHERE id = $2
          AND COALESCE(reserved_qty_meter, 0) >= $1
        RETURNING id
      `,
      [remainingQty, reservation.finished_goods_id],
    );

    if (updateFgResult.rowCount !== 1) {
      throw new Error(
        `FG reserved stock is insufficient for reservation ${reservation.id}`,
      );
    }

    // Mark old reservation released
    await client.query(
      `
        UPDATE fg_stock_reservations
        SET
          released_qty_meter =
            COALESCE(released_qty_meter, 0) + $1,
          remaining_reserved_qty_meter = 0,
          status = 'RELEASED',
          updated_at = CURRENT_TIMESTAMP
        WHERE id = $2
      `,
      [remainingQty, reservation.id],
    );
  }

  return {
    success: true,
    message: "Old FG reservation released successfully.",
  };
};
