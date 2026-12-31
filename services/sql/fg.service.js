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

// ======================================================
// HELPER: RECONCILE EXACTLY ONE ACTIVE FG RESERVATION
// ======================================================

export const reconcileSingleSalesItemFgReservation = async ({
  client,
  salesItemId,
  finishedGoodsId,
  requestedQty,
  remainingDemand,
  skuCode,
}) => {
  const demand = Number(remainingDemand);
  const fullRequestedQty = Number(requestedQty);

  if (
    !salesItemId ||
    !finishedGoodsId ||
    !Number.isFinite(demand) ||
    demand < 0 ||
    !Number.isFinite(fullRequestedQty) ||
    fullRequestedQty < 0
  ) {
    throw new Error("Invalid FG reservation reconciliation data.");
  }

  // 1. Lock active reservation rows.
  const reservationResult = await client.query(
    `
    SELECT
      id,
      sales_item_id,
      finished_goods_id,
      requested_qty_meter,
      reserved_qty_meter,
      released_qty_meter,
      dispatched_qty_meter,
      status
    FROM fg_stock_reservations
    WHERE sales_item_id = $1
      AND status <> 'RELEASED'
    ORDER BY id
    FOR UPDATE
    `,
    [salesItemId],
  );

  if (reservationResult.rows.length > 1) {
    throw new Error(
      `Expected one active FG reservation for Sales Item ${salesItemId}, found ${reservationResult.rows.length}. Resolve duplicate reservations before updating.`,
    );
  }

  const reservation = reservationResult.rows[0] || null;

  // 2. Lock the exact FG record.
  const fgResult = await client.query(
    `
    SELECT
      id,
      sku_code,
      division,
      available_qty_meter,
      reserved_qty_meter
    FROM finished_goods
    WHERE id = $1
    FOR UPDATE
    `,
    [finishedGoodsId],
  );

  if (fgResult.rowCount !== 1) {
    throw new Error(`Finished Goods record not found for SKU ${skuCode}.`);
  }

  const fg = fgResult.rows[0];

  // 3. If no reservation exists, create exactly one.
  if (!reservation) {
    if (fullRequestedQty - demand > 0.001) {
      throw new Error(
        `Sales Item ${salesItemId} has dispatched quantity but no active FG reservation. Resolve reservation data before updating.`,
      );
    }
    if (demand <= 0.001) {
      return {
        reservedQty: 0,
        waitingQty: 0,
        productionQty: 0,
      };
    }

    const result = await reserveFinishedGoodsStock({
      client,
      salesItemId,
      finishedGoodsId,
      quantity: fullRequestedQty,
      skuCode,
    });

    return {
      reservedQty: result.reservedQty,
      waitingQty: result.waitingQty,
      productionQty: result.waitingQty,
    };
  }

  // 4. Existing reservation must belong to this FG record.
  if (Number(reservation.finished_goods_id) !== Number(finishedGoodsId)) {
    throw new Error(
      `Reservation ${reservation.id} belongs to another Finished Goods record. SKU change must release the old reservation first.`,
    );
  }

  const reserved = Number(reservation.reserved_qty_meter || 0);
  const released = Number(reservation.released_qty_meter || 0);
  const dispatched = Number(reservation.dispatched_qty_meter || 0);

  const outstanding = Math.max(reserved - released - dispatched, 0);

  // 5. Never allow the new remaining demand below dispatch.
  // The service validates this before calling this helper.
  let newReservedTotal = reserved;
  let newReleasedTotal = released;
  let finalOutstanding = outstanding;

  // 6. Quantity reduced: release excess from the SAME reservation.
  if (outstanding > demand + 0.001) {
    const releaseQty = outstanding - demand;

    const releaseResult = await client.query(
      `
      UPDATE finished_goods
      SET
        reserved_qty_meter =
          COALESCE(reserved_qty_meter, 0) - $1,
        available_qty_meter =
          COALESCE(available_qty_meter, 0) + $1,
        updated_at = NOW()
      WHERE id = $2
        AND COALESCE(reserved_qty_meter, 0) >= $1
      RETURNING id
      `,
      [releaseQty, finishedGoodsId],
    );

    if (releaseResult.rowCount !== 1) {
      throw new Error(`Unable to release excess FG stock for SKU ${skuCode}.`);
    }

    newReleasedTotal += releaseQty;
    finalOutstanding -= releaseQty;
  }

  // 7. Quantity increased: allocate available stock
  // and increase reserved_qty on the SAME reservation.
  if (finalOutstanding < demand - 0.001) {
    const stockNeeded = demand - finalOutstanding;

    const available = Math.max(Number(fg.available_qty_meter || 0), 0);

    const allocateQty = Math.min(stockNeeded, available);

    if (allocateQty > 0.001) {
      const allocationResult = await client.query(
        `
        UPDATE finished_goods
        SET
          available_qty_meter =
            COALESCE(available_qty_meter, 0) - $1,
          reserved_qty_meter =
            COALESCE(reserved_qty_meter, 0) + $1,
          updated_at = NOW()
        WHERE id = $2
          AND COALESCE(available_qty_meter, 0) >= $1
        RETURNING id
        `,
        [allocateQty, finishedGoodsId],
      );

      if (allocationResult.rowCount !== 1) {
        throw new Error(`FG stock allocation failed for SKU ${skuCode}.`);
      }

      newReservedTotal += allocateQty;
      finalOutstanding += allocateQty;
    }
  }

  // 8. Update the SAME reservation row.
  const waitingQty = Math.max(demand - finalOutstanding, 0);

  let newStatus = "RESERVED";

  if (finalOutstanding <= 0.001) {
    newStatus =
      dispatched > 0.001 ? "PARTIALLY_DISPATCHED" : "WAITING_FOR_STOCK";
  } else if (dispatched > 0.001) {
    newStatus = "PARTIALLY_DISPATCHED";
  }

  await client.query(
    `
    UPDATE fg_stock_reservations
    SET
      requested_qty_meter = $1,
      reserved_qty_meter = $2,
      released_qty_meter = $3,
      status = $4,
      updated_at = NOW()
    WHERE id = $5
    `,
    [
      fullRequestedQty,
      newReservedTotal,
      newReleasedTotal,
      newStatus,
      reservation.id,
    ],
  );

  return {
    reservedQty: finalOutstanding,
    waitingQty,
    productionQty: waitingQty,
    reservationId: reservation.id,
  };
};

// ======================================================
// HELPER 1: GET OUTSTANDING FG RESERVED QUANTITY
// ======================================================

export const getSalesItemOutstandingReservedQty = async (
  client,
  salesItemId,
) => {
  const result = await client.query(
    `
    SELECT COALESCE(
      SUM(
        GREATEST(
          COALESCE(
            remaining_reserved_qty_meter,
            COALESCE(reserved_qty_meter, 0)
              - COALESCE(released_qty_meter, 0)
              - COALESCE(dispatched_qty_meter, 0)
          ),
          0
        )
      ),
      0
    ) AS qty
    FROM fg_stock_reservations
    WHERE sales_item_id = $1
      AND status <> 'RELEASED'
    `,
    [salesItemId],
  );

  return Number(result.rows[0]?.qty || 0);
};

// ======================================================
// HELPER 2: RELEASE OUTSTANDING FG RESERVATIONS
// Dispatched quantity is never released.
// ======================================================

export const releaseSalesItemOutstandingReservations = async (
  client,
  salesItemId,
  qtyToRelease,
) => {
  let remainingToRelease = Number(qtyToRelease || 0);

  if (remainingToRelease <= 0.001) return;

  const reservationResult = await client.query(
    `
    SELECT
      id,
      finished_goods_id,
      reserved_qty_meter,
      released_qty_meter,
      dispatched_qty_meter,
      remaining_reserved_qty_meter
    FROM fg_stock_reservations
    WHERE sales_item_id = $1
      AND status <> 'RELEASED'
    ORDER BY id DESC
    FOR UPDATE
    `,
    [salesItemId],
  );

  // Lock all related FG rows in a consistent order.
  const fgIds = [
    ...new Set(
      reservationResult.rows
        .map((row) => Number(row.finished_goods_id))
        .filter(Boolean),
    ),
  ].sort((a, b) => a - b);

  if (fgIds.length) {
    await client.query(
      `
      SELECT id
      FROM finished_goods
      WHERE id = ANY($1::BIGINT[])
      ORDER BY id
      FOR UPDATE
      `,
      [fgIds],
    );
  }

  for (const reservation of reservationResult.rows) {
    if (remainingToRelease <= 0.001) break;

    const reserved = Number(reservation.reserved_qty_meter || 0);
    const released = Number(reservation.released_qty_meter || 0);
    const dispatched = Number(reservation.dispatched_qty_meter || 0);

    const outstanding = Math.max(
      Number(
        reservation.remaining_reserved_qty_meter ??
          reserved - released - dispatched,
      ),
      0,
    );

    if (outstanding <= 0.001) {
      continue;
    }

    const releaseQty = Math.min(outstanding, remainingToRelease);

    const fgResult = await client.query(
      `
      UPDATE finished_goods
      SET
        reserved_qty_meter =
          GREATEST(COALESCE(reserved_qty_meter, 0) - $1, 0),
        available_qty_meter =
          COALESCE(available_qty_meter, 0) + $1,
        updated_at = NOW()
      WHERE id = $2
      RETURNING id
      `,
      [releaseQty, reservation.finished_goods_id],
    );

    if (!fgResult.rows.length) {
      throw new Error(
        `Finished Goods record ${reservation.finished_goods_id} not found.`,
      );
    }

    const newReleased = released + releaseQty;
    const newOutstanding = outstanding - releaseQty;

    await client.query(
      `
      UPDATE fg_stock_reservations
      SET
        released_qty_meter = $1,
        status = CASE
          WHEN $2 <= 0.001 AND $3 > 0 THEN 'PARTIALLY_DISPATCHED'
          WHEN $2 <= 0.001 THEN 'RELEASED'
          ELSE 'RESERVED'
        END,
        updated_at = NOW()
      WHERE id = $4
      `,
      [newReleased, newOutstanding, dispatched, reservation.id],
    );

    remainingToRelease -= releaseQty;
  }

  if (remainingToRelease > 0.001) {
    throw new Error(
      `Could not release complete reservation quantity. Remaining: ${remainingToRelease} meters.`,
    );
  }
};

// ======================================================
// HELPER 3: CLOSE OLD WAITING RESERVATIONS
// ======================================================
export const closeSalesItemWaitingReservations = async (
  client,
  salesItemId,
) => {
  await client.query(
    `
    UPDATE fg_stock_reservations
    SET
      status = 'RELEASED',
      updated_at = NOW()
    WHERE sales_item_id = $1
      AND status = 'WAITING_FOR_STOCK'
    `,
    [salesItemId],
  );
};

// ======================================================
// HELPER 4: CHECK PRODUCTION NOT STARTED
// Includes direct + legacy production cycles.
// ======================================================
export const assertSalesItemProductionNotStarted = async ({
  client,
  salesItemId,
  salesOrderId,
  skuCode,
}) => {
  const productionResult = await client.query(
    `
    SELECT *
    FROM production_master
    WHERE sales_order_id = $1
      AND UPPER(TRIM(sku_code)) = $2
      AND (
        sales_item_id = $3
        OR sales_item_id IS NULL
      )
    ORDER BY id
    FOR UPDATE
    `,
    [salesOrderId, skuCode, salesItemId],
  );

  const productionRows = productionResult.rows;

  const legacyRows = productionRows.filter((row) => row.sales_item_id == null);

  // Legacy cycles can only be assigned safely when one matching
  // sales item exists for this SO + SKU.
  if (legacyRows.length) {
    const itemCountResult = await client.query(
      `
      SELECT COUNT(*)::INT AS count
      FROM sales_items
      WHERE sales_order_id = $1
        AND UPPER(TRIM(sku_code)) = $2
      `,
      [salesOrderId, skuCode],
    );

    if (Number(itemCountResult.rows[0]?.count || 0) !== 1) {
      throw new Error(
        `Legacy production cycles for ${skuCode} cannot be safely mapped. Please map sales_item_id before updating this Sales Order.`,
      );
    }
  }

  const productionIds = productionRows.map((row) => row.id);

  let stageRows = [];

  if (productionIds.length) {
    const stageResult = await client.query(
      `
      SELECT *
      FROM production_stage_runs
      WHERE production_process_id = ANY($1::BIGINT[])
      ORDER BY production_process_id, id
      FOR UPDATE
      `,
      [productionIds],
    );

    stageRows = stageResult.rows;
  }

  const stagesByProduction = new Map();

  for (const stage of stageRows) {
    const key = String(stage.production_process_id);

    if (!stagesByProduction.has(key)) {
      stagesByProduction.set(key, []);
    }

    stagesByProduction.get(key).push(stage);
  }

  const startedCycle = productionRows.find((cycle) => {
    const stages = stagesByProduction.get(String(cycle.id)) || [];

    const stageStarted = stages.some(
      (stage) =>
        stage.started_at ||
        Number(stage.processed_qty || 0) > 0 ||
        Number(stage.accepted_qty || 0) > 0 ||
        Number(stage.released_qty || 0) > 0,
    );

    const cycleStarted =
      Number(cycle.actual_cycle_production_qty || 0) > 0 ||
      Number(cycle.total_production_qty || 0) > 0 ||
      ["IN_PROGRESS", "COMPLETED"].includes(
        String(cycle.status || "")
          .trim()
          .toUpperCase(),
      );

    return stageStarted || cycleStarted;
  });

  if (startedCycle) {
    throw new Error(
      `Production has already started in cycle ${startedCycle.cycle_id}. Sales Order quantity/SKU cannot be changed.`,
    );
  }

  return {
    productionRows,
    productionIds,
  };
};

// ======================================================
// HELPER 5: CANCEL UNSTARTED PRODUCTION CYCLES
// ======================================================
export const cancelUnstartedSalesItemProduction = async (
  client,
  productionIds,
) => {
  if (!productionIds?.length) return;

  await client.query(
    `
    UPDATE production_stage_runs
    SET
      status = 'CANCELLED',
      updated_at = NOW()
    WHERE production_process_id = ANY($1::BIGINT[])
      AND UPPER(COALESCE(status, 'PENDING')) = 'PENDING'
    `,
    [productionIds],
  );

  await client.query(
    `
    UPDATE production_master
    SET
      status = 'CANCELLED',
      cycle_remaining_production_qty = 0,
      updated_at = NOW()
    WHERE id = ANY($1::BIGINT[])
    `,
    [productionIds],
  );
};
